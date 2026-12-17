/**
 * Tracker UI strings, keyed by language. Kept local to the tracker so the
 * shared dictionary (lib/i18n/dictionary.ts) is not touched.
 */

import type { Language } from "@/lib/i18n/dictionary";

type Strings = {
  title: string;
  intro: (p: { since: string | null; area: string }) => string;
  asset: (p: { mw: string; mwh: string; eff: string; socMin: string; socMax: string }) => string;
  timesJst: string;
  asOf: string;
  areaPicker: string;
  lastRun: (p: { at: string; status: string }) => string;
  lastRunNever: string;
  refresh: string;
  retry: string;
  loadError: string;
  fixtureBanner: string;
  fixtureBannerSub: string;
  fixtureTag: string;

  // states
  notMigratedTitle: string;
  notMigratedBody: string;
  noBooksTitle: string;
  noBooksBody: (area: string) => string;
  awaitingPositionTitle: string;
  awaitingPositionBody: string;
  awaitingSettlementTitle: string;
  awaitingSettlementBody: (date: string) => string;
  pendingSettlement: (dates: string) => string;

  // tiles
  tilesTitle: string;
  tilesSub: (n: string, asOf: string) => string;
  netPnl: string;
  netPnlHint: (gross: string) => string;
  sharpe: string;
  sharpeNeeds: (n: string) => string;
  sharpeHint: string;
  hitRate: string;
  hitRateHint: string;
  capture: string;
  captureHint: string;
  maxDd: string;
  maxDdHint: string;
  cycles: string;
  cyclesHint: (mwh: string) => string;
  perKw: string;
  perKwUnit: string;
  perKwHint: string;
  daysTracked: string;
  daysTrackedHint: (settled: string, missed: string) => string;
  noMissed: string;
  bestDay: string;
  worstDay: string;
  meanDay: string;
  stdDay: string;
  methodDesc: (method: string, params: Record<string, unknown>) => string | null;

  // charts
  cumTitle: string;
  cumSub: string;
  dailyNet: string;
  axisLeft: string;
  axisRight: string;
  cumNet: string;
  expTitle: string;
  expSub: string;
  expected: string;
  realised: string;
  costTitle: string;
  costSub: string;
  gross: string;
  fees: string;
  impact: string;
  degradation: string;
  net: string;

  // positions
  openTitle: (date: string) => string;
  openSub: string;
  settledTitle: (date: string) => string;
  settledSub: string;
  decidedAt: string;
  gateAt: string;
  expectedNet: string;
  realisedNet: string;
  noOpen: string;
  charge: string;
  discharge: string;
  forecastPrice: string;
  realisedPrice: string;
  slotAxis: string;
  noLegs: string;
  missedDay: (reason: string) => string;

  // trade log
  tradesTitle: string;
  tradesSub: string;
  colDate: string;
  colSlot: string;
  colSide: string;
  colMwh: string;
  colFcst: string;
  colFill: string;
  colGross: string;
  colCosts: string;
  colNet: string;
  buy: string;
  sell: string;
  pending: string;
  noTrades: string;

  // assumptions
  assumpTitle: string;
  assumpSub: string;
  feeLabel: string;
  feeNote: string;
  impactLabel: string;
  impactNote: string;
  degLabel: string;
  degNote: string;
  rteLabel: string;
  socLabel: string;
  methodLabel: string;
  versionLabel: string;
  perSide: string;
  notModelledTitle: string;
  notModelled: string[];

  // areas
  areasTitle: string;
  areasSub: string;
  colArea: string;
  colSince: string;
  colLatest: string;
  colWindowNet: string;
  colSharpe: string;
  colDays: string;
  selected: string;
  noRecordYet: string;
  missed: string;
};

const en: Strings = {
  title: "Strategy tracker",
  intro: ({ since, area }) =>
    `Paper positions for one battery in ${area}: each day's charge/discharge schedule is fixed from a price forecast before the 10:00 JST day-ahead gate, then settled against the published JEPX area prices after delivery. ` +
    (since ? `Tracked live since ${since}; ` : "Tracking starts from the first live decision; ") +
    "nothing is back-filled or simulated.",
  asset: ({ mw, mwh, eff, socMin, socMax }) =>
    `${mw} MW / ${mwh} MWh · round-trip ${eff} · SoC ${socMin}–${socMax}`,
  timesJst: "All times JST (UTC+9).",
  asOf: "As of",
  areaPicker: "Area",
  lastRun: ({ at, status }) =>
    status === "done" ? `Tracker job last ran ${at} JST` : `Tracker job last ran ${at} JST (${status})`,
  lastRunNever: "Tracker job has not run yet",
  refresh: "Refresh",
  retry: "Retry",
  loadError: "Could not load the strategy tracker.",
  fixtureBanner: "Layout fixture — not real tracking data",
  fixtureBannerSub:
    "Generated, seeded development data for reviewing the layout. Nothing on this page reflects a real position, trade or PnL. Only available in development.",
  fixtureTag: "FIXTURE",

  notMigratedTitle: "Tracker tables are not in the database yet",
  notMigratedBody:
    "The strategy ledger (migration 008) has not been applied. Tracking begins once the operator applies the migration and deploys the worker; from then on one position per area is recorded each day, going forward only.",
  noBooksTitle: "No strategy book for this area yet",
  noBooksBody: (area) =>
    `No book is configured for ${area}. Once books are created, the first position will be taken in the next 08:30–09:55 JST decision window, before the 10:00 JST gate.`,
  awaitingPositionTitle: "Waiting for the first position",
  awaitingPositionBody:
    "The book exists but no decision has been recorded yet. The first position will be taken in the next 08:30–09:55 JST decision window, before the 10:00 JST day-ahead gate.",
  awaitingSettlementTitle: "First position taken — awaiting settlement",
  awaitingSettlementBody: (date) =>
    `The first end-of-day record is written shortly after delivery day ${date} ends (just after midnight JST), at the area prices JEPX published for that day. Statistics start then.`,
  pendingSettlement: (dates) => `Pending settlement: ${dates}`,

  tilesTitle: "Rolling 60 days",
  tilesSub: (n, asOf) => `Stored end-of-day statistics over the last ${n} tracked delivery days, as of ${asOf}.`,
  netPnl: "Net PnL",
  netPnlHint: (gross) => `Gross ${gross} before costs`,
  sharpe: "Sharpe ratio",
  sharpeNeeds: (n) => `needs 20 days — ${n} so far`,
  sharpeHint: "Annualised, daily net, √365",
  hitRate: "Hit rate",
  hitRateHint: "Settled days with net > 0",
  capture: "Capture vs perfect foresight",
  captureHint: "Net ÷ same asset with realised prices known",
  maxDd: "Max drawdown",
  maxDdHint: "Peak-to-trough of cumulative net",
  cycles: "Equivalent full cycles",
  cyclesHint: (mwh) => `${mwh} MWh discharged`,
  perKw: "Annualised",
  perKwUnit: "¥/kW-yr",
  perKwHint: "Mean daily net × 365 ÷ kW",
  daysTracked: "Days tracked",
  daysTrackedHint: (settled, missed) => `${settled} settled · ${missed} missed`,
  noMissed: "none missed",
  bestDay: "Best day",
  worstDay: "Worst day",
  meanDay: "Mean daily net",
  stdDay: "Std. dev. daily net",
  methodDesc: (m, p) =>
    m === "daytype_mean"
      ? `Mean of the ${typeof p.k_days === "number" ? p.k_days : "k"} most recent days of the same day type (weekday / Saturday / Sunday-or-holiday)`
      : null,

  cumTitle: "Cumulative net PnL",
  cumSub: "Line: cumulative net. Bars: daily net. Missed days count as zero.",
  dailyNet: "Daily net",
  axisLeft: "left axis",
  axisRight: "right axis",
  cumNet: "Cumulative net",
  expTitle: "Expected vs realised daily net",
  expSub: "Expected: the schedule valued on its own forecast at decision time. Realised: settled on published prices.",
  expected: "Expected",
  realised: "Realised",
  costTitle: "Gross to net (window)",
  costSub: "Sum over the rolling window: gross trading margin less exchange fees, price-impact allowance and degradation.",
  gross: "Gross",
  fees: "Exchange fees",
  impact: "Price impact",
  degradation: "Degradation",
  net: "Net",

  openTitle: (d) => `Open position · delivery ${d}`,
  openSub: "Schedule fixed before the gate. Bars: MWh (charge below zero, discharge above). Line: forecast price.",
  settledTitle: (d) => `Latest settled day · ${d}`,
  settledSub: "Same schedule with the published JEPX area prices it settled against.",
  decidedAt: "Decided",
  gateAt: "Gate",
  expectedNet: "Expected net",
  realisedNet: "Realised net",
  noOpen: "No open position right now. The next one is taken in the 08:30–09:55 JST window.",
  charge: "Charge",
  discharge: "Discharge",
  forecastPrice: "Forecast price",
  realisedPrice: "Realised price",
  slotAxis: "Slot start (JST)",
  noLegs: "No trades: the schedule was flat for this day.",
  missedDay: (r) => `Missed day — no decision before the gate (${r}).`,

  tradesTitle: "Trade log",
  tradesSub: "Latest 60 legs, newest first. Buy = charge, sell = discharge. Costs = fees + impact + degradation.",
  colDate: "Delivery",
  colSlot: "Slot (JST)",
  colSide: "Side",
  colMwh: "MWh",
  colFcst: "Fcst ¥/kWh",
  colFill: "Fill ¥/kWh",
  colGross: "Gross",
  colCosts: "Costs",
  colNet: "Net",
  buy: "Buy",
  sell: "Sell",
  pending: "pending settlement",
  noTrades: "No trades recorded yet.",

  assumpTitle: "Cost and method assumptions",
  assumpSub: "Read from this book's stored parameters. Changing any of them creates a new book.",
  feeLabel: "Exchange fee",
  feeNote: "JEPX published spot trading fee, ex-tax",
  impactLabel: "Price-impact allowance",
  impactNote: "Haircut for moving the auction price",
  degLabel: "Battery degradation",
  degNote: "Per MWh discharged",
  rteLabel: "Round-trip efficiency",
  socLabel: "State-of-charge limits",
  methodLabel: "Forecast method",
  versionLabel: "Strategy version",
  perSide: "per side",
  notModelledTitle: "Deliberately not modelled",
  notModelled: [
    "Wheeling charges and levies on losses",
    "Consumption tax",
    "JEPX annual membership fee",
    "Imbalance settlement",
    "Capacity-market and balancing-market revenues",
  ],

  areasTitle: "All areas",
  areasSub: "One book per area; window statistics from each book's latest end-of-day record.",
  colArea: "Area",
  colSince: "Since",
  colLatest: "Latest day",
  colWindowNet: "60d net",
  colSharpe: "Sharpe",
  colDays: "Days",
  selected: "selected",
  noRecordYet: "no record yet",
  missed: "missed",
};

const ja: Strings = {
  title: "戦略トラッカー",
  intro: ({ since, area }) =>
    `${area}エリアの蓄電池1基によるペーパーポジションです。各受渡日の充電・放電スケジュールは、10:00(JST)の前日スポット入札締切前に価格予測から確定し、受渡後に公表されたJEPXエリアプライスで精算します。` +
    (since ? `${since}から実運用で記録しており、` : "最初の実判断から記録を開始し、") +
    "過去分の遡及記入やシミュレーションは一切行いません。",
  asset: ({ mw, mwh, eff, socMin, socMax }) =>
    `${mw} MW / ${mwh} MWh・往復効率 ${eff}・SoC ${socMin}–${socMax}`,
  timesJst: "時刻はすべて日本時間(JST)。",
  asOf: "時点",
  areaPicker: "エリア",
  lastRun: ({ at, status }) =>
    status === "done" ? `トラッカー処理の最終実行 ${at} JST` : `トラッカー処理の最終実行 ${at} JST(${status})`,
  lastRunNever: "トラッカー処理は未実行",
  refresh: "更新",
  retry: "再試行",
  loadError: "戦略トラッカーを読み込めませんでした。",
  fixtureBanner: "レイアウト確認用フィクスチャ — 実際の記録データではありません",
  fixtureBannerSub:
    "レイアウト確認のために生成した開発用データです。このページの数値は実際のポジション・約定・損益を表しません。開発環境でのみ表示されます。",
  fixtureTag: "フィクスチャ",

  notMigratedTitle: "トラッカー用テーブルがまだデータベースにありません",
  notMigratedBody:
    "戦略台帳(マイグレーション008)が未適用です。運用者がマイグレーションを適用しワーカーをデプロイした時点から記録を開始し、以後はエリアごとに1日1ポジションを前向きにのみ記録します。",
  noBooksTitle: "このエリアの戦略ブックはまだありません",
  noBooksBody: (area) =>
    `${area}エリアのブックが未設定です。ブック作成後、次回の判断時間帯(JST 08:30–09:55、10:00締切前)に最初のポジションを取ります。`,
  awaitingPositionTitle: "最初のポジション待ち",
  awaitingPositionBody:
    "ブックは作成済みですが、判断はまだ記録されていません。次回の判断時間帯(JST 08:30–09:55)、10:00の前日スポット締切前に最初のポジションを取ります。",
  awaitingSettlementTitle: "最初のポジションを取得 — 精算待ち",
  awaitingSettlementBody: (date) =>
    `最初の日次記録は、受渡日 ${date} の終了直後(日本時間の深夜0時過ぎ)に、JEPXが公表した当該日のエリアプライスで確定します。統計はそこから始まります。`,
  pendingSettlement: (dates) => `精算待ち: ${dates}`,

  tilesTitle: "直近60日",
  tilesSub: (n, asOf) => `記録済み受渡日 直近${n}日分の日次確定統計(${asOf}時点)。`,
  netPnl: "実現損益(純額)",
  netPnlHint: (gross) => `コスト控除前 ${gross}`,
  sharpe: "シャープレシオ",
  sharpeNeeds: (n) => `20日分が必要 — 現在${n}日`,
  sharpeHint: "日次純損益、年率換算(√365)",
  hitRate: "勝率",
  hitRateHint: "純損益がプラスの精算日の割合",
  capture: "完全予見比の獲得率",
  captureHint: "実現純損益 ÷ 実績価格を既知とした同一設備の損益",
  maxDd: "最大ドローダウン",
  maxDdHint: "累積純損益の高値からの最大下落",
  cycles: "等価フルサイクル",
  cyclesHint: (mwh) => `放電量 ${mwh} MWh`,
  perKw: "年率換算",
  perKwUnit: "円/kW・年",
  perKwHint: "日次平均純損益 × 365 ÷ kW",
  daysTracked: "記録日数",
  daysTrackedHint: (settled, missed) => `精算 ${settled}日・未判断 ${missed}日`,
  noMissed: "未判断なし",
  bestDay: "最良日",
  worstDay: "最悪日",
  meanDay: "日次純損益の平均",
  stdDay: "日次純損益の標準偏差",
  methodDesc: (m, p) =>
    m === "daytype_mean"
      ? `同じ日種(平日/土曜/日曜・祝日)の直近${typeof p.k_days === "number" ? p.k_days : "k"}日の平均`
      : null,

  cumTitle: "累積純損益",
  cumSub: "線: 累積純損益。棒: 日次純損益。未判断日はゼロとして計上。",
  dailyNet: "日次純損益",
  axisLeft: "左軸",
  axisRight: "右軸",
  cumNet: "累積純損益",
  expTitle: "想定損益と実現損益(日次)",
  expSub: "想定損益: 判断時点の予測価格で評価したスケジュールの損益。実現損益: 公表価格での精算結果。",
  expected: "想定損益",
  realised: "実現損益",
  costTitle: "粗利から純損益へ(期間合計)",
  costSub: "期間合計: 売買差益から取引手数料、価格インパクト引当、劣化コストを控除。",
  gross: "売買差益",
  fees: "取引手数料",
  impact: "価格インパクト",
  degradation: "劣化コスト",
  net: "純損益",

  openTitle: (d) => `未精算ポジション・受渡日 ${d}`,
  openSub: "締切前に確定したスケジュール。棒: MWh(充電はマイナス、放電はプラス)。線: 予測価格。",
  settledTitle: (d) => `直近の精算日・${d}`,
  settledSub: "同じスケジュールと、精算に用いた公表JEPXエリアプライス。",
  decidedAt: "判断時刻",
  gateAt: "入札締切",
  expectedNet: "想定損益",
  realisedNet: "実現損益",
  noOpen: "現在、未精算ポジションはありません。次回は JST 08:30–09:55 の判断時間帯に取得します。",
  charge: "充電",
  discharge: "放電",
  forecastPrice: "予測価格",
  realisedPrice: "実績価格",
  slotAxis: "コマ開始時刻(JST)",
  noLegs: "この日は取引なし(スケジュールはフラット)。",
  missedDay: (r) => `未判断日 — 締切前に判断が行われませんでした(${r})。`,

  tradesTitle: "約定ログ",
  tradesSub: "直近60件(新しい順)。買い=充電、売り=放電。コスト=手数料+インパクト+劣化。",
  colDate: "受渡日",
  colSlot: "コマ(JST)",
  colSide: "売買",
  colMwh: "MWh",
  colFcst: "予測 円/kWh",
  colFill: "約定 円/kWh",
  colGross: "売買差益",
  colCosts: "コスト",
  colNet: "純損益",
  buy: "買い",
  sell: "売り",
  pending: "精算待ち",
  noTrades: "約定はまだ記録されていません。",

  assumpTitle: "コスト・手法の前提",
  assumpSub: "このブックに保存されたパラメータを表示。変更する場合は新しいブックを作成します。",
  feeLabel: "取引手数料",
  feeNote: "JEPX公表のスポット取引手数料(税抜)",
  impactLabel: "価格インパクト引当",
  impactNote: "入札による価格変動分の控除",
  degLabel: "電池劣化コスト",
  degNote: "放電1MWhあたり",
  rteLabel: "往復効率",
  socLabel: "充電状態(SoC)の上下限",
  methodLabel: "予測手法",
  versionLabel: "戦略バージョン",
  perSide: "片道あたり",
  notModelledTitle: "意図的に考慮していない項目",
  notModelled: [
    "託送料金およびロスに係る賦課金",
    "消費税",
    "JEPX年会費",
    "インバランス精算",
    "容量市場・需給調整市場の収入",
  ],

  areasTitle: "全エリア",
  areasSub: "エリアごとに1ブック。各ブックの最新日次記録に基づく期間統計。",
  colArea: "エリア",
  colSince: "開始日",
  colLatest: "最新受渡日",
  colWindowNet: "60日純損益",
  colSharpe: "シャープ",
  colDays: "日数",
  selected: "選択中",
  noRecordYet: "記録なし",
  missed: "未判断",
};

export const TRACKER_STRINGS: Record<Language, Strings> = { en, ja };

// ── Formatting ──────────────────────────────────────────────────────────

export const DASH = "—";

/** JPY with thousands separators; 万/億 forms in Japanese for large values. */
export function fmtJpy(v: number | null | undefined, lang: Language, opts?: { signed?: boolean }): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  const sign = v < 0 ? "−" : opts?.signed && v > 0 ? "+" : "";
  const a = Math.abs(v);
  if (lang === "ja") {
    if (a >= 1e8) return `${sign}${(a / 1e8).toLocaleString("ja-JP", { maximumFractionDigits: 2 })}億円`;
    if (a >= 1e4) return `${sign}${(a / 1e4).toLocaleString("ja-JP", { maximumFractionDigits: 1 })}万円`;
    return `${sign}${Math.round(a).toLocaleString("ja-JP")}円`;
  }
  return `${sign}¥${Math.round(a).toLocaleString("en-US")}`;
}

/** Compact JPY for chart axes. */
export function fmtJpyAxis(v: number, lang: Language): string {
  const a = Math.abs(v);
  const sign = v < 0 ? "−" : "";
  if (lang === "ja") {
    if (a >= 1e8) return `${sign}${(a / 1e8).toFixed(1)}億`;
    if (a >= 1e4) return `${sign}${Math.round(a / 1e4)}万`;
    return `${sign}${Math.round(a)}`;
  }
  if (a >= 1e6) return `${sign}${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${sign}${Math.round(a / 1e3)}k`;
  return `${sign}${Math.round(a)}`;
}

export function fmtNum(v: number | null | undefined, digits: number): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  return v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function fmtPct(v: number | null | undefined, digits = 0): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  return `${(v * 100).toFixed(digits)}%`;
}
