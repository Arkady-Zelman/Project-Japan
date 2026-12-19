"""JST calendar helpers for the JEPX day-ahead auction.

JEPX facts used here:
  * 48 half-hour slots per JST delivery day D; slot 1 = 00:00-00:30 JST.
  * One auction per day; gate closure 10:00 JST on D-1.
  * Japan has no daylight saving time, so every day has exactly 48 slots.

All datetimes returned are tz-aware UTC. Functions that take `now` require a
tz-aware datetime (a naive one raises ValueError rather than being guessed).
"""

from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

JST = ZoneInfo("Asia/Tokyo")
SLOTS_PER_DAY = 48
SLOT_MINUTES = 30

GATE_CLOSURE_TIME = time(10, 0)  # JST, on D-1
DECISION_WINDOW_START = time(8, 30)  # JST, inclusive
DECISION_WINDOW_END = time(9, 55)  # JST, exclusive


def _require_aware(dt: datetime) -> None:
    if dt.tzinfo is None or dt.utcoffset() is None:
        raise ValueError(f"datetime must be timezone-aware, got naive {dt!r}")


def to_jst(dt: datetime) -> datetime:
    _require_aware(dt)
    return dt.astimezone(JST)


def jst_today(now: datetime) -> date:
    return to_jst(now).date()


def day_start(d: date) -> datetime:
    """00:00 JST on d, as UTC."""
    return datetime.combine(d, time(0, 0), tzinfo=JST).astimezone(UTC)


def slot_starts(d: date) -> list[datetime]:
    """The 48 slot start instants of JST delivery day d, as tz-aware UTC."""
    start = day_start(d)
    return [start + timedelta(minutes=SLOT_MINUTES * i) for i in range(SLOTS_PER_DAY)]


def gate_closure(d: date) -> datetime:
    """10:00 JST on d-1 (the day-ahead gate for delivery day d), as UTC."""
    return datetime.combine(d - timedelta(days=1), GATE_CLOSURE_TIME, tzinfo=JST).astimezone(UTC)


def gate_has_passed(d: date, now: datetime) -> bool:
    _require_aware(now)
    return now >= gate_closure(d)


def delivery_day_ended(d: date, now: datetime) -> bool:
    """True once 00:00 JST on d+1 has been reached."""
    _require_aware(now)
    return now >= day_start(d + timedelta(days=1))


def in_decision_window(now: datetime) -> bool:
    t = to_jst(now).time()
    return DECISION_WINDOW_START <= t < DECISION_WINDOW_END


def target_delivery_date(now: datetime) -> date | None:
    """Tomorrow (JST) when the JST clock is in [08:30, 09:55), else None."""
    if not in_decision_window(now):
        return None
    return jst_today(now) + timedelta(days=1)


def first_trackable_date(now: datetime) -> date:
    """Tomorrow (JST) if JST time < 09:55, else the day after tomorrow."""
    j = to_jst(now)
    if j.time() < DECISION_WINDOW_END:
        return j.date() + timedelta(days=1)
    return j.date() + timedelta(days=2)


def next_open_delivery_date(now: datetime) -> date:
    """Earliest delivery day whose gate has not closed yet (preview helper)."""
    d = jst_today(now) + timedelta(days=1)
    while gate_has_passed(d, now):
        d += timedelta(days=1)
    return d


def jst_date_of(slot_start: datetime) -> date:
    return to_jst(slot_start).date()


def slot_index(slot_start: datetime) -> int:
    """JEPX slot number 1..48 of a slot start instant."""
    j = to_jst(slot_start)
    if j.minute % SLOT_MINUTES or j.second or j.microsecond:
        raise ValueError(f"{slot_start!r} is not on the half-hour grid")
    return (j.hour * 60 + j.minute) // SLOT_MINUTES + 1


def date_range(start: date, end: date) -> list[date]:
    """Inclusive list of dates start..end (empty when end < start)."""
    n = (end - start).days
    return [start + timedelta(days=i) for i in range(n + 1)] if n >= 0 else []
