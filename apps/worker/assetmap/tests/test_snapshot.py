"""End-to-end offline build on fixtures, null-not-zero, and the TS contract."""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pydantic
import pytest

from assetmap import models
from assetmap.area_live import AreaSeries, Slot, read_area
from assetmap.areas import JST
from assetmap.lng import build_terminals, parse_stock_text, read_terminals_table
from assetmap.registry import build_registry, read_gipt_table
from assetmap.snapshot import Fetchers, build_snapshot

NOW = datetime(2026, 12, 17, 4, 30, tzinfo=JST)
TYPES_TS = Path(__file__).resolve().parents[3] / "web/src/lib/assetmap/types.ts"


def _fetchers(fixtures: Path, *, hjks_ok: bool = True) -> Fetchers:
    ks = (fixtures / "tso_ks_sample.csv").read_bytes().decode("cp932")

    def area(code: str, now: datetime):
        def fetch(url: str, enc: str) -> str:
            if code == "KS" and "202612" in url:
                return ks
            raise httpx.HTTPStatusError("404", request=httpx.Request("GET", url),
                                        response=httpx.Response(404))
        return read_area(code, now, fetch=fetch)

    def outages(now: datetime) -> bytes:
        if not hjks_ok:
            raise httpx.ConnectError("down")
        return (fixtures / "hjks_outages_sample.csv").read_bytes()

    return Fetchers(
        registry=lambda: build_registry(read_gipt_table(fixtures / "gipt_japan_sample.parquet")),
        terminals=lambda: build_terminals(
            read_terminals_table(fixtures / "lng_japan_sample.parquet")),
        hjks_units=lambda: (fixtures / "hjks_units_sample.csv").read_bytes(),
        hjks_outages=outages,
        area=area,
        stock=lambda: parse_stock_text((fixtures / "meti_lng_stock_pypdf.txt").read_text()),
    )


@pytest.fixture
def snap(fixtures):
    return build_snapshot(NOW, _fetchers(fixtures))


def test_areas_without_data_give_null_not_zero(snap):
    tk = next(a for a in snap.areas if a.code == "TK")
    assert tk.slot_start is None and tk.demand_mw is None and tk.by_fuel == []
    assert tk.attributed_share is None and tk.lng_burn_t_per_h is None
    assert tk.storage.pumped_fill is None and tk.storage.fill_window_days == 0
    for a in snap.assets:
        if a.area != "KS":
            assert a.output_mw is None and a.output_basis is None
            assert a.fill is None and a.fill_basis is None
    futtsu = next(t for t in snap.lng.terminals if t.name == "Futtsu LNG Terminal")
    assert futtsu.sendout_t_per_h is None and futtsu.sendout_basis is None


def test_kansai_nuclear_allocation_respects_reported_total_and_caps(snap):
    ks = next(a for a in snap.areas if a.code == "KS")
    reported = next(f.output_mw for f in ks.by_fuel if f.fuel == "nuclear")
    nuc = [a for a in snap.assets if a.area == "KS" and a.kind == "nuclear"]
    assert {a.output_basis for a in nuc} == {"allocated"}
    assert sum(a.output_mw or 0 for a in nuc) <= reported + 0.5
    for a in nuc:
        assert a.available_mw is not None and (a.output_mw or 0) <= a.available_mw + 0.05
    # Fukui reactors are mapped to Kansai through HJKS even though Fukui → HR by prefecture.
    assert {a.name for a in nuc} >= {"Ohi nuclear power plant", "Takahama nuclear power plant"}
    assert ks.attributed_share is not None and 0 < ks.attributed_share <= 1


def test_disclosed_units_and_coverage(snap):
    nakoso = next(a for a in snap.assets if a.name == "Nakoso power station")
    names = [u.name for u in nakoso.units]
    assert len([n for n in names if "8号機" in n]) == 1  # 東北系/東京系 shown once
    assert snap.coverage.disclosed_units_total >= snap.coverage.disclosed_units_placed
    unplaced_plants = {u.plant for u in snap.coverage.unplaced_units}
    assert "鹿島発電所" in unplaced_plants
    assert snap.lng.national.stock[-1].tonnes == 2_480_000.0
    assert {s.id for s in snap.sources} >= {"gem_gipt", "gem_lng_terminals", "jepx_hjks",
                                            "tso_ks", "meti_lng_stock"}
    assert all(s.processing for s in snap.sources)


def test_wind_farm_follows_the_area_fleet_not_its_own_nameplate(fixtures):
    """The fixture registry holds one 34 MW wind farm in Hokkaido, a small part
    of the area's fleet. With the area at 100 MW against a recent peak of 500 MW
    the farm is shown at a fifth of its capacity, not at all of it."""
    base = _fetchers(fixtures)

    def area(code: str, now: datetime) -> AreaSeries:
        if code != "HK":
            return base.area(code, now)
        mk = lambda day, wind: Slot(  # noqa: E731
            slot_start=datetime(2026, 12, day, 3, 0, tzinfo=UTC), demand_mw=3000.0,
            fuels={"wind": wind, "solar": 0.0}, curtailed={})
        return AreaSeries(area="HK", slots=[mk(10, 500.0), mk(16, 100.0)], urls=[], errors=[])

    snap = build_snapshot(NOW, Fetchers(
        registry=base.registry, terminals=base.terminals, hjks_units=base.hjks_units,
        hjks_outages=base.hjks_outages, area=area, stock=base.stock))
    farm = next(a for a in snap.assets if a.kind == "wind_onshore" and a.area == "HK")
    assert farm.capacity_mw == 34.0
    assert farm.output_mw == pytest.approx(34.0 * 100.0 / 500.0)
    assert farm.output_basis == "allocated"


def test_hjks_failure_degrades_to_undisclosed(fixtures):
    s = build_snapshot(NOW, _fetchers(fixtures, hjks_ok=False))
    assert not any(a.disclosed for a in s.assets)
    assert s.coverage.disclosed_units_total == 0
    assert any("HJKS could not be read" in n for n in s.coverage.notes)


def test_round_trip_and_extra_fields_forbidden(snap):
    payload = json.loads(json.dumps(snap.model_dump(mode="json")))
    again = models.AssetMapSnapshot.model_validate(payload)
    assert again == snap
    assert payload["served_from"] == "local-snapshot" and payload["schema_version"] == 1
    payload["assets"][0]["surprise"] = 1
    with pytest.raises(pydantic.ValidationError):
        models.AssetMapSnapshot.model_validate(payload)


def _ts_fields(src: str, type_name: str) -> set[str]:
    m = re.search(rf"export type {type_name} = \{{(.*?)\n\}};", src, re.S)
    assert m, type_name
    body = re.sub(r"/\*.*?\*/", "", m.group(1), flags=re.S)
    depth, fields = 0, set()
    for line in body.splitlines():
        if depth == 0:
            fm = re.match(r"\s*(\w+)\??:", line)
            if fm:
                fields.add(fm.group(1))
        depth += line.count("{") - line.count("}")
    return fields


@pytest.mark.skipif(not TYPES_TS.exists(), reason="web contract not present")
def test_field_names_match_typescript_contract():
    src = TYPES_TS.read_text()
    pairs = {
        "UnitLive": models.UnitLive, "AssetUnit": models.AssetUnit, "Asset": models.Asset,
        "AreaFuelOutput": models.AreaFuelOutput, "AreaLive": models.AreaLive,
        "LngTerminal": models.LngTerminal, "LngNational": models.LngNational,
        "SourceNote": models.SourceNote, "AssetMapSnapshot": models.AssetMapSnapshot,
    }
    for ts_name, model in pairs.items():
        assert _ts_fields(src, ts_name) == set(model.model_fields), ts_name
