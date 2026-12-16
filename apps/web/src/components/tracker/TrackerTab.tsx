"use client";

/**
 * Strategy tracker tab — read side of the forward-only paper-trading ledger
 * (migration 008, written by apps/worker/tracker).
 *
 * Every statistic is displayed as stored by the worker; nothing is
 * recomputed here. Unknown values render as an em dash, never as zero.
 */

import { useCallback, useContext, useEffect, useRef, useState } from "react";

import { MetricCard } from "@/components/ui/metric-card";
import { Skeleton } from "@/components/ui/skeleton";
import { jstDateTime } from "@/lib/tracker/jst";
import { AREA_CODES, TrackerDocumentSchema, type Book, type TrackerDocument } from "@/lib/tracker/schema";
import { DASH, fmtJpy, fmtNum, fmtPct } from "@/lib/tracker/strings";
import { cn } from "@/lib/utils";

import { PositionPanel } from "./PositionPanel";
import { CostBridgeChart, CumulativeChart, ExpectedVsRealisedChart } from "./TrackerCharts";
import { TradeLog } from "./TradeLog";
import { FixtureContext, FixtureTag, Panel, useTrackerStrings } from "./primitives";

const REFRESH_MS = 5 * 60 * 1000;

export function TrackerTab({
  region,
  onRegionChange,
}: {
  region: string;
  /** When given, the header shows an area picker and the all-areas rows become selectable. */
  onRegionChange?: (code: string) => void;
}) {
  const { s } = useTrackerStrings();
  const area = region.trim().toUpperCase();

  // Development-only: `?fixture=1` on this page's own URL requests the
  // layout fixture. Resolved after mount (null = not yet known).
  const [fixtureFlag, setFixtureFlag] = useState<boolean | null>(null);
  useEffect(() => {
    setFixtureFlag(
      process.env.NODE_ENV !== "production" &&
        new URLSearchParams(window.location.search).get("fixture") === "1",
    );
  }, []);

  const [doc, setDoc] = useState<TrackerDocument | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const ctrlRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    if (fixtureFlag === null) return;
    ctrlRef.current?.abort();
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams({ area });
      if (fixtureFlag) qs.set("fixture", "1");
      const r = await fetch(`/api/strategy-tracker?${qs.toString()}`, { signal: ctrl.signal });
      const j: unknown = await r.json().catch(() => null);
      if (!r.ok) {
        const msg = j && typeof j === "object" && "error" in j ? String((j as { error: unknown }).error) : r.statusText;
        throw new Error(`${r.status} ${msg}`);
      }
      const parsed = TrackerDocumentSchema.safeParse(j);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new Error(`invalid response: ${issue?.path.join(".") ?? ""} ${issue?.message ?? ""}`);
      }
      if (seq !== seqRef.current) return; // a newer request superseded this one
      setDoc(parsed.data);
      setError(null);
    } catch (e) {
      if (ctrl.signal.aborted || seq !== seqRef.current) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [area, fixtureFlag]);

  useEffect(() => {
    setDoc(null);
    setError(null);
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => {
      window.clearInterval(timer);
      ctrlRef.current?.abort();
    };
  }, [load]);

  if (!doc) {
    if (error) {
      return (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-2">
            <TrackerHeading />
            {onRegionChange && <AreaPicker area={area} onChange={onRegionChange} />}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2 text-sm text-red-500">
            <span className="min-w-0 break-words">
              {s.loadError} <span className="font-mono text-xs">{error}</span>
            </span>
            <button
              type="button"
              onClick={() => void load()}
              className="rounded-md border border-foreground/10 px-3 py-1.5 text-xs text-foreground hover:bg-muted"
            >
              {s.retry}
            </button>
          </div>
        </div>
      );
    }
    return <TrackerSkeleton />;
  }

  return (
    <FixtureContext.Provider value={doc.fixture}>
      <div className="min-w-0 space-y-6">
        {doc.fixture && <FixtureBanner />}
        <TrackerHeader doc={doc} loading={loading} onRefresh={() => void load()} onRegionChange={onRegionChange} />
        {error && (
          <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-500">
            {s.loadError} <span className="font-mono">{error}</span>
          </div>
        )}
        <TrackerBody doc={doc} onRegionChange={onRegionChange} />
      </div>
    </FixtureContext.Provider>
  );
}

export default TrackerTab;

// ── Layout ──────────────────────────────────────────────────────────────

type RegionChange = ((code: string) => void) | undefined;


/** Default book names end in their size ("… 50 MW / 100 MWh"); the line that
 *  follows the name states the size from the book's own columns. */
function nameWithoutSize(name: string): string {
  return name.replace(/\s+[\d.,]+\s*MW\s*\/\s*[\d.,]+\s*MWh$/, "");
}

function TrackerBody({ doc, onRegionChange }: { doc: TrackerDocument; onRegionChange: RegionChange }) {
  const { s } = useTrackerStrings();
  const areasStrip = <AreasStrip doc={doc} onRegionChange={onRegionChange} />;

  if (doc.state === "not_migrated") {
    return <Notice tone="neutral" title={s.notMigratedTitle} body={s.notMigratedBody} />;
  }
  if (doc.state === "no_books" || !doc.book) {
    return (
      <>
        <Notice tone="neutral" title={s.noBooksTitle} body={s.noBooksBody(doc.area)} />
        {doc.areas.length > 0 && areasStrip}
      </>
    );
  }

  const book = doc.book;
  const pending = doc.pending_settlement_dates.length > 0 && (
    <p className="text-xs text-amber-500">{s.pendingSettlement(doc.pending_settlement_dates.join(", "))}</p>
  );

  if (doc.state === "awaiting_first_position") {
    return (
      <>
        <Notice tone="info" title={s.awaitingPositionTitle} body={s.awaitingPositionBody} />
        <AssumptionsCard book={book} />
        {areasStrip}
      </>
    );
  }

  if (doc.state === "awaiting_first_settlement") {
    const firstDate = doc.open_position?.delivery_date ?? doc.pending_settlement_dates[0] ?? DASH;
    return (
      <>
        <Notice tone="info" title={s.awaitingSettlementTitle} body={s.awaitingSettlementBody(firstDate)} />
        {pending}
        {doc.open_position ? <PositionPanel position={doc.open_position} kind="open" /> : null}
        <TradeLog trades={doc.trades} />
        <AssumptionsCard book={book} />
        {areasStrip}
      </>
    );
  }

  // live
  return (
    <>
      <RollingTiles doc={doc} />
      {pending}
      <CumulativeChart daily={doc.daily} />
      <div className="grid gap-6 xl:grid-cols-2">
        <ExpectedVsRealisedChart daily={doc.daily} />
        <CostBridgeChart rolling={doc.rolling_60d} />
      </div>
      <div className="grid gap-6 xl:grid-cols-2">
        {doc.open_position ? (
          <PositionPanel position={doc.open_position} kind="open" />
        ) : (
          <Panel title={s.openTitle(DASH)}>
            <p className="text-sm text-muted-foreground">{s.noOpen}</p>
          </Panel>
        )}
        {doc.last_settled && (
          <PositionPanel
            position={doc.last_settled}
            kind="settled"
            realisedPrices={doc.last_settled.realised_prices_jpy_kwh}
            daily={doc.last_settled.daily}
          />
        )}
      </div>
      <TradeLog trades={doc.trades} />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <AssumptionsCard book={book} />
        {areasStrip}
      </div>
    </>
  );
}

function TrackerHeading() {
  const { s } = useTrackerStrings();
  return <h2 className="text-xl font-semibold tracking-tight">{s.title}</h2>;
}

function fmtAsset(book: Book) {
  return {
    mw: fmtNum(book.power_mw, 0),
    mwh: fmtNum(book.energy_mwh, 0),
    eff: fmtPct(book.round_trip_eff, 0),
    socMin: fmtPct(book.soc_min_pct, 0),
    socMax: fmtPct(book.soc_max_pct, 0),
  };
}

/** Nine area codes as toggle buttons, north to south. */
function AreaPicker({ area, onChange }: { area: string; onChange: (code: string) => void }) {
  const { s } = useTrackerStrings();
  return (
    <div role="group" aria-label={s.areaPicker} className="flex flex-wrap gap-1">
      {AREA_CODES.map((c) => (
        <button
          key={c}
          type="button"
          aria-pressed={c === area}
          onClick={() => {
            if (c !== area) onChange(c);
          }}
          className={cn(
            "rounded px-1.5 py-0.5 font-mono text-xs transition",
            c === area
              ? "bg-foreground text-background"
              : "bg-muted text-muted-foreground hover:text-foreground",
          )}
        >
          {c}
        </button>
      ))}
    </div>
  );
}

function TrackerHeader({
  doc,
  loading,
  onRefresh,
  onRegionChange,
}: {
  doc: TrackerDocument;
  loading: boolean;
  onRefresh: () => void;
  onRegionChange: RegionChange;
}) {
  const { s } = useTrackerStrings();
  return (
    <header className="space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <TrackerHeading />
          {onRegionChange ? (
            <AreaPicker area={doc.area} onChange={onRegionChange} />
          ) : (
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{doc.area}</span>
          )}
          <FixtureTag />
        </div>
        <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {doc.state !== "not_migrated" ? (
            <span className={doc.last_tick && doc.last_tick.status === "failed" ? "text-red-500" : undefined}>
              {doc.last_tick
                ? s.lastRun({ at: jstDateTime(doc.last_tick.at), status: doc.last_tick.status })
                : s.lastRunNever}
            </span>
          ) : null}
          <span>
            {s.asOf} <span className="font-mono">{jstDateTime(doc.as_of)} JST</span>
          </span>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="rounded-md border border-foreground/10 px-3 py-1.5 text-xs text-foreground hover:bg-muted disabled:opacity-50"
          >
            {s.refresh}
          </button>
        </div>
      </div>
      <p className="max-w-3xl text-sm text-muted-foreground">
        {s.intro({ since: doc.inception_date, area: doc.area })}
      </p>
      <p className="text-xs text-muted-foreground">
        {doc.book && (
          <>
            <span className="font-medium text-foreground">{nameWithoutSize(doc.book.name)}</span> ·{" "}
            <span>{s.asset(fmtAsset(doc.book))}</span> ·{" "}
          </>
        )}
        {s.timesJst}
      </p>
    </header>
  );
}

function FixtureBanner() {
  const { s } = useTrackerStrings();
  return (
    <div
      role="alert"
      className="rounded-xl border-2 border-amber-500 bg-[repeating-linear-gradient(135deg,rgba(245,158,11,0.18)_0_12px,rgba(245,158,11,0.06)_12px_24px)] px-4 py-3"
    >
      <p className="text-base font-bold uppercase tracking-wide text-amber-400">{s.fixtureBanner}</p>
      <p className="mt-1 text-xs text-amber-200/90">{s.fixtureBannerSub}</p>
    </div>
  );
}

function Notice({ title, body, tone }: { title: string; body: string; tone: "neutral" | "info" }) {
  return (
    <div
      className={cn(
        "rounded-xl p-4 ring-1",
        tone === "info" ? "bg-blue-500/5 ring-blue-500/25" : "bg-card ring-foreground/10",
      )}
    >
      <h3 className="text-base font-medium">{title}</h3>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{body}</p>
    </div>
  );
}

// ── Tiles ───────────────────────────────────────────────────────────────

/** JPY tile value: never wraps; steps down a size on narrow tiles. */
function Money({ children }: { children: React.ReactNode }) {
  return <span className="whitespace-nowrap text-lg sm:text-2xl">{children}</span>;
}

/** MetricCard, visibly marked on fixture documents. */
function Tile(props: React.ComponentProps<typeof MetricCard>) {
  const { s } = useTrackerStrings();
  const fx = useContext(FixtureContext);
  return (
    <MetricCard
      {...props}
      label={fx ? `[${s.fixtureTag}] ${props.label}` : props.label}
      className={cn(fx && "ring-2 ring-amber-500/70", props.className)}
    />
  );
}

function RollingTiles({ doc }: { doc: TrackerDocument }) {
  const { s, lang } = useTrackerStrings();
  const r = doc.rolling_60d;
  const tone = (v: number | null | undefined) =>
    v == null ? "neutral" : v > 0 ? "positive" : v < 0 ? "negative" : "neutral";
  const nDays = r?.n_days ?? null;
  const nMissed = r?.n_missed ?? null;

  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-base font-medium">{s.tilesTitle}</h3>
        <p className="text-xs text-muted-foreground">
          {s.tilesSub(nDays === null ? DASH : String(nDays), r?.as_of ?? DASH)}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile
          label={s.netPnl}
          value={<Money>{fmtJpy(r?.net_pnl_sum, lang, { signed: true })}</Money>}
          tone={tone(r?.net_pnl_sum)}
          hint={s.netPnlHint(fmtJpy(r?.gross_pnl_sum, lang, { signed: true }))}
        />
        <Tile
          label={s.sharpe}
          value={
            r?.sharpe_annualised != null ? (
              fmtNum(r.sharpe_annualised, 2)
            ) : (
              <span className="text-sm font-normal text-muted-foreground">
                {s.sharpeNeeds(nDays === null ? DASH : String(nDays))}
              </span>
            )
          }
          tone={tone(r?.sharpe_annualised)}
          hint={s.sharpeHint}
        />
        <Tile label={s.hitRate} value={fmtPct(r?.hit_rate, 0)} hint={s.hitRateHint} />
        <Tile label={s.capture} value={fmtPct(r?.capture_ratio, 0)} hint={s.captureHint} />
        <Tile
          label={s.maxDd}
          value={<Money>{r?.max_drawdown_jpy == null ? DASH : fmtJpy(-r.max_drawdown_jpy, lang)}</Money>}
          tone={r?.max_drawdown_jpy ? "negative" : "neutral"}
          hint={s.maxDdHint}
        />
        <Tile
          label={s.cycles}
          value={fmtNum(r?.equivalent_full_cycles, 2)}
          hint={s.cyclesHint(fmtNum(r?.discharge_mwh_sum, 1))}
        />
        <Tile
          label={s.perKw}
          value={fmtNum(r?.annualised_jpy_per_kw, 0)}
          unit={r?.annualised_jpy_per_kw == null ? undefined : s.perKwUnit}
          tone={tone(r?.annualised_jpy_per_kw)}
          hint={s.perKwHint}
        />
        <Tile
          label={s.daysTracked}
          value={nDays === null ? DASH : String(nDays)}
          tone={nMissed ? "warning" : "neutral"}
          hint={
            nMissed === 0
              ? `${fmtNum(r?.n_settled, 0)} · ${s.noMissed}`
              : s.daysTrackedHint(fmtNum(r?.n_settled, 0), fmtNum(nMissed, 0))
          }
        />
      </div>
      <dl className="flex flex-wrap gap-x-6 gap-y-1 text-xs">
        <Stat label={s.bestDay} value={fmtJpy(r?.best_day, lang, { signed: true })} date={r?.best_day_date} />
        <Stat label={s.worstDay} value={fmtJpy(r?.worst_day, lang, { signed: true })} date={r?.worst_day_date} />
        <Stat label={s.meanDay} value={fmtJpy(r?.mean_daily_net, lang, { signed: true })} />
        <Stat label={s.stdDay} value={fmtJpy(r?.std_daily_net, lang)} />
      </dl>
    </section>
  );
}

function Stat({ label, value, date }: { label: string; value: string; date?: string | null }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono tabular-nums text-foreground">
        {value}
        {date && <span className="ml-1 text-muted-foreground">({date})</span>}
      </dd>
    </div>
  );
}

// ── Assumptions ─────────────────────────────────────────────────────────

function AssumptionsCard({ book }: { book: Book }) {
  const { s } = useTrackerStrings();
  const c = book.cost_params;
  const unit = (v: number | null, digits: number, u: string) => (v === null ? DASH : `${fmtNum(v, digits)} ${u}`);
  const rows: { label: string; value: string; note?: string }[] = [
    { label: s.feeLabel, value: unit(c.exchange_fee_jpy_kwh, 2, `JPY/kWh ${s.perSide}`), note: s.feeNote },
    { label: s.impactLabel, value: unit(c.price_impact_jpy_kwh, 2, `JPY/kWh ${s.perSide}`), note: s.impactNote },
    { label: s.degLabel, value: unit(c.degradation_jpy_mwh, 0, "JPY/MWh"), note: s.degNote },
    { label: s.rteLabel, value: fmtPct(book.round_trip_eff, 1) },
    { label: s.socLabel, value: `${fmtPct(book.soc_min_pct, 0)} – ${fmtPct(book.soc_max_pct, 0)}` },
    {
      label: s.methodLabel,
      value: book.forecast_method,
      note:
        [s.methodDesc(book.forecast_method, book.forecast_params), Object.keys(book.forecast_params).length ? JSON.stringify(book.forecast_params) : null]
          .filter(Boolean)
          .join(" · ") || undefined,
    },
    { label: s.versionLabel, value: book.strategy_version, note: book.slug },
  ];
  return (
    <Panel title={s.assumpTitle} description={s.assumpSub}>
      <dl className="divide-y divide-foreground/5 text-xs">
        {rows.map((row) => (
          <div key={row.label} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-1.5">
            <dt className="text-muted-foreground">
              {row.label}
              {row.note && <span className="block text-[11px] text-muted-foreground/70">{row.note}</span>}
            </dt>
            <dd className="font-mono tabular-nums text-foreground">{row.value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-3">
        <p className="text-xs font-medium">{s.notModelledTitle}</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
          {s.notModelled.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      </div>
    </Panel>
  );
}

// ── All areas ───────────────────────────────────────────────────────────

function AreasStrip({ doc, onRegionChange }: { doc: TrackerDocument; onRegionChange: RegionChange }) {
  const { s, lang } = useTrackerStrings();
  const TH = "py-1.5 pr-3 font-medium whitespace-nowrap";
  const TD = "py-1.5 pr-3 whitespace-nowrap";
  return (
    <Panel title={s.areasTitle} description={s.areasSub}>
      {doc.areas.length === 0 ? (
        <p className="text-sm text-muted-foreground">{DASH}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-muted-foreground">
              <tr>
                <th className={TH}>{s.colArea}</th>
                <th className={TH}>{s.colSince}</th>
                <th className={TH}>{s.colLatest}</th>
                <th className={`${TH} text-right`}>{s.colWindowNet}</th>
                <th className={`${TH} text-right`}>{s.colSharpe}</th>
                <th className={`${TH} pr-0 text-right`}>{s.colDays}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-foreground/5">
              {doc.areas.map((a) => {
                const sel = a.area_code === doc.area;
                return (
                  <tr key={a.book_slug} className={sel ? "bg-blue-500/10" : undefined}>
                    <td className={`${TD} font-mono`}>
                      {onRegionChange && !sel ? (
                        <button
                          type="button"
                          onClick={() => onRegionChange(a.area_code)}
                          className="underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground"
                        >
                          {a.area_code}
                        </button>
                      ) : (
                        a.area_code
                      )}
                      {sel && <span className="ml-1.5 font-sans text-[10px] text-blue-400">{s.selected}</span>}
                    </td>
                    <td className={`${TD} font-mono text-muted-foreground`}>{a.inception_date}</td>
                    <td className={`${TD} font-mono`}>
                      {a.latest_date === null ? (
                        <span className="font-sans text-muted-foreground">{s.noRecordYet}</span>
                      ) : (
                        <>
                          {a.latest_date}
                          {a.latest_status === "missed" && (
                            <span className="ml-1.5 font-sans text-amber-500">{s.missed}</span>
                          )}
                        </>
                      )}
                    </td>
                    <td
                      className={`${TD} text-right tabular-nums ${
                        a.net_pnl_window == null ? "" : a.net_pnl_window >= 0 ? "text-emerald-400" : "text-red-400"
                      }`}
                    >
                      {fmtJpy(a.net_pnl_window, lang, { signed: true })}
                    </td>
                    <td className={`${TD} text-right tabular-nums`}>{fmtNum(a.sharpe_annualised, 2)}</td>
                    <td className={`${TD} pr-0 text-right tabular-nums`}>
                      {a.n_days === null ? DASH : a.n_days}
                      {a.n_missed ? <span className="text-amber-500"> ({a.n_missed})</span> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

// ── Loading ─────────────────────────────────────────────────────────────

function TrackerSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true">
      <div className="space-y-2">
        <Skeleton className="h-7 w-56" />
        <Skeleton className="h-4 w-full max-w-3xl" />
        <Skeleton className="h-4 w-2/3 max-w-xl" />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-20 w-full" />
        ))}
      </div>
      <Skeleton className="h-[300px] w-full" />
      <div className="grid gap-6 xl:grid-cols-2">
        <Skeleton className="h-[300px] w-full" />
        <Skeleton className="h-[300px] w-full" />
      </div>
    </div>
  );
}
