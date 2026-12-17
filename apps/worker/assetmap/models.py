"""Pydantic mirror of `apps/web/src/lib/assetmap/types.ts` (AssetMapSnapshot).

Field names, optionality and literal sets match the TypeScript contract one to
one. Every model forbids extra fields so drift between the two shows up as a
validation error, not as silently ignored data. Serialise with
`model_dump(mode="json")`.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict

AreaCode = Literal["HK", "TH", "TK", "CB", "HR", "KS", "CG", "SK", "KY", "OK"]

AssetKind = Literal[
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
]

RegistryStatus = Literal["operating", "construction", "mothballed"]
Basis = Literal["reported", "allocated", "modelled"]
LiveState = Literal["available", "derated", "planned_outage", "forced_outage"]
LocationAccuracy = Literal["exact", "approximate"]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class UnitLive(_Strict):
    state: LiveState
    unavailable_mw: float | None
    since: str | None
    expected_return: str | None
    reason: str | None
    updated_at: str | None


class AssetUnit(_Strict):
    name: str
    capacity_mw: float
    live: UnitLive | None


class Asset(_Strict):
    id: str
    name: str
    name_ja: str | None
    kind: AssetKind
    area: AreaCode | None
    status: RegistryStatus
    capacity_mw: float
    lat: float
    lon: float
    location_accuracy: LocationAccuracy
    owner: str | None
    prefecture: str | None
    start_year: int | None
    disclosed: bool
    units: list[AssetUnit]
    available_mw: float | None
    output_mw: float | None
    output_basis: Basis | None
    fill: float | None
    fill_basis: Basis | None


class AreaFuelOutput(_Strict):
    fuel: str
    output_mw: float


class AreaStorage(_Strict):
    pumped_net_mw: float | None
    battery_net_mw: float | None
    pumped_fill: float | None
    battery_fill: float | None
    fill_window_days: float


class AreaLive(_Strict):
    code: AreaCode
    name: str
    name_ja: str
    slot_start: str | None
    demand_mw: float | None
    by_fuel: list[AreaFuelOutput]
    solar_curtailed_mw: float | None
    wind_curtailed_mw: float | None
    attributed_share: float | None
    storage: AreaStorage
    lng_burn_t_per_h: float | None


class LngTerminal(_Strict):
    id: str
    name: str
    name_ja: str | None
    area: AreaCode | None
    lat: float
    lon: float
    location_accuracy: LocationAccuracy
    owner: str | None
    status: RegistryStatus
    capacity_mtpa: float | None
    sendout_t_per_h: float | None
    sendout_basis: Basis | None


class LngStockWeek(_Strict):
    week_ending: str
    tonnes: float


class LngAssumptions(_Strict):
    tonnes_lng_per_mwh: float
    note: str


class LngNational(_Strict):
    stock: list[LngStockWeek]
    stock_source_updated: str | None
    burn_t_per_h: float | None
    implied_arrivals_t_per_week: float | None
    assumptions: LngAssumptions


class LngBlock(_Strict):
    terminals: list[LngTerminal]
    national: LngNational


class SourceNote(_Strict):
    id: str
    label: str
    url: str
    licence: str
    as_of: str | None
    processing: str | None


class UnplacedUnit(_Strict):
    area: str
    plant: str
    unit: str
    capacity_mw: float
    kind: str


class Coverage(_Strict):
    assets_total: int
    disclosed_units_total: int
    disclosed_units_placed: int
    unplaced_units: list[UnplacedUnit]
    notes: list[str]


class AssetMapSnapshot(_Strict):
    schema_version: Literal[1]
    generated_at: str
    served_from: Literal["database", "local-snapshot"]
    areas: list[AreaLive]
    assets: list[Asset]
    lng: LngBlock
    sources: list[SourceNote]
    coverage: Coverage
