"use client";

/** Side panels: asset, LNG terminal, grid area, sources/attribution. */

import type { ReactNode } from "react";

import {
  FUEL_COLOR,
  FUEL_ORDER,
  KIND_COLOR,
  STORAGE_KINDS,
  ageMinutes,
  displayName,
  fmtDateJst,
  fmtMw,
  fmtPct,
  fmtTimeJst,
  isEstimate,
  plantState,
} from "@/lib/assetmap/model";
import { outputFormula, type FormulaKey } from "@/lib/assetmap/formulas";
import type { AssetMapStrings, Lang } from "@/lib/assetmap/strings";
import type { AreaLive, Asset, AssetMapSnapshot, LngTerminal } from "@/lib/assetmap/types";

import { EstTag, PANEL } from "./chrome";
import { Equation } from "./Equation";

function Shell({
  title,
  subtitle,
  onClose,
  s,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  onClose: () => void;
  s: AssetMapStrings;
  children: ReactNode;
}) {
  return (
    <aside
      aria-label={title}
      className={`${PANEL} pointer-events-auto absolute z-30 flex flex-col overflow-hidden
        inset-x-2 bottom-2 max-h-[62%]
        sm:inset-x-auto sm:bottom-20 sm:right-3 sm:top-16 sm:max-h-none sm:w-[372px]`}
    >
      <header className="flex items-start gap-2 border-b border-white/10 px-4 pb-3 pt-3.5">
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold leading-snug">{title}</h2>
          {subtitle && <div className="mt-0.5 text-[12px] text-[#aab4c0]">{subtitle}</div>}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={s.close}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-[#c5cdd6] hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f6c39a]"
        >
          <svg viewBox="0 0 16 16" className="h-4 w-4" aria-hidden>
            <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      </header>
      <div className="flex-1 overflow-y-auto px-4 py-3 text-[13px]">{children}</div>
    </aside>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-[#8e99a6]">{k}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <h3 className="mb-1.5 mt-4 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#8e99a6]">{children}</h3>
  );
}

/** The formulas behind the estimates just above, each symbol explained on hover. */
function Formulas({ items, lang }: { items: { f: FormulaKey; caption: string }[]; lang: Lang }) {
  if (items.length === 0) return null;
  return (
    <div className="mt-2 space-y-1.5 border-l-2 border-[#f6c39a]/40 pl-2.5 text-[12px] text-[#aab4c0]">
      {items.map((e) => (
        <Equation key={e.f} f={e.f} caption={e.caption} lang={lang} />
      ))}
    </div>
  );
}

// ---------- asset ----------

export function AssetPanel({
  asset: a,
  s,
  lang,
  snapshot,
  onClose,
  onOpenSources,
}: {
  asset: Asset;
  s: AssetMapStrings;
  lang: Lang;
  snapshot: AssetMapSnapshot;
  onClose: () => void;
  onOpenSources: () => void;
}) {
  const state = plantState(a);
  const area = a.area ? snapshot.areas.find((x) => x.code === a.area) : undefined;
  const other = lang === "ja" ? a.name : a.name_ja;
  return (
    <Shell
      s={s}
      onClose={onClose}
      title={displayName(a, lang)}
      subtitle={
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-[2px]" style={{ background: KIND_COLOR[a.kind] }} />
          {s.kinds[a.kind]}
          {a.area ? ` · ${s.areas[a.area]}` : ""}
          {other && other !== displayName(a, lang) ? ` · ${other}` : ""}
        </span>
      }
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <Row k={s.state}>{s.states[state]}</Row>
        <Row k={s.capacity}>{fmtMw(a.capacity_mw)}</Row>
        <Row k={s.available}>{a.available_mw === null ? s.notKnown : fmtMw(a.available_mw)}</Row>
        <Row k={s.output}>
          {a.output_mw === null ? s.notKnown : fmtMw(a.output_mw)}
          <EstTag s={s} basis={a.output_basis} />
        </Row>
        {STORAGE_KINDS.has(a.kind) && (
          <Row k={s.fill}>
            {a.fill === null ? s.notKnown : fmtPct(a.fill)}
            <EstTag s={s} basis={a.fill_basis} />
          </Row>
        )}
      </dl>
      {a.output_basis && isEstimate(a.output_basis) && (
        <p className="mt-2 rounded-md border border-dashed border-[#f6c39a]/40 px-2.5 py-1.5 text-[12px] text-[#e2c4a8]">
          {s.estimateNote} {s.basisLong[a.output_basis]}
          {a.output_basis === "allocated" && area?.slot_start
            ? ` ${s.latestSlot}: ${fmtTimeJst(area.slot_start, true, s.dateLocale)} ${s.jst}.`
            : ""}
        </p>
      )}
      <Formulas
        lang={lang}
        items={[
          ...(a.output_basis === "allocated" ? [{ f: outputFormula(a.kind), caption: s.output }] : []),
          ...(a.fill_basis === "modelled"
            ? ([
                { f: "fill", caption: s.fill },
                { f: "storedEnergy", caption: s.storedEnergy },
              ] as const)
            : []),
        ]}
      />
      {a.output_mw !== null && a.output_mw < 0 && <p className="mt-1.5 text-[12px] text-[#8cc8f2]">{s.pumpingNote}</p>}

      <SectionTitle>{s.units}</SectionTitle>
      {a.units.length === 0 ? (
        <p className="text-[12px] text-[#aab4c0]">{a.disclosed ? s.noUnits : s.notDisclosedNote}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {a.units.map((u, i) => {
            const l = u.live;
            const tone =
              l?.state === "forced_outage"
                ? "border-[#e2735c]/60"
                : l?.state === "planned_outage"
                  ? "border-[#b8c2cf]/50"
                  : l?.state === "derated"
                    ? "border-[#f6c39a]/50"
                    : "border-white/10";
            return (
              <li key={`${u.name}-${i}`} className={`rounded-md border ${tone} px-2.5 py-2`}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-medium">{u.name}</span>
                  <span className="tabular-nums text-[#aab4c0]">{fmtMw(u.capacity_mw)}</span>
                </div>
                {l ? (
                  <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px]">
                    <Row k={s.state}>{s.unitStates[l.state]}</Row>
                    {l.unavailable_mw === null ? (
                      <Row k={s.unavailable}>—</Row>
                    ) : (
                      l.unavailable_mw > 0 && <Row k={s.unavailable}>{fmtMw(l.unavailable_mw)}</Row>
                    )}
                    {l.reason && (
                      <Row k={s.reason}>
                        <span lang="ja">{l.reason}</span>
                      </Row>
                    )}
                    {l.since && <Row k={s.since}>{fmtDateJst(l.since)}</Row>}
                    {l.expected_return && <Row k={s.expectedReturn}>{fmtDateJst(l.expected_return)}</Row>}
                    {l.updated_at && <Row k={s.lastUpdate}>{`${fmtDateJst(l.updated_at)} ${s.jst}`}</Row>}
                  </dl>
                ) : (
                  <div className="mt-1 text-[12px] text-[#8e99a6]">{s.notKnown}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <SectionTitle>{s.registry}</SectionTitle>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <Row k={s.owner}>{a.owner ?? "—"}</Row>
        <Row k={s.prefecture}>{a.prefecture ?? "—"}</Row>
        <Row k={s.startYear}>{a.start_year ?? "—"}</Row>
        <Row k={s.coordinates}>
          {a.lat.toFixed(4)}, {a.lon.toFixed(4)}
          <span className={a.location_accuracy === "approximate" ? "ml-1.5 text-[#e2c4a8]" : "ml-1.5 text-[#8e99a6]"}>
            ({a.location_accuracy === "approximate" ? s.approxLocation : s.exactLocation})
          </span>
        </Row>
        <Row k="ID">
          <span className="font-mono text-[11px] text-[#aab4c0]">{a.id}</span>
        </Row>
      </dl>
      <SourcesFooter s={s} snapshot={snapshot} onOpen={onOpenSources} />
    </Shell>
  );
}

function SourcesFooter({ s, snapshot, onOpen }: { s: AssetMapStrings; snapshot: AssetMapSnapshot; onOpen: () => void }) {
  return (
    <div className="mt-4 border-t border-white/10 pt-2 text-[11px] text-[#8e99a6]">
      {s.sources}: {snapshot.sources.map((x) => x.label).join("; ")}.{" "}
      <button type="button" onClick={onOpen} className="underline underline-offset-2 hover:text-[#e8ecf1]">
        {s.sourcesAndAttribution}
      </button>
    </div>
  );
}

// ---------- LNG terminal ----------

export function TerminalPanel({
  terminal: t,
  s,
  lang,
  snapshot,
  onClose,
  onOpenSources,
}: {
  terminal: LngTerminal;
  s: AssetMapStrings;
  lang: Lang;
  snapshot: AssetMapSnapshot;
  onClose: () => void;
  onOpenSources: () => void;
}) {
  const nat = snapshot.lng.national;
  const lastStock = nat.stock[nat.stock.length - 1];
  return (
    <Shell s={s} onClose={onClose} title={displayName(t, lang)} subtitle={`${s.lngTerminal}${t.area ? ` · ${s.areas[t.area]}` : ""}`}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <Row k={s.regasCapacity}>{t.capacity_mtpa === null ? s.notKnown : `${t.capacity_mtpa} ${s.mtpa}`}</Row>
        <Row k={s.sendout}>
          {t.sendout_t_per_h === null ? s.notKnown : `${Math.round(t.sendout_t_per_h).toLocaleString("en-US")} ${s.tPerH}`}
          {t.sendout_t_per_h !== null && <EstTag s={s} basis={t.sendout_basis ?? "allocated"} />}
        </Row>
        <Row k={s.owner}>{t.owner ?? "—"}</Row>
        <Row k={s.coordinates}>
          {t.lat.toFixed(4)}, {t.lon.toFixed(4)}
          {t.location_accuracy === "approximate" && <span className="ml-1.5 text-[#e2c4a8]">({s.approxLocation})</span>}
        </Row>
      </dl>
      <p className="mt-2 rounded-md border border-dashed border-[#f6c39a]/40 px-2.5 py-1.5 text-[12px] text-[#e2c4a8]">
        {s.estimateNote} {nat.assumptions.note}
      </p>
      <Formulas lang={lang} items={[{ f: "sendout", caption: s.sendout }]} />
      <SectionTitle>{s.lngNational}</SectionTitle>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <Row k={s.lngStock}>
          {lastStock ? `${(lastStock.tonnes / 1e6).toFixed(2)} Mt (${lastStock.week_ending})` : s.notKnown}
        </Row>
        <Row k={s.lngBurn}>
          {nat.burn_t_per_h === null ? s.notKnown : `${Math.round(nat.burn_t_per_h).toLocaleString("en-US")} ${s.tPerH}`}
          {nat.burn_t_per_h !== null && <EstTag s={s} basis="modelled" />}
        </Row>
        <Row k={s.impliedArrivals}>
          {nat.implied_arrivals_t_per_week === null
            ? s.notKnown
            : `${Math.round(nat.implied_arrivals_t_per_week / 1000).toLocaleString("en-US")} kt/wk`}
          {nat.implied_arrivals_t_per_week !== null && <EstTag s={s} basis="modelled" />}
        </Row>
      </dl>
      <Formulas
        lang={lang}
        items={[
          { f: "lngBurn", caption: s.lngBurnArea },
          { f: "nationalBurn", caption: s.lngBurn },
          { f: "arrivals", caption: s.impliedArrivals },
        ]}
      />
      <StockWeeks s={s} weeks={nat.stock} />
      <SourcesFooter s={s} snapshot={snapshot} onOpen={onOpenSources} />
    </Shell>
  );
}

/** The reported weekly stock series as plain bars (the only LNG figure that is reported, not modelled). */
function StockWeeks({ s, weeks }: { s: AssetMapStrings; weeks: { week_ending: string; tonnes: number }[] }) {
  if (weeks.length < 2) return null;
  const max = Math.max(...weeks.map((w) => w.tonnes));
  const first = weeks[0];
  const last = weeks[weeks.length - 1];
  if (!first || !last || max <= 0) return null;
  return (
    <div className="mt-2.5">
      <div className="mb-1 text-[11px] text-[#8e99a6]">{s.lngStockWeeks(weeks.length)}</div>
      <div className="flex h-12 items-end gap-[3px]" role="img" aria-label={s.lngStockWeeks(weeks.length)}>
        {weeks.map((w, i) => (
          <div
            key={w.week_ending}
            title={`${w.week_ending}: ${(w.tonnes / 1e6).toFixed(2)} Mt`}
            className={`min-w-0 flex-1 rounded-t-[2px] ${i === weeks.length - 1 ? "bg-[#e8edf2]" : "bg-[#6f7c8a]"}`}
            style={{ height: `${Math.max(4, (w.tonnes / max) * 100)}%` }}
          />
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10px] tabular-nums text-[#8e99a6]">
        <span>
          {first.week_ending.slice(5)} · {(first.tonnes / 1e6).toFixed(2)}
        </span>
        <span>
          {last.week_ending.slice(5)} · {(last.tonnes / 1e6).toFixed(2)}
        </span>
      </div>
    </div>
  );
}

// ---------- area ----------

export function AreaPanel({
  area,
  code,
  s,
  lang,
  now,
  snapshot,
  onClose,
  onOpenSources,
}: {
  area: AreaLive | undefined;
  code: keyof AssetMapStrings["areas"];
  s: AssetMapStrings;
  lang: Lang;
  now: number;
  snapshot: AssetMapSnapshot;
  onClose: () => void;
  onOpenSources: () => void;
}) {
  const fuels = area?.by_fuel ?? [];
  const order = (f: string) => {
    const i = (FUEL_ORDER as readonly string[]).indexOf(f);
    return i < 0 ? 99 : i;
  };
  const pos = fuels.filter((f) => f.output_mw > 0).sort((a, b) => order(a.fuel) - order(b.fuel));
  const neg = fuels.filter((f) => f.output_mw < 0).sort((a, b) => order(a.fuel) - order(b.fuel));
  const total = pos.reduce((t, f) => t + f.output_mw, 0);
  const age = ageMinutes(area?.slot_start ?? null, now);
  const fuelLabel = (f: string) => s.fuels[f] ?? f;

  return (
    <Shell
      s={s}
      onClose={onClose}
      title={s.areas[code]}
      subtitle={
        area?.slot_start
          ? `${s.latestSlot} ${fmtTimeJst(area.slot_start, true, s.dateLocale)} ${s.jst}${age !== null ? ` · ${s.minAgo(age)}` : ""}`
          : s.noAreaData
      }
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <Row k={s.demand}>{fmtMw(area?.demand_mw ?? null)}</Row>
      </dl>

      <SectionTitle>{s.stackByFuel}</SectionTitle>
      {pos.length === 0 ? (
        <p className="text-[12px] text-[#aab4c0]">{s.noAreaData}</p>
      ) : (
        <>
          <div className="flex h-5 w-full overflow-hidden rounded-sm" role="img" aria-label={s.stackByFuel}>
            {pos.map((f) => (
              <div
                key={f.fuel}
                title={`${fuelLabel(f.fuel)} ${fmtMw(f.output_mw)}`}
                style={{ width: `${(f.output_mw / total) * 100}%`, background: FUEL_COLOR[f.fuel] ?? "#888" }}
              />
            ))}
          </div>
          <ul className="mt-2 grid grid-cols-1 gap-y-0.5 text-[12px]">
            {[...pos, ...neg].map((f) => (
              <li key={f.fuel} className="flex items-center gap-2">
                <span className="inline-block h-2.5 w-2.5 rounded-[2px]" style={{ background: FUEL_COLOR[f.fuel] ?? "#888" }} />
                <span className="flex-1">{fuelLabel(f.fuel)}</span>
                <span className="tabular-nums">{fmtMw(f.output_mw)}</span>
                <span className="w-10 text-right tabular-nums text-[#8e99a6]">
                  {f.output_mw > 0 ? `${Math.round((f.output_mw / total) * 100)}%` : ""}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      <SectionTitle>{s.curtailment}</SectionTitle>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <Row k={s.solarCurtailed}>{fmtMw(area?.solar_curtailed_mw ?? null)}</Row>
        <Row k={s.windCurtailed}>{fmtMw(area?.wind_curtailed_mw ?? null)}</Row>
      </dl>

      <SectionTitle>{s.storageNet}</SectionTitle>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <Row k={s.pumped}>{fmtMw(area?.storage.pumped_net_mw ?? null)}</Row>
        <Row k={s.battery}>{fmtMw(area?.storage.battery_net_mw ?? null)}</Row>
        <Row k={`${s.modelledFill} · ${s.pumped}`}>
          {fmtPct(area?.storage.pumped_fill ?? null)}
          <EstTag s={s} basis="modelled" />
        </Row>
        <Row k={`${s.modelledFill} · ${s.battery}`}>
          {fmtPct(area?.storage.battery_fill ?? null)}
          <EstTag s={s} basis="modelled" />
        </Row>
      </dl>
      {area && <p className="mt-1 text-[11px] text-[#8e99a6]">{s.fillWindow(area.storage.fill_window_days)}</p>}
      <Formulas
        lang={lang}
        items={[
          { f: "fill", caption: s.modelledFill },
          { f: "storedEnergy", caption: s.storedEnergy },
        ]}
      />

      <SectionTitle>LNG</SectionTitle>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <Row k={s.lngBurn}>
          {area?.lng_burn_t_per_h == null ? s.notKnown : `${Math.round(area.lng_burn_t_per_h).toLocaleString("en-US")} ${s.tPerH}`}
          <EstTag s={s} basis="modelled" />
        </Row>
        <Row k={s.attributedShare}>{fmtPct(area?.attributed_share ?? null)}</Row>
      </dl>
      <Formulas lang={lang} items={[{ f: "lngBurn", caption: s.lngBurn }]} />
      <SourcesFooter s={s} snapshot={snapshot} onOpen={onOpenSources} />
    </Shell>
  );
}

// ---------- sources ----------

export function SourcesPanel({
  s,
  snapshot,
  onClose,
}: {
  s: AssetMapStrings;
  lang: Lang;
  snapshot: AssetMapSnapshot | null;
  onClose: () => void;
}) {
  const cov = snapshot?.coverage;
  return (
    <Shell s={s} onClose={onClose} title={s.sourcesAndAttribution} subtitle={s.subtitle}>
      {!snapshot ? (
        <p className="text-[12px] text-[#aab4c0]">{s.noSnapshotDetail}</p>
      ) : (
        <>
          <ul className="flex flex-col gap-3">
            {snapshot.sources.map((src) => (
              <li key={src.id} className="text-[12px]">
                <a
                  href={src.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="font-medium text-[#f3dcc6] underline-offset-2 hover:underline"
                >
                  {src.label}
                </a>
                <div className="text-[#aab4c0]">
                  {s.licence}: {src.licence}
                  {src.as_of ? ` · ${s.asOf} ${fmtDateJst(src.as_of)} ${s.jst}` : ""}
                </div>
                {src.processing && (
                  <div className="text-[#8e99a6]">
                    {s.processing}: {src.processing}
                  </div>
                )}
              </li>
            ))}
            <li className="text-[12px]">
              <span className="font-medium text-[#f3dcc6]">dataofjapan/land</span>
              <div className="text-[#aab4c0]">{s.licence}: MIT</div>
              <div className="text-[#8e99a6]">
                {s.processing}: {s.geoProcessing}
              </div>
            </li>
          </ul>
          {cov && (
            <>
              <SectionTitle>{s.coverage}</SectionTitle>
              <ul className="list-disc pl-4 text-[12px] text-[#c5cdd6]">
                <li>{s.coverageLine(cov.assets_total, cov.disclosed_units_placed, cov.disclosed_units_total)}</li>
                {cov.notes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
                {cov.unplaced_units.length > 0 && (
                  <li>
                    {s.unplaced}: {cov.unplaced_units.slice(0, 12).map((u) => `${u.plant} ${u.unit} (${fmtMw(u.capacity_mw)})`).join(", ")}
                    {cov.unplaced_units.length > 12 ? ` +${cov.unplaced_units.length - 12}` : ""}
                  </li>
                )}
              </ul>
            </>
          )}
          <p className="mt-3 text-[11px] text-[#8e99a6]">
            {s.estimateNote} {Object.values(s.basis).join(" / ")}
          </p>
        </>
      )}
    </Shell>
  );
}
