"use client";

/**
 * Tab-bar shell for /dashboard. Opens on Assets (the asset map), then Balance
 * (the regional supply-demand map, formerly "Map"), and lazy-loads the
 * remaining heavy chart panels (Forecast / Stack / Regime / Health) only on
 * tab activation. URL state in `?tab=...&area=...` so deep links work.
 *
 * The hero metric strip + Balance tab both consume `useRealtimeRegionalBalance`
 * for system-wide and per-region data, so 30-minute refresh + Realtime apply
 * across the page.
 */

import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { JapanRegionalMap, type Metric } from "@/components/dashboard/JapanRegionalMap";
import { RegionDetail } from "@/components/dashboard/RegionDetail";
import { StrategyTab } from "@/components/dashboard/StrategyTab";
import { ComputeRunsTable } from "@/components/dashboard/ComputeRunsTable";
import {
  CronHealthStrip,
  type CronRun,
} from "@/components/dashboard/CronHealthStrip";
import { MetricCard } from "@/components/ui/metric-card";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { AssetMethodology } from "@/components/assetmap/AssetMethodology";
import { TabBar, type TabBarItem } from "@/components/ui/tab-bar";
import { useRealtimeRegionalBalance } from "@/hooks/useRealtimeRegionalBalance";
import type { RegionCode } from "@/lib/japan-region-paths";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

import type { DataSpan, LatestRun } from "@/components/dashboard/types";

const ForecastPanel = dynamic(
  () => import("@/components/dashboard/ForecastPanel").then((m) => m.ForecastPanel),
  { ssr: false, loading: () => <Skeleton className="h-[420px] w-full" /> },
);
const StackInspector = dynamic(
  () => import("@/components/dashboard/StackInspector").then((m) => m.StackInspector),
  { ssr: false, loading: () => <Skeleton className="h-[500px] w-full" /> },
);
const RegimePanel = dynamic(
  () => import("@/components/dashboard/RegimePanel").then((m) => m.RegimePanel),
  { ssr: false, loading: () => <Skeleton className="h-[360px] w-full" /> },
);
const TrackerTab = dynamic(
  () => import("@/components/tracker/TrackerTab").then((m) => m.TrackerTab),
  { ssr: false, loading: () => <Skeleton className="h-[420px] w-full" /> },
);
// WebGL scene (three.js): loaded only when the Assets tab is opened.
const AssetMap = dynamic(
  () => import("@/components/assetmap/AssetMap").then((m) => m.AssetMap),
  { ssr: false, loading: () => <Skeleton className="h-full w-full" /> },
);

const TAB_IDS = [
  "assets",
  "balance",
  "strategy",
  "tracker",
  "forecast",
  "stack",
  "regime",
  "health",
] as const;
type TabId = (typeof TAB_IDS)[number];
const DEFAULT_TAB: TabId = "assets";
// Links from before the rename (?tab=map) still open the Balance tab.
const TAB_ALIASES: Record<string, TabId> = { map: "balance" };

function parseTab(raw: string | null): TabId {
  if (raw == null) return DEFAULT_TAB;
  const id = TAB_ALIASES[raw] ?? raw;
  return (TAB_IDS as readonly string[]).includes(id) ? (id as TabId) : DEFAULT_TAB;
}

const INGEST_KINDS = [
  "ingest_jepx_prices",
  "ingest_demand",
  "ingest_generation_mix",
  "ingest_weather",
  "ingest_fx",
  "ingest_fuel_prices",
  "ingest_holidays",
];
const MODEL_KINDS = [
  "regime_calibrate",
  "regime_infer",
  "regime_validate",
  "vlstm_train",
  "forecast_inference",
];
const COMPUTE_KINDS = ["stack_build", "lsm_valuation", "backtest"];
const ALL_KINDS = [...INGEST_KINDS, ...MODEL_KINDS, ...COMPUTE_KINDS];

export function DashboardClient({
  latestRuns,
  dataSpans,
  recentRuns,
}: {
  latestRuns: LatestRun[];
  dataSpans: DataSpan[];
  recentRuns: CronRun[];
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t } = useLanguage();

  const TABS: ReadonlyArray<TabBarItem<TabId>> = useMemo(
    () => [
      { value: "assets", label: t("tab.assets") },
      { value: "balance", label: t("tab.balance") },
      { value: "strategy", label: t("tab.strategy") },
      { value: "tracker", label: t("tab.tracker") },
      { value: "forecast", label: t("tab.forecast") },
      { value: "stack", label: t("tab.stack") },
      { value: "regime", label: t("tab.regime") },
      { value: "health", label: t("tab.health") },
    ],
    [t],
  );

  const tab = parseTab(searchParams.get("tab"));
  const areaParam = searchParams.get("area");
  const [selectedRegion, setSelectedRegion] = useState<RegionCode | null>(
    (areaParam as RegionCode | null) ?? null,
  );
  const [metric, setMetric] = useState<Metric>("vre_share");

  const { rows, slotStart, loading, error, refresh, fetchedAt } = useRealtimeRegionalBalance();

  const systemTotals = useMemo(() => {
    let totalDemand = 0;
    let totalGen = 0;
    let totalVre = 0;
    let tokyoPrice: number | null = null;
    for (const r of rows) {
      if (r.demand_mw != null) totalDemand += r.demand_mw;
      totalGen += r.total_gen_mw;
      totalVre += r.vre_share * r.total_gen_mw;
      if (r.code === "TK") tokyoPrice = r.price_jpy_kwh;
    }
    const sysVreShare = totalGen > 0 ? totalVre / totalGen : 0;
    return { totalDemand, totalGen, sysVreShare, tokyoPrice };
  }, [rows]);

  const setTab = useCallback(
    (next: TabId) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set("tab", next);
      router.replace(`/dashboard?${params.toString()}`);
    },
    [router, searchParams],
  );

  const setRegion = useCallback(
    (next: RegionCode | null) => {
      setSelectedRegion(next);
      const params = new URLSearchParams(searchParams.toString());
      if (next) params.set("area", next);
      else params.delete("area");
      router.replace(`/dashboard?${params.toString()}`);
    },
    [router, searchParams],
  );

  const selectedRow = useMemo(
    () => rows.find((r) => r.code === selectedRegion) ?? null,
    [rows, selectedRegion],
  );

  // The asset map takes the wheel for zooming, so the page cannot be scrolled
  // from on top of it. Opening the tab therefore brings the whole map into
  // view (it is sized to the viewport below the header and the tab bar).
  // The cards above the tabs finish loading after the first paint and move
  // the map, so the position is re-applied while the page height is still
  // changing: for three seconds at most, and never after the user's own input.
  // The three seconds run from the first frame the browser draws, because a
  // page opened in a background tab draws nothing until it is shown.
  const assetsRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (tab !== "assets") return;
    let live = true;
    let timeout = 0;
    const bring = () => {
      if (live) assetsRef.current?.scrollIntoView({ block: "end" });
    };
    const stop = () => {
      live = false;
    };
    const inputs = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    for (const type of inputs) window.addEventListener(type, stop, { passive: true });
    const frame = window.requestAnimationFrame(() => {
      bring();
      timeout = window.setTimeout(stop, 3000);
    });
    const observer = new ResizeObserver(bring);
    observer.observe(document.body);
    return () => {
      live = false;
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
      observer.disconnect();
      for (const type of inputs) window.removeEventListener(type, stop);
    };
  }, [tab]);

  return (
    <main className="mx-auto w-full max-w-[1600px] px-6 py-10">
      <PageHeader
        title={t("dashboard.title")}
        description={t("dashboard.description")}
        actions={
          <>
            <span className="text-xs text-muted-foreground">
              {fetchedAt
                ? `${t("dashboard.updatedPrefix")} ${fetchedAt.toISOString().slice(11, 19)} UTC`
                : "—"}
            </span>
            <button
              type="button"
              onClick={refresh}
              disabled={loading}
              className="inline-flex items-center gap-1 rounded-md border border-foreground/10 px-2 py-1 text-xs text-muted-foreground hover:bg-muted disabled:opacity-50"
            >
              <span className={loading ? "inline-block animate-spin" : "inline-block"}>↻</span>
              <span>{t("dashboard.refresh")}</span>
            </button>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide ${
                error
                  ? "bg-red-500/10 text-red-500"
                  : loading
                    ? "bg-amber-500/10 text-amber-500"
                    : rows.length === 0
                      ? "bg-muted text-muted-foreground"
                      : "bg-emerald-500/10 text-emerald-500"
              }`}
            >
              <span
                className={`inline-block size-1.5 rounded-full ${
                  error
                    ? "bg-red-500"
                    : loading
                      ? "bg-amber-500"
                      : rows.length === 0
                        ? "bg-muted-foreground"
                        : "bg-emerald-500"
                }`}
              />
              {error
                ? t("dashboard.status.error")
                : loading
                  ? t("dashboard.status.syncing")
                  : rows.length === 0
                    ? t("dashboard.status.noData")
                    : t("dashboard.status.live")}
            </span>
          </>
        }
        metrics={
          <>
            <MetricCard
              label={t("dashboard.metric.systemDemand")}
              value={systemTotals.totalDemand > 0 ? Math.round(systemTotals.totalDemand).toLocaleString() : "—"}
              unit="MW"
              hint={slotStart ? new Date(slotStart).toISOString().slice(0, 16).replace("T", " ") + " UTC" : undefined}
            />
            <MetricCard
              label={t("dashboard.metric.systemGen")}
              value={systemTotals.totalGen > 0 ? Math.round(systemTotals.totalGen).toLocaleString() : "—"}
              unit="MW"
            />
            <MetricCard
              label={t("dashboard.metric.systemVre")}
              value={(systemTotals.sysVreShare * 100).toFixed(0)}
              unit="%"
              tone="positive"
            />
            <MetricCard
              label={t("dashboard.metric.tokyoJepx")}
              value={systemTotals.tokyoPrice != null ? systemTotals.tokyoPrice.toFixed(2) : "—"}
              unit="¥/kWh"
            />
          </>
        }
      />

      {error && (
        <div className="mb-4 rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2 text-sm text-red-500">
          {t("dashboard.fetchFailed")} {error}
        </div>
      )}

      <TabBar value={tab} onValueChange={setTab} items={TABS}>
        {(active) => (
          <>
            {active === "balance" && (
              <div>
                <JapanRegionalMap
                  selected={selectedRegion}
                  onSelect={setRegion}
                  metric={metric}
                  onMetricChange={setMetric}
                />
                <RegionDetail
                  row={selectedRow}
                  metric={metric}
                  onClose={() => setRegion(null)}
                />
              </div>
            )}
            {active === "assets" && (
              <div
                ref={assetsRef}
                className="h-[calc(100dvh-8.5rem)] min-h-[480px] scroll-mb-3 overflow-hidden rounded-xl ring-1 ring-foreground/10"
              >
                <AssetMap />
              </div>
            )}
            {active === "assets" && <AssetMethodology />}
            {active === "strategy" && <StrategyTab />}
            {active === "tracker" && (
              <TrackerTab
                region={selectedRegion ?? "TK"}
                onRegionChange={(code) => setRegion(code as RegionCode)}
              />
            )}
            {active === "forecast" && <ForecastPanel />}
            {active === "stack" && <StackInspector />}
            {active === "regime" && <RegimePanel />}
            {active === "health" && (
              <div className="space-y-6">
                <CronHealthStrip runs={recentRuns} kinds={ALL_KINDS} />
                <ComputeRunsTable
                  title={t("compute.ingest")}
                  description={t("compute.ingest.description")}
                  kinds={INGEST_KINDS}
                  initialRuns={latestRuns}
                  dataSpans={dataSpans}
                />
                <ComputeRunsTable
                  title={t("compute.models")}
                  description={t("compute.models.description")}
                  kinds={MODEL_KINDS}
                  initialRuns={latestRuns}
                />
                <ComputeRunsTable
                  title={t("compute.compute")}
                  description={t("compute.compute.description")}
                  kinds={COMPUTE_KINDS}
                  initialRuns={latestRuns}
                />
              </div>
            )}
          </>
        )}
      </TabBar>
    </main>
  );
}
