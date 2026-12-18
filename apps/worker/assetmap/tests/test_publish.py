"""Cache and document-assembly rules of `assetmap.publish` (no database, no network)."""

from __future__ import annotations

import gzip
import json
from datetime import UTC, date, datetime, timedelta

import pytest

from assetmap import area_live
from assetmap.area_live import AreaSeries
from assetmap.lng import StockResult, StockWeek
from assetmap.publish import (
    NOW_FILE_PREFIX,
    PAST_FILE_PREFIX,
    PAST_FILE_TTL,
    STOCK_WEEKS_SHOWN,
    TTL,
    CacheEntry,
    SourceCache,
    StockArchiveRow,
    gz,
    make_fetchers,
    merge_stock,
    source_report,
    stale_file_notes,
    ttl_for,
)

NOW = datetime(2026, 12, 17, 0, 0, tzinfo=UTC)
KEY = "hjks_outages_csv"  # 55-minute copy


def _cache(age: timedelta | None, raw: bytes = b"old") -> SourceCache:
    entries = {} if age is None else {KEY: CacheEntry(fetched_at=NOW - age, raw=raw)}
    return SourceCache(now=NOW, entries=entries)


def _boom() -> bytes:
    raise TimeoutError("upstream down")


def test_a_recent_copy_is_used_without_reading_the_source() -> None:
    c = _cache(timedelta(minutes=30))
    assert c.get(KEY, _boom) == b"old"  # _boom would raise if it were called
    assert c.status[KEY] == "cached"
    assert c.fresh == {}


def test_an_expired_copy_is_re_read_and_queued_for_writing() -> None:
    c = _cache(TTL[KEY] + timedelta(seconds=1))
    assert c.get(KEY, lambda: b"new") == b"new"
    assert c.status[KEY] == "fetched"
    assert c.fresh == {KEY: b"new"}


def test_a_copy_exactly_at_its_age_limit_is_re_read() -> None:
    c = _cache(TTL[KEY])
    assert c.get(KEY, lambda: b"new") == b"new"


def test_a_failed_re_read_falls_back_to_the_older_copy_and_says_so() -> None:
    c = _cache(timedelta(hours=5))
    assert c.get(KEY, _boom) == b"old"
    assert c.status[KEY].startswith("stale: re-read failed (TimeoutError)")
    assert "2026-12-16T19:00" in c.status[KEY]
    assert c.fresh == {}  # the stale copy's fetch time is not refreshed


def test_a_failed_read_with_no_copy_raises() -> None:
    with pytest.raises(TimeoutError):
        _cache(None).get(KEY, _boom)


def test_a_copy_this_code_cannot_read_is_treated_as_absent() -> None:
    c = _cache(timedelta(minutes=1), raw=b"{not the shape we expect}")
    got = c.model(
        KEY, StockResult, lambda: StockResult(weeks=[], published=date(2026, 12, 16), note="x")
    )
    assert got.published == date(2026, 12, 16)
    assert c.status[KEY] == "fetched"


def test_model_round_trips_through_the_cache() -> None:
    doc = StockResult(weeks=[StockWeek(week_ending=date(2026, 12, 13), tonnes=2_480_000.0)],
                      published=date(2026, 12, 16), note=None)
    first = _cache(None)
    assert first.model(KEY, StockResult, lambda: doc) == doc
    second = SourceCache(
        now=NOW, entries={KEY: CacheEntry(NOW - timedelta(minutes=5), first.fresh[KEY])}
    )

    def not_called() -> StockResult:
        raise AssertionError("the source was read although a recent copy exists")

    assert second.model(KEY, StockResult, not_called) == doc
    assert second.status[KEY] == "cached"


def test_gzip_is_deterministic_and_reversible() -> None:
    raw = json.dumps({"a": "あ" * 500}).encode()
    assert gz(raw) == gz(raw)
    assert gzip.decompress(gz(raw)) == raw
    assert len(gz(raw)) < len(raw)


def test_stock_series_is_the_archive_with_the_latest_pdf_on_top() -> None:
    archive = [
        StockArchiveRow(date(2026, 11, 29), 1_820_000.0, date(2026, 12, 2)),
        StockArchiveRow(date(2026, 12, 6), 2_200_000.0, date(2026, 12, 9)),
    ]
    fresh = StockResult(
        weeks=[StockWeek(week_ending=date(2026, 12, 6), tonnes=2_220_000.0),   # revised
               StockWeek(week_ending=date(2026, 12, 13), tonnes=2_480_000.0)],
        published=date(2026, 12, 16), note=None,
    )
    out = merge_stock(fresh, archive)
    assert [(w.week_ending, w.tonnes) for w in out.weeks] == [
        (date(2026, 11, 29), 1_820_000.0),
        (date(2026, 12, 6), 2_220_000.0),
        (date(2026, 12, 13), 2_480_000.0),
    ]
    assert out.published == date(2026, 12, 16)
    assert out.note is None


def test_stock_falls_back_to_the_archive_when_the_pdf_gives_nothing() -> None:
    archive = [StockArchiveRow(date(2026, 12, 6), 2_200_000.0, date(2026, 12, 9))]
    out = merge_stock(StockResult(weeks=[], published=None, note="PDF unreadable"), archive)
    assert [w.week_ending for w in out.weeks] == [date(2026, 12, 6)]
    assert out.published == date(2026, 12, 9)
    assert out.note is None


def test_stock_keeps_the_reason_when_there_is_no_series_at_all() -> None:
    out = merge_stock(StockResult(weeks=[], published=None, note="PDF unreadable"), [])
    assert out.weeks == [] and out.note == "PDF unreadable"


def test_stock_series_is_capped_at_the_most_recent_weeks() -> None:
    start = date(2025, 1, 5)
    archive = [
        StockArchiveRow(start + timedelta(weeks=i), 1_000_000.0 + i, None) for i in range(60)
    ]
    out = merge_stock(StockResult(weeks=[], published=None, note=None), archive)
    assert len(out.weeks) == STOCK_WEEKS_SHOWN
    assert out.weeks[-1].week_ending == start + timedelta(weeks=59)


def test_a_failed_read_with_no_copy_is_recorded_before_it_raises() -> None:
    c = _cache(None)
    with pytest.raises(TimeoutError):
        c.get(KEY, _boom)
    assert c.status[KEY].startswith("failed: TimeoutError")


def test_past_month_files_have_their_own_age_limit_and_are_counted_in_the_report() -> None:
    url = "https://example.invalid/eria_jukyu_202611_06.csv"
    key = PAST_FILE_PREFIX + url
    assert ttl_for(key) == PAST_FILE_TTL and ttl_for(KEY) == TTL[KEY]
    c = SourceCache(now=NOW, entries={key: CacheEntry(fetched_at=NOW - timedelta(hours=3),
                                                      raw=b"nov")})
    assert c.get(key, _boom) == b"nov"  # three hours old: not read again
    c.get(PAST_FILE_PREFIX + "other", lambda: b"x")
    c.get(KEY, lambda: b"y")
    assert source_report(c.status) == {
        KEY: "fetched",
        "area_past_files": {"cached": 1, "fetched": 1},
    }


def test_stock_uses_the_archive_when_the_pdf_cannot_be_read_and_no_copy_exists(monkeypatch) -> None:
    def down() -> StockResult:
        raise ConnectionError("403")

    monkeypatch.setattr("assetmap.publish.lng.load_stock", down)
    archive = [StockArchiveRow(week_ending=date(2026, 12, 6), tonnes=2_220_000.0,
                               source_published=date(2026, 12, 9)),
               StockArchiveRow(week_ending=date(2026, 12, 13), tonnes=2_480_000.0,
                               source_published=date(2026, 12, 16))]
    seen: dict[str, StockResult] = {}
    c = _cache(None)
    out = make_fetchers(c, archive, seen).stock()
    assert [w.tonnes for w in out.weeks] == [2_220_000.0, 2_480_000.0]
    assert out.published == date(2026, 12, 16)
    assert seen["stock"].weeks == []  # nothing new to write to the archive
    assert c.status["meti_lng_stock"].startswith("failed: ConnectionError")


def test_stock_failure_with_an_empty_archive_still_raises(monkeypatch) -> None:
    def down() -> StockResult:
        raise ConnectionError("403")

    monkeypatch.setattr("assetmap.publish.lng.load_stock", down)
    with pytest.raises(ConnectionError):
        make_fetchers(_cache(None), [], {}).stock()


# --- current area files and the time budget (the Kyushu outage of 2026-12-17) ---

NOW_URL = "https://www.example.invalid/td_area_jukyu/csv/eria_jukyu_202612_09.csv"
NOW_KEY = NOW_FILE_PREFIX + NOW_URL


def _now_cache(raw: bytes = b"11:00 copy") -> SourceCache:
    entry = CacheEntry(fetched_at=NOW - timedelta(minutes=30), raw=raw)
    return SourceCache(now=NOW, entries={NOW_KEY: entry})


def test_a_current_area_file_is_read_again_on_every_run() -> None:
    assert ttl_for(NOW_KEY) == timedelta(0)
    c = _now_cache()
    assert c.get(NOW_KEY, lambda: b"11:30 copy") == b"11:30 copy"
    assert c.status[NOW_KEY] == "fetched"
    assert c.fresh == {NOW_KEY: b"11:30 copy"}


def test_a_current_file_that_did_not_change_is_not_written_again() -> None:
    c = _now_cache(b"same")
    assert c.get(NOW_KEY, lambda: b"same") == b"same"
    assert c.status[NOW_KEY] == "fetched"
    assert c.fresh == {}


def test_a_site_that_does_not_answer_leaves_its_area_on_the_last_copy() -> None:
    c = _now_cache()
    assert c.get(NOW_KEY, _boom) == b"11:00 copy"
    assert c.status[NOW_KEY].startswith("stale: re-read failed (TimeoutError)")
    assert source_report(c.status) == {"area_current_files": {"stale": 1}}
    (note,) = stale_file_notes(c.status)
    assert "www.example.invalid did not answer" in note
    assert "2026-12-16T23:30" in note  # the time of the copy that is shown


def test_a_site_that_never_answered_has_no_copy_to_fall_back_on() -> None:
    c = SourceCache(now=NOW, entries={})
    with pytest.raises(TimeoutError):
        c.get(NOW_KEY, _boom)
    assert source_report(c.status) == {"area_current_files": {"failed": 1}}
    assert stale_file_notes(c.status) == []


def test_areas_are_read_together_and_a_stalled_one_costs_only_itself(monkeypatch) -> None:
    import threading
    import time

    release = threading.Event()

    def read_area(area, now, fetch=None, fetch_past=None, deadline=None):  # noqa: ANN001, ANN202
        if area == "KY":
            release.wait(timeout=10)  # a site that does not answer
        return AreaSeries(area=area, slots=[], urls=[f"read:{area}"], errors=[])

    monkeypatch.setattr("assetmap.publish.area_live.read_area", read_area)
    monkeypatch.setattr("assetmap.publish.AREA_READ_BUDGET_S", 0.4)
    f = make_fetchers(SourceCache(now=NOW, entries={}), [], {})
    t0 = time.monotonic()
    try:
        assert f.area("TK", NOW).urls == ["read:TK"]
        assert f.area("HK", NOW).urls == ["read:HK"]
        with pytest.raises(TimeoutError, match="KY"):
            f.area("KY", NOW)
        assert f.area("KS", NOW).urls == ["read:KS"]  # the others are unaffected, also afterwards
        assert time.monotonic() - t0 < 3.0  # nowhere near the ten seconds Kyushu would take
    finally:
        release.set()


def test_the_live_reader_makes_one_attempt_with_short_waits() -> None:
    # The nightly ingest's reader retries five times with a 120 s wait; this one must not.
    assert not hasattr(area_live.fetch_text, "__wrapped__")
    connect, read = area_live.LIVE_TIMEOUT.connect, area_live.LIVE_TIMEOUT.read
    assert connect is not None and read is not None
    assert connect <= 10 and read <= 30
    # Two rounds must fit: this month's file, then (for Tohoku) one wave of day
    # files. A stall that waited once per day would not fit.
    from assetmap.publish import AREA_READ_BUDGET_S

    assert 2 * (connect + read) < AREA_READ_BUDGET_S


def test_a_reader_that_never_returns_is_abandoned_and_the_last_copy_is_used(monkeypatch) -> None:
    import threading

    release = threading.Event()
    monkeypatch.setattr("assetmap.publish.READ_DEADLINE_WITH_COPY_S", 0.2)

    def hangs() -> bytes:
        release.wait(timeout=10)
        return b"too late"

    c = _cache(timedelta(hours=5))
    try:
        assert c.get(KEY, hangs) == b"old"
        assert c.status[KEY].startswith("stale: re-read failed (TimeoutError)")
        assert c.fresh == {}
    finally:
        release.set()


def test_a_first_read_gets_the_longer_deadline(monkeypatch) -> None:
    waits: list[float] = []

    def spy(fn, seconds):  # noqa: ANN001, ANN202
        waits.append(seconds)
        return fn()

    monkeypatch.setattr("assetmap.publish.call_with_deadline", spy)
    monkeypatch.setattr("assetmap.publish.READ_DEADLINE_FIRST_S", 240.0)
    monkeypatch.setattr("assetmap.publish.READ_DEADLINE_WITH_COPY_S", 90.0)
    _cache(None).get(KEY, lambda: b"x")
    _cache(timedelta(hours=5)).get(KEY, lambda: b"x")
    assert waits == [240.0, 90.0]


def test_a_stalled_tohoku_keeps_cached_days_inside_the_area_budget(monkeypatch) -> None:
    """Tohoku's month file is unpublished, so the steady path is one file per day.

    A site that accepts the connection and sends nothing used to be waited out
    once per day. That outlasts the shared area budget, the read is abandoned,
    and the snapshot replaces Tohoku's last figures with no slots. The days are
    read together, so the same stall still returns every cached copy.
    """
    import time

    import httpx

    from assetmap.areas import JST
    from ingest._area_supply import AREA_SOURCES

    budget = 1.2
    monkeypatch.setattr("assetmap.publish.AREA_READ_BUDGET_S", budget)
    monkeypatch.setattr("assetmap.publish.AREA_ORDER", ("TH",))
    # The production bound is connect + read (~28 s). Scale it to the test budget
    # so the "don't start a round that cannot finish" check still lets the wave run.
    monkeypatch.setattr(area_live, "one_request_s", lambda: 0.3)

    src = AREA_SOURCES["TH"]
    assert src.daily_url_pattern is not None
    now = datetime(2026, 12, 18, 12, 0, tzinfo=UTC)
    today = now.astimezone(JST).date()
    day = today - timedelta(days=area_live.FILL_WINDOW_DAYS + 1)
    entries: dict[str, CacheEntry] = {}
    while day <= today:
        url = src.daily_url_pattern.format(yyyy=day.year, mm=day.month, dd=day.day)
        head = "DATE,TIME," + ",".join(f"c{i}" for i in range(18))
        cells = ["12000", "1000", "1000", "1000", "10", "100", "100", "0", "100", "500", "0",
                 "20", "0", "-10", "-1", "100", "10", "12000"]
        line = f"{day.year}/{day.month}/{day.day},12:00," + ",".join(cells)
        entries[NOW_FILE_PREFIX + url] = CacheEntry(
            fetched_at=now - timedelta(minutes=30),
            raw=("unit\n" + head + "\n" + line + "\n").encode(),
        )
        day += timedelta(days=1)

    def stalled(url: str, encoding: str) -> str:
        time.sleep(0.25)
        raise httpx.ReadTimeout("stalled")

    monkeypatch.setattr(area_live, "fetch_text", stalled)
    fetchers = make_fetchers(SourceCache(now=now, entries=entries), [], {})
    started = time.monotonic()
    series = fetchers.area("TH", now)
    elapsed = time.monotonic() - started
    assert series.latest is not None and series.latest.demand_mw == 12000
    assert len(series.slots) >= 10  # the cached days, not an empty stand-in
    # One wait for the missing month file plus one wait for the days. In series
    # this is (1 + days) * 0.25 s, which is several times the budget.
    assert elapsed < budget
    assert elapsed < 1.0


def test_a_file_the_operator_has_not_published_yet_is_not_counted_as_a_failure() -> None:
    import httpx

    def not_found() -> bytes:
        request = httpx.Request("GET", NOW_URL)
        response = httpx.Response(404, request=request)
        raise httpx.HTTPStatusError("404", request=request, response=response)

    c = SourceCache(now=NOW, entries={})
    with pytest.raises(httpx.HTTPStatusError):
        c.get(NOW_KEY, not_found)
    assert c.status[NOW_KEY] == "failed: HTTP 404, and there is no older copy"
    assert source_report(c.status) == {"area_current_files": {"not published yet": 1}}
