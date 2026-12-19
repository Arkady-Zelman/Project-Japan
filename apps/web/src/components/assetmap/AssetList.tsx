"use client";

/**
 * "All assets" list: searchable, sortable, virtualised (fixed row height),
 * keyboard navigable. Also the non-visual alternative to the canvas.
 */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { KIND_COLOR, displayName, fmtMw, isEstimate, plantState } from "@/lib/assetmap/model";
import type { AssetMapStrings, Lang } from "@/lib/assetmap/strings";
import type { AssetMapSnapshot } from "@/lib/assetmap/types";

import { PANEL, PinGlyph } from "./chrome";

export type ListRow = {
  key: string;
  type: "asset" | "terminal";
  id: string;
  name: string;
  kindLabel: string;
  color: string | null;
  area: string;
  capacity: number; // MW for assets; Mt/yr for terminals (sorted after assets)
  capacityLabel: string;
  output: number | null;
  outputLabel: string;
  est: boolean;
  state: string;
  hay: string;
};

type SortKey = "name" | "kind" | "area" | "capacity" | "output";

const ROW_H = 40;

export function buildRows(snapshot: AssetMapSnapshot, s: AssetMapStrings, lang: Lang): ListRow[] {
  const rows: ListRow[] = snapshot.assets.map((a) => {
    const name = displayName(a, lang);
    return {
      key: `a:${a.id}`,
      type: "asset",
      id: a.id,
      name,
      kindLabel: s.kinds[a.kind],
      color: KIND_COLOR[a.kind],
      area: a.area ? s.areas[a.area] : "—",
      capacity: a.capacity_mw,
      capacityLabel: fmtMw(a.capacity_mw),
      output: a.output_mw,
      outputLabel: a.output_mw === null ? "—" : fmtMw(a.output_mw),
      est: isEstimate(a.output_basis),
      state: s.states[plantState(a)],
      hay: [a.name, a.name_ja, a.owner, a.prefecture, s.kinds[a.kind], a.area ? s.areas[a.area] : ""]
        .filter(Boolean)
        .join(" ")
        .toLowerCase(),
    };
  });
  for (const t of snapshot.lng.terminals) {
    rows.push({
      key: `t:${t.id}`,
      type: "terminal",
      id: t.id,
      name: displayName(t, lang),
      kindLabel: s.lngTerminal,
      color: null,
      area: t.area ? s.areas[t.area] : "—",
      capacity: -1,
      capacityLabel: t.capacity_mtpa === null ? "—" : `${t.capacity_mtpa} ${s.mtpa}`,
      output: t.sendout_t_per_h,
      outputLabel: t.sendout_t_per_h === null ? "—" : `${Math.round(t.sendout_t_per_h)} ${s.tPerH}`,
      est: t.sendout_t_per_h !== null,
      state: "",
      hay: [t.name, t.name_ja, t.owner, "lng", s.lngTerminal].filter(Boolean).join(" ").toLowerCase(),
    });
  }
  return rows;
}

export function AssetList({
  rows,
  s,
  onClose,
  onPick,
  docked = false,
}: {
  docked?: boolean;
  rows: ListRow[];
  s: AssetMapStrings;
  onClose: () => void;
  onPick: (row: ListRow) => void;
}) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "capacity", dir: -1 });
  const [active, setActive] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(400);
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const baseId = useId();

  const filtered = useMemo(() => {
    const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const out = terms.length ? rows.filter((r) => terms.every((t) => r.hay.includes(t))) : rows.slice();
    const { key, dir } = sort;
    out.sort((a, b) => {
      let c = 0;
      if (key === "name") c = a.name.localeCompare(b.name);
      else if (key === "kind") c = a.kindLabel.localeCompare(b.kindLabel) || b.capacity - a.capacity;
      else if (key === "area") c = a.area.localeCompare(b.area) || b.capacity - a.capacity;
      else if (key === "capacity") c = a.capacity - b.capacity;
      else {
        // Unknown output always sorts last.
        if (a.output === null && b.output === null) return b.capacity - a.capacity;
        if (a.output === null) return 1;
        if (b.output === null) return -1;
        c = a.output - b.output;
      }
      return c * dir;
    });
    return out;
  }, [rows, q, sort]);

  useEffect(() => setActive(0), [q, sort]);
  useEffect(() => searchRef.current?.focus(), []);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    setViewH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const ensureVisible = (i: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const top = i * ROW_H;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight;
  };

  const move = (i: number) => {
    const n = Math.max(0, Math.min(filtered.length - 1, i));
    setActive(n);
    ensureVisible(n);
  };

  const onKey = (e: KeyboardEvent) => {
    const page = Math.max(1, Math.floor(viewH / ROW_H) - 1);
    if (e.key === "ArrowDown") move(active + 1);
    else if (e.key === "ArrowUp") move(active - 1);
    else if (e.key === "PageDown") move(active + page);
    else if (e.key === "PageUp") move(active - page);
    else if (e.key === "Home" && e.target !== searchRef.current) move(0);
    else if (e.key === "End" && e.target !== searchRef.current) move(filtered.length - 1);
    else if (e.key === "Enter") {
      const r = filtered[active];
      if (r) onPick(r);
    } else if (e.key === "Escape") onClose();
    else return;
    e.preventDefault();
  };

  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - 6);
  const last = Math.min(filtered.length, Math.ceil((scrollTop + viewH) / ROW_H) + 6);
  const optId = (i: number) => `${baseId}-opt-${i}`;

  const header = (key: SortKey, label: string, cls: string) => {
    const on = sort.key === key;
    return (
      <button
        type="button"
        onClick={() => setSort((p) => ({ key, dir: p.key === key ? ((-p.dir) as 1 | -1) : key === "name" || key === "kind" || key === "area" ? 1 : -1 }))}
        aria-pressed={on}
        aria-label={on ? `${label} (${sort.dir === 1 ? "↑" : "↓"})` : label}
        className={`${cls} flex items-center gap-1 truncate text-left uppercase tracking-[0.12em] hover:text-[#e8ecf1] ${on ? "text-[#f6c39a]" : ""}`}
      >
        {label}
        {on && <span aria-hidden>{sort.dir === 1 ? "↑" : "↓"}</span>}
      </button>
    );
  };

  return (
    <section
      role="dialog"
      aria-label={s.allAssets}
      className={`${PANEL} pointer-events-auto absolute z-30 flex flex-col overflow-hidden
        inset-x-2 bottom-[68px] top-14
        ${
          docked
            ? "sm:inset-x-auto sm:left-3 sm:w-[min(640px,calc(100%-400px))]"
            : "sm:inset-x-auto sm:left-1/2 sm:w-[min(760px,calc(100%-24px))] sm:-translate-x-1/2"
        }`}
      onKeyDown={onKey}
    >
      <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2">
        <label className="sr-only" htmlFor={`${baseId}-q`}>
          {s.search}
        </label>
        <input
          id={`${baseId}-q`}
          ref={searchRef}
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={s.searchPlaceholder}
          role="combobox"
          aria-expanded="true"
          aria-controls={`${baseId}-list`}
          aria-activedescendant={filtered[active] ? optId(active) : undefined}
          className="h-9 min-w-0 flex-1 rounded-md border border-white/10 bg-black/25 px-3 text-[13px] text-[#e8ecf1] placeholder:text-[#7d8894] focus:border-[#f6c39a]/60 focus:outline-none"
        />
        <span className="hidden shrink-0 text-[12px] tabular-nums text-[#8e99a6] sm:inline" aria-live="polite">
          {s.rows(filtered.length)}
        </span>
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
      </div>
      <div className="grid grid-cols-[1fr_auto_auto] gap-2 border-b border-white/10 px-3 py-1.5 text-[10px] font-semibold text-[#8e99a6] sm:grid-cols-[1fr_130px_80px_90px_110px]">
        {header("name", s.colName, "")}
        {header("kind", s.colKind, "hidden sm:flex")}
        {header("area", s.colArea, "hidden sm:flex")}
        {header("capacity", s.colCapacity, "justify-end")}
        {header("output", s.colOutput, "justify-end")}
      </div>
      <div
        ref={scrollRef}
        id={`${baseId}-list`}
        role="listbox"
        aria-label={s.allAssets}
        tabIndex={-1}
        className="relative flex-1 overflow-y-auto"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        {filtered.length === 0 ? (
          <p className="px-4 py-6 text-[13px] text-[#aab4c0]">{s.noMatches}</p>
        ) : (
          <div style={{ height: filtered.length * ROW_H, position: "relative" }}>
            {filtered.slice(first, last).map((r, k) => {
              const i = first + k;
              const on = i === active;
              return (
                <div
                  key={r.key}
                  id={optId(i)}
                  role="option"
                  aria-selected={on}
                  aria-posinset={i + 1}
                  aria-setsize={filtered.length}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setActive(i);
                    onPick(r);
                  }}
                  className={`absolute inset-x-0 grid cursor-pointer grid-cols-[1fr_auto_auto] items-center gap-2 px-3 text-[13px] sm:grid-cols-[1fr_130px_80px_90px_110px] ${on ? "bg-white/10" : "hover:bg-white/5"}`}
                  style={{ top: i * ROW_H, height: ROW_H }}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {r.color ? (
                      <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-[2px]" style={{ background: r.color }} />
                    ) : (
                      <PinGlyph className="h-3 w-2.5 shrink-0" />
                    )}
                    <span className="truncate">{r.name}</span>
                  </span>
                  <span className="hidden truncate text-[12px] text-[#aab4c0] sm:block">{r.kindLabel}</span>
                  <span className="hidden truncate text-[12px] text-[#aab4c0] sm:block">{r.area}</span>
                  <span className="text-right tabular-nums text-[12px]">{r.capacityLabel}</span>
                  <span className="text-right tabular-nums text-[12px]">
                    {r.outputLabel}
                    {r.est && <span className="ml-1 text-[10px] uppercase text-[#f6c39a]">{s.est}</span>}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
