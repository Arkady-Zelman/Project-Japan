"""Kyushu TSO CSVs label slot *ends* (00:30..24:00); other TSOs label starts.

A naive datetime parse drops `24:00` (invalid clock time) and stores the
remaining 47 slots 30 minutes late, so Kyushu demand/genmix never joins
JEPX on the true slot and VLSTM lookback always has a JST-midnight hole.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta

import pandas as pd

from ingest._area_supply import (
    AREA_SOURCES,
    _MONTHLY_TEPCO_FMT,
    _parse_local_timestamps,
    _parse_rows,
)


def _half_hours_end_labelled() -> list[str]:
    """Kyushu convention: 0:30, 1:00, …, 23:30, 24:00 (48 labels)."""
    out = []
    for minutes in range(30, 24 * 60 + 1, 30):
        if minutes == 24 * 60:
            out.append("24:00")
        else:
            h, m = divmod(minutes, 60)
            out.append(f"{h}:{m:02d}")
    return out


def _half_hours_start_labelled() -> list[str]:
    """TEPCO-family convention: 0:00, 0:30, …, 23:30 (48 labels)."""
    out = []
    for minutes in range(0, 24 * 60, 30):
        h, m = divmod(minutes, 60)
        out.append(f"{h}:{m:02d}")
    return out


def test_parse_local_timestamps_shifts_kyushu_period_end_to_slot_start() -> None:
    times = _half_hours_end_labelled()
    assert len(times) == 48
    assert times[0] == "0:30"
    assert times[-1] == "24:00"
    dates = pd.Series([20260901] * 48)
    ts = _parse_local_timestamps(dates, pd.Series(times))
    assert ts.isna().sum() == 0
    assert ts.iloc[0] == pd.Timestamp("2026-09-01 00:00:00")
    assert ts.iloc[1] == pd.Timestamp("2026-09-01 00:30:00")
    assert ts.iloc[-1] == pd.Timestamp("2026-09-01 23:30:00")
    assert ts.nunique() == 48


def test_parse_local_timestamps_leaves_tepco_slot_start_unchanged() -> None:
    times = _half_hours_start_labelled()
    assert times[0] == "0:00"
    assert times[-1] == "23:30"
    dates = pd.Series(["2026/9/1"] * 48)
    ts = _parse_local_timestamps(dates, pd.Series(times))
    assert ts.isna().sum() == 0
    assert ts.iloc[0] == pd.Timestamp("2026-09-01 00:00:00")
    assert ts.iloc[-1] == pd.Timestamp("2026-09-01 23:30:00")
    assert ts.nunique() == 48


def test_parse_rows_kyushu_full_jst_day_aligns_with_jepx_slot_starts() -> None:
    times = _half_hours_end_labelled()
    df = pd.DataFrame({
        "DATE": [20260901] * 48,
        "TIME": times,
        "demand": list(range(48)),
    })
    # JST 2026-09-01 spans UTC 2026-08-31 15:00 → 2026-09-01 15:00.
    rows = _parse_rows(
        df, AREA_SOURCES["KY"], _MONTHLY_TEPCO_FMT,
        start=date(2026, 8, 31), end=date(2026, 9, 2),
    )
    assert len(rows) == 48
    starts = [r.slot_start for r in rows]
    assert starts[0] == datetime(2026, 8, 31, 15, 0, tzinfo=UTC)
    assert starts[-1] == datetime(2026, 9, 1, 14, 30, tzinfo=UTC)
    assert starts == [
        datetime(2026, 8, 31, 15, 0, tzinfo=UTC) + timedelta(minutes=30 * i)
        for i in range(48)
    ]
    assert [r.demand_mw for r in rows] == list(range(48))


def test_parse_rows_tepco_family_not_shifted() -> None:
    times = _half_hours_start_labelled()
    df = pd.DataFrame({
        "DATE": ["2026/9/1"] * 48,
        "TIME": times,
        "demand": [100.0] * 48,
    })
    rows = _parse_rows(
        df, AREA_SOURCES["TK"], _MONTHLY_TEPCO_FMT,
        start=date(2026, 8, 31), end=date(2026, 9, 2),
    )
    assert len(rows) == 48
    assert rows[0].slot_start == datetime(2026, 8, 31, 15, 0, tzinfo=UTC)
    assert rows[-1].slot_start == datetime(2026, 9, 1, 14, 30, tzinfo=UTC)
