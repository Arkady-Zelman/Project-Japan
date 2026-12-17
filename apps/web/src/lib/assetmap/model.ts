/**
 * Pure helpers shared by the scene and the DOM chrome: kind palette, derived
 * plant state, freshness, number/time formatting (times always JST).
 */

import type { AreaCode, AreaLive, Asset, AssetKind, AssetMapSnapshot, Basis } from "./types";

export const KIND_ORDER: readonly AssetKind[] = [
  "nuclear",
  "gas",
  "coal",
  "oil",
  "hydro",
  "pumped_hydro",
  "battery",
  "solar",
  "wind_onshore",
  "wind_offshore",
  "geothermal",
  "biomass",
  "other",
];

/** Restrained palette anchored on the reference's peach for thermal. */
export const KIND_COLOR: Record<AssetKind, string> = {
  gas: "#f6c39a",
  coal: "#c8785a",
  oil: "#b5807f",
  nuclear: "#f3ead2",
  hydro: "#a9c4dc",
  pumped_hydro: "#8fb3d6",
  battery: "#b9b4e0",
  solar: "#e8d48f",
  wind_onshore: "#a9d8c2",
  wind_offshore: "#8fcfc0",
  geothermal: "#93b48a",
  biomass: "#a3b87e",
  other: "#a7a29c",
};

export const STORAGE_KINDS: ReadonlySet<AssetKind> = new Set<AssetKind>(["pumped_hydro", "battery"]);

/** Fuel codes in AreaLive.by_fuel, in stacked-bar order (gas and coal adjacent). */
export const FUEL_ORDER = [
  "nuclear",
  "lng",
  "coal",
  "oil",
  "other_thermal",
  "hydro",
  "pumped",
  "battery",
  "geothermal",
  "biomass",
  "solar",
  "wind",
  "interconnector",
  "other",
] as const;

export const FUEL_COLOR: Record<string, string> = {
  nuclear: KIND_COLOR.nuclear,
  lng: KIND_COLOR.gas,
  coal: KIND_COLOR.coal,
  oil: KIND_COLOR.oil,
  other_thermal: "#d9a98c",
  hydro: KIND_COLOR.hydro,
  pumped: KIND_COLOR.pumped_hydro,
  battery: KIND_COLOR.battery,
  geothermal: KIND_COLOR.geothermal,
  biomass: KIND_COLOR.biomass,
  solar: KIND_COLOR.solar,
  wind: KIND_COLOR.wind_onshore,
  interconnector: "#7c8a9c",
  other: KIND_COLOR.other,
};

export type PlantState =
  | "running"
  | "pumping"
  | "derated"
  | "planned_outage"
  | "forced_outage"
  | "not_disclosed"
  | "construction"
  | "mothballed";

/** One state per plant, from registry status and disclosed unit states. */
export function plantState(a: Asset): PlantState {
  if (a.status === "construction") return "construction";
  if (a.status === "mothballed") return "mothballed";
  const live = a.units.map((u) => u.live).filter((l): l is NonNullable<typeof l> => l !== null);
  if (a.output_mw !== null && a.output_mw < 0) return "pumping";
  if (live.length === 0) return "not_disclosed";
  const allDown = live.length === a.units.length && (a.available_mw ?? 1) <= 0;
  if (allDown || live.every((l) => l.state === "planned_outage" || l.state === "forced_outage")) {
    return live.some((l) => l.state === "forced_outage") ? "forced_outage" : "planned_outage";
  }
  if (live.some((l) => l.state !== "available")) return "derated";
  return "running";
}

export function isStopped(s: PlantState): boolean {
  return s === "planned_outage" || s === "forced_outage";
}

export function isEstimate(b: Basis | null): boolean {
  return b !== null && b !== "reported";
}

/** Latest outage-record update across disclosed units. */
export function latestUnitUpdate(a: Asset): string | null {
  let best: string | null = null;
  for (const u of a.units) {
    const t = u.live?.updated_at ?? null;
    if (t && (!best || t > best)) best = t;
  }
  return best;
}

export type Freshness = {
  gridSlot: string | null;
  outageUpdated: string | null;
  generatedAt: string;
};

export function freshness(s: AssetMapSnapshot): Freshness {
  let grid: string | null = null;
  for (const a of s.areas) if (a.slot_start && (!grid || a.slot_start > grid)) grid = a.slot_start;
  let outage: string | null = null;
  for (const a of s.assets) {
    const t = latestUnitUpdate(a);
    if (t && (!outage || t > outage)) outage = t;
  }
  if (!outage) {
    const src = s.sources.find((x) => /hjks|outage/i.test(x.id));
    outage = src?.as_of ?? null;
  }
  return { gridSlot: grid, outageUpdated: outage, generatedAt: s.generated_at };
}

export function areaByCode(s: AssetMapSnapshot): Map<AreaCode, AreaLive> {
  return new Map(s.areas.map((a) => [a.code, a]));
}

// ---------- formatting ----------

const JST = "Asia/Tokyo";

export function fmtTimeJst(iso: string | null, withDate = false, locale = "en-GB"): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const opts: Intl.DateTimeFormatOptions = {
    timeZone: JST,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    ...(withDate ? { month: "short", day: "numeric" } : {}),
  };
  return new Intl.DateTimeFormat(locale, opts).format(d);
}

export function fmtDateJst(iso: string | null): string | null {
  if (!iso) return null;
  // Date-only strings (YYYY-MM-DD) are shown verbatim.
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: JST,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

export function ageMinutes(iso: string | null, now: number): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : Math.max(0, Math.round((now - t) / 60000));
}

export function fmtMw(mw: number | null, digits?: number): string {
  if (mw === null) return "—";
  const abs = Math.abs(mw);
  const d = digits ?? (abs >= 100 ? 0 : abs >= 10 ? 1 : 2);
  return `${mw.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: 0 })} MW`;
}

export function fmtGw(mw: number): string {
  return mw >= 1000
    ? `${(mw / 1000).toLocaleString("en-US", { maximumFractionDigits: 1 })} GW`
    : `${Math.round(mw).toLocaleString("en-US")} MW`;
}

export function fmtPct(x: number | null): string {
  return x === null ? "—" : `${Math.round(x * 100)}%`;
}

export function displayName(a: { name: string; name_ja: string | null }, lang: "en" | "ja"): string {
  return lang === "ja" && a.name_ja ? a.name_ja : a.name;
}
