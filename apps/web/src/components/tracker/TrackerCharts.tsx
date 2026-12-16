"use client";

/**
 * Window performance charts: cumulative net with daily bars, expected vs
 * realised daily net, and gross-to-net cost bridge. All values are the
 * worker's stored daily rows / rolling_60d sums; the cumulative line is a
 * running sum of those stored daily nets for display only.
 */

import { useMemo } from "react";
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip as ReTooltip,
  XAxis,
  YAxis,
} from "recharts";

import type { DailyRow, Rolling60d } from "@/lib/tracker/schema";
import { DASH, fmtJpy, fmtJpyAxis } from "@/lib/tracker/strings";

import { CHART, LegendSwatch, Panel, useTrackerStrings } from "./primitives";

const mmdd = (d: string) => d.slice(5);

/**
 * Domains for two y-axes whose zero lines sit at the same height: both get
 * the larger negative share of their span.
 */
function alignedDomains(a: number[], b: number[]): [[number, number], [number, number]] {
  const span = (xs: number[]) => {
    const lo = Math.min(0, ...xs);
    const hi = Math.max(0, ...xs);
    return hi - lo > 0 ? { lo, hi } : { lo: -1, hi: 1 };
  };
  const sa = span(a);
  const sb = span(b);
  const neg = Math.min(0.95, Math.max(-sa.lo / (sa.hi - sa.lo), -sb.lo / (sb.hi - sb.lo)));
  const fit = ({ lo, hi }: { lo: number; hi: number }): [number, number] => {
    // total range R with -lo' = neg*R and hi' = (1-neg)*R, covering both lo and hi
    const r = Math.max(hi / (1 - neg), neg > 0 ? -lo / neg : 0);
    return [-neg * r, (1 - neg) * r];
  };
  return [fit(sa), fit(sb)];
}

export function CumulativeChart({ daily }: { daily: DailyRow[] }) {
  const { s, lang } = useTrackerStrings();
  const data = useMemo(() => {
    let cum = 0;
    return daily.map((d) => {
      cum += d.net_pnl_jpy;
      return { date: d.delivery_date, label: mmdd(d.delivery_date), net: d.net_pnl_jpy, cum, missed: d.status === "missed" };
    });
  }, [daily]);
  const [cumDomain, dayDomain] = useMemo(
    () => alignedDomains(data.map((d) => d.cum), data.map((d) => d.net)),
    [data],
  );
  return (
    <Panel
      title={s.cumTitle}
      description={s.cumSub}
      actions={
        <>
          <LegendSwatch color={CHART.blue} label={`${s.cumNet} (${s.axisLeft})`} dashed />
          <LegendSwatch color={CHART.pos} label={`${s.dailyNet} (${s.axisRight})`} />
        </>
      }
    >
      <div className="h-[260px] w-full">
        <ResponsiveContainer width="100%" height="100%" initialDimension={CHART.initialDimension}>
          <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={CHART.grid} strokeDasharray="3 3" />
            <XAxis dataKey="label" tick={CHART.tick} minTickGap={16} />
            <YAxis yAxisId="cum" domain={cumDomain} tick={CHART.tick} width={52} tickFormatter={(v) => fmtJpyAxis(Number(v), lang)} />
            <YAxis
              yAxisId="day"
              domain={dayDomain}
              orientation="right"
              tick={CHART.tick}
              width={48}
              tickFormatter={(v) => fmtJpyAxis(Number(v), lang)}
            />
            <ReferenceLine yAxisId="cum" y={0} stroke={CHART.muted} />
            <ReTooltip
              {...CHART.tooltip}
              labelFormatter={(_, p) => String(p?.[0]?.payload?.date ?? "")}
              formatter={(v, name) => [fmtJpy(Number(v), lang, { signed: true }), String(name)]}
            />
            <Bar yAxisId="day" dataKey="net" name={s.dailyNet} fillOpacity={0.75} isAnimationActive={false}>
              {data.map((d) => (
                <Cell key={d.date} fill={d.missed ? CHART.muted : d.net >= 0 ? CHART.pos : CHART.neg} />
              ))}
            </Bar>
            <Line
              yAxisId="cum"
              type="monotone"
              dataKey="cum"
              name={s.cumNet}
              stroke={CHART.blue}
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </Panel>
  );
}

export function ExpectedVsRealisedChart({ daily }: { daily: DailyRow[] }) {
  const { s, lang } = useTrackerStrings();
  const data = useMemo(
    () =>
      daily.map((d) => ({
        date: d.delivery_date,
        label: mmdd(d.delivery_date),
        realised: d.status === "settled" ? d.net_pnl_jpy : null,
        expected: d.expected_net_pnl_jpy,
      })),
    [daily],
  );
  return (
    <Panel
      title={s.expTitle}
      description={s.expSub}
      actions={
        <>
          <LegendSwatch color={CHART.amber} label={s.expected} dashed />
          <LegendSwatch color={CHART.pos} label={s.realised} />
        </>
      }
    >
      <div className="h-[260px] w-full">
        <ResponsiveContainer width="100%" height="100%" initialDimension={CHART.initialDimension}>
          <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={CHART.grid} strokeDasharray="3 3" />
            <XAxis dataKey="label" tick={CHART.tick} minTickGap={16} />
            <YAxis tick={CHART.tick} width={52} tickFormatter={(v) => fmtJpyAxis(Number(v), lang)} />
            <ReferenceLine y={0} stroke={CHART.muted} />
            <ReTooltip
              {...CHART.tooltip}
              labelFormatter={(_, p) => String(p?.[0]?.payload?.date ?? "")}
              formatter={(v, name) => [v == null ? DASH : fmtJpy(Number(v), lang, { signed: true }), String(name)]}
            />
            <Bar dataKey="realised" name={s.realised} isAnimationActive={false}>
              {data.map((d) => (
                <Cell key={d.date} fill={(d.realised ?? 0) >= 0 ? CHART.pos : CHART.neg} />
              ))}
            </Bar>
            <Line
              type="monotone"
              dataKey="expected"
              name={s.expected}
              stroke={CHART.amber}
              strokeWidth={1.5}
              strokeDasharray="4 3"
              dot={{ r: 1.5 }}
              connectNulls={false}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </Panel>
  );
}

export function CostBridgeChart({ rolling }: { rolling: Rolling60d | null }) {
  const { s, lang } = useTrackerStrings();
  const g = rolling?.gross_pnl_sum ?? null;
  const f = rolling?.fee_sum ?? null;
  const i = rolling?.impact_sum ?? null;
  const d = rolling?.degradation_sum ?? null;
  const n = rolling?.net_pnl_sum ?? null;
  const complete = g !== null && f !== null && i !== null && d !== null && n !== null;

  const steps = complete
    ? (() => {
        const a = g - f;
        const b = a - i;
        const c = b - d;
        const span = (x: number, y: number): [number, number] => [Math.min(x, y), Math.max(x, y)];
        return [
          { key: "gross", label: s.gross, range: span(0, g), value: g, color: g >= 0 ? CHART.pos : CHART.neg },
          { key: "fee", label: s.fees, range: span(g, a), value: -f, color: CHART.neg },
          { key: "impact", label: s.impact, range: span(a, b), value: -i, color: CHART.neg },
          { key: "deg", label: s.degradation, range: span(b, c), value: -d, color: CHART.neg },
          { key: "net", label: s.net, range: span(0, n), value: n, color: CHART.blue },
        ];
      })()
    : [];

  return (
    <Panel title={s.costTitle} description={s.costSub}>
      {!complete ? (
        <p className="text-sm text-muted-foreground">{DASH}</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,220px)]">
          <div className="h-[220px] w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%" initialDimension={CHART.initialDimension}>
              <ComposedChart data={steps} layout="vertical" margin={{ top: 4, right: 12, bottom: 0, left: 0 }}>
                <CartesianGrid stroke={CHART.grid} strokeDasharray="3 3" horizontal={false} />
                <XAxis type="number" tick={CHART.tick} tickFormatter={(v) => fmtJpyAxis(Number(v), lang)} />
                <YAxis type="category" dataKey="label" tick={CHART.tick} width={100} interval={0} />
                <ReferenceLine x={0} stroke={CHART.muted} />
                <Bar dataKey="range" barSize={22} isAnimationActive={false}>
                  {steps.map((x) => (
                    <Cell key={x.key} fill={x.color} />
                  ))}
                </Bar>
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <dl className="grid content-start gap-1.5 text-xs">
            {steps.map((x) => (
              <div key={x.key} className="flex items-baseline justify-between gap-3 border-b border-foreground/5 pb-1">
                <dt className="text-muted-foreground">{x.label}</dt>
                <dd className={`font-mono tabular-nums ${x.key === "net" ? "font-semibold text-foreground" : ""}`}>
                  {fmtJpy(x.value, lang, { signed: x.key !== "gross" && x.key !== "net" })}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </Panel>
  );
}
