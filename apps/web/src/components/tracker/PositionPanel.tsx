"use client";

/**
 * One delivery day's schedule: 48 JST slots, charge below zero / discharge
 * above (MWh, grid side) over the forecast price curve; for a settled day the
 * published area prices are drawn too.
 */

import { useMemo } from "react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip as ReTooltip,
  XAxis,
  YAxis,
} from "recharts";

import { jstDateTime, slotLabel } from "@/lib/tracker/jst";
import type { DailyRow, PositionWithLegs } from "@/lib/tracker/schema";
import { DASH, fmtJpy, fmtNum } from "@/lib/tracker/strings";

import { CHART, LegendSwatch, Panel, useTrackerStrings } from "./primitives";

/** Tick every two hours (JST); Recharts drops any that would overlap. */
const HOUR_TICKS = Array.from({ length: 12 }, (_, i) => slotLabel(i * 4 + 1));

export function PositionPanel({
  position,
  kind,
  realisedPrices,
  daily,
}: {
  position: PositionWithLegs;
  kind: "open" | "settled";
  realisedPrices?: (number | null)[];
  daily?: DailyRow | null;
}) {
  const { s, lang } = useTrackerStrings();

  const data = useMemo(() => {
    const rows = Array.from({ length: 48 }, (_, i) => ({
      slot: i + 1,
      label: slotLabel(i + 1),
      charge: 0,
      discharge: 0,
      fcst: position.forecast_prices_jpy_kwh?.[i] ?? null,
      real: realisedPrices?.[i] ?? null,
    }));
    for (const leg of position.legs) {
      const r = rows[leg.slot_index - 1];
      if (!r) continue;
      if (leg.side === "buy") r.charge -= leg.volume_mwh;
      else r.discharge += leg.volume_mwh;
    }
    return rows;
  }, [position, realisedPrices]);

  const chargeMwh = position.legs.filter((l) => l.side === "buy").reduce((a, l) => a + l.volume_mwh, 0);
  const dischargeMwh = position.legs.filter((l) => l.side === "sell").reduce((a, l) => a + l.volume_mwh, 0);
  const hasReal = kind === "settled" && data.some((d) => d.real !== null);

  return (
    <Panel
      title={kind === "open" ? s.openTitle(position.delivery_date) : s.settledTitle(position.delivery_date)}
      description={kind === "open" ? s.openSub : s.settledSub}
    >
      <dl className="mb-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-3 lg:grid-cols-6">
        <Fact label={`${s.decidedAt} (JST)`} value={jstDateTime(position.decided_at)} mono />
        <Fact label={`${s.gateAt} (JST)`} value={jstDateTime(position.gate_closure_at)} mono />
        <Fact label={`${s.charge} MWh`} value={fmtNum(chargeMwh, 1)} mono />
        <Fact label={`${s.discharge} MWh`} value={fmtNum(dischargeMwh, 1)} mono />
        <Fact label={s.expectedNet} value={fmtJpy(position.expected_net_pnl_jpy, lang, { signed: true })} mono />
        {kind === "settled" && (
          <Fact
            label={s.realisedNet}
            value={daily ? fmtJpy(daily.net_pnl_jpy, lang, { signed: true }) : DASH}
            mono
            tone={daily ? (daily.net_pnl_jpy >= 0 ? "pos" : "neg") : undefined}
          />
        )}
      </dl>

      {position.status === "missed" ? (
        <p className="text-sm text-amber-500">{s.missedDay(position.miss_reason ?? DASH)}</p>
      ) : (
        <>
          {position.legs.length === 0 && <p className="mb-2 text-xs text-muted-foreground">{s.noLegs}</p>}
          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%" initialDimension={CHART.initialDimension}>
              <ComposedChart data={data} margin={{ top: 8, right: 0, bottom: 0, left: 0 }} stackOffset="sign">
                <CartesianGrid stroke={CHART.grid} strokeDasharray="3 3" />
                <XAxis dataKey="label" tick={CHART.tick} ticks={HOUR_TICKS} interval="preserveStartEnd" minTickGap={6} />
                <YAxis
                  yAxisId="mwh"
                  tick={CHART.tick}
                  width={40}
                  tickFormatter={(v) => `${Math.round(Number(v))}`}
                  label={{ value: "MWh", angle: -90, position: "insideLeft", fill: "#a3a3a3", fontSize: 10 }}
                />
                <YAxis
                  yAxisId="px"
                  orientation="right"
                  tick={CHART.tick}
                  width={40}
                  tickFormatter={(v) => `${Number(v).toFixed(0)}`}
                  label={{ value: "¥/kWh", angle: 90, position: "insideRight", fill: "#a3a3a3", fontSize: 10 }}
                />
                <ReferenceLine yAxisId="mwh" y={0} stroke={CHART.muted} />
                <ReTooltip
                  {...CHART.tooltip}
                  labelFormatter={(l) => `${String(l)} JST`}
                  formatter={(v, name) => {
                    if (v == null) return [DASH, String(name)];
                    const n = Number(v);
                    if (name === s.forecastPrice || name === s.realisedPrice) return [`¥${n.toFixed(2)}/kWh`, String(name)];
                    return [`${Math.abs(n).toFixed(2)} MWh`, String(name)];
                  }}
                />
                <Bar yAxisId="mwh" dataKey="charge" name={s.charge} stackId="mwh" fill={CHART.charge} isAnimationActive={false} />
                <Bar yAxisId="mwh" dataKey="discharge" name={s.discharge} stackId="mwh" fill={CHART.discharge} isAnimationActive={false} />
                <Line
                  yAxisId="px"
                  type="monotone"
                  dataKey="fcst"
                  name={s.forecastPrice}
                  stroke={CHART.blue}
                  strokeWidth={1.75}
                  strokeDasharray={hasReal ? "4 3" : undefined}
                  dot={false}
                  isAnimationActive={false}
                />
                {hasReal && (
                  <Line
                    yAxisId="px"
                    type="monotone"
                    dataKey="real"
                    name={s.realisedPrice}
                    stroke={CHART.amber}
                    strokeWidth={2}
                    dot={false}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <LegendSwatch color={CHART.charge} label={`${s.charge} (−)`} />
            <LegendSwatch color={CHART.discharge} label={`${s.discharge} (+)`} />
            <LegendSwatch color={CHART.blue} label={s.forecastPrice} dashed />
            {hasReal && <LegendSwatch color={CHART.amber} label={s.realisedPrice} />}
            <span className="ml-auto text-muted-foreground">{s.slotAxis}</span>
          </div>
        </>
      )}
    </Panel>
  );
}

function Fact({
  label,
  value,
  mono,
  tone,
}: {
  label: string;
  value: string;
  mono?: boolean;
  tone?: "pos" | "neg";
}) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-muted-foreground">{label}</dt>
      <dd
        className={`${mono ? "font-mono tabular-nums" : ""} ${
          tone === "pos" ? "text-emerald-400" : tone === "neg" ? "text-red-400" : "text-foreground"
        }`}
      >
        {value}
      </dd>
    </div>
  );
}
