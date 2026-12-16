from __future__ import annotations

from datetime import date, timedelta

import numpy as np
import pytest

from tracker.forecast import (
    InsufficientHistoryError,
    day_type,
    daytype_mean,
    forecast,
    naive_d1,
    recent_mean,
    weekday_slot_mean,
)

D = date(2026, 12, 17)  # Thursday


def make_history(start: date, end: date) -> dict[date, np.ndarray]:
    """Each day's curve is constant and equal to its ordinal (easy to trace)."""
    out = {}
    d = start
    while d <= end:
        out[d] = np.full(48, float(d.toordinal()))
        d += timedelta(days=1)
    return out


def ords(days: list[date]) -> float:
    return float(np.mean([d.toordinal() for d in days]))


def test_only_past_days_used() -> None:
    hist = make_history(D - timedelta(days=40), D + timedelta(days=5))  # includes future
    for method, params in [
        ("naive_d1", {}),
        ("daytype_mean", {"k_days": 7}),
        ("weekday_slot_mean", {"lookback_days": 28}),
        ("recent_mean", {"k_days": 7}),
    ]:
        curve, used = forecast(method, params, hist, set(), D)
        assert used and max(used) < D
        assert curve.shape == (48,)
        assert curve[0] == pytest.approx(ords(used))


def test_methods_assert_on_future_leak() -> None:
    # Called directly (bypassing the dispatcher's filter) the methods still only read d' < d.
    hist = make_history(D - timedelta(days=10), D + timedelta(days=3))
    _, used = naive_d1(hist, set(), D)
    assert used == [D - timedelta(days=1)]
    _, used = recent_mean(hist, set(), D, k_days=3)
    assert used == [D - timedelta(days=i) for i in (3, 2, 1)]


def test_day_types() -> None:
    assert day_type(date(2026, 12, 17), set()) == "weekday"
    assert day_type(date(2026, 12, 19), set()) == "saturday"
    assert day_type(date(2026, 12, 20), set()) == "sunday_holiday"
    assert day_type(date(2026, 12, 17), {date(2026, 12, 17)}) == "sunday_holiday"


def test_daytype_weekday_excludes_holiday() -> None:
    hist = make_history(D - timedelta(days=40), D - timedelta(days=1))
    hol = {date(2026, 12, 16)}  # the Wednesday before D is a holiday
    _, used = daytype_mean(hist, hol, D, k_days=3)
    assert used == [date(2026, 12, 11), date(2026, 12, 14), date(2026, 12, 15)]


def test_daytype_holiday_target_uses_sundays_and_holidays() -> None:
    hist = make_history(D - timedelta(days=40), D - timedelta(days=1))
    hol = {D, date(2026, 12, 9)}  # target itself is a holiday; one past Wednesday too
    _, used = daytype_mean(hist, hol, D, k_days=3)
    assert used == [date(2026, 12, 6), date(2026, 12, 9), date(2026, 12, 13)]


def test_daytype_respects_35_day_window_and_falls_back() -> None:
    # Only one Saturday inside [d-35, d-1] -> fall back to most recent days of any type.
    target = date(2026, 12, 19)  # Saturday
    hist = make_history(date(2026, 12, 13), date(2026, 12, 18))  # Sun..Fri only
    hist[date(2026, 11, 14)] = np.full(48, 1.0)  # Saturday at d-35: inside window
    _, used = daytype_mean(hist, set(), target, k_days=2)
    assert used == [date(2026, 12, 17), date(2026, 12, 18)]  # fallback: < 2 same-type days
    hist[date(2026, 11, 7)] = np.full(48, 1.0)  # Saturday at d-42: outside the window
    _, used = daytype_mean(hist, set(), target, k_days=2)
    assert used == [date(2026, 12, 17), date(2026, 12, 18)]
    hist[date(2026, 11, 21)] = np.full(48, 2.0)  # second Saturday inside -> same-type mean
    curve, used = daytype_mean(hist, set(), target, k_days=7)
    assert used == [date(2026, 11, 14), date(2026, 11, 21)]
    assert curve[0] == pytest.approx(1.5)


def test_weekday_slot_mean() -> None:
    hist = make_history(D - timedelta(days=60), D - timedelta(days=1))
    _, used = weekday_slot_mean(hist, set(), D, lookback_days=28)
    assert used == [D - timedelta(days=7 * i) for i in (4, 3, 2, 1)]


def test_no_history_raises() -> None:
    with pytest.raises(InsufficientHistoryError):
        forecast("naive_d1", {}, {D: np.zeros(48)}, set(), D)
    with pytest.raises(KeyError):
        forecast("nope", {}, {}, set(), D)
