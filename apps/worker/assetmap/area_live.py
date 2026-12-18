"""Live area output by fuel from the grid operators' eria_jukyu CSVs.

Reuses `ingest._area_supply` for the URL table (`AREA_SOURCES`), the HTTP
fetch with retries (`_fetch_text`), format detection by column count
(`_pick_monthly_fmt`), positional parsing (`_read_csv_with_format`) and cell
coercion (`_coerce_value_to_mw`). It does not reuse `_parse_rows`, because
that keeps only the generation direction of 揚水 (clamps pumping to 0) and
drops 蓄電池 sign, 連系線, 火力(その他) and その他, all of which the map needs.

Quirks handled here (found 2026-12-17):
- Tohoku's monthly file is 404; its daily `realtime_jukyu_YYYYMMDD_02.csv`
  files are current, so TH is read day by day (`daily_url_pattern`), all of
  those days at once. One-after-another would outlast the shared area budget
  and the area would be published with no slots.
- Kyushu labels each half-hour by its END (first row 0:30, dates YYYYMMDD);
  slot_start = label - 30 min. Other operators label the start (first row 0:00).
- Hokkaido lags about three days; whatever its latest usable slot is, it is
  reported with that slot's time, never extrapolated.
- 揚水, 蓄電池 and 連系線 are signed net flows (negative = pumping / charging /
  export); 合計 is area demand, not generation, and is not used.
- Files carry blank rows for the rest of the month; a slot is usable only when
  demand and most fuel cells are filled.
- TEPCO's file is configured as utf-8-sig in AREA_SOURCES but is MS932; the
  header decodes to replacement characters, which is harmless because parsing
  is positional.
- Okinawa (OK) has no entry in AREA_SOURCES; its area output is unknown here.
"""

from __future__ import annotations

import io
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta

import httpx
import pandas as pd
from pydantic import BaseModel, ConfigDict

from ingest import _area_supply

from .areas import JST, USER_AGENT

# FormatSpec column name → contract fuel name.
FUEL_COLUMNS: dict[str, str] = {
    "原子力": "nuclear",
    "火力(LNG)": "lng",
    "火力(石炭)": "coal",
    "火力(石油)": "oil",
    "火力(その他)": "other_thermal",
    "水力": "hydro",
    "地熱": "geothermal",
    "バイオマス": "biomass",
    "太陽光発電実績": "solar",
    "風力発電実績": "wind",
    "揚水": "pumped",
    "蓄電池": "battery",
    "連系線": "interconnector",
    "その他": "other",
}
CURTAIL_COLUMNS = {"太陽光出力制御量": "solar", "風力出力制御量": "wind"}
PERIOD_END_LABELS = {"KY"}
FILL_WINDOW_DAYS = 14


class Slot(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slot_start: datetime  # UTC
    demand_mw: float | None
    fuels: dict[str, float]  # contract fuel name → MW (signed where applicable)
    curtailed: dict[str, float]


class AreaSeries(BaseModel):
    model_config = ConfigDict(extra="forbid")

    area: str
    slots: list[Slot]  # usable slots, ascending
    urls: list[str]
    errors: list[str]

    @property
    def latest(self) -> Slot | None:
        return self.slots[-1] if self.slots else None


def _parse_label(d: str, t: str) -> datetime | None:
    d = str(d).strip().strip('"')
    t = str(t).strip().strip('"')
    try:
        if "/" in d:
            y, m, dd = (int(x) for x in d.split("/"))
        elif len(d) == 8 and d.isdigit():
            y, m, dd = int(d[:4]), int(d[4:6]), int(d[6:])
        else:
            return None
        hh, mm = (int(x) for x in t.split(":")[:2])
    except ValueError:
        return None
    base = datetime(y, m, dd, tzinfo=JST)
    return base + timedelta(hours=hh, minutes=mm)


def parse_area_text(area: str, text: str, *, source: str) -> list[Slot]:
    """One eria_jukyu CSV body → usable slots (UTC slot starts)."""
    probe = pd.read_csv(io.StringIO(text), skiprows=2, header=None, nrows=1)
    fmt = _area_supply._pick_monthly_fmt(probe.shape[1])
    if fmt is None:
        raise ValueError(f"{area}: unrecognised column count {probe.shape[1]} in {source}")
    df = _area_supply._read_csv_with_format(text, fmt, source_url=source)
    fuel_cols = [c for c in FUEL_COLUMNS if c in fmt.columns]
    out: list[Slot] = []
    for row in df.itertuples(index=False):
        rec = dict(zip(fmt.columns, row, strict=True))
        label = _parse_label(rec["DATE"], rec["TIME"])
        if label is None:
            continue
        start = label - timedelta(minutes=30) if area in PERIOD_END_LABELS else label
        demand = _area_supply._coerce_value_to_mw(rec.get("demand"), fmt.mw_multiplier)
        fuels: dict[str, float] = {}
        for col in fuel_cols:
            v = _area_supply._coerce_value_to_mw(rec.get(col), fmt.mw_multiplier)
            if v is not None:
                fuels[FUEL_COLUMNS[col]] = v
        if demand is None or len(fuels) < len(fuel_cols) // 2:
            continue  # blank future row or partial line
        curtailed: dict[str, float] = {}
        for col, name in CURTAIL_COLUMNS.items():
            if col in fmt.columns:
                v = _area_supply._coerce_value_to_mw(rec.get(col), fmt.mw_multiplier)
                if v is not None:
                    curtailed[name] = v
        out.append(Slot(slot_start=start.astimezone(UTC), demand_mw=demand, fuels=fuels,
                        curtailed=curtailed))
    out.sort(key=lambda s: s.slot_start)
    return out


TextFetcher = Callable[[str, str], str]


# One attempt with short waits. The nightly ingest's reader
# (`ingest._area_supply._fetch_text`) waits 120 s and tries five times, which
# suits a batch job; here it turned one stalled site (Kyushu, 2026-12-17) into a
# run that outlived the worker's 15-minute limit, every half hour.
LIVE_TIMEOUT = httpx.Timeout(8.0, read=20.0)


def one_request_s() -> float:
    """Longest one `fetch_text` waits: the connection, then a body that never arrives."""
    return float(LIVE_TIMEOUT.connect or 0) + float(LIVE_TIMEOUT.read or 0)


def fetch_text(url: str, encoding: str) -> str:
    """The default reader: one grid operator's file as text. Fails fast."""
    r = httpx.get(url, timeout=LIVE_TIMEOUT, headers={"User-Agent": USER_AGENT})
    r.raise_for_status()
    return r.content.decode(encoding, errors="replace")


def _fetch_or_none(fetch: TextFetcher, url: str, encoding: str) -> str | None:
    try:
        return fetch(url, encoding)
    except httpx.HTTPStatusError as e:
        if e.response.status_code == 404:
            return None
        raise


def read_area(area: str, now: datetime, fetch: TextFetcher | None = None,
              fetch_past: TextFetcher | None = None,
              deadline: float | None = None) -> AreaSeries:
    """Usable slots of the trailing FILL_WINDOW_DAYS before the latest slot.

    Reads the current month's file, and the previous month's as well when the
    current one has no usable slot yet or does not reach back that far (the
    first two weeks of every month). `fetch_past` reads the files of past
    months, which change rarely; a caller may pass a cached reader. Errors
    are collected, not raised.

    `deadline` is a `time.monotonic` instant. A request that cannot finish
    before it is not started; slots already read are kept. Callers that would
    otherwise abandon the read use this so a half-finished area is not
    published as having no data.
    """
    fetch = fetch or fetch_text
    fetch_past = fetch_past or fetch
    src = _area_supply.AREA_SOURCES.get(area)
    if src is None or not src.implemented:
        return AreaSeries(area=area, slots=[], urls=[],
                          errors=[f"{area}: no eria_jukyu source configured"])
    today = now.astimezone(JST).date()
    since = today - timedelta(days=FILL_WINDOW_DAYS + 1)  # earliest day file that can matter
    urls: list[str] = []
    errors: list[str] = []

    def out_of_time() -> bool:
        return deadline is not None and time.monotonic() + one_request_s() > deadline

    def month_slots(y: int, m: int, read: TextFetcher) -> list[Slot]:
        slots: list[Slot] = []
        if out_of_time():
            return slots
        if src.monthly_url_pattern:
            url = src.monthly_url_pattern.format(yyyy=y, mm=m)
            try:
                text = _fetch_or_none(read, url, src.encoding)
                if text is not None:
                    urls.append(url)
                    slots = parse_area_text(area, text, source=url)
            except Exception as e:  # noqa: BLE001 - recorded, area degrades to null
                errors.append(f"{area} {url}: {e!r}")
        pattern = src.daily_url_pattern
        if not slots and pattern:
            if out_of_time():
                errors.append(
                    f"{area}: daily files left unread; not enough time before the area budget"
                )
                return slots
            first = date(y, m, 1)
            last = min(today, (first + timedelta(days=32)).replace(day=1) - timedelta(days=1))
            days: list[date] = []
            day = max(first, since)
            while day <= last:
                days.append(day)
                day += timedelta(days=1)
            if not days:
                return slots

            def one(d: date) -> tuple[str, str | None, str | None]:
                url = pattern.format(yyyy=d.year, mm=d.month, dd=d.day)
                try:
                    return url, _fetch_or_none(read, url, src.encoding), None
                except Exception as e:  # noqa: BLE001
                    return url, None, repr(e)

            # One wave. Tohoku has no month file, so this loop is its steady
            # path (~16 days). In series, one stalled site costs that many
            # timeouts and the shared budget publishes the area with no slots,
            # dropping copies that were already in hand.
            with ThreadPoolExecutor(max_workers=len(days), thread_name_prefix="day") as pool:
                for url, text, err in pool.map(one, days):
                    if err is not None:
                        errors.append(f"{area} {url}: {err}")
                        continue
                    if text is None:
                        continue
                    urls.append(url)
                    try:
                        slots.extend(parse_area_text(area, text, source=url))
                    except Exception as e:  # noqa: BLE001
                        errors.append(f"{area} {url}: {e!r}")
        return slots

    now_utc = now.astimezone(UTC)
    slots = month_slots(today.year, today.month, fetch)
    # Nothing read and an error recorded: the site did not answer. Last month's
    # file comes from the same site and would not be the latest figures anyway.
    site_down = not slots and bool(errors)
    month_start = datetime(today.year, today.month, 1, tzinfo=JST)
    newest = max((s.slot_start for s in slots if s.slot_start <= now_utc), default=None)
    if not site_down and (
        newest is None or newest - timedelta(days=FILL_WINDOW_DAYS) < month_start
    ):
        prev = today.replace(day=1) - timedelta(days=1)
        slots = month_slots(prev.year, prev.month, fetch_past) + slots
    dedup = {s.slot_start: s for s in slots}
    slots = [dedup[k] for k in sorted(dedup)]
    slots = [s for s in slots if s.slot_start <= now_utc]
    if slots:
        cutoff = slots[-1].slot_start - timedelta(days=FILL_WINDOW_DAYS)
        slots = [s for s in slots if s.slot_start > cutoff]
    return AreaSeries(area=area, slots=slots, urls=urls, errors=errors)
