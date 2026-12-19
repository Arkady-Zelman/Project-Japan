"use client";

/**
 * Shared bits for the tracker panels: the panel shell (same look as the
 * StrategyTab panels), fixture marking, chart styling and the strings hook.
 */

import { createContext, useContext } from "react";

import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { TRACKER_STRINGS } from "@/lib/tracker/strings";
import { cn } from "@/lib/utils";

export const FixtureContext = createContext(false);

export function useTrackerStrings() {
  const { lang } = useLanguage();
  return { s: TRACKER_STRINGS[lang], lang };
}

/** Small amber tag shown on every panel and tile when the document is a fixture. */
export function FixtureTag({ className }: { className?: string }) {
  const fixture = useContext(FixtureContext);
  const { s } = useTrackerStrings();
  if (!fixture) return null;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-black",
        className,
      )}
    >
      {s.fixtureTag}
    </span>
  );
}

export function Panel({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  const fixture = useContext(FixtureContext);
  return (
    <section
      className={cn(
        "min-w-0 rounded-xl bg-card p-4 ring-1 ring-foreground/10",
        fixture && "ring-2 ring-amber-500/70",
        className,
      )}
    >
      <header className="mb-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 space-y-0.5">
          <h3 className="flex flex-wrap items-center gap-2 text-base font-medium">
            {title}
            <FixtureTag />
          </h3>
          {description && <p className="text-xs text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-3 text-xs">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

export const CHART = {
  grid: "#262626",
  tick: { fontSize: 10, fill: "#a3a3a3" },
  tooltip: {
    contentStyle: { background: "#0a0a0a", border: "1px solid #262626", fontSize: 12 },
    labelStyle: { color: "#fafafa" },
  },
  pos: "#10b981",
  neg: "#ef4444",
  blue: "#3b82f6",
  amber: "#f59e0b",
  charge: "#22c55e",
  discharge: "#dc2626",
  muted: "#737373",
  /** Avoids Recharts' "width(-1)" warning on the first, unmeasured render. */
  initialDimension: { width: 320, height: 200 },
} as const;

export function LegendSwatch({ color, label, dashed }: { color: string; label: string; dashed?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-muted-foreground">
      {dashed ? (
        <span className="inline-block w-4 border-t-2 border-dashed" style={{ borderColor: color }} />
      ) : (
        <span className="inline-block size-2.5 rounded-sm" style={{ background: color }} />
      )}
      {label}
    </span>
  );
}
