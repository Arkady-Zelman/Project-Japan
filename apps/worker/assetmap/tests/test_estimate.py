"""Allocation, storage fill and LNG maths."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from assetmap.estimate import (
    AllocTarget,
    allocate,
    implied_arrivals,
    lng_burn_t_per_h,
    share_by_capacity,
    storage_fill,
    trailing_peak,
)


def _t(i: str, w: float, disclosed: bool = True) -> AllocTarget:
    return AllocTarget(id=i, kind="coal", weight_mw=w, disclosed=disclosed)


def test_allocation_conserves_area_total_when_capacity_suffices():
    res = allocate(900.0, [_t("a", 600), _t("b", 300), _t("c", 600, disclosed=False)])
    assert sum(res.outputs.values()) == pytest.approx(900.0)
    assert res.outputs["a"] == pytest.approx(360.0)
    assert res.outputs["b"] == pytest.approx(180.0)
    assert res.attributed_disclosed_mw == pytest.approx(540.0)


def test_allocation_respects_caps_and_leaves_remainder_unattributed():
    # Reported nuclear 2,998 MW vs 2,960 MW available (Kyushu, 2026-12-17).
    res = allocate(2998.0, [_t("genkai", 1180), _t("sendai", 1780)])
    assert res.outputs == {"genkai": 1180.0, "sendai": 1780.0}
    assert res.attributed_mw == pytest.approx(2960.0)
    assert res.reported_mw - res.attributed_mw == pytest.approx(38.0)


def test_zero_weight_assets_get_nothing():
    res = allocate(500.0, [_t("out", 0.0), _t("ok", 1000.0)])
    assert "out" not in res.outputs and res.outputs["ok"] == pytest.approx(500.0)
    empty = allocate(500.0, [])
    assert empty.outputs == {} and empty.attributed_mw == 0.0


def test_signed_pumping_is_shared_with_sign():
    res = allocate(-818.0, [_t("p1", 1000), _t("p2", 1000)], signed=True)
    assert res.outputs["p1"] == pytest.approx(-409.0)
    capped = allocate(-5000.0, [_t("p1", 1000)], signed=True)
    assert capped.outputs["p1"] == -1000.0
    unsigned = allocate(-3.0, [_t("s", 50)])  # solar -3 MW at night
    assert unsigned.outputs["s"] == 0.0


def _series(values: list[float]) -> list[tuple[datetime, float]]:
    t0 = datetime(2026, 12, 1, tzinfo=UTC)
    return [(t0 + timedelta(minutes=30 * i), v) for i, v in enumerate(values)]


def test_storage_fill_hand_made_series():
    # Pump 100 MW for 2 slots (E: 0 → 35 → 70 MWh at 0.70), generate 70 MW for
    # 1 slot (E → 35). Range 0..70, now 35 → fill 0.5.
    r = storage_fill(_series([-100, -100, 70]), 0.70)
    assert r.fill == pytest.approx(0.5)
    assert r.window_days == pytest.approx(1.5 / 24, abs=0.01)
    # Generation only: E falls from 0 to -50; now at the bottom → 0.
    assert storage_fill(_series([50, 50]), 0.70).fill == 0.0
    # Flat zero series: no range → unknown, not 0.
    assert storage_fill(_series([0, 0, 0]), 0.70).fill is None
    assert storage_fill([], 0.70).fill is None


def test_storage_fill_battery_efficiency():
    r = storage_fill(_series([-10, -10, 8.5]), 0.85)  # E: 4.25, 8.5, 4.25
    assert r.fill == pytest.approx(0.5)


def test_lng_burn_and_terminal_shares():
    assert lng_burn_t_per_h(17444.0) == pytest.approx(2442.2)
    assert lng_burn_t_per_h(None) is None
    shares = share_by_capacity(100.0, {"a": 3.0, "b": 1.0, "c": None})
    assert shares == {"a": 75.0, "b": 25.0, "c": None}
    assert share_by_capacity(None, {"a": 3.0}) == {"a": None}


def test_implied_arrivals_needs_two_weeks_and_burn():
    stock = [("2026-12-06", 2_220_000.0), ("2026-12-13", 2_480_000.0)]
    assert implied_arrivals(stock, 4000.0) == pytest.approx(260_000 + 672_000)
    assert implied_arrivals(stock[:1], 4000.0) is None
    assert implied_arrivals(stock, None) is None


def test_fleet_floor_stops_a_partial_registry_from_running_flat_out():
    # Registry holds 100 MW of an area fleet whose recent peak output was 600 MW.
    targets = [AllocTarget(id="a", kind="solar", weight_mw=60.0, disclosed=False),
               AllocTarget(id="b", kind="solar", weight_mw=40.0, disclosed=False)]
    old = allocate(300.0, targets)
    assert old.outputs == {"a": 60.0, "b": 40.0}  # every asset at full capacity
    res = allocate(300.0, targets, fleet_mw=600.0)
    assert res.outputs == {"a": pytest.approx(30.0), "b": pytest.approx(20.0)}  # 300 / 600
    assert res.attributed_mw == pytest.approx(50.0)  # the other 250 MW is not in the registry
    at_peak = allocate(600.0, targets, fleet_mw=600.0)
    assert at_peak.outputs == {"a": 60.0, "b": 40.0}


def test_fleet_floor_changes_nothing_when_the_registry_is_the_larger():
    targets = [AllocTarget(id="a", kind="wind_onshore", weight_mw=300.0, disclosed=False)]
    assert allocate(120.0, targets, fleet_mw=200.0).outputs == allocate(120.0, targets).outputs


def test_trailing_peak_is_never_negative():
    assert trailing_peak([]) == 0.0
    assert trailing_peak([-3.0, -1.0]) == 0.0  # station load at night
    assert trailing_peak([0.0, 812.5, 40.0]) == 812.5
