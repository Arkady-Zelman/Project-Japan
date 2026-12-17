"""Metered residual-load clearing in `stack/build_curve.py` (BUILD_SPEC §7.3).

Pure in-memory checks on a synthetic area — no DB. Covers the identity the
method rests on (the dispatchable stack clears its own metered output), the
negative-balance branch, the >1 availability scale, and that the trailing
p99 never sees the delivery day.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta

import pytest

from stack import build_curve as bc

SLOT = datetime(2026, 10, 15, 3, 0, tzinfo=UTC)  # 12:00 JST on 2026-10-15
FUEL_JPY = {"coal": 4_000.0, "lng_ccgt": 10_000.0}


def _gen(gid: str, fuel: str, mw: float, eff: float | None, **kw) -> bc._GeneratorRow:
    return bc._GeneratorRow(
        id=gid, name=gid, fuel_code=fuel, capacity_mw=mw, efficiency=eff,
        variable_om_jpy_mwh=kw.pop("vom", 300.0), co2_intensity_t_mwh=0.0,
        availability_factor=kw.pop("af", None), **kw,
    )


def _cache(history: dict[tuple[date, str], list[float]] | None = None) -> bc._AreaCache:
    return bc._AreaCache(
        area_id="a", area_code="TK",
        generators=[
            _gen("coal1", "coal", 2_000, 0.40),
            _gen("lng_eff", "lng_ccgt", 3_000, 0.58),
            _gen("lng_old", "lng_ccgt", 1_000, 0.48),
            _gen("hydro", "hydro", 5_000, None, vom=100.0),
            _gen("ps", "pumped_storage", 2_000, 0.75, vom=100.0),
            _gen("reserve", "biomass", 9_000, None, vom=80_000.0, af=1.0, synthetic=True),
        ],
        fuel_history={}, fx_history=[], weather_by_ts={}, vre_actuals_by_ts={},
        demand_by_ts={}, availability_by_gen_ts={},
        mix_by_day_fuel=history or {},
    )


def _build(cache: bc._AreaCache, demand: float, mix: dict[str, float]):
    return bc._build_payload(cache, SLOT, demand, 0.0, "actuals", FUEL_JPY, mix=mix)


def test_stack_clears_its_own_metered_output() -> None:
    cache = _cache()
    # Thermal R = 1,800 coal + 2,500 LNG = 4,300; must-run 1,500; imports 700.
    mix = {"coal": 1_800.0, "lng_ccgt": 2_500.0, "solar": 1_000.0, "hydro": 500.0}
    steps, price, marginal, _, cleared = _build(cache, 6_500.0, mix)

    assert cleared == pytest.approx(6_500.0)
    assert [s["name"] for s in steps[:3]] == [
        "VRE (actuals)", "Hydro + pumped storage (metered)", "Net imports + unmapped (balance)",
    ]
    assert steps[2]["mw_cumulative"] == pytest.approx(2_200.0)
    # Hydro / pumped storage seed units are netted, never stacked.
    assert {s["generator_id"] for s in steps} >= {"coal1", "lng_eff", "reserve"}
    assert not {"hydro", "ps"} & {s["generator_id"] for s in steps}
    # No p99 history → default availability (coal 0.85, LNG 0.90), floored at
    # metered output: coal 1,800 → 2,000 × 0.9; LNG 3,600 of 4,000 nameplate.
    # Cumulative thermal reaches 4,300 inside the efficient LNG unit.
    assert marginal == "lng_eff"
    assert price == pytest.approx(10_000.0 / 0.58 + 300.0, rel=1e-4)


def test_net_exports_raise_cleared_demand() -> None:
    cache = _cache()
    # Metered demand 3,000 but thermal alone produced 3,500: the area exported.
    mix = {"coal": 1_500.0, "lng_ccgt": 2_000.0, "wind": 400.0}
    steps, price, marginal, _, cleared = _build(cache, 3_000.0, mix)

    assert cleared == pytest.approx(3_900.0)  # R + VRE, no balance step
    assert all("balance" not in s["name"] for s in steps)
    assert marginal == "lng_eff"


def test_availability_scales_past_nameplate_when_metered_exceeds_seed() -> None:
    cache = _cache()
    mix = {"coal": 2_600.0, "lng_ccgt": 5_000.0}  # Seed has 2,000 coal / 4,000 LNG.
    scaled = bc._metered_stack_mw(cache, SLOT, mix)

    assert scaled["coal1"] == pytest.approx(2_600.0)
    assert scaled["lng_eff"] + scaled["lng_old"] == pytest.approx(5_000.0)
    assert scaled["lng_eff"] / scaled["lng_old"] == pytest.approx(3.0)
    _, price, marginal, _, _ = _build(cache, 7_600.0, mix)
    assert marginal == "lng_old"  # Exactly full: the last thermal unit clears.
    assert price < 80_000.0  # Scarcity reserve not reached.


def test_trailing_p99_excludes_delivery_day() -> None:
    delivery = bc._jst_day(SLOT)
    history = {
        (delivery - timedelta(days=k), "lng_ccgt"): [3_000.0] * 48 for k in range(1, 15)
    }
    history[(delivery, "lng_ccgt")] = [9_999.0] * 48  # Same-day data must be ignored.
    cache = _cache(history)

    assert bc._metered_available_mw(cache, SLOT, "lng_ccgt") == pytest.approx(3_000.0)
    assert bc._metered_available_mw(cache, SLOT, "coal") is None  # No history.


def test_slot_without_every_stacked_fuel_falls_back() -> None:
    cache = _cache()
    cache.mix_by_ts = {SLOT: {"lng_ccgt": 2_000.0, "solar": 500.0}}  # coal missing
    assert bc._metered_mix(cache, SLOT) is None
    cache.mix_by_ts[SLOT]["coal"] = 1_000.0
    assert bc._metered_mix(cache, SLOT) is not None
