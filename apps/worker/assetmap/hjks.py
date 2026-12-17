"""JEPX HJKS (発電情報公開システム): unit register and stops/derates in effect.

Fetch flow (verified 2026-12-17)
--------------------------------
`GET /hjks/<page>` sets a JSESSIONID cookie and embeds a hidden `_csrf`
token. `POST /hjks/<page>` with `csv=csv` returns the CSV (MS932, every line
ends with a trailing comma, fields may contain CRLF inside quotes).

The outage page's "停止期間" filter (`startdtfrom` / `startdtto`, format
`YYYY/MM/DD HH:MM`) is stored in the session by a *search* POST (`csv=`)
and then applied to the CSV POST; sent with the CSV POST alone it is
ignored and the full 12 MB history (2001 onwards) comes back. The filter
selects records whose stop period overlaps [from, to]: with from = to = now
the server returned exactly the records that satisfy the in-effect rule
below, restricted to units in the current register (checked record by
record against the full file on 2026-12-17 03:00 JST: 211 of 211).

That narrow window is not enough on its own: when an operator revises a
record (same unit, same 停止日時, later 最終更新日時, e.g. an earlier return
date), the old row stays in the file, and if the revision no longer covers
`now` only the stale old row comes back (seen for 御母衣 2号機: old row
12/16-12/18, revision 12/16-12/16). So we fetch the records overlapping
[now - 400 days, now] (about 2 MB, 9,500 rows), which carries the revisions
too, and apply the rule client-side. A revision that ended more than 400
days ago is still invisible; compared with the full file on 2026-12-17 this
changed one unit's `since` (酸素吹石炭ガス化…, stopped either way).

The TLS endpoint only offers ECDHE-RSA-AES128-SHA, which Python's default
cipher list leaves out; the client adds that one suite for this host only
(see `_ssl_context`). The OpenSSL security level stays at 2 and certificate
and hostname verification stay on.

In-effect rule (worked out from the data)
-----------------------------------------
A record is in effect at `now` (JST) when
    停止日時 <= now  and  (復旧予定日 is empty  or  復旧予定日 (00:00 JST) > now)
i.e. a return date of today counts as returned, which is how the exchange's
own filter treats it. Records starting in the future (including 9999/…
placeholders) are not in effect. 復旧見通し "なし" goes with an empty
return date (open-ended stop: long-term shutdowns such as most nuclear).
Open-ended records are never closed by inference: some are clearly stale
(e.g. a 2019 stop on a unit with dozens of later dated records) but others
co-exist with genuine later short records (富津1-1号: open-ended fault stop
since 2026/10/12 plus scheduled grid-work stops), so no rule separates them.
`HjksState.old_open_ended_in_effect` counts those older than two years so
the snapshot can say so.

Superseded records: an operator's revision is published as a new row with
the same unit, 停止日時 and 停止区分 and a later 最終更新日時; the old row stays
in the file. We keep only the latest revision per (plant code, unit,
停止日時, 停止区分).

Per unit, when several records are in effect: any stop (計画停止 →
planned_outage, 計画外停止 → forced_outage) wins over derates (出力低下);
among the same class the record with the latest 停止日時 (then latest
最終更新日時) describes the unit. A stop makes the whole licensed capacity
unavailable; a derate makes 低下量 unavailable (capped at capacity).
Records for units not in the current register are ignored.

Unit register: 稼働終了日 before today → retired (dropped); 稼働開始日 after
today → not yet operating (dropped). 認可出力（変更後） replaces 認可出力 from
its 適用開始日. A unit listed twice (same plant code, same unit name after
NFKC — e.g. 美浜 "3号機" 0 kW and "３号機" 826,000 kW) is kept once with the
larger capacity.

Terms: content is JEPX copyright; "利用する場合は、出所を明示した上でご利用下さい"
(cite the source when using it).
"""

from __future__ import annotations

import csv
import io
import re
import ssl
import unicodedata
from datetime import date, datetime, timedelta
from typing import Any

import httpx
from pydantic import BaseModel, ConfigDict

from common.retry import retry_transient

from .areas import HJKS_AREA, JST, USER_AGENT, iso_utc
from .models import AreaCode, LiveState, UnitLive

BASE_URL = "https://hjks.jepx.or.jp/hjks"

UNIT_COLUMNS = [
    "エリア", "発電事業者", "発電所コード", "発電所名", "発電形式", "ユニット名",
    "認可出力", "認可出力（変更後）", "適用開始日", "稼働開始日", "稼働終了日", "最終更新日時",
]
OUTAGE_COLUMNS = [
    "エリア", "発電事業者", "発電所コード", "発電所名", "発電形式", "ユニット名",
    "認可出力", "停止区分", "種別", "低下量", "停止日時", "復旧見通し", "復旧予定日",
    "停止原因", "最終更新日時",
]

# HJKS 発電形式 → coarse kind label used for unplaced units and for matching.
FORMAT_KIND: dict[str, str] = {
    "原子力": "nuclear",
    "火力(ガス)": "gas",
    "火力(石炭)": "coal",
    "火力(石油)": "oil",
    "水力": "hydro",
    "その他": "other",
}


# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------


def _ssl_context() -> ssl.SSLContext:
    """TLS settings for hjks.jepx.or.jp only.

    The site negotiates a single TLS 1.2 suite, ECDHE-RSA-AES128-SHA. Python's
    default cipher list leaves out SHA-1 MAC suites, so the default context
    fails the handshake. This allows that one suite next to the modern ones.
    Certificate and hostname verification stay on, and the OpenSSL security
    level stays at 2 (checked 2026-12-17: the handshake succeeds at level 2).
    """
    ctx = ssl.create_default_context()
    ctx.set_ciphers("ECDHE+AESGCM:ECDHE+CHACHA20:ECDHE-RSA-AES128-SHA:@SECLEVEL=2")
    return ctx


_CSRF_RE = re.compile(r'name="_csrf"\s+value="([^"]+)"')


def _csrf(html: str) -> str:
    m = _CSRF_RE.search(html)
    if not m:
        raise ValueError("HJKS page has no _csrf token")
    return m.group(1)


def _post_csv(page: str, fields: dict[str, str], *, search_first: bool) -> bytes:
    url = f"{BASE_URL}/{page}"
    with httpx.Client(
        verify=_ssl_context(),
        headers={"User-Agent": USER_AGENT},
        timeout=httpx.Timeout(10.0, read=60.0),  # the CSV normally arrives in 5 to 30 s
        follow_redirects=True,
    ) as client:
        r = client.get(url)
        r.raise_for_status()
        token = _csrf(r.text)
        if search_first:
            r = client.post(url, data={**fields, "_csrf": token, "csv": ""})
            r.raise_for_status()
            token = _csrf(r.text)
        r = client.post(url, data={**fields, "_csrf": token, "csv": "csv"})
        r.raise_for_status()
        if "csv" not in r.headers.get("content-type", "").lower():
            raise ValueError(f"HJKS {page}: expected CSV, got {r.headers.get('content-type')}")
        return r.content


def format_hjks_dt(now: datetime) -> str:
    return now.astimezone(JST).strftime("%Y/%m/%d %H:%M")


OUTAGE_LOOKBACK_DAYS = 400


@retry_transient
def fetch_outages_csv(now: datetime, lookback_days: int = OUTAGE_LOOKBACK_DAYS) -> bytes:
    """Outage records whose stop period overlaps [now - lookback, now]."""
    fields = {
        "area": "", "company": "", "plantcd": "", "name": "", "format": "",
        "unitname": "", "maintemode": "", "assortment": "",
        "startdtfrom": format_hjks_dt(now - timedelta(days=lookback_days)),
        "startdtto": format_hjks_dt(now),
    }
    return _post_csv("outages", fields, search_first=True)


@retry_transient
def fetch_units_csv() -> bytes:
    """The full unit register (about 520 units, 75 KB)."""
    fields = {"area": "", "company": "", "plantcd": "", "name": "", "format": "", "unitname": ""}
    return _post_csv("unit", fields, search_first=False)


# ---------------------------------------------------------------------------
# Parsing
# ---------------------------------------------------------------------------


def nfkc(s: str | None) -> str:
    return unicodedata.normalize("NFKC", s or "").strip()


def unit_key(s: str | None) -> str:
    return re.sub(r"\s+", "", nfkc(s))


def read_hjks_csv(data: bytes | str, expected: list[str]) -> list[dict[str, str]]:
    """Parse an HJKS CSV (cp932 bytes or decoded text) into dicts.

    Drops the empty field produced by each line's trailing comma and checks the
    header against `expected` so format drift fails loudly.
    """
    text = data.decode("cp932") if isinstance(data, bytes) else data
    reader = csv.reader(io.StringIO(text, newline=""))
    header = next(reader, None)
    if header is None:
        return []
    if header and header[-1] == "":
        header = header[:-1]
    if header != expected:
        raise ValueError(f"HJKS header mismatch: {header!r}")
    out: list[dict[str, str]] = []
    n = len(expected)
    for row in reader:
        if not row or all(not c.strip() for c in row):
            continue
        if len(row) == n + 1 and row[-1] == "":
            row = row[:-1]
        if len(row) != n:
            raise ValueError(f"HJKS row has {len(row)} fields, expected {n}: {row[:4]!r}")
        out.append(dict(zip(expected, row, strict=True)))
    return out


def _parse_dt(s: str) -> datetime | None:
    s = nfkc(s)
    if not s:
        return None
    for fmt in ("%Y/%m/%d %H:%M", "%Y/%m/%d %H:%M:%S", "%Y/%m/%d"):
        try:
            return datetime.strptime(s, fmt).replace(tzinfo=JST)
        except ValueError:
            continue
    return None


def _parse_date(s: str) -> date | None:
    d = _parse_dt(s)
    return d.date() if d else None


def _kw_to_mw(s: str) -> float | None:
    s = nfkc(s).replace(",", "")
    if not s:
        return None
    try:
        return float(s) / 1000.0
    except ValueError:
        return None


class HjksUnit(BaseModel):
    """One registered unit with its live state at `now`."""

    model_config = ConfigDict(extra="forbid")

    area: AreaCode | None
    area_ja: str
    company: str
    plant_code: str
    plant_name: str
    format: str
    kind: str
    unit_name: str
    capacity_mw: float
    live: UnitLive


class OutageRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    plant_code: str
    unit: str
    category: str
    kind_text: str
    reduction_mw: float | None
    start: datetime
    expected_return: date | None
    reason: str | None
    updated: datetime | None


class HjksState(BaseModel):
    model_config = ConfigDict(extra="forbid")

    units: list[HjksUnit]
    register_rows: int
    retired_or_future_dropped: int
    duplicate_units_merged: int
    outage_rows: int
    superseded_dropped: int
    in_effect_records: int
    in_effect_unregistered_ignored: int
    derates_without_amount: int
    old_open_ended_in_effect: int
    latest_update: datetime | None


def parse_register(rows: list[dict[str, str]], today: date
                   ) -> tuple[list[dict[str, Any]], int, int]:
    """Register rows → active units; returns (units, dropped, merged)."""
    by_key: dict[tuple[str, str], dict[str, Any]] = {}
    dropped = 0
    merged = 0
    for r in rows:
        end = _parse_date(r["稼働終了日"])
        start = _parse_date(r["稼働開始日"])
        if (end is not None and end < today) or (start is not None and start > today):
            dropped += 1
            continue
        cap = _kw_to_mw(r["認可出力"])
        new_cap = _kw_to_mw(r["認可出力（変更後）"])
        eff = _parse_date(r["適用開始日"])
        if new_cap is not None and eff is not None and eff <= today:
            cap = new_cap
        rec: dict[str, Any] = {
            "area_ja": nfkc(r["エリア"]),
            "company": nfkc(r["発電事業者"]),
            "plant_code": nfkc(r["発電所コード"]),
            "plant_name": nfkc(r["発電所名"]),
            "format": nfkc(r["発電形式"]),
            "unit_name": nfkc(r["ユニット名"]),
            "capacity_mw": cap or 0.0,
        }
        key = (rec["plant_code"], unit_key(r["ユニット名"]))
        if key in by_key:
            merged += 1
            if rec["capacity_mw"] > by_key[key]["capacity_mw"]:
                by_key[key] = rec
        else:
            by_key[key] = rec
    units = [u for u in by_key.values() if u["capacity_mw"] > 0]
    dropped += sum(1 for u in by_key.values() if u["capacity_mw"] <= 0)
    return units, dropped, merged


def parse_outages(rows: list[dict[str, str]]) -> tuple[list[OutageRecord], int]:
    """Outage rows → latest revision per (plant, unit, start, category)."""
    latest: dict[tuple[str, str, datetime, str], OutageRecord] = {}
    superseded = 0
    for r in rows:
        start = _parse_dt(r["停止日時"])
        if start is None:
            continue
        rec = OutageRecord(
            plant_code=nfkc(r["発電所コード"]),
            unit=unit_key(r["ユニット名"]),
            category=nfkc(r["停止区分"]),
            kind_text=nfkc(r["種別"]),
            reduction_mw=_kw_to_mw(r["低下量"]),
            start=start,
            expected_return=_parse_date(r["復旧予定日"]),
            reason=(r["停止原因"].replace("\r\n", "\n").strip() or None),
            updated=_parse_dt(r["最終更新日時"]),
        )
        key = (rec.plant_code, rec.unit, rec.start, rec.category)
        prev = latest.get(key)
        if prev is None:
            latest[key] = rec
            continue
        superseded += 1
        floor = datetime.min.replace(tzinfo=JST)
        if (rec.updated or floor) >= (prev.updated or floor):
            latest[key] = rec
    return list(latest.values()), superseded


def in_effect(rec: OutageRecord, now: datetime) -> bool:
    """The in-effect rule (see module docstring)."""
    now_jst = now.astimezone(JST)
    if rec.start > now_jst:
        return False
    if rec.expected_return is None:
        return True
    ret = datetime(rec.expected_return.year, rec.expected_return.month,
                   rec.expected_return.day, tzinfo=JST)
    return ret > now_jst


def _is_stop(rec: OutageRecord) -> bool:
    if rec.category in ("計画停止", "計画外停止"):
        return True
    if rec.category == "出力低下":
        return False
    return rec.kind_text.startswith("停止")


def unit_live(capacity_mw: float, records: list[OutageRecord]) -> tuple[UnitLive, bool]:
    """Live state of one unit from its in-effect records.

    Returns (live, derate_amount_missing).
    """
    if not records:
        return UnitLive(state="available", unavailable_mw=0.0, since=None,
                        expected_return=None, reason=None, updated_at=None), False
    floor = datetime.min.replace(tzinfo=JST)

    def order(r: OutageRecord) -> tuple[datetime, datetime]:
        return (r.start, r.updated or floor)

    stops = [r for r in records if _is_stop(r)]
    missing = False
    unavailable: float | None
    if stops:
        chosen = max(stops, key=order)
        state: LiveState = "forced_outage" if chosen.category == "計画外停止" else "planned_outage"
        unavailable = capacity_mw
    else:
        chosen = max(records, key=order)
        state = "derated"
        if chosen.reduction_mw is None:
            # No amount published: the derate is real but its size is unknown.
            # Unknown is null, never 0 (and the count goes into coverage).
            missing = True
            unavailable = None
        else:
            unavailable = min(capacity_mw, chosen.reduction_mw)
    return UnitLive(
        state=state,
        unavailable_mw=None if unavailable is None else round(unavailable, 3),
        since=iso_utc(chosen.start),
        expected_return=chosen.expected_return.isoformat() if chosen.expected_return else None,
        reason=chosen.reason,
        updated_at=iso_utc(chosen.updated),
    ), missing


def build_state(units_csv: bytes | str, outages_csv: bytes | str, now: datetime) -> HjksState:
    """Register + outages → every active unit with its live state at `now`."""
    today = now.astimezone(JST).date()
    reg_rows = read_hjks_csv(units_csv, UNIT_COLUMNS)
    units, dropped, merged = parse_register(reg_rows, today)
    out_rows = read_hjks_csv(outages_csv, OUTAGE_COLUMNS)
    records, superseded = parse_outages(out_rows)
    active = [r for r in records if in_effect(r, now)]
    registered = {(u["plant_code"], unit_key(u["unit_name"])) for u in units}
    by_unit: dict[tuple[str, str], list[OutageRecord]] = {}
    ignored = 0
    old_open = 0
    two_years_ago = now - timedelta(days=730)
    for r in active:
        key = (r.plant_code, r.unit)
        if key not in registered:
            ignored += 1
            continue
        if r.expected_return is None and r.start < two_years_ago:
            old_open += 1
        by_unit.setdefault(key, []).append(r)
    out: list[HjksUnit] = []
    missing_amounts = 0
    for u in units:
        live, missing = unit_live(u["capacity_mw"],
                                  by_unit.get((u["plant_code"], unit_key(u["unit_name"])), []))
        missing_amounts += int(missing)
        out.append(HjksUnit(
            area=HJKS_AREA.get(u["area_ja"]),
            kind=FORMAT_KIND.get(u["format"], "other"),
            live=live,
            **u,
        ))
    updates = [r.updated for r in records if r.updated is not None]
    return HjksState(
        units=out,
        register_rows=len(reg_rows),
        retired_or_future_dropped=dropped,
        duplicate_units_merged=merged,
        outage_rows=len(out_rows),
        superseded_dropped=superseded,
        in_effect_records=len(active),
        in_effect_unregistered_ignored=ignored,
        derates_without_amount=missing_amounts,
        old_open_ended_in_effect=old_open,
        latest_update=max(updates) if updates else None,
    )


def nuclear_available_mw(state: HjksState) -> tuple[int, float]:
    """(units, MW) of registered nuclear units with no stop in effect (cross-check)."""
    ok = [u for u in state.units
          if u.kind == "nuclear" and u.live.state in ("available", "derated")]
    return len(ok), sum(u.capacity_mw - (u.live.unavailable_mw or 0.0) for u in ok)


__all__ = [
    "HjksState", "HjksUnit", "build_state", "fetch_outages_csv", "fetch_units_csv",
    "in_effect", "nuclear_available_mw", "read_hjks_csv",
]
