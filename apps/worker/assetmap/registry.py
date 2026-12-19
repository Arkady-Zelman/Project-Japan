"""Plant registry: GEM Global Integrated Power Tracker (Sept 2026, CC BY 4.0).

Source: third-party GeoParquet mirror of GEM's workbook on source.coop
(`portolan-mirrors/global-energy-monitor-catalog`). One row there is one unit
or phase; this module keeps Japan rows with status operating / construction /
mothballed, drops rows the mirror flags as TransitionZero- or wiki-solar-
sourced (non-CC-BY provenance), maps GEM type/technology/fuel to `AssetKind`
and aggregates units to one asset per (gem_location_id, kind).

Nothing here invents data: coordinates come from the row geometry, names and
owners are GEM's strings, capacity is the sum of kept unit capacities.
"""

from __future__ import annotations

import math
import re
import struct
from pathlib import Path
from typing import Literal

import httpx
import pyarrow as pa  # type: ignore[import-untyped, unused-ignore]
import pyarrow.parquet as pq  # type: ignore[import-untyped, unused-ignore]
from pydantic import BaseModel, ConfigDict

from common.retry import retry_transient

from .areas import USER_AGENT, area_for_prefecture, canonical_prefecture
from .models import AreaCode, AssetKind, LocationAccuracy, RegistryStatus

GIPT_URL = (
    "https://data.source.coop/portolan-mirrors/global-energy-monitor-catalog/"
    "energy-transition/power-plants/power-plants.parquet"
)
KEEP_STATUSES: tuple[RegistryStatus, ...] = ("operating", "construction", "mothballed")

_COLUMNS = [
    "type", "country_area", "plant_project_name", "plant_project_name_local",
    "unit_phase_name", "capacity_mw", "status", "start_year", "technology",
    "fuel_combustion_only", "fuel_classification_oil_gas_only", "owner_s",
    "location_accuracy", "subnational_unit_state_province",
    "major_area_prefecture_district", "gem_location_id", "gem_unit_phase_id",
    "transitionzero_sourced", "wikisolar_sourced", "geometry", "bbox",
]


class RegistryAsset(BaseModel):
    """One registry asset (units aggregated per location and kind)."""

    model_config = ConfigDict(extra="forbid")

    id: str
    location_id: str
    name: str
    name_ja: str | None
    local_names: list[str]
    kind: AssetKind
    prefecture: str | None
    area: AreaCode | None
    # "prefecture": from the registry's prefecture; "neighbours": inferred from
    # nearby registry assets (see `infer_missing_areas`); None: unknown.
    area_source: Literal["prefecture", "neighbours"] | None
    status: RegistryStatus
    capacity_mw: float
    operating_capacity_mw: float
    lat: float
    lon: float
    location_accuracy: LocationAccuracy
    owner: str | None
    start_year: int | None
    unit_count: int


class RegistryLoad(BaseModel):
    model_config = ConfigDict(extra="forbid")

    assets: list[RegistryAsset]
    rows_japan: int
    rows_kept: int
    rows_dropped_provenance: int
    rows_without_point: int
    assets_without_prefecture: int
    assets_area_from_neighbours: int
    assets_without_area: int


@retry_transient
def fetch_gipt_bytes(url: str = GIPT_URL) -> bytes:
    """Download the GIPT GeoParquet (about 12 MB)."""
    r = httpx.get(
        url, timeout=httpx.Timeout(30.0, read=300.0), headers={"User-Agent": USER_AGENT},
        follow_redirects=True,
    )
    r.raise_for_status()
    return r.content


def _wkb_point(b: bytes | None) -> tuple[float, float] | None:
    """(lon, lat) from a WKB point (2D, or ISO/EWKB Z variants); None otherwise."""
    if not b or len(b) < 21:
        return None
    order = "<" if b[0] == 1 else ">"
    (gtype,) = struct.unpack(order + "I", b[1:5])
    base = gtype & 0xFFFF
    if base % 1000 != 1:
        return None
    offset = 5 + (4 if gtype & 0x20000000 else 0)  # EWKB SRID flag
    x, y = struct.unpack(order + "dd", b[offset : offset + 16])
    if x != x or y != y:  # NaN
        return None
    return float(x), float(y)


def map_kind(gem_type: str, technology: str | None, fuel: str | None,
             fuel_class: str | None) -> AssetKind:
    """GEM type / technology / fuel columns → AssetKind.

    - hydropower: any technology mentioning "pumped storage" → pumped_hydro
      (includes GEM's one "conventional and pumped storage" unit), else hydro.
    - wind: technology starting "Offshore" → wind_offshore; Onshore and
      Unknown → wind_onshore.
    - oil/gas: the first fuel listed in `fuel_combustion_only` decides (GEM
      lists the primary fuel first): fossil gas → gas, fossil liquids → oil,
      coal → coal, industrial by-product gas (blast-furnace / coke-oven) →
      other. Without a fuel, `fuel_classification_oil_gas_only` decides
      (Oil → oil, Gas / LNG only → gas), else other.
    """
    t = (gem_type or "").strip().lower()
    tech = (technology or "").strip().lower()
    if t == "nuclear":
        return "nuclear"
    if t == "coal":
        return "coal"
    if t == "hydropower":
        return "pumped_hydro" if "pumped storage" in tech else "hydro"
    if t == "wind":
        return "wind_offshore" if tech.startswith("offshore") else "wind_onshore"
    if t == "utility-scale solar":
        return "solar"
    if t == "geothermal":
        return "geothermal"
    if t == "bioenergy":
        return "biomass"
    if t == "oil/gas":
        first = (fuel or "").split(",")[0].strip().lower()
        if first.startswith("fossil gas"):
            return "gas"
        if first.startswith("fossil liquids"):
            return "oil"
        if first.startswith("coal"):
            return "coal"
        if first.startswith("industrial by-product"):
            return "other"
        fc = (fuel_class or "").strip().lower()
        if fc == "oil":
            return "oil"
        if fc in ("gas", "lng only"):
            return "gas"
        return "other"
    return "other"


def _split_local(raw: str | None) -> list[str]:
    if not raw:
        return []
    parts = [p.strip() for p in str(raw).replace("、", ",").split(",")]
    return [p for p in parts if p and p.lower() != "nan"]


def _clean(v: object) -> str | None:
    if v is None:
        return None
    s = str(v).strip()
    return s if s and s.lower() != "nan" else None


_SOLE_OWNER_RE = re.compile(r"\s*\[100(?:\.0+)?%\]\s*$")


def clean_owner(v: object) -> str | None:
    """GEM's owner string. A sole owner's "[100%]" suffix says nothing and is
    dropped; shares of joint owners ("A [45%]; B [55%]") are kept as published."""
    s = _clean(v)
    if s is None or ";" in s:
        return s
    return _SOLE_OWNER_RE.sub("", s) or None


def read_gipt_table(source: Path | bytes) -> pa.Table:
    """Read the Japan rows of the GIPT parquet from a path or downloaded bytes."""
    src = pa.BufferReader(source) if isinstance(source, bytes) else str(source)
    return pq.read_table(src, columns=_COLUMNS, filters=[("country_area", "=", "Japan")])


def build_registry(table: pa.Table) -> RegistryLoad:
    """Filter, map and aggregate GIPT unit rows into assets."""
    rows = table.to_pylist()
    rows_japan = len(rows)
    groups: dict[tuple[str, AssetKind], list[dict]] = {}
    dropped_prov = 0
    no_point = 0
    kept = 0
    for r in rows:
        status = (r.get("status") or "").strip().lower()
        if status not in KEEP_STATUSES:
            continue
        if r.get("transitionzero_sourced") or r.get("wikisolar_sourced"):
            dropped_prov += 1
            continue
        pt = _wkb_point(r.get("geometry"))
        if pt is None:
            bb = r.get("bbox") or {}
            if bb.get("xmin") is not None and bb.get("xmin") == bb.get("xmax") \
                    and bb.get("ymin") == bb.get("ymax"):
                pt = (float(bb["xmin"]), float(bb["ymin"]))
        if pt is None:
            no_point += 1
            continue
        loc = _clean(r.get("gem_location_id"))
        if loc is None:
            continue
        kind = map_kind(r.get("type") or "", r.get("technology"),
                        r.get("fuel_combustion_only"), r.get("fuel_classification_oil_gas_only"))
        r["_pt"] = pt
        r["_status"] = status
        groups.setdefault((loc, kind), []).append(r)
        kept += 1

    kinds_per_loc: dict[str, int] = {}
    for loc, _kind in groups:
        kinds_per_loc[loc] = kinds_per_loc.get(loc, 0) + 1

    assets: list[RegistryAsset] = []
    no_pref = 0
    for (loc, kind), units in sorted(groups.items()):
        statuses = {u["_status"] for u in units}
        agg_status: RegistryStatus = (
            "operating" if "operating" in statuses
            else "construction" if "construction" in statuses else "mothballed"
        )
        cap = sum(float(u.get("capacity_mw") or 0.0) for u in units)
        op_cap = sum(float(u.get("capacity_mw") or 0.0) for u in units
                     if u["_status"] == "operating")
        first = next((u for u in units if u["_status"] == "operating"), units[0])
        pref = canonical_prefecture(first.get("subnational_unit_state_province")) or \
            canonical_prefecture(first.get("major_area_prefecture_district"))
        if pref is None:
            for u in units:
                pref = canonical_prefecture(u.get("subnational_unit_state_province")) or \
                    canonical_prefecture(u.get("major_area_prefecture_district"))
                if pref:
                    break
        area = area_for_prefecture(pref)
        if area is None:
            no_pref += 1
        local: list[str] = []
        for u in units:
            for n in _split_local(u.get("plant_project_name_local")):
                if n not in local:
                    local.append(n)
        name_ja = next((n for n in local if "発電所" in n), local[0] if local else None)
        accs = {(u.get("location_accuracy") or "").strip().lower() for u in units}
        acc: LocationAccuracy = "exact" if accs == {"exact"} else "approximate"
        years = [int(u["start_year"]) for u in units if u.get("start_year") is not None]
        assets.append(RegistryAsset(
            id=loc if kinds_per_loc[loc] == 1 else f"{loc}:{kind}",
            location_id=loc,
            name=_clean(first.get("plant_project_name")) or loc,
            name_ja=name_ja,
            local_names=local,
            kind=kind,
            prefecture=pref,
            area=area,
            area_source="prefecture" if area else None,
            status=agg_status,
            capacity_mw=round(cap, 3),
            operating_capacity_mw=round(op_cap, 3),
            lon=first["_pt"][0],
            lat=first["_pt"][1],
            location_accuracy=acc,
            owner=clean_owner(first.get("owner_s")),
            start_year=min(years) if years else None,
            unit_count=len(units),
        ))
    inferred = infer_missing_areas(assets)
    return RegistryLoad(
        assets=assets, rows_japan=rows_japan, rows_kept=kept,
        rows_dropped_provenance=dropped_prov, rows_without_point=no_point,
        assets_without_prefecture=no_pref, assets_area_from_neighbours=inferred,
        assets_without_area=sum(1 for a in assets if a.area is None),
    )


NEIGHBOUR_K = 5
NEIGHBOUR_MAX_KM = 25.0


def _km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 6371.0 * 2 * math.asin(math.sqrt(min(1.0, h)))


def infer_missing_areas(assets: list[RegistryAsset]) -> int:
    """Give an area to assets whose registry row names no prefecture.

    GEM leaves the prefecture empty for most hydro, geothermal and many wind
    rows (it gives a county or city instead). For such an asset, take the
    `NEIGHBOUR_K` nearest assets that do have a prefecture-derived area; if
    all of them lie within `NEIGHBOUR_MAX_KM` km and agree on one area, use
    it (area_source="neighbours"). Otherwise the area stays None. The
    prefecture itself is never inferred. Returns the number of assets filled.
    """
    known = [(a.lat, a.lon, a.area) for a in assets if a.area_source == "prefecture"]
    filled = 0
    for a in assets:
        if a.area is not None:
            continue
        # Cheap prefilter on a lat/lon box (~0.4 deg) before great-circle distance.
        near = [
            (_km(a.lat, a.lon, la, lo), ar) for la, lo, ar in known
            if abs(la - a.lat) < 0.4 and abs(lo - a.lon) < 0.5
        ]
        near.sort(key=lambda t: t[0])
        top = near[:NEIGHBOUR_K]
        if len(top) < NEIGHBOUR_K or top[-1][0] > NEIGHBOUR_MAX_KM:
            continue
        areas = {ar for _, ar in top}
        if len(areas) == 1:
            a.area = areas.pop()
            a.area_source = "neighbours"
            filled += 1
    return filled


def load_registry(gipt_path: Path | None = None) -> RegistryLoad:
    """Load from a local copy when `gipt_path` is given, else download (default)."""
    source: Path | bytes = gipt_path if gipt_path is not None else fetch_gipt_bytes()
    return build_registry(read_gipt_table(source))

