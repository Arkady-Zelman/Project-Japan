/**
 * /api/strategy-tracker?area=TK — read side of the forward-only strategy
 * tracker (migration 008). Returns one `TrackerDocument` (lib/tracker/schema.ts).
 *
 * The worker (apps/worker/tracker) is the only writer and the single source
 * of truth for statistics: this route reads rows, validates them with zod and
 * passes `rolling_60d` through untouched. It never computes PnL.
 *
 * Development only: `?fixture=1` returns a deterministic generated document
 * so the populated layout can be reviewed. In production that flag is a 404.
 */

import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { createServerClient } from "@/lib/supabase/server";
import { buildFixtureDocument } from "@/lib/tracker/fixture";
import { jstDate } from "@/lib/tracker/jst";
import {
  BOOK_COLUMNS,
  BookRowSchema,
  DAILY_COLUMNS,
  DailyRowDbSchema,
  DailyRowSchema,
  LATEST_DAILY_COLUMNS,
  LatestDailyRowSchema,
  POSITION_COLUMNS,
  PositionRowSchema,
  PositionSchema,
  TickRunSchema,
  TRADE_COLUMNS,
  TrackerQuerySchema,
  TradeRowSchema,
  type AreaSummary,
  type Book,
  type BookRow,
  type DailyRow,
  type TrackerDocument,
  type TrackerState,
} from "@/lib/tracker/schema";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

const CACHE_HEADERS = {
  "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
};
const WINDOW_DAYS = 60;
const TRADE_LOG_LIMIT = 60;
/** `compute_runs.kind` written by apps/worker/tracker/tick.py. */
const TICK_KIND = "strategy_tracker_tick";

/**
 * Missing-relation errors: Postgres `42P01` (undefined_table) and PostgREST
 * `PGRST205` ("could not find the table in the schema cache"; older
 * PostgREST releases used `PGRST200` for an unresolvable embed).
 */
const MISSING_RELATION_CODES = new Set(["42P01", "PGRST205"]);

type PgError = { code?: string; message: string } | null;

class MissingRelation extends Error {}

function check<T>(label: string, res: { data: T | null; error: PgError }): T {
  if (res.error) {
    if (res.error.code && MISSING_RELATION_CODES.has(res.error.code)) {
      throw new MissingRelation(label);
    }
    throw new Error(`${label} query failed: ${res.error.code ?? "?"} ${res.error.message}`);
  }
  return res.data as T;
}

function parseRows<S extends z.ZodTypeAny>(label: string, schema: S, rows: unknown): z.output<S>[] {
  const parsed = z.array(schema).safeParse(rows ?? []);
  if (!parsed.success) {
    throw new Error(`${label} rows failed validation: ${parsed.error.issues[0]?.message ?? "invalid"} at ${parsed.error.issues[0]?.path.join(".") ?? "?"}`);
  }
  return parsed.data;
}

function toBook(r: BookRow): Book {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    area_code: r.area_code,
    strategy_version: r.strategy_version,
    power_mw: r.power_mw,
    energy_mwh: r.energy_mwh,
    round_trip_eff: r.round_trip_eff,
    soc_min_pct: r.soc_min_pct,
    soc_max_pct: r.soc_max_pct,
    forecast_method: r.forecast_method,
    forecast_params: r.forecast_params,
    cost_params: r.cost_params,
    inception_date: r.inception_date,
    is_active: r.is_active,
  };
}

function emptyDocument(area: string, now: Date, state: TrackerState): TrackerDocument {
  return {
    state,
    fixture: false,
    area,
    as_of: now.toISOString(),
    today_jst: jstDate(now),
    book: null,
    inception_date: null,
    rolling_60d: null,
    daily: [],
    open_position: null,
    pending_settlement_dates: [],
    last_settled: null,
    trades: [],
    areas: [],
    last_tick: null,
  };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const query = TrackerQuerySchema.safeParse({
    area: url.searchParams.get("area") ?? undefined,
    fixture: url.searchParams.get("fixture") ?? undefined,
  });
  if (!query.success) {
    return NextResponse.json(
      { error: "invalid query", issues: query.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
      { status: 400 },
    );
  }
  const { area, fixture } = query.data;
  const now = new Date();

  if (fixture) {
    if (process.env.NODE_ENV === "production") {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    return NextResponse.json(buildFixtureDocument(area, now), {
      headers: { "Cache-Control": "no-store" },
    });
  }

  try {
    const doc = await readTracker(area, now);
    return NextResponse.json(doc, { headers: CACHE_HEADERS });
  } catch (e) {
    if (e instanceof MissingRelation) {
      return NextResponse.json(emptyDocument(area, now, "not_migrated"), { headers: CACHE_HEADERS });
    }
    console.error("strategy-tracker:", e);
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

async function readTracker(area: string, now: Date): Promise<TrackerDocument> {
  // Migration 008's tables are not in the generated Database types yet, so
  // use the untyped client surface; every row is zod-validated below.
  const db = createServerClient() as unknown as SupabaseClient;
  const today = jstDate(now);

  // Round 1: every book (one per area per version — a few dozen at most).
  const books = parseRows(
    "strategy_books",
    BookRowSchema,
    check("strategy_books", await db.from("strategy_books").select(BOOK_COLUMNS).order("created_at", { ascending: true })),
  );

  const summaryBooks = pickSummaryBooks(books);
  const selected = pickBook(books, area);

  // Round 2: the selected book's ledger, the all-areas summary (one row per
  // book from the `strategy_latest_daily` view) and the job's last run.
  const summaryIds = summaryBooks.map((b) => b.id);
  const [summaryRes, dailyRes, positionsRes, tradesRes, tickRes] = await Promise.all([
    summaryIds.length
      ? db.from("strategy_latest_daily").select(LATEST_DAILY_COLUMNS).in("book_id", summaryIds).limit(1000)
      : Promise.resolve({ data: [], error: null }),
    selected
      ? db
          .from("strategy_daily_pnl")
          .select(DAILY_COLUMNS)
          .eq("book_id", selected.id)
          .order("delivery_date", { ascending: false })
          .limit(WINDOW_DAYS)
      : Promise.resolve({ data: [], error: null }),
    selected
      ? db
          .from("strategy_positions")
          .select(POSITION_COLUMNS)
          .eq("book_id", selected.id)
          .order("delivery_date", { ascending: false })
          .limit(10)
      : Promise.resolve({ data: [], error: null }),
    selected
      ? db
          .from("strategy_trades")
          .select(TRADE_COLUMNS)
          .eq("book_id", selected.id)
          .order("slot_start", { ascending: false })
          .order("side", { ascending: true })
          .limit(TRADE_LOG_LIMIT)
      : Promise.resolve({ data: [], error: null }),
    db.from("compute_runs").select("created_at, status").eq("kind", TICK_KIND).order("created_at", { ascending: false }).limit(1),
  ]);

  const summaryRows = parseRows("strategy_latest_daily", LatestDailyRowSchema, check("strategy_latest_daily", summaryRes));
  const tickRow = parseRows("compute_runs", TickRunSchema, check("compute_runs", tickRes))[0] ?? null;
  const lastTick = tickRow ? { at: tickRow.created_at, status: tickRow.status } : null;
  const dailyDesc = parseRows("strategy_daily_pnl", DailyRowDbSchema, check("strategy_daily_pnl", dailyRes));
  const positions = parseRows("strategy_positions", PositionRowSchema, check("strategy_positions", positionsRes));
  const trades = parseRows("strategy_trades", TradeRowSchema, check("strategy_trades", tradesRes));

  const areas: AreaSummary[] = summaryBooks.map((b) => {
    const latest = summaryRows.find((r) => r.book_id === b.id) ?? null;
    const roll = latest?.rolling_60d ?? null;
    return {
      area_code: b.area_code,
      book_slug: b.slug,
      book_name: b.name,
      inception_date: b.inception_date,
      is_active: b.is_active,
      latest_date: latest?.delivery_date ?? null,
      latest_status: latest?.status ?? null,
      latest_net_pnl_jpy: latest && latest.status === "settled" ? latest.net_pnl_jpy : null,
      net_pnl_window: roll?.net_pnl_sum ?? null,
      sharpe_annualised: roll?.sharpe_annualised ?? null,
      n_days: roll?.n_days ?? null,
      n_missed: roll?.n_missed ?? null,
    };
  });

  if (!selected) {
    return { ...emptyDocument(area, now, "no_books"), areas, last_tick: lastTick };
  }

  // Latest open position = the most recently decided delivery day still open.
  const openPositions = positions.filter((p) => p.status === "open");
  const openPosition = openPositions[0] ?? null;
  const pendingSettlement = openPositions
    .filter((p) => p.delivery_date <= today)
    .map((p) => p.delivery_date)
    .sort();
  const lastSettledPos = positions.find((p) => p.status === "settled") ?? null;

  // Round 3: legs for the two positions shown in detail.
  const legIds = [openPosition?.id, lastSettledPos?.id].filter((x): x is string => !!x);
  const legsRes = legIds.length
    ? await db
        .from("strategy_trades")
        .select(TRADE_COLUMNS)
        .in("position_id", legIds)
        .order("slot_index", { ascending: true })
        .limit(1000)
    : { data: [], error: null };
  const legs = parseRows("strategy_trades(legs)", TradeRowSchema, check("strategy_trades", legsRes));

  // Realised prices come from the ledger itself: the 48 prices stored with the
  // end-of-day row are exactly what the day was settled on, even after the
  // price table has been pruned or revised.
  const settledDailyRow = lastSettledPos
    ? dailyDesc.find((r) => r.delivery_date === lastSettledPos.delivery_date) ?? null
    : null;
  const stored = settledDailyRow?.settlement_prices_jpy_kwh ?? null;
  const realised: (number | null)[] = Array.from({ length: 48 }, (_, i) => stored?.[i] ?? null);

  // Re-parsing through the document schemas strips the join-only columns
  // (book_id, rolling_60d) so the response carries exactly the documented shape.
  const toDaily = (r: unknown): DailyRow => DailyRowSchema.parse(r);
  const stripPos = (p: unknown) => PositionSchema.parse(p);
  const daily: DailyRow[] = dailyDesc.map(toDaily).reverse();
  const latestDaily = dailyDesc[0] ?? null;

  const state: TrackerState =
    dailyDesc.length > 0 ? "live" : openPosition ? "awaiting_first_settlement" : "awaiting_first_position";

  return {
    state,
    fixture: false,
    area,
    as_of: now.toISOString(),
    today_jst: today,
    book: toBook(selected),
    inception_date: selected.inception_date,
    rolling_60d: latestDaily?.rolling_60d ?? null,
    daily,
    open_position: openPosition
      ? { ...stripPos(openPosition), legs: legs.filter((l) => l.position_id === openPosition.id) }
      : null,
    pending_settlement_dates: pendingSettlement,
    last_settled: lastSettledPos
      ? {
          ...stripPos(lastSettledPos),
          legs: legs.filter((l) => l.position_id === lastSettledPos.id),
          daily: settledDailyRow ? toDaily(settledDailyRow) : null,
          realised_prices_jpy_kwh: realised,
        }
      : null,
    trades,
    areas,
    last_tick: lastTick,
  };
}

/** Selected area's book: the active one if any, else the most recent. */
function pickBook(books: BookRow[], area: string): BookRow | null {
  const mine = books.filter((b) => b.area_code === area);
  const active = mine.filter((b) => b.is_active);
  return (active.length ? active : mine).at(-1) ?? null;
}

/** One book per area for the summary strip (same rule as pickBook). */
function pickSummaryBooks(books: BookRow[]): BookRow[] {
  const areas = Array.from(new Set(books.map((b) => b.area_code)));
  return areas
    .map((a) => pickBook(books, a))
    .filter((b): b is BookRow => b !== null)
    .sort((x, y) => AREA_ORDER.indexOf(x.area_code) - AREA_ORDER.indexOf(y.area_code));
}

const AREA_ORDER: readonly string[] = ["HK", "TH", "TK", "CB", "HR", "KS", "CG", "SK", "KY"];
