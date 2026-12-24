"""Time limits of the nightly area-file reader (BUILD_SPEC §7.1.1, 2026-12-19).

On 2026-12-17 Kyushu's site stopped answering and `ingest_daily` was cut off
at 15 minutes. These tests pin the behaviour that prevents a repeat: a few
tries per file, then the silent site is not asked again for a while.
"""

from __future__ import annotations

from datetime import date

import httpx
import pytest

from common import retry
from ingest import _area_supply

KY_URL = "https://www.kyuden.co.jp/td_area_jukyu/csv/eria_jukyu_202612_09.csv"
KY_URL_2 = "https://www.kyuden.co.jp/td_area_jukyu/csv/eria_jukyu_202611_09.csv"
TK_URL = "https://www.tepco.co.jp/forecast/html/images/eria_jukyu_202612_03.csv"


class FakeGet:
    """Stands in for httpx.get: hosts in `silent` fail, others answer."""

    def __init__(
        self,
        silent: set[str] | None = None,
        status: int = 200,
        fail_exc: type[httpx.HTTPError] = httpx.ReadTimeout,
    ) -> None:
        self.silent = silent or set()
        self.status = status
        self.fail_exc = fail_exc
        self.calls: list[str] = []
        self.timeouts: list[object] = []

    def __call__(self, url: str, timeout: object = None, headers: object = None) -> httpx.Response:
        self.calls.append(url)
        self.timeouts.append(timeout)
        request = httpx.Request("GET", url)
        if _area_supply._host(url) in self.silent:
            raise self.fail_exc("failed", request=request)
        return httpx.Response(self.status, content=b"a,b\n", request=request)


@pytest.fixture(autouse=True)
def _clean(monkeypatch: pytest.MonkeyPatch):
    _area_supply._unanswered.clear()
    _area_supply._fetch_text_cached.cache_clear()
    monkeypatch.setattr("time.sleep", lambda s: None)  # tenacity's backoff
    yield
    _area_supply._unanswered.clear()
    _area_supply._fetch_text_cached.cache_clear()


def test_silent_site_is_tried_three_times_with_short_limits(monkeypatch):
    fake = FakeGet(silent={"www.kyuden.co.jp"})
    monkeypatch.setattr(httpx, "get", fake)
    with pytest.raises(httpx.ReadTimeout):
        _area_supply._fetch_text(KY_URL, "cp932")
    assert fake.calls == [KY_URL] * _area_supply.FETCH_ATTEMPTS == [KY_URL] * 3
    t = fake.timeouts[0]
    assert isinstance(t, httpx.Timeout)
    assert t.read == 30.0 and t.connect == 10.0


def test_silent_site_is_not_asked_again_but_others_are(monkeypatch):
    fake = FakeGet(silent={"www.kyuden.co.jp"})
    monkeypatch.setattr(httpx, "get", fake)
    with pytest.raises(httpx.ReadTimeout):
        _area_supply._fetch_text(KY_URL, "cp932")
    fake.calls.clear()
    with pytest.raises(_area_supply.SiteNotAnswering):
        _area_supply._fetch_text(KY_URL_2, "cp932")
    assert fake.calls == []
    assert _area_supply._fetch_text(TK_URL, "utf-8") == "a,b\n"
    assert fake.calls == [TK_URL]
    assert _area_supply.unanswered_hosts() == ["www.kyuden.co.jp"]


def test_site_is_asked_again_after_the_pause(monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(_area_supply.time, "monotonic", lambda: clock[0])
    fake = FakeGet(silent={"www.kyuden.co.jp"})
    monkeypatch.setattr(httpx, "get", fake)
    with pytest.raises(httpx.ReadTimeout):
        _area_supply._fetch_text(KY_URL, "cp932")
    clock[0] += _area_supply.UNANSWERED_PAUSE_S + 1
    fake.silent = set()
    fake.calls.clear()
    assert _area_supply._fetch_text(KY_URL, "cp932") == "a,b\n"
    assert fake.calls == [KY_URL]
    assert _area_supply.unanswered_hosts() == []


def test_not_found_does_not_stop_asking_the_site(monkeypatch):
    fake = FakeGet(status=404)
    monkeypatch.setattr(httpx, "get", fake)
    with pytest.raises(httpx.HTTPStatusError):
        _area_supply._fetch_text(KY_URL, "cp932")
    assert fake.calls == [KY_URL]  # 4xx is not retried
    assert _area_supply.unanswered_hosts() == []


def test_demand_then_mix_wait_on_a_silent_site_once(monkeypatch):
    """`ingest_daily` reads every area for demand, then again for generation
    mix. A silent site must cost the run one round of tries, not two."""
    fake = FakeGet(silent={"www.kyuden.co.jp"})
    monkeypatch.setattr(httpx, "get", fake)
    start, end = date(2026, 12, 16), date(2026, 12, 17)

    rows, errors = _area_supply.fetch_for_area("KY", start, end)  # demand
    assert rows == [] and len(errors) == 1 and "ReadTimeout" in errors[0]
    assert len(fake.calls) == 3

    fake.calls.clear()
    rows, errors = _area_supply.fetch_for_area("KY", start, end)  # generation mix
    assert rows == [] and len(errors) == 1 and "SiteNotAnswering" in errors[0]
    assert fake.calls == []


def test_default_retry_still_makes_five_attempts(monkeypatch):
    calls = []

    @retry.retry_transient
    def flaky() -> None:
        calls.append(1)
        raise httpx.ConnectError("refused")

    with pytest.raises(httpx.ConnectError):
        flaky()
    assert len(calls) == 5
    assert flaky.__name__ == "flaky"


def test_read_error_is_retried_and_pauses_the_host(monkeypatch):
    """A peer that resets mid-download raises ReadError, not ConnectError.

    The area reader must use the same three tries and 30-minute pause as a
    read timeout; otherwise one reset drops the area for the nightly UTC
    window, and the next night's window does not look back.
    """
    fake = FakeGet(silent={"www.kyuden.co.jp"}, fail_exc=httpx.ReadError)
    monkeypatch.setattr(httpx, "get", fake)
    with pytest.raises(httpx.ReadError):
        _area_supply._fetch_text(KY_URL, "cp932")
    assert fake.calls == [KY_URL] * _area_supply.FETCH_ATTEMPTS
    fake.calls.clear()
    with pytest.raises(_area_supply.SiteNotAnswering):
        _area_supply._fetch_text(KY_URL_2, "cp932")
    assert fake.calls == []
    assert _area_supply.unanswered_hosts() == ["www.kyuden.co.jp"]


def test_default_retry_retries_read_error(monkeypatch):
    calls = []

    @retry.retry_transient
    def flaky() -> None:
        calls.append(1)
        raise httpx.ReadError("connection reset")

    with pytest.raises(httpx.ReadError):
        flaky()
    assert len(calls) == 5


def test_default_retry_retries_write_error(monkeypatch):
    calls = []

    @retry.retry_transient
    def flaky() -> None:
        calls.append(1)
        raise httpx.WriteError("connection reset")

    with pytest.raises(httpx.WriteError):
        flaky()
    assert len(calls) == 5
