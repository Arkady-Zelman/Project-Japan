from __future__ import annotations

from datetime import UTC, date, datetime, timedelta

import pytest

from tracker.calendar import (
    JST,
    first_trackable_date,
    gate_closure,
    jst_date_of,
    slot_index,
    slot_starts,
    target_delivery_date,
)


def jst(y: int, m: int, d: int, hh: int, mm: int) -> datetime:
    return datetime(y, m, d, hh, mm, tzinfo=JST)


def test_slot_grid() -> None:
    s = slot_starts(date(2026, 12, 18))
    assert len(s) == 48
    assert s[0] == datetime(2026, 12, 17, 15, 0, tzinfo=UTC)
    assert s[-1] == datetime(2026, 12, 18, 14, 30, tzinfo=UTC)
    assert all(b - a == timedelta(minutes=30) for a, b in zip(s, s[1:], strict=False))
    assert all(x.tzinfo is not None and x.utcoffset() == timedelta(0) for x in s)
    assert [slot_index(x) for x in s] == list(range(1, 49))
    assert {jst_date_of(x) for x in s} == {date(2026, 12, 18)}


def test_slot_index_rejects_off_grid() -> None:
    with pytest.raises(ValueError):
        slot_index(datetime(2026, 12, 17, 15, 10, tzinfo=UTC))


def test_gate_closure() -> None:
    assert gate_closure(date(2026, 12, 18)) == datetime(2026, 12, 17, 1, 0, tzinfo=UTC)
    assert gate_closure(date(2026, 12, 18)) == jst(2026, 12, 17, 10, 0)


@pytest.mark.parametrize(
    ("hh", "mm", "expected"),
    [
        (8, 29, None),
        (8, 30, date(2026, 12, 18)),
        (9, 54, date(2026, 12, 18)),
        (9, 55, None),
        (10, 0, None),
    ],
)
def test_window_edges(hh: int, mm: int, expected: date | None) -> None:
    assert target_delivery_date(jst(2026, 12, 17, hh, mm)) == expected


def test_window_from_utc_input() -> None:
    # 23:45 UTC on the 16th is 08:45 JST on the 17th.
    assert target_delivery_date(datetime(2026, 12, 16, 23, 45, tzinfo=UTC)) == date(2026, 12, 18)


def test_naive_datetime_rejected() -> None:
    with pytest.raises(ValueError):
        target_delivery_date(datetime(2026, 12, 17, 9, 0))


@pytest.mark.parametrize(
    ("hh", "mm", "expected"),
    [
        (0, 0, date(2026, 12, 18)),
        (9, 54, date(2026, 12, 18)),
        (9, 55, date(2026, 12, 19)),
        (10, 0, date(2026, 12, 19)),
        (23, 59, date(2026, 12, 19)),
    ],
)
def test_first_trackable_date(hh: int, mm: int, expected: date) -> None:
    assert first_trackable_date(jst(2026, 12, 17, hh, mm)) == expected
