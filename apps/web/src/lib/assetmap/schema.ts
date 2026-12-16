/**
 * zod mirror of `types.ts` (the AssetMapSnapshot contract). Keep in step:
 * the `satisfies`-style assertion at the bottom fails typecheck when the two
 * drift apart.
 */

import { z } from "zod";

import type { AssetMapSnapshot } from "./types";

export const areaCodeSchema = z.enum(["HK", "TH", "TK", "CB", "HR", "KS", "CG", "SK", "KY", "OK"]);

export const assetKindSchema = z.enum([
  "nuclear",
  "coal",
  "gas",
  "oil",
  "hydro",
  "pumped_hydro",
  "solar",
  "wind_onshore",
  "wind_offshore",
  "geothermal",
  "biomass",
  "battery",
  "other",
]);

const registryStatusSchema = z.enum(["operating", "construction", "mothballed"]);
const basisSchema = z.enum(["reported", "allocated", "modelled"]);
const liveStateSchema = z.enum(["available", "derated", "planned_outage", "forced_outage"]);
const accuracySchema = z.enum(["exact", "approximate"]);

const unitLiveSchema = z.object({
  state: liveStateSchema,
  unavailable_mw: z.number().nullable(),
  since: z.string().nullable(),
  expected_return: z.string().nullable(),
  reason: z.string().nullable(),
  updated_at: z.string().nullable(),
});

const assetUnitSchema = z.object({
  name: z.string(),
  capacity_mw: z.number(),
  live: unitLiveSchema.nullable(),
});

const assetSchema = z.object({
  id: z.string(),
  name: z.string(),
  name_ja: z.string().nullable(),
  kind: assetKindSchema,
  area: areaCodeSchema.nullable(),
  status: registryStatusSchema,
  capacity_mw: z.number(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  location_accuracy: accuracySchema,
  owner: z.string().nullable(),
  prefecture: z.string().nullable(),
  start_year: z.number().nullable(),
  disclosed: z.boolean(),
  units: z.array(assetUnitSchema),
  available_mw: z.number().nullable(),
  output_mw: z.number().nullable(),
  output_basis: basisSchema.nullable(),
  fill: z.number().nullable(),
  fill_basis: basisSchema.nullable(),
});

const areaLiveSchema = z.object({
  code: areaCodeSchema,
  name: z.string(),
  name_ja: z.string(),
  slot_start: z.string().nullable(),
  demand_mw: z.number().nullable(),
  by_fuel: z.array(z.object({ fuel: z.string(), output_mw: z.number() })),
  solar_curtailed_mw: z.number().nullable(),
  wind_curtailed_mw: z.number().nullable(),
  attributed_share: z.number().nullable(),
  storage: z.object({
    pumped_net_mw: z.number().nullable(),
    battery_net_mw: z.number().nullable(),
    pumped_fill: z.number().nullable(),
    battery_fill: z.number().nullable(),
    fill_window_days: z.number(),
  }),
  lng_burn_t_per_h: z.number().nullable(),
});

const lngTerminalSchema = z.object({
  id: z.string(),
  name: z.string(),
  name_ja: z.string().nullable(),
  area: areaCodeSchema.nullable(),
  lat: z.number(),
  lon: z.number(),
  location_accuracy: accuracySchema,
  owner: z.string().nullable(),
  status: registryStatusSchema,
  capacity_mtpa: z.number().nullable(),
  sendout_t_per_h: z.number().nullable(),
  sendout_basis: basisSchema.nullable(),
});

const lngNationalSchema = z.object({
  stock: z.array(z.object({ week_ending: z.string(), tonnes: z.number() })),
  stock_source_updated: z.string().nullable(),
  burn_t_per_h: z.number().nullable(),
  implied_arrivals_t_per_week: z.number().nullable(),
  assumptions: z.object({ tonnes_lng_per_mwh: z.number(), note: z.string() }),
});

const sourceNoteSchema = z.object({
  id: z.string(),
  label: z.string(),
  url: z.string(),
  licence: z.string(),
  as_of: z.string().nullable(),
  processing: z.string().nullable(),
});

export const assetMapSnapshotSchema = z.object({
  schema_version: z.literal(1),
  generated_at: z.string(),
  served_from: z.enum(["database", "local-snapshot"]),
  areas: z.array(areaLiveSchema),
  assets: z.array(assetSchema),
  lng: z.object({ terminals: z.array(lngTerminalSchema), national: lngNationalSchema }),
  sources: z.array(sourceNoteSchema),
  coverage: z.object({
    assets_total: z.number(),
    disclosed_units_total: z.number(),
    disclosed_units_placed: z.number(),
    unplaced_units: z.array(
      z.object({
        area: z.string(),
        plant: z.string(),
        unit: z.string(),
        capacity_mw: z.number(),
        kind: z.string(),
      }),
    ),
    notes: z.array(z.string()),
  }),
});

// Compile-time drift check in both directions.
type Parsed = z.infer<typeof assetMapSnapshotSchema>;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _schemaMatchesContract: Same<Parsed, AssetMapSnapshot> = true;
void _schemaMatchesContract;
