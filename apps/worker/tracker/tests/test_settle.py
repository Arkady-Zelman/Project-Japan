from __future__ import annotations

from datetime import date
from decimal import Decimal

import numpy as np

from tracker.calendar import slot_starts
from tracker.models import CostParams, Leg
from tracker.settle import (
    expected_net_pnl,
    legs_from_schedule,
    settle_day,
    settle_leg,
    sha256_canonical,
)

D = date(2026, 12, 18)
S = slot_starts(D)
COSTS = CostParams()


def leg(i: int, side: str, vol: float, fp: float = 0.0) -> Leg:
    return Leg(slot_index=i, slot_start=S[i - 1], side=side, volume_mwh=vol,  # type: ignore[arg-type]
               forecast_price_jpy_kwh=fp)


def test_hand_computed_ledger() -> None:
    legs = [leg(5, "buy", 25.0), leg(20, "sell", 21.25)]
    settled, day = settle_day(legs, {5: 5.1234, 20: 30.5678}, COSTS)
    buy, sell = settled
    assert buy.gross_jpy == Decimal("-128085.00")
    assert buy.fee_jpy == Decimal("750.00")
    assert buy.impact_jpy == Decimal("2500.00")
    assert buy.degradation_jpy == Decimal("0.00")
    assert buy.net_jpy == Decimal("-131335.00")
    assert sell.gross_jpy == Decimal("649565.75")
    assert sell.fee_jpy == Decimal("637.50")
    assert sell.impact_jpy == Decimal("2125.00")
    assert sell.degradation_jpy == Decimal("42500.00")
    assert sell.net_jpy == Decimal("604303.25")
    assert day.revenue_jpy == Decimal("649565.75")
    assert day.energy_cost_jpy == Decimal("128085.00")
    assert day.gross_pnl_jpy == Decimal("521480.75")
    assert day.fee_jpy == Decimal("1387.50")
    assert day.impact_jpy == Decimal("4625.00")
    assert day.degradation_jpy == Decimal("42500.00")
    assert day.net_pnl_jpy == Decimal("472968.25")
    assert day.charge_mwh == Decimal("25.0000")
    assert day.discharge_mwh == Decimal("21.2500")
    assert day.avg_buy_price_jpy_kwh == Decimal("5.1234")
    assert day.avg_sell_price_jpy_kwh == Decimal("30.5678")
    assert day.n_trades == 2


def test_half_even_per_leg() -> None:
    # 0.05 MWh = 50 kWh; 50 * 0.0001 = 0.005 -> 0.00; 50 * 0.0003 = 0.015 -> 0.02
    zero_costs = CostParams(exchange_fee_jpy_kwh=0, price_impact_jpy_kwh=0, degradation_jpy_mwh=0)
    assert settle_leg(leg(1, "sell", 0.05), 0.0001, zero_costs).gross_jpy == Decimal("0.00")
    assert settle_leg(leg(1, "sell", 0.05), 0.0003, zero_costs).gross_jpy == Decimal("0.02")
    assert settle_leg(leg(1, "sell", 0.05), 0.0005, zero_costs).gross_jpy == Decimal("0.02")


def test_totals_are_exact_sums_of_legs() -> None:
    rng = np.random.default_rng(3)
    legs = []
    fills = {}
    for i in range(1, 49):
        legs.append(leg(i, "buy" if i % 2 else "sell", round(float(rng.integers(1, 500)) / 20, 2)))
        fills[i] = float(np.round(rng.uniform(0.01, 60), 4))
    settled, day = settle_day(legs, fills, COSTS)
    for field in ("fee_jpy", "impact_jpy", "degradation_jpy", "net_jpy", "gross_jpy"):
        total = sum((getattr(s, field) for s in settled), Decimal(0))
        name = "gross_pnl_jpy" if field == "gross_jpy" else (
            "net_pnl_jpy" if field == "net_jpy" else field)
        assert getattr(day, name) == total
    assert day.gross_pnl_jpy == day.revenue_jpy - day.energy_cost_jpy
    assert day.net_pnl_jpy == day.gross_pnl_jpy - day.fee_jpy - day.impact_jpy - day.degradation_jpy


def test_expected_uses_same_arithmetic() -> None:
    prices = [10.0] * 48
    prices[4] = 5.1234
    prices[19] = 30.5678
    legs = [leg(5, "buy", 25.0), leg(20, "sell", 21.25)]
    assert expected_net_pnl(legs, prices, COSTS) == Decimal("472968.25")


def test_legs_from_schedule() -> None:
    c = np.zeros(48)
    d = np.zeros(48)
    c[4] = 25.0
    d[19] = 21.25
    legs = legs_from_schedule(D, c, d, np.full(48, 7.0))
    assert [(lg.slot_index, lg.side, lg.volume_mwh) for lg in legs] == [
        (5, "buy", 25.0), (20, "sell", 21.25)]
    assert legs[0].slot_start == S[4]


def test_hash_determinism() -> None:
    a = {"b": [1.0, 2.5, -0.0], "a": D, "c": Decimal("1.50"), "arr": np.array([1.0, 2.0])}
    b = {"arr": [1.0, 2.0], "c": Decimal("1.5"), "a": D, "b": [1.0 + 1e-12, 2.5, 0.0]}
    assert sha256_canonical(a) == sha256_canonical(b)
    assert sha256_canonical(a) == sha256_canonical(dict(a))
    c = dict(b)
    c["b"] = [1.0, 2.5001, 0.0]
    assert sha256_canonical(c) != sha256_canonical(b)
    assert len(sha256_canonical(a)) == 64
