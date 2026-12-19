"""HJKS parsing and the in-effect rule, on rows cut from the 2026-12-17 files."""

from __future__ import annotations

from datetime import date, datetime

import pytest

from assetmap.areas import JST
from assetmap.hjks import (
    OUTAGE_COLUMNS,
    UNIT_COLUMNS,
    OutageRecord,
    build_state,
    in_effect,
    nuclear_available_mw,
    parse_outages,
    read_hjks_csv,
    unit_live,
)

NOW = datetime(2026, 12, 17, 4, 30, tzinfo=JST)


def _state(fixtures):
    return build_state(
        (fixtures / "hjks_units_sample.csv").read_bytes(),
        (fixtures / "hjks_outages_sample.csv").read_bytes(),
        NOW,
    )


def test_reads_cp932_with_trailing_commas_and_multiline_fields(fixtures):
    raw = (fixtures / "hjks_outages_sample.csv").read_bytes()
    assert raw.rstrip().endswith(b",")  # every data line ends with a trailing comma
    rows = read_hjks_csv(raw, OUTAGE_COLUMNS)
    assert len(rows) == 89
    assert all(set(r) == set(OUTAGE_COLUMNS) for r in rows)
    assert any("\n" in r["停止原因"] for r in rows)  # CRLF inside a quoted field
    units = read_hjks_csv((fixtures / "hjks_units_sample.csv").read_bytes(), UNIT_COLUMNS)
    assert {r["エリア"] for r in units} >= {"北海道", "関西", "九州"}


def test_header_drift_fails_loudly(fixtures):
    raw = (fixtures / "hjks_units_sample.csv").read_bytes()
    with pytest.raises(ValueError, match="header"):
        read_hjks_csv(raw, OUTAGE_COLUMNS)


def test_nuclear_cross_check_matches_exchange_total(fixtures):
    # HJKS's own unit_status_ajax reported nuclear operating 11,379,000 kW on
    # 2026-12-17; registered nuclear minus units with a stop in effect must agree.
    st = _state(fixtures)
    n, mw = nuclear_available_mw(st)
    assert (n, round(mw)) == (12, 11379)


def test_register_merges_duplicate_unit_rows(fixtures):
    st = _state(fixtures)
    mihama = [u for u in st.units if u.plant_name == "美浜発電所"]
    # "3号機" (0 kW) and "３号機" (826,000 kW) are one unit after NFKC.
    assert len(mihama) == 1 and mihama[0].capacity_mw == 826.0
    assert st.duplicate_units_merged >= 1


def test_superseded_revision_is_dropped(fixtures):
    # 御母衣 2号機: row TNC-26-087 says 12/16 09:00 → 12/18 (updated 11/20);
    # a later revision with the same start says → 12/16 (updated 11/27).
    st = _state(fixtures)
    u = next(u for u in st.units
             if u.plant_name == "電源開発御母衣発電所" and u.unit_name == "2号機")
    assert u.live.state == "available"
    assert st.superseded_dropped >= 1


def test_long_open_ended_stop_is_in_effect(fixtures):
    st = _state(fixtures)
    kk7 = next(u for u in st.units if u.unit_name == "柏崎刈羽7号機")
    assert kk7.live.state == "planned_outage"
    assert kk7.live.unavailable_mw == kk7.capacity_mw
    assert kk7.live.expected_return is None
    assert kk7.live.since == "2011-08-22T14:59:00Z"
    kk6 = next(u for u in st.units if u.unit_name == "柏崎刈羽6号機")
    assert kk6.live.state == "available"


def _rec(start: str, ret: str | None, category: str = "計画停止", red: float | None = None):
    return OutageRecord(
        plant_code="X", unit="1号機", category=category, kind_text="", reduction_mw=red,
        start=datetime.strptime(start, "%Y/%m/%d %H:%M").replace(tzinfo=JST),
        expected_return=date.fromisoformat(ret) if ret else None,
        reason=None, updated=None,
    )


def test_in_effect_rule_edges():
    assert in_effect(_rec("2026/12/17 04:30", None), NOW)  # starts now
    assert not in_effect(_rec("2026/12/17 04:31", None), NOW)  # future start
    assert not in_effect(_rec("9999/12/27 15:00", None), NOW)  # placeholder start
    assert in_effect(_rec("2026/12/01 00:00", "2026-12-18"), NOW)
    assert not in_effect(_rec("2026/12/01 00:00", "2026-12-17"), NOW)  # returns today
    assert not in_effect(_rec("2026/12/01 00:00", "2026-12-16"), NOW)


def test_stop_beats_derate_and_derate_is_capped():
    live, _ = unit_live(300.0, [_rec("2026/12/14 09:00", "2026-12-18", "出力低下", 317.25),
                                _rec("2026/12/14 09:00", "2026-12-18", "計画停止")])
    assert live.state == "planned_outage" and live.unavailable_mw == 300.0
    live, _ = unit_live(300.0, [_rec("2026/12/14 09:00", "2026-12-18", "出力低下", 317.25)])
    assert live.state == "derated" and live.unavailable_mw == 300.0
    live, _ = unit_live(300.0, [_rec("2026/12/14 09:00", None, "計画外停止")])
    assert live.state == "forced_outage"


def test_parse_outages_keeps_latest_revision_only():
    rows = [
        {**dict.fromkeys(OUTAGE_COLUMNS, ""), "発電所コード": "60C31", "ユニット名": "2号機",
         "停止区分": "計画停止", "停止日時": "2026/12/16 09:00", "復旧予定日": rd,
         "最終更新日時": upd}
        for rd, upd in [("2026/12/18", "2026/11/20 09:31"), ("2026/12/16", "2026/11/27 13:40")]
    ]
    recs, superseded = parse_outages(rows)
    assert superseded == 1 and len(recs) == 1
    assert recs[0].expected_return == date(2026, 12, 16)


def test_derate_without_a_published_amount_is_unknown_not_zero():
    live, missing = unit_live(300.0, [_rec("2026/12/14 09:00", "2026-12-18", "出力低下")])
    assert live.state == "derated"
    assert live.unavailable_mw is None
    assert missing
