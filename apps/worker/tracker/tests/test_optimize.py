from __future__ import annotations

import math

import numpy as np
import pytest

from tracker.models import BookSpec
from tracker.optimize import check_feasible, optimal_schedule, quantise, soc_path


def flat(level: float) -> np.ndarray:
    return np.full(48, level)


def test_flat_prices_no_trades(spec: BookSpec) -> None:
    c, d = optimal_schedule(flat(12.0), spec)
    assert c.sum() == 0 and d.sum() == 0


def test_one_cheap_one_expensive_power_binding(spec: BookSpec) -> None:
    p = flat(25.0)
    p[4] = 5.0  # slot 5
    p[19] = 30.0  # slot 20
    c, d = optimal_schedule(p, spec)
    assert np.flatnonzero(c).tolist() == [4]
    assert np.flatnonzero(d).tolist() == [19]
    assert c[4] == pytest.approx(25.0)  # 50 MW * 0.5 h
    assert d[19] == pytest.approx(21.25)  # 25 * 0.85: efficiency applied once
    s = soc_path(c, d, spec)
    assert s[-1] == pytest.approx(10.0)  # back to s_min (up to the quantisation residue)


def test_soc_binding(spec: BookSpec) -> None:
    big = spec.model_copy(update={"power_mw": 400.0})  # 200 MWh/slot, energy binds
    p = flat(25.0)
    p[4] = 5.0
    p[19] = 30.0
    c, d = optimal_schedule(p, big)
    a = math.sqrt(0.85)
    # usable 80 MWh -> grid charge 80/a = 86.772..., floored to 86.75
    assert c[4] == pytest.approx(86.75)
    # stored 86.75*a = 79.98 -> grid discharge 86.75*0.85 = 73.7375 floored to 73.70
    assert d[19] == pytest.approx(73.70)
    assert soc_path(c, d, big).max() <= 90.0 + 1e-9
    assert c[4] * a <= 80.0


def test_spread_below_costs_no_trades(spec: BookSpec) -> None:
    p = flat(10.0)
    p[30] = 12.0  # 12 - 0.13 - 2 < 10.13 / 0.85
    c, d = optimal_schedule(p, spec)
    assert c.sum() == 0 and d.sum() == 0


def test_limits_and_quantisation_on_volatile_curve(spec: BookSpec) -> None:
    rng = np.random.default_rng(7)
    for _ in range(20):
        p = 10 + 8 * np.sin(np.linspace(0, 4 * np.pi, 48)) + rng.normal(0, 3, 48)
        c, d = optimal_schedule(p, spec)
        assert check_feasible(c, d, spec) == []
        assert c.max() <= 25.0 + 1e-12 and d.max() <= 25.0 + 1e-12
        for v in np.concatenate([c, d]):
            assert abs(v * 20 - round(v * 20)) < 1e-9
            assert v == 0 or v >= 0.05
        s = soc_path(c, d, spec)
        assert s.min() >= 10.0 - 1e-9 and s.max() <= 90.0 + 1e-9
        assert s[-1] >= s[0] - 1e-9


def test_quantise_rounds_down_and_clips(spec: BookSpec) -> None:
    c = np.zeros(48)
    d = np.zeros(48)
    c[0] = 1.234
    d[1] = 5.0  # more than is stored -> clipped
    qc, qd = quantise(c, d, spec)
    assert qc[0] == pytest.approx(1.20)
    assert qd[1] == pytest.approx(math.floor(1.20 * 0.85 * 20) / 20)  # 1.0 MWh
    assert check_feasible(qc, qd, spec) == []


def test_check_feasible_flags_violations(spec: BookSpec) -> None:
    c = np.zeros(48)
    d = np.zeros(48)
    d[0] = 1.0  # discharge from empty
    assert any("below minimum" in e for e in check_feasible(c, d, spec))
    c[0] = 30.0
    assert any("power limit" in e for e in check_feasible(c, np.zeros(48), spec))
    c = np.zeros(48)
    c[0] = 0.03
    assert any("multiple" in e for e in check_feasible(c, np.zeros(48), spec))
    c = np.full(48, 25.0)
    assert any("above maximum" in e for e in check_feasible(c, np.zeros(48), spec))


def test_deterministic(spec: BookSpec) -> None:
    p = flat(10.0)
    p[10:14] = 3.0
    p[36:40] = 20.0
    a = optimal_schedule(p, spec)
    b = optimal_schedule(p.copy(), spec)
    assert np.array_equal(a[0], b[0]) and np.array_equal(a[1], b[1])


def test_throughput_limit_holds_when_prices_go_deeply_negative(spec: BookSpec) -> None:
    # At -40 JPY/kWh the battery is paid to consume. Without the per-slot
    # throughput row the LP charges and discharges at full power in the same
    # slot to burn energy through the round-trip loss, which no single
    # inverter can do.
    p = flat(10.0)
    p[10:14] = -40.0
    c, d = optimal_schedule(p, spec)
    vmax = spec.power_mw * 0.5
    assert c[10:14].sum() > 0  # it does take the negative prices
    assert np.all(c + d <= vmax + 1e-9)
    assert check_feasible(c, d, spec) == []


def test_check_feasible_flags_slot_throughput(spec: BookSpec) -> None:
    c = np.zeros(48)
    d = np.zeros(48)
    c[5] = 25.0
    d[5] = 5.0  # 30 MWh through a 25 MWh slot
    assert any("throughput" in e for e in check_feasible(c, d, spec))
