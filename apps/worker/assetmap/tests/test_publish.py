"""Cache and document-assembly rules of `assetmap.publish` (no database, no network)."""

from __future__ import annotations

import gzip
import json
from datetime import UTC, date, datetime, timedelta

import pytest

from assetmap.lng import StockResult, StockWeek
from assetmap.publish import (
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
