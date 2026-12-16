/**
 * Asset-map snapshot contract.
 *
 * One document describes everything the asset map draws. The worker builds it
 * (`apps/worker/assetmap/snapshot.py`, Pydantic mirror in
 * `apps/worker/assetmap/models.py`) and `/api/asset-map` serves it.
 *
 * Honesty rules baked into the shape:
 *  - `basis` says where every live number comes from. Only "reported" values
 *    are published by an operator or exchange; everything else is derived and
 *    the UI must label it as an estimate.
 *  - A value that is not known is `null`, never 0.
 *
 * Units: MW for power, MWh for energy, tonnes for LNG, ISO-8601 UTC for time.
 */

export type AreaCode = "HK" | "TH" | "TK" | "CB" | "HR" | "KS" | "CG" | "SK" | "KY" | "OK";

export type AssetKind =
  | "nuclear"
  | "coal"
  | "gas"
  | "oil"
  | "hydro"
  | "pumped_hydro"
  | "solar"
  | "wind_onshore"
  | "wind_offshore"
  | "geothermal"
  | "biomass"
  | "battery"
  | "other";

/** Registry lifecycle status (from the plant registry, not live). */
export type RegistryStatus = "operating" | "construction" | "mothballed";

/** Where a live number comes from. */
export type Basis =
  /** Published for this exact unit/plant/terminal by its operator or the exchange. */
  | "reported"
  /** Area-level reported output shared across assets (pro rata to available capacity). */
  | "allocated"
  /** Computed from a model with stated assumptions. */
  | "modelled";

/** Live operating state from the exchange's outage disclosure (HJKS). */
export type LiveState = "available" | "derated" | "planned_outage" | "forced_outage";

export type UnitLive = {
  state: LiveState;
  /** Capacity not available because of a stop or derate, MW. Null when a
   *  derate was published without an amount. */
  unavailable_mw: number | null;
  /** Outage or derate start, as published. */
  since: string | null;
  /** Expected return date (YYYY-MM-DD) when published. */
  expected_return: string | null;
  /** Operator's stated cause, original Japanese text. */
  reason: string | null;
  /** When the exchange record was last updated. */
  updated_at: string | null;
};

export type AssetUnit = {
  /** Unit label as published by the exchange, e.g. "1号機". */
  name: string;
  capacity_mw: number;
  /** null when the unit is not covered by outage disclosure. */
  live: UnitLive | null;
};

export type Asset = {
  /** Stable id: registry location id, e.g. "L100000405151". */
  id: string;
  name: string;
  name_ja: string | null;
  kind: AssetKind;
  /** Grid area; null when it could not be determined. "OK" = Okinawa (no JEPX area). */
  area: AreaCode | null;
  status: RegistryStatus;
  capacity_mw: number;
  lat: number;
  lon: number;
  /** Registry's own statement about the coordinates. */
  location_accuracy: "exact" | "approximate";
  owner: string | null;
  prefecture: string | null;
  start_year: number | null;
  /** True when the plant was matched to the exchange's outage disclosure. */
  disclosed: boolean;
  /** Units, present for disclosed plants. */
  units: AssetUnit[];
  /** Capacity currently available (capacity minus disclosed stops/derates), MW; null if not disclosed. */
  available_mw: number | null;
  /** Best estimate of current output, MW (negative = pumping/charging); null when unknown. */
  output_mw: number | null;
  output_basis: Basis | null;
  /** Storage only: modelled fill, 0..1; null when unknown. */
  fill: number | null;
  fill_basis: Basis | null;
};

export type AreaFuelOutput = {
  /** nuclear | lng | coal | oil | other_thermal | hydro | geothermal | biomass | solar | wind | pumped | battery | interconnector | other */
  fuel: string;
  /** Reported by the area's grid operator for `slot_start`. Signed for pumped/battery/interconnector. */
  output_mw: number;
};

export type AreaLive = {
  code: AreaCode;
  name: string;
  name_ja: string;
  /** Start of the latest reported half-hour, or null when the operator's file had no usable data. */
  slot_start: string | null;
  demand_mw: number | null;
  by_fuel: AreaFuelOutput[];
  solar_curtailed_mw: number | null;
  wind_curtailed_mw: number | null;
  /** Share of reported thermal/nuclear/hydro output that could be attributed to disclosed units. */
  attributed_share: number | null;
  storage: {
    pumped_net_mw: number | null;
    battery_net_mw: number | null;
    /** Position of modelled stored energy within its trailing range, 0..1. */
    pumped_fill: number | null;
    battery_fill: number | null;
    fill_window_days: number;
  };
  /** LNG burnt for power in this area right now, tonnes per hour (modelled from reported LNG output). */
  lng_burn_t_per_h: number | null;
};

export type LngTerminal = {
  id: string;
  name: string;
  name_ja: string | null;
  area: AreaCode | null;
  lat: number;
  lon: number;
  location_accuracy: "exact" | "approximate";
  owner: string | null;
  status: RegistryStatus;
  /** Regasification capacity, million tonnes per year; null when the registry has none. */
  capacity_mtpa: number | null;
  /** Estimated send-out for power generation, tonnes per hour; always an allocation. */
  sendout_t_per_h: number | null;
  sendout_basis: Basis | null;
};

export type LngNational = {
  /** Weekly stock held by the large power utilities, as published. */
  stock: { week_ending: string; tonnes: number }[];
  stock_source_updated: string | null;
  /** Sum of area burn, tonnes per hour (modelled). */
  burn_t_per_h: number | null;
  /** Stock change plus modelled burn over the latest full week, tonnes (modelled). */
  implied_arrivals_t_per_week: number | null;
  assumptions: { tonnes_lng_per_mwh: number; note: string };
};

export type SourceNote = {
  id: string;
  label: string;
  url: string;
  licence: string;
  /** When this source's data was current, as far as the source states. */
  as_of: string | null;
  /** What was derived or edited, for attribution rules that require saying so. */
  processing: string | null;
};

export type AssetMapSnapshot = {
  schema_version: 1;
  generated_at: string;
  /** "database" in production; "local-snapshot" while the tables are not migrated yet. */
  served_from: "database" | "local-snapshot";
  areas: AreaLive[];
  assets: Asset[];
  lng: { terminals: LngTerminal[]; national: LngNational };
  sources: SourceNote[];
  /** Coverage facts the UI states plainly (e.g. disclosed units that could not be placed). */
  coverage: {
    assets_total: number;
    disclosed_units_total: number;
    disclosed_units_placed: number;
    unplaced_units: { area: string; plant: string; unit: string; capacity_mw: number; kind: string }[];
    notes: string[];
  };
};
