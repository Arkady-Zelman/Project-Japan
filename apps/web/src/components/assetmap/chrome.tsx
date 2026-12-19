"use client";

/**
 * Small floating chrome pieces for the asset map: tooltip, layer panel,
 * bottom controls (compass, scale bar, list toggle), off-screen badges,
 * intro overlay. All presentational; state lives in AssetMapClient.
 */

import type { ReactNode } from "react";

import {
  KIND_COLOR,
  KIND_ORDER,
  STORAGE_KINDS,
  displayName,
  fmtGw,
  fmtMw,
  fmtPct,
  fmtTimeJst,
  isEstimate,
  latestUnitUpdate,
  plantState,
} from "@/lib/assetmap/model";
import type { CameraInfo, OffscreenDir, PickResult } from "@/lib/assetmap/scene";
import type { AssetMapStrings, Lang } from "@/lib/assetmap/strings";
import type { AssetKind, AreaLive, Basis } from "@/lib/assetmap/types";

export const PANEL =
  "rounded-lg border border-white/10 bg-[#1b222b]/90 text-[#e8ecf1] shadow-[0_8px_30px_rgba(0,0,0,0.35)] backdrop-blur-md";

export function EstTag({ s, basis }: { s: AssetMapStrings; basis: Basis | null }) {
  if (!isEstimate(basis)) return null;
  return (
    <span
      className="ml-1.5 inline-flex items-center rounded-sm border border-dashed border-[#f6c39a]/60 px-1 text-[10px] font-medium uppercase tracking-wider text-[#f6c39a]"
      title={basis ? s.basis[basis] : undefined}
    >
      {s.est}
    </span>
  );
}

export function IconButton({
  label,
  onClick,
  children,
  pressed,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      className="grid h-9 w-9 place-items-center rounded-md text-[#dfe5ec] transition-colors hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f6c39a]"
    >
      {children}
    </button>
  );
}

// ---------- tooltip ----------

export function HoverTooltip({
  pick,
  x,
  y,
  s,
  lang,
  areas,
  bounds,
}: {
  pick: NonNullable<PickResult>;
  x: number;
  y: number;
  s: AssetMapStrings;
  lang: Lang;
  areas: Map<string, AreaLive>;
  bounds: { w: number; h: number };
}) {
  const left = Math.min(x + 14, bounds.w - 260);
  const top = Math.min(y + 14, bounds.h - 190);
  let body: ReactNode;
  if (pick.type === "asset") {
    const a = pick.asset;
    const state = plantState(a);
    const upd =
      latestUnitUpdate(a) ?? (a.output_basis === "allocated" && a.area ? areas.get(a.area)?.slot_start ?? null : null);
    body = (
      <>
        <div className="font-semibold leading-tight">{displayName(a, lang)}</div>
        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#aab4c0]">
          <span className="inline-block h-2 w-2 rounded-[2px]" style={{ background: KIND_COLOR[a.kind] }} />
          {s.kinds[a.kind]}
          {a.area ? ` · ${s.areas[a.area]}` : ""}
        </div>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px]">
          <dt className="text-[#8e99a6]">{s.capacity}</dt>
          <dd>{fmtMw(a.capacity_mw)}</dd>
          <dt className="text-[#8e99a6]">{s.state}</dt>
          <dd>{s.states[state]}</dd>
          <dt className="text-[#8e99a6]">{s.output}</dt>
          <dd>
            {a.output_mw === null ? s.notKnown : fmtMw(a.output_mw)}
            <EstTag s={s} basis={a.output_basis} />
          </dd>
          {STORAGE_KINDS.has(a.kind) && (
            <>
              <dt className="text-[#8e99a6]">{s.fill}</dt>
              <dd>
                {a.fill === null ? s.notKnown : fmtPct(a.fill)}
                <EstTag s={s} basis={a.fill_basis} />
              </dd>
            </>
          )}
          <dt className="text-[#8e99a6]">{s.lastUpdate}</dt>
          <dd>{upd ? `${fmtTimeJst(upd, true, s.dateLocale)} ${s.jst}` : "—"}</dd>
        </dl>
        {isEstimate(a.output_basis) && a.output_basis && (
          <div className="mt-1.5 text-[11px] leading-snug text-[#c9a98c]">{s.basisLong[a.output_basis]}</div>
        )}
      </>
    );
  } else if (pick.type === "terminal") {
    const t = pick.terminal;
    body = (
      <>
        <div className="font-semibold leading-tight">{displayName(t, lang)}</div>
        <div className="mt-0.5 text-[11px] text-[#aab4c0]">{s.lngTerminal}</div>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px]">
          <dt className="text-[#8e99a6]">{s.regasCapacity}</dt>
          <dd>{t.capacity_mtpa === null ? s.notKnown : `${t.capacity_mtpa} ${s.mtpa}`}</dd>
          <dt className="text-[#8e99a6]">{s.sendout}</dt>
          <dd>
            {t.sendout_t_per_h === null ? s.notKnown : `${Math.round(t.sendout_t_per_h)} ${s.tPerH}`}
            <EstTag s={s} basis={t.sendout_basis ?? "allocated"} />
          </dd>
        </dl>
      </>
    );
  } else {
    body = (
      <>
        <div className="font-semibold">{s.areas[pick.code]}</div>
        <div className="text-[11px] text-[#aab4c0]">{s.clickArea}</div>
      </>
    );
  }
  return (
    <div
      role="tooltip"
      className={`${PANEL} pointer-events-none absolute z-30 w-[244px] px-3 py-2.5 text-[13px]`}
      style={{ left: Math.max(4, left), top: Math.max(4, top) }}
    >
      {body}
    </div>
  );
}

// ---------- layers ----------

export type KindStat = { count: number; mw: number };

export function LayerPanel({
  s,
  stats,
  visible,
  onToggle,
  terminals,
  showTerminals,
  onToggleTerminals,
}: {
  s: AssetMapStrings;
  stats: Map<AssetKind, KindStat>;
  visible: ReadonlySet<AssetKind>;
  onToggle: (k: AssetKind) => void;
  terminals: number;
  showTerminals: boolean;
  onToggleTerminals: () => void;
}) {
  const kinds = KIND_ORDER.filter((k) => (stats.get(k)?.count ?? 0) > 0);
  return (
    <div className="flex flex-col gap-0.5">
      {kinds.map((k) => {
        const st = stats.get(k)!;
        const on = visible.has(k);
        return (
          <button
            key={k}
            type="button"
            aria-pressed={on}
            onClick={() => onToggle(k)}
            className={`flex items-center gap-2 rounded-md px-2 py-1 text-left text-[12px] transition-colors hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f6c39a] ${on ? "" : "opacity-45"}`}
          >
            <span
              className="inline-block h-3 w-3 shrink-0 rounded-[3px] border border-white/20"
              style={{ background: on ? KIND_COLOR[k] : "transparent" }}
            />
            <span className="flex-1 truncate">{s.kinds[k]}</span>
            <span className="tabular-nums text-[#8e99a6]">{st.count.toLocaleString("en-US")}</span>
            <span className="w-[58px] text-right tabular-nums text-[#c5cdd6]">{fmtGw(st.mw)}</span>
          </button>
        );
      })}
      <button
        type="button"
        aria-pressed={showTerminals}
        onClick={onToggleTerminals}
        className={`flex items-center gap-2 rounded-md px-2 py-1 text-left text-[12px] hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f6c39a] ${showTerminals ? "" : "opacity-45"}`}
      >
        <PinGlyph className="h-3.5 w-3 shrink-0" />
        <span className="flex-1 truncate">{s.lngTerminals}</span>
        <span className="tabular-nums text-[#8e99a6]">{terminals}</span>
        <span className="w-[58px]" />
      </button>
    </div>
  );
}

export function Legend({ s }: { s: AssetMapStrings }) {
  const c = KIND_COLOR.gas;
  return (
    <div className="flex flex-wrap items-end gap-x-3 gap-y-1 text-[11px] text-[#aab4c0]">
      <span className="flex items-center gap-1">
        <span className="inline-block h-4 w-2.5 rounded-[1px] border border-white/25" style={{ background: `${c}44` }} />
        {s.legendGhost}
      </span>
      <span className="flex items-center gap-1">
        <span className="inline-block h-3 w-2.5 rounded-[1px]" style={{ background: c }} />
        {s.legendCore}
      </span>
      <span className="flex items-center gap-1">
        <span
          className="inline-block h-3 w-2.5 rounded-[1px]"
          style={{ background: `repeating-linear-gradient(135deg, ${c} 0 2px, transparent 2px 4px)` }}
        />
        {s.legendEst}
      </span>
      <span className="flex items-center gap-1">
        <span className="inline-block h-[3px] w-3 bg-[#eef5ff]" />
        {s.legendFill}
      </span>
      <span className="flex items-center gap-1">
        <span className="inline-block h-2 w-2 bg-[#e2735c]" />
        <span className="inline-block h-2 w-2 bg-[#b8c2cf]" />
        {s.legendStopped}
      </span>
    </div>
  );
}

export function PinGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 12 16" className={className} aria-hidden>
      <path
        d="M6 0.8a5.2 5.2 0 0 0-5.2 5.2c0 3.6 5.2 9.2 5.2 9.2s5.2-5.6 5.2-9.2A5.2 5.2 0 0 0 6 0.8Zm0 7.1a1.9 1.9 0 1 1 0-3.8 1.9 1.9 0 0 1 0 3.8Z"
        fill="#e9ecf0"
        fillRule="evenodd"
      />
    </svg>
  );
}

// ---------- bottom controls ----------

export function BottomControls({
  s,
  cam,
  onReset,
  onList,
  listOpen,
}: {
  s: AssetMapStrings;
  cam: CameraInfo | null;
  onReset: () => void;
  onList: () => void;
  listOpen: boolean;
}) {
  return (
    <div className={`${PANEL} pointer-events-auto flex items-center gap-1 px-1.5 py-1`}>
      <IconButton label={s.resetView} onClick={onReset}>
        <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden>
          <circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" strokeOpacity="0.45" />
          <g style={{ transform: `rotate(${cam?.azimuth ?? 0}rad)`, transformOrigin: "12px 12px", transition: "transform 120ms" }}>
            <path d="M12 4.5l2.6 7.5h-5.2z" fill="#f6c39a" />
            <path d="M12 19.5l-2.6-7.5h5.2z" fill="currentColor" fillOpacity="0.55" />
          </g>
        </svg>
      </IconButton>
      <div className="flex min-w-[92px] flex-col items-center px-2" aria-label={cam ? `${cam.scaleKm} km` : undefined}>
        <span className="text-[11px] tabular-nums tracking-wider text-[#dfe5ec]">{cam ? `${cam.scaleKm} km` : "—"}</span>
        <span
          className="mt-0.5 block h-[5px] border-x border-b border-[#dfe5ec]/80"
          style={{ width: Math.max(16, Math.round(cam?.scalePx ?? 60)) }}
        />
      </div>
      <button
        type="button"
        onClick={onList}
        aria-expanded={listOpen}
        className="flex h-9 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium uppercase tracking-[0.14em] text-[#e8ecf1] hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f6c39a]"
      >
        <svg viewBox="0 0 16 16" className="h-4 w-4" aria-hidden>
          <path d="M2 4h12M2 8h12M2 12h12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
        {s.allAssets}
      </button>
    </div>
  );
}

// ---------- off-screen badges ----------

export function OffscreenBadges({
  cam,
  s,
  onGo,
}: {
  cam: CameraInfo | null;
  s: AssetMapStrings;
  onGo: (id: string) => void;
}) {
  if (!cam) return null;
  const pos: Record<OffscreenDir, string> = {
    top: "left-1/2 top-[64px] -translate-x-1/2 flex-col",
    bottom: "left-1/2 bottom-[76px] -translate-x-1/2 flex-col-reverse",
    left: "left-2 top-1/2 -translate-y-1/2 flex-row",
    right: "right-2 top-1/2 -translate-y-1/2 flex-row-reverse",
  };
  const rot: Record<OffscreenDir, number> = { top: 0, right: 90, bottom: 180, left: 270 };
  return (
    <>
      {(Object.keys(pos) as OffscreenDir[]).map((d) => {
        const o = cam.offscreen[d];
        if (!o.count || !o.targetId) return null;
        const id = o.targetId;
        return (
          <button
            key={d}
            type="button"
            onClick={() => onGo(id)}
            title={`${s.offscreen(o.count)} (${s.largeAssets})`}
            aria-label={`${s.offscreen(o.count)} (${s.largeAssets})`}
            className={`pointer-events-auto absolute z-10 flex items-center gap-0.5 ${pos[d]}`}
          >
            <svg viewBox="0 0 10 6" className="h-1.5 w-2.5 text-[#e9ecf0]" style={{ transform: `rotate(${rot[d]}deg)` }} aria-hidden>
              <path d="M0 6L5 0l5 6z" fill="currentColor" />
            </svg>
            <span className="grid h-7 min-w-7 place-items-center rounded-full bg-[#e9ecf0] px-1.5 text-[11px] font-semibold tabular-nums text-[#1e252d] shadow-md">
              {o.count}
            </span>
          </button>
        );
      })}
    </>
  );
}

// ---------- intro ----------

export function IntroOverlay({ s, onSkip }: { s: AssetMapStrings; onSkip: () => void }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-40 flex flex-col items-center justify-center px-6 text-center">
      <div className="assetmap-intro-text text-[clamp(26px,5.4vw,68px)] font-semibold uppercase leading-[1.05] tracking-[0.18em] text-white drop-shadow-[0_2px_18px_rgba(0,0,0,0.45)]">
        <div>{s.introLine1}</div>
        <div className="text-[#f6c39a]">{s.introLine2}</div>
      </div>
      <button
        type="button"
        onClick={onSkip}
        className="pointer-events-auto absolute bottom-8 text-[12px] uppercase tracking-[0.22em] text-white/80 underline-offset-4 hover:text-white hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f6c39a]"
      >
        {s.skipIntro}
      </button>
      <style>{`
        @keyframes assetmapIntro { 0% { opacity: 0; transform: translateY(12px); letter-spacing: 0.32em; }
          18% { opacity: 1; transform: none; } 78% { opacity: 1; } 100% { opacity: 0; letter-spacing: 0.14em; } }
        .assetmap-intro-text { animation: assetmapIntro 5.2s ease-out forwards; }
      `}</style>
    </div>
  );
}
