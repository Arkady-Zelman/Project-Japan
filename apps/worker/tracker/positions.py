"""Pure decision builder and the no-backfill gate guard.

`build_schedule` is the only way the tracker produces a position, and it
refuses to run once the gate of the delivery day has closed. `tracker.store`
re-checks the same rule against both the wall clock and the database clock
at insert time, and the `decided_before_gate` CHECK in migration 008 is the
last line of defence.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import date, datetime, timedelta

import numpy as np

from .calendar import gate_closure
from .forecast import FloatArray, forecast
from .models import BookSpec, DailyPnl, Leg, Schedule
from .optimize import optimal_schedule
from .settle import expected_net_pnl, legs_from_schedule, settle_day, sha256_canonical

# Freshness rules for the decision inputs (JST delivery days before target).
INGEST_IF_OLDER_THAN_LAG = 1  # latest complete day < target-1 -> try an ingest
STALE_IF_OLDER_THAN_LAG = 3  # latest complete day < target-3 -> do not decide


class GateClosedError(RuntimeError):
    """Raised whenever a position would be produced at or after its gate."""


def assert_before_gate(d: date, now: datetime) -> None:
    if now.tzinfo is None:
        raise ValueError("now must be timezone-aware")
    gate = gate_closure(d)
    if not now < gate:
        raise GateClosedError(
            f"gate for delivery day {d} closed at {gate.isoformat()}; refusing at "
            f"{now.isoformat()} (no back-filling)"
        )


def latest_complete_day(history: Mapping[date, FloatArray], before: date) -> date | None:
    past = [k for k in history if k < before]
    return max(past) if past else None


def freshness(history: Mapping[date, FloatArray], d: date) -> str:
    """'fresh' | 'needs_ingest' | 'stale' for a decision about delivery day d."""
    latest = latest_complete_day(history, d)
    if latest is None or latest < d - timedelta(days=STALE_IF_OLDER_THAN_LAG):
        return "stale"
    if latest < d - timedelta(days=INGEST_IF_OLDER_THAN_LAG):
        return "needs_ingest"
    return "fresh"


def perfect_foresight(
    prices: FloatArray, spec: BookSpec, d: date
) -> tuple[list[Leg], DailyPnl]:
    """Same asset, same LP and costs, with the realised curve known in advance."""
    realised = np.round(np.asarray(prices, dtype=np.float64), 4).astype(np.float64)
    charge, discharge = optimal_schedule(realised, spec)
    legs = legs_from_schedule(d, charge, discharge, realised)
    _, day = settle_day(legs, {i + 1: float(p) for i, p in enumerate(realised)}, spec.cost_params)
    return legs, day


def build_schedule(
    spec: BookSpec,
    history: Mapping[date, FloatArray],
    holidays: set[date],
    d: date,
    now: datetime,
) -> Schedule:
    """Forecast -> LP -> legs -> expected PnL -> hashes, for delivery day d."""
    assert_before_gate(d, now)
    causal = {k: v for k, v in history.items() if k < d}
    curve, used = forecast(spec.forecast_method, spec.forecast_params, causal, holidays, d)
    # Round to what is stored (numeric(10,4)) so the LP runs on exactly those numbers.
    curve = np.round(curve, 4).astype(np.float64)
    charge, discharge = optimal_schedule(curve, spec)
    legs = legs_from_schedule(d, charge, discharge, curve)
    expected = expected_net_pnl(legs, curve.tolist(), spec.cost_params)
    cutoff = latest_complete_day(causal, d)
    assert cutoff is not None  # forecast() would have raised

    inputs = {
        "delivery_date": d,
        "strategy_version": spec.strategy_version,
        "area_code": spec.area_code,
        "asset": {
            "power_mw": spec.power_mw,
            "energy_mwh": spec.energy_mwh,
            "round_trip_eff": spec.round_trip_eff,
            "soc_min_pct": spec.soc_min_pct,
            "soc_max_pct": spec.soc_max_pct,
        },
        "cost_params": spec.cost_params,
        "forecast_method": spec.forecast_method,
        "forecast_params": spec.forecast_params,
        "data_cutoff_date": cutoff,
        "history": {k.isoformat(): np.round(causal[k], 4) for k in used},
    }
    schedule_payload = {
        "delivery_date": d,
        "forecast_prices_jpy_kwh": curve,
        "legs": [lg.model_dump(mode="python") for lg in legs],
    }
    return Schedule(
        delivery_date=d,
        legs=legs,
        forecast_prices_jpy_kwh=[float(x) for x in curve],
        expected_net_pnl_jpy=expected,
        inputs_hash=sha256_canonical(inputs),
        schedule_hash=sha256_canonical(schedule_payload),
        data_cutoff_date=cutoff,
        n_history_days=len(used),
    )
