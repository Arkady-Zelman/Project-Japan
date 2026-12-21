"""Blank TSO calendar rows must not become NULL demand upserts.

Hokkaido and Hokuriku monthly CSVs pre-allocate the rest of the month with
DATE/TIME filled and every MW cell empty. Those timestamps parse, so without
an explicit skip the daily ingest upserts demand_mw = NULL. The cron window
is one UTC day and does not revisit the slot after the utility fills it in.
"""

from datetime import date, timedelta

import pandas as pd

from ingest._area_supply import (
    AREA_SOURCES,
    AREA_SUPPLY_PUBLICATION_LAG_DAYS,
    _MONTHLY_TEPCO_FMT_V2,
    _parse_rows,
    area_supply_fetch_window,
)


def _blank_row(day: str, time: str, **filled: str) -> dict[str, str]:
    row = {col: "" for col in _MONTHLY_TEPCO_FMT_V2.columns}
    row["DATE"] = day
    row["TIME"] = time
    row.update(filled)
    return row


def test_blank_placeholder_slots_are_dropped_and_real_slots_kept() -> None:
    df = pd.DataFrame(
        [
            _blank_row("2026/09/13", "23:30", demand="2493", **{"原子力": "0", "火力(LNG)": "289"}),
            _blank_row("2026/09/14", "00:00"),
            _blank_row("2026/09/22", "12:00"),
        ]
    )
    rows = _parse_rows(
        df,
        AREA_SOURCES["HK"],
        _MONTHLY_TEPCO_FMT_V2,
        date(2026, 9, 1),
        date(2026, 10, 1),
    )
    assert len(rows) == 1
    assert rows[0].demand_mw == 2493.0
    assert rows[0].slot_start.day == 13


def test_legitimate_zero_demand_is_kept() -> None:
    df = pd.DataFrame([_blank_row("2026/09/13", "23:30", demand="0")])
    rows = _parse_rows(
        df,
        AREA_SOURCES["HK"],
        _MONTHLY_TEPCO_FMT_V2,
        date(2026, 9, 1),
        date(2026, 10, 1),
    )
    assert len(rows) == 1
    assert rows[0].demand_mw == 0.0


def test_generation_without_demand_is_kept() -> None:
    df = pd.DataFrame([_blank_row("2026/09/13", "23:30", **{"火力(LNG)": "1200"})])
    rows = _parse_rows(
        df,
        AREA_SOURCES["HR"],
        _MONTHLY_TEPCO_FMT_V2,
        date(2026, 9, 1),
        date(2026, 10, 1),
    )
    assert len(rows) == 1
    assert rows[0].demand_mw is None
    assert rows[0].fuel_outputs["lng_ccgt"] == 1200.0


def test_daily_window_is_widened_by_publication_lag() -> None:
    start, end = area_supply_fetch_window(date(2026, 9, 22), date(2026, 9, 23))
    assert end == date(2026, 9, 23)
    assert start == date(2026, 9, 22) - timedelta(days=AREA_SUPPLY_PUBLICATION_LAG_DAYS)
    assert AREA_SUPPLY_PUBLICATION_LAG_DAYS >= 10
