/**
 * Strategy tracker — response document and row schemas.
 *
 * Two layers:
 *  - `*RowSchema` parse what PostgREST returns for migration 008's tables.
 *    `numeric` columns may arrive as JSON strings; they are coerced
 *    deliberately through `num` (finite or rejected), never `z.coerce.*`.
 *  - `TrackerDocumentSchema` is the single document `/api/strategy-tracker`
 *    returns. The client re-validates it with the same schema.
 *
 * Every statistic shown in the UI comes from here as stored by the worker
 * (`strategy_daily_pnl.rolling_60d`). Nothing is recomputed in the browser.
 */

import { z } from "zod";

// ── Primitives ──────────────────────────────────────────────────────────

/** Postgres numeric → JS number. Accepts a JSON number or a numeric string. */
export const num = z
  .union([z.number(), z.string().trim().min(1)])
  .transform((v, ctx) => {
    const n = typeof v === "number" ? v : Number(v);
    if (!Number.isFinite(n)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `not a finite number: ${String(v)}` });
      return z.NEVER;
    }
    return n;
  });

/** Nullable numeric; a missing key is normalised to null. */
const numN = num.nullable().optional().transform((v) => (v === undefined ? null : v));

/** Postgres `date` → "YYYY-MM-DD". */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");
const isoDateN = isoDate.nullable().optional().transform((v) => v ?? null);

/** Postgres `timestamptz` → ISO string (validated as a parseable instant). */
const ts = z.string().refine((s) => !Number.isNaN(Date.parse(s)), "expected a timestamp");
const tsN = ts.nullable().optional().transform((v) => v ?? null);

const textN = z.string().nullable().optional().transform((v) => v ?? null);

export const TRACKER_STATES = [
  "not_migrated",
  "no_books",
  "awaiting_first_position",
  "awaiting_first_settlement",
  "live",
] as const;
export const TrackerStateSchema = z.enum(TRACKER_STATES);
export type TrackerState = z.infer<typeof TrackerStateSchema>;

export const AREA_CODES = ["HK", "TH", "TK", "CB", "HR", "KS", "CG", "SK", "KY"] as const;
export const AreaCodeSchema = z.enum(AREA_CODES);
export type AreaCode = z.infer<typeof AreaCodeSchema>;

// ── Query ───────────────────────────────────────────────────────────────

export const TrackerQuerySchema = z.object({
  area: z
    .string()
    .trim()
    .toUpperCase()
    .pipe(AreaCodeSchema)
    .default("TK"),
  fixture: z.enum(["1"]).optional(),
});

// ── Document pieces (output shapes) ─────────────────────────────────────

export const CostParamsSchema = z.object({
  exchange_fee_jpy_kwh: numN,
  price_impact_jpy_kwh: numN,
  degradation_jpy_mwh: numN,
});
export type CostParams = z.infer<typeof CostParamsSchema>;

export const BookSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  area_code: z.string(),
  strategy_version: z.string(),
  power_mw: num,
  energy_mwh: num,
  round_trip_eff: num,
  /** Fractions in [0, 1] (column names say _pct but store the fraction). */
  soc_min_pct: num,
  soc_max_pct: num,
  forecast_method: z.string(),
  forecast_params: z.record(z.unknown()),
  cost_params: CostParamsSchema,
  inception_date: isoDate,
  is_active: z.boolean(),
});
export type Book = z.infer<typeof BookSchema>;

/** `strategy_daily_pnl.rolling_60d` as written by apps/worker/tracker/stats.py. */
export const Rolling60dSchema = z.object({
  as_of: isoDateN,
  window_days: numN,
  n_days: numN,
  n_settled: numN,
  n_missed: numN,
  net_pnl_sum: numN,
  gross_pnl_sum: numN,
  fee_sum: numN,
  impact_sum: numN,
  degradation_sum: numN,
  mean_daily_net: numN,
  std_daily_net: numN,
  sharpe_annualised: numN,
  hit_rate: numN,
  best_day: numN,
  best_day_date: isoDateN,
  worst_day: numN,
  worst_day_date: isoDateN,
  max_drawdown_jpy: numN,
  perfect_foresight_net_sum: numN,
  capture_ratio: numN,
  discharge_mwh_sum: numN,
  equivalent_full_cycles: numN,
  annualised_jpy_per_kw: numN,
});
export type Rolling60d = z.infer<typeof Rolling60dSchema>;

export const DailyRowSchema = z.object({
  delivery_date: isoDate,
  position_id: textN,
  status: z.enum(["settled", "missed"]),
  charge_mwh: num,
  discharge_mwh: num,
  revenue_jpy: num,
  energy_cost_jpy: num,
  gross_pnl_jpy: num,
  fee_jpy: num,
  impact_jpy: num,
  degradation_jpy: num,
  net_pnl_jpy: num,
  expected_net_pnl_jpy: numN,
  perfect_foresight_net_pnl_jpy: numN,
  avg_buy_price_jpy_kwh: numN,
  avg_sell_price_jpy_kwh: numN,
  n_trades: num,
  settled_at: ts,
});
export type DailyRow = z.infer<typeof DailyRowSchema>;

export const TradeSchema = z.object({
  id: z.union([z.string(), z.number()]).transform((v) => String(v)),
  position_id: z.string(),
  delivery_date: isoDate,
  slot_start: ts,
  slot_index: num.pipe(z.number().int().min(1).max(48)),
  side: z.enum(["buy", "sell"]),
  volume_mwh: num,
  forecast_price_jpy_kwh: num,
  fill_price_jpy_kwh: numN,
  gross_jpy: numN,
  fee_jpy: numN,
  impact_jpy: numN,
  degradation_jpy: numN,
  net_jpy: numN,
  settled_at: tsN,
});
export type Trade = z.infer<typeof TradeSchema>;

export const PositionSchema = z.object({
  id: z.string(),
  delivery_date: isoDate,
  status: z.enum(["open", "settled", "missed"]),
  decided_at: ts,
  gate_closure_at: ts,
  data_cutoff_date: isoDateN,
  n_history_days: numN,
  inputs_hash: textN,
  schedule_hash: textN,
  forecast_prices_jpy_kwh: z
    .array(num.nullable())
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  expected_net_pnl_jpy: numN,
  miss_reason: textN,
});
export type Position = z.infer<typeof PositionSchema>;

export const PositionWithLegsSchema = PositionSchema.extend({
  legs: z.array(TradeSchema),
});
export type PositionWithLegs = z.infer<typeof PositionWithLegsSchema>;

export const SettledDaySchema = PositionWithLegsSchema.extend({
  daily: DailyRowSchema.nullable(),
  /** The 48 prices the day was settled on, as stored in the ledger (index 0 = slot 1, 00:00 JST). */
  realised_prices_jpy_kwh: z.array(num.nullable()),
});
export type SettledDay = z.infer<typeof SettledDaySchema>;

export const AreaSummarySchema = z.object({
  area_code: z.string(),
  book_slug: z.string(),
  book_name: z.string(),
  inception_date: isoDate,
  is_active: z.boolean(),
  latest_date: isoDateN,
  latest_status: z.enum(["settled", "missed"]).nullable(),
  latest_net_pnl_jpy: numN,
  net_pnl_window: numN,
  sharpe_annualised: numN,
  n_days: numN,
  n_missed: numN,
});
export type AreaSummary = z.infer<typeof AreaSummarySchema>;

export const TrackerDocumentSchema = z.object({
  state: TrackerStateSchema,
  /** True only for the development layout fixture. Never true in production. */
  fixture: z.boolean(),
  area: z.string(),
  as_of: ts,
  /** JST calendar date at `as_of`. */
  today_jst: isoDate,
  book: BookSchema.nullable(),
  inception_date: isoDateN,
  rolling_60d: Rolling60dSchema.nullable(),
  /** Up to 60 end-of-day rows, oldest first. */
  daily: z.array(DailyRowSchema),
  /** Latest open position (normally tomorrow's delivery). */
  open_position: PositionWithLegsSchema.nullable(),
  /** Open positions whose delivery day has started or passed (awaiting settlement). */
  pending_settlement_dates: z.array(isoDate),
  last_settled: SettledDaySchema.nullable(),
  /** Latest 60 legs, newest first. */
  trades: z.array(TradeSchema),
  areas: z.array(AreaSummarySchema),
  /** When the worker's tracker job last ran, and how it ended; null if it has never run. */
  last_tick: z
    .object({ at: ts, status: z.string() })
    .nullable()
    .optional()
    .transform((v) => v ?? null),
});
export type TrackerDocument = z.infer<typeof TrackerDocumentSchema>;

// ── PostgREST row schemas (input shapes from migration 008) ─────────────

const areaEmbed = z
  .union([z.object({ code: z.string() }), z.array(z.object({ code: z.string() }))])
  .transform((v, ctx) => {
    const one = Array.isArray(v) ? v[0] : v;
    if (!one) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "book has no area" });
      return z.NEVER;
    }
    return one.code;
  });

export const BookRowSchema = z
  .object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    area_id: z.string(),
    areas: areaEmbed,
    strategy_version: z.string(),
    power_mw: num,
    energy_mwh: num,
    round_trip_eff: num,
    soc_min_pct: num,
    soc_max_pct: num,
    forecast_method: z.string(),
    forecast_params: z.record(z.unknown()).nullable().transform((v) => v ?? {}),
    cost_params: z.record(z.unknown()).nullable(),
    inception_date: isoDate,
    is_active: z.boolean(),
    created_at: ts,
  })
  .transform(({ areas, cost_params, ...rest }) => ({
    ...rest,
    area_code: areas,
    cost_params: CostParamsSchema.parse(cost_params ?? {}),
  }));
export type BookRow = z.infer<typeof BookRowSchema>;

export const DailyRowDbSchema = DailyRowSchema.extend({
  book_id: z.string(),
  rolling_60d: Rolling60dSchema.nullable(),
  /** The 48 published prices the day was settled on, stored with the row. Null for missed days. */
  settlement_prices_jpy_kwh: z
    .array(num.nullable())
    .nullable()
    .optional()
    .transform((v) => v ?? null),
});

/** One row of the `strategy_latest_daily` view (latest end-of-day row per book). */
export const LatestDailyRowSchema = z.object({
  book_id: z.string(),
  delivery_date: isoDate,
  status: z.enum(["settled", "missed"]),
  net_pnl_jpy: num,
  rolling_60d: Rolling60dSchema.nullable(),
});

/** Latest audit row of the worker's tracker job (`compute_runs`). */
export const TickRunSchema = z.object({
  created_at: ts,
  status: z.string(),
});

export const PositionRowSchema = PositionSchema.extend({ book_id: z.string() });

export const TradeRowSchema = TradeSchema;

export const BOOK_COLUMNS =
  "id, slug, name, area_id, areas!inner(code), strategy_version, power_mw, energy_mwh, round_trip_eff, soc_min_pct, soc_max_pct, forecast_method, forecast_params, cost_params, inception_date, is_active, created_at";
export const DAILY_COLUMNS =
  "book_id, delivery_date, position_id, status, charge_mwh, discharge_mwh, revenue_jpy, energy_cost_jpy, gross_pnl_jpy, fee_jpy, impact_jpy, degradation_jpy, net_pnl_jpy, expected_net_pnl_jpy, perfect_foresight_net_pnl_jpy, avg_buy_price_jpy_kwh, avg_sell_price_jpy_kwh, n_trades, settlement_prices_jpy_kwh, rolling_60d, settled_at";
export const LATEST_DAILY_COLUMNS = "book_id, delivery_date, status, net_pnl_jpy, rolling_60d";
export const POSITION_COLUMNS =
  "id, book_id, delivery_date, status, decided_at, gate_closure_at, data_cutoff_date, n_history_days, inputs_hash, schedule_hash, forecast_prices_jpy_kwh, expected_net_pnl_jpy, miss_reason";
export const TRADE_COLUMNS =
  "id, position_id, delivery_date, slot_start, slot_index, side, volume_mwh, forecast_price_jpy_kwh, fill_price_jpy_kwh, gross_jpy, fee_jpy, impact_jpy, degradation_jpy, net_jpy, settled_at";
