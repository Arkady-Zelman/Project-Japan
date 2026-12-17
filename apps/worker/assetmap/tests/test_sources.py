"""Parsers for the registry, LNG terminals, METI stock text and TSO CSVs."""

from __future__ import annotations

from datetime import UTC, date, datetime

import httpx
import pytest

from assetmap import area_live
from assetmap.area_live import parse_area_text, read_area
from assetmap.areas import JST, canonical_prefecture
from assetmap.lng import build_terminals, parse_stock_text, read_terminals_table
from assetmap.registry import build_registry, map_kind, read_gipt_table


def test_registry_filters_maps_and_aggregates(fixtures):
    reg = build_registry(read_gipt_table(fixtures / "gipt_japan_sample.parquet"))
    assert reg.rows_dropped_provenance == 1  # the wiki-solar-flagged row
    by_name = {a.name: a for a in reg.assets}
    tomari = by_name["Tomari nuclear power plant"]
    assert tomari.kind == "nuclear" and tomari.capacity_mw == 2070.0  # 3 units summed
    assert tomari.area == "HK" and tomari.unit_count == 3
    assert by_name["Kannagawa hydroelectric plant"].kind == "pumped_hydro"
    assert by_name["Date power station"].kind == "oil"
    assert by_name["Shin Goi power station"].kind == "gas"
    # Decommissioned/retired reactors are not kept.
    assert "Fukushima Daiichi nuclear power plant" not in by_name
    assert all(a.status in ("operating", "construction", "mothballed") for a in reg.assets)
    assert len({a.id for a in reg.assets}) == len(reg.assets)


def test_map_kind_fuel_rules():
    assert map_kind("oil/gas", "steam turbine", "fossil liquids: heavy fuel oil", "Oil") == "oil"
    assert map_kind("oil/gas", "combined cycle", "fossil gas: LNG, fossil liquids: fuel oil",
                    "Multi Fuel") == "gas"
    assert map_kind("oil/gas", None, "industrial by-product: blast furnace gas", "Gas") == "other"
    assert map_kind("hydropower", "conventional and pumped storage", None, None) == "pumped_hydro"
    assert map_kind("wind", "Unknown", None, None) == "wind_onshore"


def test_prefecture_spellings():
    assert canonical_prefecture("Hyōgo") == "Hyogo"
    assert canonical_prefecture("Fukui Prefecture") == "Fukui"
    assert canonical_prefecture("Hokkadio Prefecture") == "Hokkaido"
    assert canonical_prefecture("Kantō region") is None
    assert canonical_prefecture(None) is None


def test_lng_terminals_import_only_and_status_filter(fixtures):
    tl = build_terminals(read_terminals_table(fixtures / "lng_japan_sample.parquet"))
    by = {t.name: t for t in tl.terminals}
    assert "Wakayama LNG Terminal" not in by  # cancelled
    assert by["Futtsu LNG Terminal"].capacity_mtpa == pytest.approx(22.9)  # 19.1 + 3.8
    assert by["Sakaide LNG Terminal"].capacity_mtpa == pytest.approx(1.2)  # proposed unit dropped
    assert by["Higashi Ohgishima LNG Terminal"].capacity_mtpa == pytest.approx(13.2)
    assert by["Hibiki LNG Terminal"].status == "operating"  # one unit operating
    assert by["Yoshinoura LNG Terminal"].area == "OK"
    assert by["Futtsu LNG Terminal"].area == "TK"


def test_meti_stock_text_from_pypdf(fixtures):
    s = parse_stock_text((fixtures / "meti_lng_stock_pypdf.txt").read_text())
    assert s.published == date(2026, 12, 16)
    got = [(w.week_ending.isoformat(), w.tonnes / 10_000) for w in s.weeks]
    assert got[0] == ("2026-10-11", 264.0)
    assert got[-1] == ("2026-12-13", 248.0)
    assert [v for _, v in got] == [264, 253, 215, 192, 192, 192, 182, 209, 222, 248]


def test_meti_year_rollover():
    s = parse_stock_text("令和９年１月７日\n12/27 時点 230\n1/3 時点 220\n1/10 時点 \n")
    assert [(w.week_ending, w.tonnes) for w in s.weeks] == [
        (date(2026, 12, 27), 2_300_000.0), (date(2027, 1, 3), 2_200_000.0)]


def test_kyushu_labels_are_period_ends(fixtures):
    text = (fixtures / "tso_ky_sample.csv").read_bytes().decode("cp932")
    slots = parse_area_text("KY", text, source="fixture")
    first = slots[0]
    # "20261201","0:30" is the half-hour ending 00:30 JST → starts 2026-11-30 15:00 UTC.
    assert first.slot_start == datetime(2026, 11, 30, 15, 0, tzinfo=UTC)
    assert first.fuels["nuclear"] == 3002.0 and first.fuels["pumped"] == 132.0
    assert slots[-1].fuels["battery"] == -8.0 and slots[-1].fuels["interconnector"] == 1548.0


def test_kansai_fullwidth_header_and_signed_pumping(fixtures):
    slots = parse_area_text("KS", (fixtures / "tso_ks_sample.csv").read_bytes().decode("cp932"),
                            source="fixture")
    assert slots[0].slot_start == datetime(2026, 11, 30, 15, 0, tzinfo=UTC)
    assert slots[-1].fuels["pumped"] == -656.0  # pumping kept negative, not clamped
    assert slots[-1].fuels["other_thermal"] == 422.0
    assert slots[-1].demand_mw == 13681.0


def test_blank_future_rows_are_skipped(fixtures):
    slots = parse_area_text("HK", (fixtures / "tso_hk_sample.csv").read_bytes().decode("cp932"),
                            source="fixture")
    assert len(slots) == 6
    assert slots[-1].slot_start == datetime(2026, 12, 13, 14, 30, tzinfo=UTC)
    assert slots[-1].curtailed == {"solar": 0.0, "wind": 0.0}


def test_read_area_uses_month_file_and_reports_missing_source(fixtures, monkeypatch):
    text = (fixtures / "tso_ks_sample.csv").read_bytes().decode("cp932")

    def fetch(url: str, enc: str) -> str:
        if "202612" in url:
            return text
        raise httpx.HTTPStatusError("404", request=httpx.Request("GET", url),
                                    response=httpx.Response(404))

    s = read_area("KS", datetime(2026, 12, 17, 3, 0, tzinfo=JST), fetch=fetch)
    assert s.latest is not None and s.latest.fuels["nuclear"] == 4523.0
    assert len(s.slots) == 3  # trailing 14 days before the latest slot
    ok = read_area("OK", datetime(2026, 12, 17, tzinfo=JST), fetch=fetch)
    assert ok.slots == [] and ok.errors
    assert area_live.FILL_WINDOW_DAYS == 14


def _month_file(day_rows: list[tuple[str, str, int]]) -> str:
    """A grid operator's month file in the 2024+ layout: (date, time, solar MW) rows."""
    head = "DATE,TIME," + ",".join(f"c{i}" for i in range(18))
    lines = ["単位[MW平均]", head]
    for d, t, solar in day_rows:
        cells = ["13877", "4521", "3232", "2308", "4", "435", "977", "0", "365", str(solar), "0",
                 "30", "0", "-238", "-1", "2114", "130", "13877"]
        lines.append(f"{d},{t}," + ",".join(cells))
    return "\n".join(lines) + "\n"


def test_read_area_reaches_into_the_previous_month_when_the_current_one_is_young():
    dec = _month_file([("2026/12/1", "0:00", 0), ("2026/12/2", "12:00", 900)])
    nov = _month_file([("2026/11/10", "12:00", 5000),   # older than the window: dropped
                       ("2026/11/25", "12:00", 2400),
                       ("2026/11/30", "23:30", 0)])
    calls: dict[str, list[str]] = {"live": [], "past": []}

    def live(url: str, enc: str) -> str:
        calls["live"].append(url)
        if "202612" in url:
            return dec
        raise AssertionError("a past month must be read with the past-month reader")

    def past(url: str, enc: str) -> str:
        calls["past"].append(url)
        assert "202611" in url
        return nov

    s = read_area("KS", datetime(2026, 12, 2, 13, 0, tzinfo=JST), fetch=live, fetch_past=past)
    days = sorted({sl.slot_start.astimezone(JST).date() for sl in s.slots})
    assert days == [date(2026, 11, 25), date(2026, 11, 30), date(2026, 12, 1), date(2026, 12, 2)]
    assert s.latest is not None and s.latest.fuels["solar"] == 900.0
    assert max(sl.fuels["solar"] for sl in s.slots) == 2400.0  # the window's peak is November's
    assert len(calls["live"]) == 1 and len(calls["past"]) == 1
    assert not s.errors


def test_read_area_leaves_the_previous_month_alone_once_the_window_fits():
    dec = _month_file([("2026/12/1", "0:00", 0), ("2026/12/16", "12:00", 700)])

    def live(url: str, enc: str) -> str:
        assert "202612" in url
        return dec

    def past(url: str, enc: str) -> str:
        raise AssertionError("not needed: the current month covers the window")

    s = read_area("KS", datetime(2026, 12, 16, 13, 0, tzinfo=JST), fetch=live, fetch_past=past)
    assert [sl.slot_start.astimezone(JST).day for sl in s.slots] == [16]  # 1 Dec is outside 14 d
    assert not s.errors


def test_a_missing_previous_month_only_shortens_the_window():
    dec = _month_file([("2026/12/2", "12:00", 900)])

    def fetch(url: str, enc: str) -> str:
        if "202612" in url:
            return dec
        raise httpx.HTTPStatusError("404", request=httpx.Request("GET", url),
                                    response=httpx.Response(404))

    s = read_area("KS", datetime(2026, 12, 2, 13, 0, tzinfo=JST), fetch=fetch)
    assert len(s.slots) == 1 and not s.errors


def test_sole_owner_share_suffix_is_dropped_and_joint_shares_are_kept() -> None:
    from assetmap.registry import clean_owner

    assert clean_owner("JERA Co Inc [100%]") == "JERA Co Inc"
    assert clean_owner("JERA Co Inc [100.0%]") == "JERA Co Inc"
    assert clean_owner("Tokyo Electric Power Co") == "Tokyo Electric Power Co"
    joint = "Mitsubishi Paper Mills Ltd [45%]; Oji Holdings Corp [55%]"
    assert clean_owner(joint) == joint
    assert clean_owner("Osaka Gas Co Ltd [25%]") == "Osaka Gas Co Ltd [25%]"
    assert clean_owner(None) is None
    assert clean_owner("nan") is None
    assert clean_owner(" [100%]") is None


def test_a_site_that_is_down_is_not_asked_for_last_months_file() -> None:
    asked: list[str] = []

    def down(url: str, encoding: str) -> str:
        asked.append(url)
        raise httpx.ReadTimeout("The read operation timed out")

    now = datetime(2026, 12, 2, 3, 0, tzinfo=UTC)  # early in the month: last month would be read
    series = read_area("KY", now, fetch=down, fetch_past=down)
    assert series.slots == []
    assert len(asked) == 1 and "202612" in asked[0]
    assert "ReadTimeout" in series.errors[0]
