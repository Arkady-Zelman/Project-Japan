"""Publish the asset-map snapshot to Postgres (BUILD_SPEC §18).

    python -m assetmap.publish

`run_refresh()` is called by the 30-minute `live_tick` in `modal_app.py`. It
builds the AssetMapSnapshot exactly as `assetmap.snapshot` does and stores it
gzip-compressed in `asset_map_snapshots` (one row, replaced in place).

Slow-changing upstream reads are kept in `asset_map_source_cache`, so a
refresh does not download them again:

    key                 what                                    re-read after
    gem_registry        plant registry built from GEM's GIPT    7 days
    gem_lng_terminals   LNG terminals built from GEM's GGIT     7 days
    hjks_units_csv      HJKS unit register                      24 hours
    hjks_outages_csv    HJKS outage records (400-day window)    55 minutes
    meti_lng_stock      parsed METI stock PDF                   6 hours
    area_past:<url>     a grid operator's file for a past month 24 hours

When a source cannot be re-read and an older copy exists, the older copy is
used and the run's output says so. The nine grid operators' current-month
area files are read on every run: they are the live part. A past month's file
is needed only while the current month is younger than the trailing window;
its copy is deleted 45 days after it was last read.

No database connection is held while the network reads run.
"""

from __future__ import annotations

import gzip
import json
import sys
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any, TypeVar

from psycopg.types.json import Jsonb
from pydantic import BaseModel, ValidationError

from common.audit import compute_run
from common.db import connect
from common.lock import advisory_lock

from . import area_live, hjks, lng, registry
from .lng import StockResult, StockWeek, TerminalLoad
from .models import AssetMapSnapshot
from .registry import RegistryLoad
from .snapshot import Fetchers, build_snapshot

KIND = "asset_map_refresh"
LOCK = "asset_map_refresh"

TTL: dict[str, timedelta] = {
    "gem_registry": timedelta(days=7),
    "gem_lng_terminals": timedelta(days=7),
    "hjks_units_csv": timedelta(hours=24),
    "hjks_outages_csv": timedelta(minutes=55),
    "meti_lng_stock": timedelta(hours=6),
}

# Grid operators' files for past months, one cache row per URL.
PAST_FILE_PREFIX = "area_past:"
PAST_FILE_TTL = timedelta(hours=24)
PAST_FILE_KEEP = timedelta(days=45)


def ttl_for(key: str) -> timedelta:
    return PAST_FILE_TTL if key.startswith(PAST_FILE_PREFIX) else TTL[key]


# Weeks of LNG stock carried in the document (the PDF itself shows about ten).
STOCK_WEEKS_SHOWN = 26

M = TypeVar("M", bound=BaseModel)


def gz(raw: bytes) -> bytes:
    """Deterministic gzip (no timestamp in the header)."""
    return gzip.compress(raw, compresslevel=6, mtime=0)


@dataclass
class CacheEntry:
    fetched_at: datetime
    raw: bytes


@dataclass
class SourceCache:
    """One run's view of `asset_map_source_cache`.

    `fresh` collects what this run re-read; it is written back at the end.
    `status` records, per key, whether the copy was cached, fetched or stale.
    """

    now: datetime
    entries: dict[str, CacheEntry]
    fresh: dict[str, bytes] = field(default_factory=dict)
    status: dict[str, str] = field(default_factory=dict)

    def get(
        self,
        key: str,
        fetch: Callable[[], bytes],
        usable: Callable[[bytes], bool] | None = None,
    ) -> bytes:
        have = self.entries.get(key)
        if have is not None and usable is not None and not usable(have.raw):
            have = None  # written by a different code version: treat as absent
        if have is not None and self.now - have.fetched_at < ttl_for(key):
            self.status[key] = "cached"
            return have.raw
        try:
            raw = fetch()
        except Exception as e:  # noqa: BLE001 - degrade to the older copy
            if have is None:
                self.status[key] = f"failed: {type(e).__name__}, and there is no older copy"
                raise
            self.status[key] = (
                f"stale: re-read failed ({type(e).__name__}); using the copy fetched "
                f"{have.fetched_at.astimezone(UTC).isoformat(timespec='minutes')}"
            )
            return have.raw
        self.fresh[key] = raw
        self.status[key] = "fetched"
        return raw

    def model(self, key: str, cls: type[M], build: Callable[[], M]) -> M:
        """A Pydantic document cached as its JSON."""
        parsed: dict[str, M] = {}

        def usable(raw: bytes) -> bool:
            try:
                parsed["v"] = cls.model_validate_json(raw)
            except ValidationError:
                return False
            return True

        def fetch() -> bytes:
            m = build()
            parsed["v"] = m
            return m.model_dump_json().encode("utf-8")

        self.get(key, fetch, usable)
        return parsed["v"]


@dataclass
class StockArchiveRow:
    week_ending: date
    tonnes: float
    source_published: date | None


def merge_stock(fresh: StockResult, archive: list[StockArchiveRow]) -> StockResult:
    """The stock series for the document: the archive with the latest PDF on top."""
    merged: dict[date, StockWeek] = {
        r.week_ending: StockWeek(week_ending=r.week_ending, tonnes=r.tonnes) for r in archive
    }
    merged.update({w.week_ending: w for w in fresh.weeks})
    weeks = [merged[d] for d in sorted(merged)][-STOCK_WEEKS_SHOWN:]
    published = fresh.published
    if published is None:
        known = [r.source_published for r in archive if r.source_published is not None]
        published = max(known) if known else None
    return StockResult(weeks=weeks, published=published, note=None if weeks else fresh.note)


def make_fetchers(
    cache: SourceCache, archive: list[StockArchiveRow], seen: dict[str, StockResult]
) -> Fetchers:
    """Fetchers that read slow-changing sources through the cache."""

    def stock() -> StockResult:
        try:
            fresh = cache.model("meti_lng_stock", StockResult, lng.load_stock)
        except Exception as e:  # noqa: BLE001 - the archive still holds the earlier weeks
            if not archive:
                raise
            fresh = StockResult(
                weeks=[], published=None,
                note=f"METI stock PDF could not be read ({type(e).__name__})",
            )
        seen["stock"] = fresh
        return merge_stock(fresh, archive)

    def past_file(url: str, encoding: str) -> str:
        raw = cache.get(
            PAST_FILE_PREFIX + url,
            lambda: area_live.fetch_text(url, encoding).encode("utf-8"),
        )
        return raw.decode("utf-8")

    return Fetchers(
        registry=lambda: cache.model("gem_registry", RegistryLoad, registry.load_registry),
        terminals=lambda: cache.model("gem_lng_terminals", TerminalLoad, lng.load_terminals),
        hjks_units=lambda: cache.get("hjks_units_csv", hjks.fetch_units_csv),
        hjks_outages=lambda now: cache.get(
            "hjks_outages_csv", lambda: hjks.fetch_outages_csv(now)
        ),
        area=lambda code, now: area_live.read_area(code, now, fetch_past=past_file),
        stock=stock,
    )


def summarise(snap: AssetMapSnapshot) -> dict[str, Any]:
    """The small, SQL-readable part of the document (`asset_map_snapshots.summary`)."""
    by_kind: dict[str, dict[str, float]] = {}
    for a in snap.assets:
        k = by_kind.setdefault(
            a.kind, {"assets": 0, "capacity_mw": 0.0, "assets_with_output": 0, "output_mw": 0.0}
        )
        k["assets"] += 1
        k["capacity_mw"] += a.capacity_mw
        if a.output_mw is not None:
            k["assets_with_output"] += 1
            k["output_mw"] += a.output_mw
    for k in by_kind.values():
        k["capacity_mw"] = round(k["capacity_mw"], 1)
        k["output_mw"] = round(k["output_mw"], 1)
    return {
        "generated_at": snap.generated_at,
        "areas": [a.model_dump(mode="json") for a in snap.areas],
        "lng_national": snap.lng.national.model_dump(mode="json"),
        "lng_terminals": len(snap.lng.terminals),
        "assets_by_kind": by_kind,
        "coverage": {
            "assets_total": snap.coverage.assets_total,
            "disclosed_units_total": snap.coverage.disclosed_units_total,
            "disclosed_units_placed": snap.coverage.disclosed_units_placed,
            "unplaced_units": len(snap.coverage.unplaced_units),
        },
    }


def source_report(status: dict[str, str]) -> dict[str, Any]:
    """Per-source outcome of a run; past-month area files are counted, not listed."""
    out: dict[str, Any] = {k: v for k, v in status.items() if not k.startswith(PAST_FILE_PREFIX)}
    past = [v.split(":")[0] for k, v in status.items() if k.startswith(PAST_FILE_PREFIX)]
    if past:
        out["area_past_files"] = {v: past.count(v) for v in sorted(set(past))}
    return out


def encode(snap: AssetMapSnapshot) -> bytes:
    return json.dumps(
        snap.model_dump(mode="json"), ensure_ascii=False, separators=(",", ":")
    ).encode("utf-8")


# ---------------------------------------------------------------------------
# Database
# ---------------------------------------------------------------------------


def _load_state(cur: Any) -> tuple[dict[str, CacheEntry], list[StockArchiveRow]]:
    cur.execute("select key, fetched_at, payload_gz from asset_map_source_cache")
    entries: dict[str, CacheEntry] = {}
    for key, fetched_at, blob in cur.fetchall():
        try:
            entries[key] = CacheEntry(fetched_at=fetched_at, raw=gzip.decompress(bytes(blob)))
        except (OSError, EOFError):
            continue  # unreadable copy: re-read the source
    cur.execute(
        "select week_ending, stock_tonnes, source_published from lng_stock_weekly "
        "order by week_ending"
    )
    archive = [
        StockArchiveRow(week_ending=w, tonnes=float(t), source_published=p)
        for w, t, p in cur.fetchall()
    ]
    return entries, archive


def _store(
    cur: Any,
    now: datetime,
    snap: AssetMapSnapshot,
    raw: bytes,
    cache: SourceCache,
    fresh_stock: StockResult | None,
) -> dict[str, Any]:
    advisory_lock(cur, LOCK)

    for key, data in cache.fresh.items():
        cur.execute(
            """
            insert into asset_map_source_cache (key, fetched_at, payload_gz, payload_bytes)
            values (%s, %s, %s, %s)
            on conflict (key) do update set
              fetched_at = excluded.fetched_at,
              payload_gz = excluded.payload_gz,
              payload_bytes = excluded.payload_bytes
            """,
            (key, now, gz(data), len(data)),
        )

    cur.execute(
        "delete from asset_map_source_cache where key like %s and fetched_at < %s",
        (PAST_FILE_PREFIX + "%", now - PAST_FILE_KEEP),
    )

    stock_rows = 0
    if fresh_stock is not None and fresh_stock.weeks:
        # A week keeps the publication date of the PDF its current value came
        # from; the row is rewritten only when METI revises the value.
        cur.executemany(
            """
            insert into lng_stock_weekly (week_ending, stock_tonnes, source_published)
            values (%s, %s, %s)
            on conflict (week_ending) do update set
              stock_tonnes = excluded.stock_tonnes,
              source_published = excluded.source_published,
              updated_at = now()
            where lng_stock_weekly.stock_tonnes is distinct from excluded.stock_tonnes
            """,
            [(w.week_ending, round(w.tonnes), fresh_stock.published) for w in fresh_stock.weeks],
        )
        stock_rows = len(fresh_stock.weeks)

    blob = gz(raw)
    cur.execute(
        """
        insert into asset_map_snapshots
          (id, generated_at, schema_version, payload_gz, payload_bytes, summary, updated_at)
        values ('latest', %s, %s, %s, %s, %s, now())
        on conflict (id) do update set
          generated_at = excluded.generated_at,
          schema_version = excluded.schema_version,
          payload_gz = excluded.payload_gz,
          payload_bytes = excluded.payload_bytes,
          summary = excluded.summary,
          updated_at = now()
        where asset_map_snapshots.generated_at < excluded.generated_at
        returning generated_at
        """,
        (snap.generated_at, snap.schema_version, blob, len(raw), Jsonb(summarise(snap))),
    )
    stored = cur.fetchone() is not None
    return {"stored": stored, "payload_gz_bytes": len(blob), "stock_weeks_read": stock_rows}


def run_refresh(now: datetime | None = None) -> dict[str, Any]:
    """Build the snapshot and store it. Returns a small report (also audited)."""
    now = (now or datetime.now(UTC)).astimezone(UTC)
    with compute_run(KIND) as run:
        run.set_input({"now": now.isoformat(timespec="seconds")})

        with connect() as conn:
            with conn.cursor() as cur:
                entries, archive = _load_state(cur)

        cache = SourceCache(now=now, entries=entries)
        seen: dict[str, StockResult] = {}
        snap = build_snapshot(now, make_fetchers(cache, archive, seen), served_from="database")

        areas_with_data = [a.code for a in snap.areas if a.slot_start is not None]
        if not snap.assets:
            raise RuntimeError("the build produced no assets; the stored snapshot is unchanged")
        if not areas_with_data:
            raise RuntimeError(
                "no grid operator's area file could be read; the stored snapshot is unchanged"
            )

        raw = encode(snap)
        fresh_stock = seen.get("stock") if cache.status.get("meti_lng_stock") == "fetched" else None
        with connect() as conn:
            with conn.cursor() as cur:
                written = _store(cur, now, snap, raw, cache, fresh_stock)
            conn.commit()

        report: dict[str, Any] = {
            "generated_at": snap.generated_at,
            "assets": len(snap.assets),
            "areas_with_data": areas_with_data,
            "lng_terminals": len(snap.lng.terminals),
            "stock_weeks_in_document": len(snap.lng.national.stock),
            "payload_bytes": len(raw),
            "sources": source_report(cache.status),
            **written,
        }
        run.set_output(report)
        return report


def main() -> int:
    print(json.dumps(run_refresh(), ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())


__all__ = [
    "KIND",
    "TTL",
    "CacheEntry",
    "SourceCache",
    "StockArchiveRow",
    "encode",
    "gz",
    "make_fetchers",
    "merge_stock",
    "run_refresh",
    "summarise",
]
