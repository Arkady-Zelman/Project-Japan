/**
 * DEVELOPMENT-ONLY layout fixture for the strategy tracker.
 *
 * Produces a deterministic, seeded `TrackerDocument` (about 45 delivery days)
 * so the populated layout can be reviewed while the real ledger is empty.
 * It is NOT tracking data: every document it returns carries `fixture: true`
 * and the UI shows a banner on it. `/api/strategy-tracker` refuses to serve
 * it in production (404).
 *
 * Deterministic: output depends only on (area, JST date of `now`). Prices,
 * schedules and statistics are synthetic and only loosely mimic the worker's
 * rules (apps/worker/tracker/settle.py, stats.py).
 */

import { addDays, jstDate, jstDayStart } from "./jst";
import {
  AREA_CODES,
  type AreaSummary,
  type Book,
  type DailyRow,
  type Position,
  type Rolling60d,
  type Trade,
  type TrackerDocument,
} from "./schema";

const N_DAYS = 45;
const SLOT_MWH = 25; // 50 MW for half an hour
const COSTS = { exchange_fee_jpy_kwh: 0.03, price_impact_jpy_kwh: 0.1, degradation_jpy_mwh: 2000 };

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number) => Math.round(x * 10000) / 10000;

/** Duck-shaped half-hourly curve in JPY/kWh. */
function priceCurve(rand: () => number, solarDepth: number): number[] {
  const base = 9 + rand() * 5;
  const peak = rand() < 0.25 ? rand() * 2.5 : 2 + rand() * 9;
  return Array.from({ length: 48 }, (_, i) => {
    const h = i / 2;
    const solar = Math.max(0, Math.cos(((h - 12.5) / 5) * (Math.PI / 2)));
    const evening = Math.exp(-((h - 18.5) ** 2) / 4);
    const morning = Math.exp(-((h - 8) ** 2) / 3) * 0.4;
    const p = base - solarDepth * solar * base + peak * evening + peak * morning + (rand() - 0.5) * 1.2;
    return r2(Math.max(0.01, p));
  });
}

type Leg = { slot_index: number; side: "buy" | "sell"; volume_mwh: number };

/** 3 cheapest slots in 08:00–15:30, 3 dearest in 16:00–22:30 on the given curve. */
function schedule(curve: number[], eff: number): Leg[] {
  const idx = (lo: number, hi: number) =>
    Array.from({ length: hi - lo + 1 }, (_, k) => lo + k);
  const charge = idx(17, 32)
    .sort((a, b) => (curve[a - 1] ?? 0) - (curve[b - 1] ?? 0))
    .slice(0, 3)
    .sort((a, b) => a - b);
  const discharge = idx(33, 46)
    .sort((a, b) => (curve[b - 1] ?? 0) - (curve[a - 1] ?? 0))
    .slice(0, 3)
    .sort((a, b) => a - b);
  const sellVol = r4((SLOT_MWH * 3 * eff) / 3);
  return [
    ...charge.map((s) => ({ slot_index: s, side: "buy" as const, volume_mwh: SLOT_MWH })),
    ...discharge.map((s) => ({ slot_index: s, side: "sell" as const, volume_mwh: sellVol })),
  ];
}

function legCash(leg: Leg, price: number) {
  const kwh = leg.volume_mwh * 1000;
  const gross = r2((leg.side === "sell" ? 1 : -1) * kwh * price);
  const fee = r2(kwh * COSTS.exchange_fee_jpy_kwh);
  const impact = r2(kwh * COSTS.price_impact_jpy_kwh);
  const degradation = leg.side === "sell" ? r2(leg.volume_mwh * COSTS.degradation_jpy_mwh) : 0;
  return { gross, fee, impact, degradation, net: r2(gross - fee - impact - degradation) };
}

function netOf(legs: Leg[], curve: number[]): number {
  return r2(legs.reduce((s, l) => s + legCash(l, curve[l.slot_index - 1] ?? 0).net, 0));
}

type DaySim = {
  date: string;
  missed: boolean;
  forecast: number[];
  realised: number[];
  legs: Leg[];
  daily: DailyRow;
  positionId: string;
};

function simulateArea(area: string, today: string) {
  const rand = mulberry32(hash(`${area}:${today}`));
  const solarDepth = area === "KY" ? 0.95 : area === "TK" ? 0.45 : 0.6 + rand() * 0.25;
  const eff = 0.85;
  const inception = addDays(today, -N_DAYS);
  const days: DaySim[] = [];
  let prevRealised = priceCurve(rand, solarDepth);
  for (let k = 0; k < N_DAYS; k++) {
    const date = addDays(inception, k);
    // Cloudy days flatten the solar trough; the forecast is the previous
    // day's realised curve plus noise (a persistence forecast), so days with
    // a regime change lose money, as they would live.
    const cloudy = rand() < 0.2;
    const realised = priceCurve(rand, cloudy ? solarDepth * 0.15 : solarDepth);
    const forecast = prevRealised.map((p) => r2(Math.max(0.01, p + (rand() - 0.5) * 3)));
    prevRealised = realised;
    const missed = k === 11 || k === 29;
    const legs = missed ? [] : schedule(forecast, eff);
    const positionId = `fixture-${area}-${date}`;
    const cash = legs.map((l) => ({ l, c: legCash(l, realised[l.slot_index - 1] ?? 0) }));
    const sum = (f: (x: (typeof cash)[number]) => number) => r2(cash.reduce((s, x) => s + f(x), 0));
    const buys = cash.filter((x) => x.l.side === "buy");
    const sells = cash.filter((x) => x.l.side === "sell");
    const charge = buys.reduce((s, x) => s + x.l.volume_mwh, 0);
    const discharge = sells.reduce((s, x) => s + x.l.volume_mwh, 0);
    const revenue = sum((x) => (x.l.side === "sell" ? x.c.gross : 0));
    const energyCost = r2(-sum((x) => (x.l.side === "buy" ? x.c.gross : 0)));
    const avg = (xs: typeof cash) => {
      const v = xs.reduce((s, x) => s + x.l.volume_mwh, 0);
      return v > 0 ? r4(xs.reduce((s, x) => s + x.l.volume_mwh * (realised[x.l.slot_index - 1] ?? 0), 0) / v) : null;
    };
    days.push({
      date,
      missed,
      forecast,
      realised,
      legs,
      positionId,
      daily: {
        delivery_date: date,
        position_id: positionId,
        status: missed ? "missed" : "settled",
        charge_mwh: r4(charge),
        discharge_mwh: r4(discharge),
        revenue_jpy: revenue,
        energy_cost_jpy: energyCost,
        gross_pnl_jpy: sum((x) => x.c.gross),
        fee_jpy: sum((x) => x.c.fee),
        impact_jpy: sum((x) => x.c.impact),
        degradation_jpy: sum((x) => x.c.degradation),
        net_pnl_jpy: sum((x) => x.c.net),
        expected_net_pnl_jpy: missed ? null : netOf(legs, forecast),
        perfect_foresight_net_pnl_jpy: missed ? null : Math.max(netOf(schedule(realised, eff), realised), sum((x) => x.c.net)),
        avg_buy_price_jpy_kwh: avg(buys),
        avg_sell_price_jpy_kwh: avg(sells),
        n_trades: legs.length,
        settled_at: new Date(jstDayStart(addDays(date, 1)).getTime() + 9.25 * 3600_000).toISOString(),
      },
    });
  }
  return { inception, days, eff };
}

/** Same definitions as apps/worker/tracker/stats.py (fixture only). */
function rolling(days: DaySim[], asOf: string): Rolling60d {
  const net = days.map((d) => (d.missed ? 0 : d.daily.net_pnl_jpy));
  const settled = days.filter((d) => !d.missed);
  const n = net.length;
  const mean = n ? net.reduce((a, b) => a + b, 0) / n : null;
  const std =
    n >= 2 && mean !== null ? Math.sqrt(net.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1)) : null;
  const sharpe = mean !== null && std && n >= 20 ? (mean / std) * Math.sqrt(365) : null;
  let cum = 0;
  let peak = 0;
  let dd = 0;
  for (const x of net) {
    cum += x;
    peak = Math.max(peak, cum);
    dd = Math.max(dd, peak - cum);
  }
  const s = (f: (d: DaySim) => number) => r2(settled.reduce((a, d) => a + f(d), 0));
  const pf = s((d) => d.daily.perfect_foresight_net_pnl_jpy ?? 0);
  const netSum = r2(net.reduce((a, b) => a + b, 0));
  const discharge = s((d) => d.daily.discharge_mwh);
  const best = Math.max(...net);
  const worst = Math.min(...net);
  return {
    as_of: asOf,
    window_days: 60,
    n_days: n,
    n_settled: settled.length,
    n_missed: n - settled.length,
    net_pnl_sum: netSum,
    gross_pnl_sum: s((d) => d.daily.gross_pnl_jpy),
    fee_sum: s((d) => d.daily.fee_jpy),
    impact_sum: s((d) => d.daily.impact_jpy),
    degradation_sum: s((d) => d.daily.degradation_jpy),
    mean_daily_net: mean !== null ? r2(mean) : null,
    std_daily_net: std !== null ? r2(std) : null,
    sharpe_annualised: sharpe !== null ? r4(sharpe) : null,
    hit_rate: settled.length ? r4(settled.filter((d) => d.daily.net_pnl_jpy > 0).length / settled.length) : null,
    best_day: r2(best),
    best_day_date: days[net.indexOf(best)]?.date ?? null,
    worst_day: r2(worst),
    worst_day_date: days[net.indexOf(worst)]?.date ?? null,
    max_drawdown_jpy: r2(dd),
    perfect_foresight_net_sum: pf,
    capture_ratio: pf > 0 ? r4(netSum / pf) : null,
    discharge_mwh_sum: discharge,
    equivalent_full_cycles: r4(discharge / (100 * 0.8 * Math.sqrt(0.85))),
    annualised_jpy_per_kw: mean !== null ? r2((mean * 365) / 50_000) : null,
  };
}

function toTrades(day: DaySim, settled: boolean): Trade[] {
  const start = jstDayStart(day.date).getTime();
  return day.legs.map((l, i) => {
    const c = legCash(l, day.realised[l.slot_index - 1] ?? 0);
    return {
      id: `${day.positionId}-${i}`,
      position_id: day.positionId,
      delivery_date: day.date,
      slot_start: new Date(start + (l.slot_index - 1) * 1_800_000).toISOString(),
      slot_index: l.slot_index,
      side: l.side,
      volume_mwh: l.volume_mwh,
      forecast_price_jpy_kwh: day.forecast[l.slot_index - 1] ?? 0,
      fill_price_jpy_kwh: settled ? (day.realised[l.slot_index - 1] ?? null) : null,
      gross_jpy: settled ? c.gross : null,
      fee_jpy: settled ? c.fee : null,
      impact_jpy: settled ? c.impact : null,
      degradation_jpy: settled ? c.degradation : null,
      net_jpy: settled ? c.net : null,
      settled_at: settled ? day.daily.settled_at : null,
    };
  });
}

function toPosition(day: DaySim, status: Position["status"]): Position {
  const gate = new Date(jstDayStart(day.date).getTime() - 14 * 3600_000); // 10:00 JST on D-1
  return {
    id: day.positionId,
    delivery_date: day.date,
    status,
    decided_at: new Date(gate.getTime() - 70 * 60_000).toISOString(),
    gate_closure_at: gate.toISOString(),
    data_cutoff_date: addDays(day.date, -2),
    n_history_days: 5,
    inputs_hash: "fixture",
    schedule_hash: "fixture",
    forecast_prices_jpy_kwh: day.forecast,
    expected_net_pnl_jpy: status === "missed" ? null : netOf(day.legs, day.forecast),
    miss_reason: status === "missed" ? "fixture: decision job did not run" : null,
  };
}

function bookFor(area: string, inception: string): Book {
  return {
    id: `fixture-book-${area}`,
    slug: `bos-da-v1-${area}`,
    name: `BESS day-ahead v1 (${area}) 50 MW / 100 MWh`,
    area_code: area,
    strategy_version: "bos-da-lp/1.0.0",
    power_mw: 50,
    energy_mwh: 100,
    round_trip_eff: 0.85,
    soc_min_pct: 0.1,
    soc_max_pct: 0.9,
    forecast_method: "daytype_mean",
    forecast_params: { k_days: 5 },
    cost_params: { ...COSTS },
    inception_date: inception,
    is_active: true,
  };
}

export function buildFixtureDocument(area: string, now: Date): TrackerDocument {
  const today = jstDate(now);
  const sims = Object.fromEntries(AREA_CODES.map((a) => [a, simulateArea(a, today)]));
  const sim = sims[area] ?? simulateArea(area, today);
  // Recorded days: inception (today-45) .. yesterday, all settled except two
  // deliberately missed days.
  const settledDays = sim.days;
  const last = settledDays.at(-1);
  // The open position: tomorrow's if this morning's decision window has
  // passed (after 09:00 JST), otherwise today's (decided yesterday, in delivery).
  const jstHour = (now.getUTCHours() + 9) % 24;
  const openDate = jstHour >= 9 ? addDays(today, 1) : today;
  const openSim = simulateArea(`${area}:next`, today).days.at(-1);
  const tomorrow: DaySim | null = openSim
    ? { ...openSim, date: openDate, positionId: `fixture-${area}-${openDate}` }
    : null;

  const roll = rolling(settledDays, last?.date ?? today);
  const tradeLog = [
    ...(tomorrow ? toTrades(tomorrow, false) : []),
    ...settledDays
      .slice()
      .reverse()
      .flatMap((d) => toTrades(d, true)),
  ]
    .sort((a, b) => (a.slot_start < b.slot_start ? 1 : a.slot_start > b.slot_start ? -1 : a.side.localeCompare(b.side)))
    .slice(0, 60);

  const areas: AreaSummary[] = AREA_CODES.map((a) => {
    const s = sims[a];
    const r = s ? rolling(s.days, s.days.at(-1)?.date ?? today) : null;
    const lastDay = s?.days.at(-1) ?? null;
    return {
      area_code: a,
      book_slug: `bos-da-v1-${a}`,
      book_name: `BESS day-ahead v1 (${a}) 50 MW / 100 MWh`,
      inception_date: s?.inception ?? today,
      is_active: true,
      latest_date: lastDay?.date ?? null,
      latest_status: lastDay ? (lastDay.missed ? "missed" : "settled") : null,
      latest_net_pnl_jpy: lastDay && !lastDay.missed ? lastDay.daily.net_pnl_jpy : null,
      net_pnl_window: r?.net_pnl_sum ?? null,
      sharpe_annualised: r?.sharpe_annualised ?? null,
      n_days: r?.n_days ?? null,
      n_missed: r?.n_missed ?? null,
    };
  });

  return {
    state: "live",
    fixture: true,
    area,
    as_of: now.toISOString(),
    today_jst: today,
    book: bookFor(area, sim.inception),
    inception_date: sim.inception,
    rolling_60d: roll,
    daily: settledDays.map((d) => d.daily),
    open_position: tomorrow ? { ...toPosition(tomorrow, "open"), legs: toTrades(tomorrow, false) } : null,
    pending_settlement_dates: openDate <= today ? [openDate] : [],
    last_settled: last
      ? {
          ...toPosition(last, "settled"),
          legs: toTrades(last, true),
          daily: last.daily,
          realised_prices_jpy_kwh: last.realised,
        }
      : null,
    trades: tradeLog,
    areas,
    last_tick: { at: new Date(now.getTime() - 12 * 60_000).toISOString(), status: "done" },
  };
}
