"""Causal day-ahead price forecasts. Pure functions, no I/O.

Every method takes `history` (JST delivery day -> 48 prices, complete days
only), `holidays` and the target delivery day `d`, and returns
`(curve, used_days)`. Only days strictly before `d` are ever read: the history
is filtered on entry and the result is asserted again on exit.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from datetime import date, timedelta
from typing import Any

import numpy as np
import numpy.typing as npt

FloatArray = npt.NDArray[np.float64]
History = Mapping[date, FloatArray]
ForecastResult = tuple[FloatArray, list[date]]
ForecastFn = Callable[..., ForecastResult]

DAYTYPE_WINDOW_DAYS = 35


class InsufficientHistoryError(ValueError):
    """No usable past day for the requested method."""


def day_type(d: date, holidays: set[date]) -> str:
    if d.weekday() == 6 or d in holidays:
        return "sunday_holiday"
    if d.weekday() == 5:
        return "saturday"
    return "weekday"


def _past_days(history: History, d: date) -> list[date]:
    """Days strictly before d, most recent first."""
    return sorted((k for k in history if k < d), reverse=True)


def _mean(history: History, days: list[date], d: date) -> ForecastResult:
    if not days:
        raise InsufficientHistoryError(f"no usable history before {d}")
    assert all(k < d for k in days), "forecast read a day on or after the target"
    stack = np.vstack([np.asarray(history[k], dtype=np.float64) for k in days])
    if stack.shape[1] != 48 or not np.all(np.isfinite(stack)):
        raise ValueError("history days must hold 48 finite prices")
    return stack.mean(axis=0), sorted(days)


def naive_d1(history: History, holidays: set[date], d: date) -> ForecastResult:
    """Curve of the latest available day before d."""
    past = _past_days(history, d)
    return _mean(history, past[:1], d)


def daytype_mean(
    history: History, holidays: set[date], d: date, *, k_days: int = 7
) -> ForecastResult:
    """Mean of the k most recent same-day-type days in [d-35, d-1].

    Falls back to the k most recent days of any type when fewer than 2
    same-type days are available.
    """
    target_type = day_type(d, holidays)
    lo = d - timedelta(days=DAYTYPE_WINDOW_DAYS)
    past = _past_days(history, d)
    same = [k for k in past if k >= lo and day_type(k, holidays) == target_type]
    if len(same) >= 2:
        return _mean(history, same[:k_days], d)
    return _mean(history, past[:k_days], d)


def weekday_slot_mean(
    history: History, holidays: set[date], d: date, *, lookback_days: int = 28
) -> ForecastResult:
    """Mean over the last `lookback_days` of the days sharing d's weekday."""
    lo = d - timedelta(days=lookback_days)
    days = [k for k in _past_days(history, d) if k >= lo and k.weekday() == d.weekday()]
    return _mean(history, days, d)


def recent_mean(
    history: History, holidays: set[date], d: date, *, k_days: int = 7
) -> ForecastResult:
    """Mean of the k most recent days of any type."""
    return _mean(history, _past_days(history, d)[:k_days], d)


FORECAST_METHODS: dict[str, ForecastFn] = {
    "naive_d1": naive_d1,
    "daytype_mean": daytype_mean,
    "weekday_slot_mean": weekday_slot_mean,
    "recent_mean": recent_mean,
}


def forecast(
    method: str,
    params: Mapping[str, Any],
    history: History,
    holidays: set[date],
    d: date,
) -> ForecastResult:
    """Dispatch by method name. Hands the method only days strictly before d."""
    if method not in FORECAST_METHODS:
        raise KeyError(f"unknown forecast method {method!r}")
    causal = {k: v for k, v in history.items() if k < d}
    curve, used = FORECAST_METHODS[method](causal, holidays, d, **dict(params))
    assert used and max(used) < d, "forecast used a day on or after the target"
    assert curve.shape == (48,)
    return curve, used
