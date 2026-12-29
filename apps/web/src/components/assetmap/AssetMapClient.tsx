"use client";

/**
 * Asset map: WebGL scene (lib/assetmap/scene.ts) plus floating DOM chrome.
 * Loaded client-only through AssetMap.tsx. Fills its parent.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { ageMinutes, areaByCode, fmtTimeJst, freshness } from "@/lib/assetmap/model";
import { AssetMapScene, webglAvailable, type CameraInfo, type PickResult } from "@/lib/assetmap/scene";
import { assetMapSnapshotSchema } from "@/lib/assetmap/schema";
import { STRINGS } from "@/lib/assetmap/strings";
import type { AreaCode, AssetKind, AssetMapSnapshot } from "@/lib/assetmap/types";

import { AssetList, buildRows, type ListRow } from "./AssetList";
import {
  BottomControls,
  HoverTooltip,
  IconButton,
  IntroOverlay,
  LayerPanel,
  Legend,
  OffscreenBadges,
  PANEL,
  type KindStat,
} from "./chrome";
import { AreaPanel, AssetPanel, SourcesPanel, TerminalPanel } from "./panels";

const REFRESH_MS = 5 * 60 * 1000;

/** One-line attribution: distinct publishers, full detail in the sources panel. */
function attributionShort(snap: AssetMapSnapshot): string {
  const names = snap.sources.map((x) => x.label.split(/[,:(（]/)[0]!.trim());
  return Array.from(new Set(names)).join(" · ");
}
const INTRO_KEY = "assetmap.intro.seen";

type LoadState =
  | { status: "loading" }
  | { status: "ready" }
  | { status: "unavailable"; detail: string }
  | { status: "error"; detail: string };

type Selection =
  | { type: "asset"; id: string }
  | { type: "terminal"; id: string }
  | { type: "area"; code: AreaCode }
  | { type: "sources" }
  | null;

export default function AssetMapClient() {
  const { lang } = useLanguage();
  const s = STRINGS[lang];

  const rootRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<AssetMapScene | null>(null);
  const langRef = useRef(lang);
  langRef.current = lang;

  const [snapshot, setSnapshot] = useState<AssetMapSnapshot | null>(null);
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [webgl, setWebgl] = useState<boolean | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [intro, setIntro] = useState(false);
  const [cam, setCam] = useState<CameraInfo | null>(null);
  const [hover, setHover] = useState<{ pick: NonNullable<PickResult>; x: number; y: number } | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [listOpen, setListOpen] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [visibleKinds, setVisibleKinds] = useState<Set<AssetKind>>(() => new Set());
  const [hiddenKinds, setHiddenKinds] = useState<Set<AssetKind>>(() => new Set());
  const [showTerminals, setShowTerminals] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [size, setSize] = useState({ w: 0, h: 0 });

  // ---------- data ----------

  // ETag of the snapshot on screen. `cache: "no-cache"` lets the browser
  // revalidate with it, so an unchanged snapshot costs a 304, not a download.
  const etagRef = useRef<string | null>(null);

  const fetchSnapshot = useCallback(async (signal: AbortSignal) => {
    try {
      const res = await fetch("/api/asset-map", { signal, cache: "no-cache" });
      const etag = res.ok ? res.headers.get("etag") : null;
      if (etag && etag === etagRef.current) {
        void res.body?.cancel();
        return; // same snapshot as the one already shown
      }
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const detail =
          json && typeof json === "object" && "detail" in json && typeof json.detail === "string"
            ? json.detail
            : `HTTP ${res.status}`;
        setLoad((prev) =>
          prev.status === "ready"
            ? prev
            : res.status === 503
              ? { status: "unavailable", detail }
              : { status: "error", detail },
        );
        return;
      }
      const parsed = assetMapSnapshotSchema.safeParse(json);
      if (!parsed.success) {
        setLoad((prev) => (prev.status === "ready" ? prev : { status: "error", detail: "Snapshot failed validation." }));
        return;
      }
      etagRef.current = etag;
      setSnapshot(parsed.data);
      setLoad({ status: "ready" });
    } catch (e) {
      if (signal.aborted) return;
      setLoad((prev) =>
        prev.status === "ready" ? prev : { status: "error", detail: e instanceof Error ? e.message : String(e) },
      );
    }
  }, []);

  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    void fetchSnapshot(ctrl.signal);
    const t = setInterval(() => void fetchSnapshot(ctrl.signal), REFRESH_MS);
    return () => {
      ctrl.abort();
      clearInterval(t);
    };
  }, [fetchSnapshot, reloadKey]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  // ---------- scene lifecycle ----------

  useEffect(() => {
    const host = hostRef.current;
    const root = rootRef.current;
    if (!host || !root) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setReducedMotion(reduced);
    const wide = root.clientWidth >= 1280;
    setLayersOpen(wide);
    if (!webglAvailable()) {
      setWebgl(false);
      return;
    }
    let scene: AssetMapScene;
    try {
      scene = new AssetMapScene(host, {
        reducedMotion: reduced,
        lang: langRef.current,
        // The layers panel starts open on wide screens (282 px + margin):
        // frame Japan beside it instead of underneath it.
        leftInsetPx: wide ? 300 : 0,
        // Title block above, scale bar and freshness line below (phone layout).
        topInsetPx: 52,
        bottomInsetPx: 100,
        onCamera: setCam,
        onIntroEnd: () => {
          setIntro(false);
          try {
            window.sessionStorage.setItem(INTRO_KEY, "1");
          } catch {
            /* ignore */
          }
        },
      });
    } catch {
      setWebgl(false);
      return;
    }
    sceneRef.current = scene;
    setWebgl(true);
    if (process.env.NODE_ENV !== "production") {
      (window as unknown as Record<string, unknown>).__assetMapScene = scene;
    }

    // Mark the intro as seen only once it has ended, so a dev StrictMode
    // double mount (or a quick unmount) does not swallow it.
    let seen = false;
    try {
      seen = window.sessionStorage.getItem(INTRO_KEY) === "1";
    } catch {
      /* storage unavailable: play once per mount */
    }
    if (!reduced && !seen) {
      setIntro(true);
      scene.playIntro();
    }

    const ro = new ResizeObserver(() => setSize({ w: root.clientWidth, h: root.clientHeight }));
    ro.observe(root);
    setSize({ w: root.clientWidth, h: root.clientHeight });

    return () => {
      ro.disconnect();
      setIntro(false);
      scene.dispose();
      sceneRef.current = null;
      if (process.env.NODE_ENV !== "production") {
        delete (window as unknown as Record<string, unknown>).__assetMapScene;
      }
    };
  }, []);

  useEffect(() => {
    if (snapshot) sceneRef.current?.setSnapshot(snapshot);
  }, [snapshot, webgl]);

  useEffect(() => {
    sceneRef.current?.setLang(lang);
  }, [lang]);

  const kindStats = useMemo(() => {
    const m = new Map<AssetKind, KindStat>();
    for (const a of snapshot?.assets ?? []) {
      const st = m.get(a.kind) ?? { count: 0, mw: 0 };
      st.count++;
      st.mw += a.capacity_mw;
      m.set(a.kind, st);
    }
    return m;
  }, [snapshot]);

  useEffect(() => {
    setVisibleKinds(new Set(Array.from(kindStats.keys()).filter((k) => !hiddenKinds.has(k))));
  }, [kindStats, hiddenKinds]);

  useEffect(() => {
    sceneRef.current?.setVisibility(visibleKinds, showTerminals);
  }, [visibleKinds, showTerminals, webgl]);

  useEffect(() => {
    sceneRef.current?.setSelected(selection?.type === "asset" ? selection.id : null);
  }, [selection, snapshot]);

  useEffect(() => {
    sceneRef.current?.setHover(hover?.pick.type === "asset" ? hover.pick.asset.id : null);
  }, [hover]);

  // ---------- fullscreen ----------

  useEffect(() => {
    const on = () => setFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  const toggleFullscreen = () => {
    const root = rootRef.current;
    if (!root) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void root.requestFullscreen?.().catch(() => undefined);
  };

  // ---------- pointer ----------

  const down = useRef<{ x: number; y: number } | null>(null);
  const hoverRaf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(hoverRaf.current), []);

  const localXY = (e: ReactPointerEvent) => {
    const r = rootRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onPointerDown = (e: ReactPointerEvent) => {
    down.current = { x: e.clientX, y: e.clientY };
    if (intro) sceneRef.current?.skipIntro();
    setHover(null);
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    if (e.buttons || e.pointerType === "touch" || !sceneRef.current) return;
    const cx = e.clientX;
    const cy = e.clientY;
    const { x, y } = localXY(e);
    cancelAnimationFrame(hoverRaf.current);
    hoverRaf.current = requestAnimationFrame(() => {
      const p = sceneRef.current?.pick(cx, cy) ?? null;
      setHover(p ? { pick: p, x, y } : null);
    });
  };
  const onPointerUp = (e: ReactPointerEvent) => {
    const d = down.current;
    down.current = null;
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
    const p = sceneRef.current?.pick(e.clientX, e.clientY) ?? null;
    if (!p) setSelection(null);
    else if (p.type === "asset") setSelection({ type: "asset", id: p.asset.id });
    else if (p.type === "terminal") setSelection({ type: "terminal", id: p.terminal.id });
    else setSelection({ type: "area", code: p.code });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (intro) sceneRef.current?.skipIntro();
      else if (listOpen) setListOpen(false);
      else setSelection(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [intro, listOpen]);

  // ---------- derived ----------

  const assetsById = useMemo(() => new Map((snapshot?.assets ?? []).map((a) => [a.id, a])), [snapshot]);
  const terminalsById = useMemo(() => new Map((snapshot?.lng.terminals ?? []).map((t) => [t.id, t])), [snapshot]);
  const areas = useMemo(() => (snapshot ? areaByCode(snapshot) : new Map()), [snapshot]);
  const rows = useMemo(() => (snapshot ? buildRows(snapshot, s, lang) : []), [snapshot, s, lang]);
  const fresh = useMemo(() => (snapshot ? freshness(snapshot) : null), [snapshot]);
  const registryOnly = useMemo(
    () =>
      !!snapshot &&
      snapshot.areas.every((a) => a.slot_start === null) &&
      snapshot.assets.every((a) => a.output_mw === null && a.units.every((u) => u.live === null)),
    [snapshot],
  );

  const freshnessLine = fresh
    ? s.freshness(
        fmtTimeJst(fresh.gridSlot, true, s.dateLocale),
        ageMinutes(fresh.gridSlot, now),
        fmtTimeJst(fresh.outageUpdated, true, s.dateLocale),
      )
    : null;

  const onPickRow = (r: ListRow) => {
    if (r.type === "asset") {
      setSelection({ type: "asset", id: r.id });
      // Make sure the asset's layer is visible before flying to it.
      const a = assetsById.get(r.id);
      if (a && hiddenKinds.has(a.kind)) {
        setHiddenKinds((p) => {
          const n = new Set(p);
          n.delete(a.kind);
          return n;
        });
      }
      sceneRef.current?.flyToAsset(r.id);
    } else {
      setSelection({ type: "terminal", id: r.id });
    }
    if (size.w < 640) setListOpen(false);
  };

  const selectedAsset = selection?.type === "asset" ? assetsById.get(selection.id) : undefined;
  const selectedTerminal = selection?.type === "terminal" ? terminalsById.get(selection.id) : undefined;
  const openSources = () => setSelection({ type: "sources" });
  const compact = size.w > 0 && size.w < 640;

  return (
    <div
      ref={rootRef}
      className="relative h-full min-h-[420px] w-full select-none overflow-hidden bg-[#1e252d] font-sans text-[#e8ecf1]"
    >
      {/* Canvas host: the scene appends its canvas here. */}
      <div
        ref={hostRef}
        className="absolute inset-0"
        style={{ cursor: hover ? "pointer" : "grab" }}
        role="img"
        aria-label={`${s.title}. ${s.subtitle}. ${s.allAssets}: ${rows.length}.`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => setHover(null)}
      />

      {/* Title */}
      <div className="pointer-events-none absolute inset-x-0 top-3 z-20 flex flex-col items-center px-[92px] text-center sm:px-24">
        <h1 className="text-[12px] font-semibold uppercase tracking-[0.2em] text-white sm:text-[15px] sm:tracking-[0.42em]">{s.title}</h1>
        <p className="mt-0.5 hidden text-[11px] tracking-[0.12em] text-[#aab4c0] sm:block">
          {s.subtitle}
          {snapshot?.served_from === "local-snapshot" && (
            <span className="ml-2 rounded-sm border border-white/15 px-1 text-[10px] uppercase">{s.servedFromLocal}</span>
          )}
        </p>
      </div>

      {/* Top-left: layers */}
      <div className="absolute left-2 top-2 z-20 sm:left-3 sm:top-3">
        <div className={`${PANEL} overflow-hidden ${layersOpen ? "w-[min(282px,calc(100vw-16px))]" : "w-auto"}`}>
          <button
            type="button"
            onClick={() => setLayersOpen((v) => !v)}
            aria-expanded={layersOpen}
            className="flex w-full items-center gap-2 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#dfe5ec] hover:bg-white/5"
          >
            <svg viewBox="0 0 16 16" className="h-4 w-4" aria-hidden>
              <path d="M8 2l6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3" fill="none" stroke="currentColor" strokeWidth="1.2" />
            </svg>
            <span className={`flex-1 text-left ${layersOpen ? "" : "max-sm:sr-only"}`}>{s.layers}</span>
            <span aria-hidden className={`transition-transform ${layersOpen ? "rotate-180" : ""}`}>
              ▾
            </span>
          </button>
          {layersOpen && (
            <div className="max-h-[min(60vh,520px)] overflow-y-auto border-t border-white/10 px-1.5 py-1.5">
              <LayerPanel
                s={s}
                stats={kindStats}
                visible={visibleKinds}
                onToggle={(k) =>
                  setHiddenKinds((p) => {
                    const n = new Set(p);
                    if (n.has(k)) n.delete(k);
                    else n.add(k);
                    return n;
                  })
                }
                terminals={snapshot?.lng.terminals.length ?? 0}
                showTerminals={showTerminals}
                onToggleTerminals={() => setShowTerminals((v) => !v)}
              />
              <div className="mt-2 border-t border-white/10 px-2 pb-1 pt-2">
                <Legend s={s} />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Top-right: info + fullscreen */}
      <div className={`${PANEL} absolute right-2 top-2 z-20 flex gap-0.5 p-0.5 sm:right-3 sm:top-3`}>
        <IconButton label={s.info} onClick={openSources} pressed={selection?.type === "sources"}>
          <svg viewBox="0 0 20 20" className="h-[18px] w-[18px]" aria-hidden>
            <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="1.3" />
            <path d="M10 9v5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            <circle cx="10" cy="6.2" r="1" fill="currentColor" />
          </svg>
        </IconButton>
        <IconButton label={fullscreen ? s.exitFullscreen : s.fullscreen} onClick={toggleFullscreen} pressed={fullscreen}>
          <svg viewBox="0 0 20 20" className="h-[18px] w-[18px]" aria-hidden>
            {fullscreen ? (
              <path d="M7 3v4H3M13 3v4h4M7 17v-4H3M13 17v-4h4" fill="none" stroke="currentColor" strokeWidth="1.4" />
            ) : (
              <path d="M3 7V3h4M17 7V3h-4M3 13v4h4M17 13v4h-4" fill="none" stroke="currentColor" strokeWidth="1.4" />
            )}
          </svg>
        </IconButton>
      </div>

      {webgl && !intro && (
        <OffscreenBadges cam={cam} s={s} onGo={(id) => sceneRef.current?.flyToAsset(id)} />
      )}

      {/* Bottom-centre controls */}
      {!intro && (
        <div className="pointer-events-none absolute inset-x-0 bottom-2 z-20 flex justify-center sm:bottom-3">
          <BottomControls
            s={s}
            cam={webgl ? cam : null}
            listOpen={listOpen}
            onReset={() => {
              setSelection(null);
              sceneRef.current?.resetView();
            }}
            onList={() => setListOpen((v) => !v)}
          />
        </div>
      )}

      {/* Freshness + always-visible attribution */}
      {!intro && (
        <div
          className={`pointer-events-none absolute z-10 text-[11px] leading-snug text-[#aab4c0] ${
            compact
              ? "inset-x-2 bottom-[58px] rounded-md bg-[#1b222b]/70 px-2 py-1 text-center backdrop-blur-sm"
              : "bottom-3 left-3 max-w-[calc(50%-190px)] rounded-md bg-[#1b222b]/70 px-2.5 py-1.5 backdrop-blur-sm"
          }`}
        >
          {freshnessLine && <div className={compact ? "truncate" : ""}>{freshnessLine}</div>}
          {registryOnly && <div className="text-[#e2c4a8]">{s.noLiveData}</div>}
          <button
            type="button"
            onClick={openSources}
            title={snapshot ? snapshot.sources.map((x) => `${x.label} (${x.licence})`).join("\n") : undefined}
            className="pointer-events-auto mt-0.5 block max-w-full truncate text-left underline decoration-white/30 underline-offset-2 hover:text-[#e8ecf1]"
          >
            {s.sourcesAndAttribution}
            {snapshot ? ` (${snapshot.sources.length}): ${attributionShort(snapshot)}` : ""}
          </button>
        </div>
      )}

      {hover && !listOpen && !compact && (
        <HoverTooltip
          pick={hover.pick}
          x={hover.x}
          y={hover.y}
          s={s}
          lang={lang}
          areas={areas}
          bounds={size}
        />
      )}

      {/* Panels */}
      {snapshot && selectedAsset && (
        <AssetPanel
          asset={selectedAsset}
          s={s}
          lang={lang}
          snapshot={snapshot}
          onClose={() => setSelection(null)}
          onOpenSources={openSources}
        />
      )}
      {snapshot && selectedTerminal && (
        <TerminalPanel
          terminal={selectedTerminal}
          s={s}
          lang={lang}
          snapshot={snapshot}
          onClose={() => setSelection(null)}
          onOpenSources={openSources}
        />
      )}
      {snapshot && selection?.type === "area" && (
        <AreaPanel
          area={areas.get(selection.code)}
          code={selection.code}
          s={s}
          lang={lang}
          now={now}
          snapshot={snapshot}
          onClose={() => setSelection(null)}
          onOpenSources={openSources}
        />
      )}
      {selection?.type === "sources" && (
        <SourcesPanel s={s} lang={lang} snapshot={snapshot} onClose={() => setSelection(null)} />
      )}

      {listOpen && snapshot && <AssetList
          rows={rows}
          s={s}
          docked={selection !== null}
          onClose={() => setListOpen(false)}
          onPick={onPickRow}
        />}

      {/* Loading / empty / error / no-WebGL states */}
      {load.status === "loading" && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center" aria-live="polite">
          <div className={`${PANEL} flex w-[260px] flex-col gap-2 px-4 py-3`}>
            <div className="text-[12px] tracking-[0.12em] text-[#c5cdd6]">{s.loading}</div>
            <div className="h-2 w-full animate-pulse rounded bg-white/10" />
            <div className="h-2 w-2/3 animate-pulse rounded bg-white/10" />
          </div>
        </div>
      )}
      {(load.status === "unavailable" || load.status === "error") && (
        <div className="absolute inset-0 z-30 flex items-center justify-center p-4">
          <div className={`${PANEL} max-w-[420px] px-5 py-4`} role="alert">
            <h2 className="text-[15px] font-semibold">{s.noSnapshot}</h2>
            <p className="mt-1 text-[13px] text-[#c5cdd6]">{s.noSnapshotDetail}</p>
            <p className="mt-2 break-words font-mono text-[11px] text-[#8e99a6]">{load.detail}</p>
            <button
              type="button"
              onClick={() => {
                setLoad({ status: "loading" });
                setReloadKey((k) => k + 1);
              }}
              className="mt-3 rounded-md border border-white/15 px-3 py-1.5 text-[12px] hover:bg-white/10"
            >
              {s.retry}
            </button>
          </div>
        </div>
      )}
      {webgl === false && (
        <div className="absolute inset-0 z-20 flex items-center justify-center p-4">
          <div className={`${PANEL} max-w-[420px] px-5 py-4`} role="alert">
            <h2 className="text-[15px] font-semibold">{s.webglUnavailable}</h2>
            <p className="mt-1 text-[13px] text-[#c5cdd6]">{s.webglUnavailableDetail}</p>
            <button
              type="button"
              onClick={() => setListOpen(true)}
              className="mt-3 rounded-md border border-white/15 px-3 py-1.5 text-[12px] hover:bg-white/10"
            >
              {s.openList}
            </button>
          </div>
        </div>
      )}

      {intro && !reducedMotion && <IntroOverlay s={s} onSkip={() => sceneRef.current?.skipIntro()} />}
    </div>
  );
}
