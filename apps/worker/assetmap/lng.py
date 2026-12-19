"""LNG: GEM import terminals (Oct 2026, CC BY 4.0) and METI weekly LNG stock.

Terminals: GEM Global Gas Infrastructure Tracker, LNG terminals, via the
source.coop GeoParquet mirror. One row there is one terminal *unit*
(train / phase / expansion); this module keeps Japan import units with status
operating / construction / mothballed and aggregates them per `projectid`.
Capacity uses GEM's normalised `capacityinmtpa` (the raw `capacity` column is
in the unit named by `capacityunits`, e.g. t/h for Sakaide's expansion); a
terminal's capacity is the sum over kept units, null when none has one.

Stock: METI/ANRE "発電用LNGの在庫状況" PDF, weekly end-of-week stock of the
large power utilities in 万t (10,000 t). Text extraction needs `pypdf`; when it
is not importable the stock is left empty and the caller says so.
"""

from __future__ import annotations

import re
import unicodedata
from datetime import date
from pathlib import Path

import httpx
import pyarrow as pa  # type: ignore[import-untyped, unused-ignore]
import pyarrow.parquet as pq  # type: ignore[import-untyped, unused-ignore]
from pydantic import BaseModel, ConfigDict

from common.retry import retry_transient

from .areas import USER_AGENT, area_for_prefecture, canonical_prefecture
from .models import AreaCode, LocationAccuracy, RegistryStatus
from .registry import _clean, _wkb_point, clean_owner

LNG_TERMINALS_URL = (
    "https://data.source.coop/portolan-mirrors/global-energy-monitor-catalog/"
    "oil-and-gas/lng-terminals/lng-terminals.parquet"
)
LNG_STOCK_URL = (
    "https://www.enecho.meti.go.jp/category/electricity_and_gas/electricity_measures/"
    "pdf/denryoku_LNG_stock.pdf"
)
KEEP: tuple[RegistryStatus, ...] = ("operating", "construction", "mothballed")

_COLUMNS = [
    "projectid", "unitid", "country_area", "terminalname", "unitname", "facilitytype",
    "status", "localnames", "owner", "capacity", "capacityunits", "capacityinmtpa",
    "state_province", "prefecture_district", "accuracy", "geometry", "bbox",
]


class TerminalRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    name: str
    name_ja: str | None
    prefecture: str | None
    area: AreaCode | None
    lat: float
    lon: float
    location_accuracy: LocationAccuracy
    owner: str | None
    status: RegistryStatus
    capacity_mtpa: float | None
    units: int


class TerminalLoad(BaseModel):
    model_config = ConfigDict(extra="forbid")

    terminals: list[TerminalRecord]
    japan_rows: int
    japan_import_rows_kept: int


@retry_transient
def fetch_terminals_bytes(url: str = LNG_TERMINALS_URL) -> bytes:
    r = httpx.get(url, timeout=httpx.Timeout(30.0, read=120.0),
                  headers={"User-Agent": USER_AGENT}, follow_redirects=True)
    r.raise_for_status()
    return r.content


def read_terminals_table(source: Path | bytes) -> pa.Table:
    src = pa.BufferReader(source) if isinstance(source, bytes) else str(source)
    return pq.read_table(src, columns=_COLUMNS, filters=[("country_area", "=", "Japan")])


def build_terminals(table: pa.Table) -> TerminalLoad:
    rows = table.to_pylist()
    groups: dict[str, list[dict]] = {}
    kept = 0
    for r in rows:
        if (r.get("facilitytype") or "").strip().lower() != "import":
            continue
        status = (r.get("status") or "").strip().lower()
        if status not in KEEP:
            continue
        pt = _wkb_point(r.get("geometry"))
        if pt is None:
            continue
        r["_pt"] = pt
        r["_status"] = status
        pid = _clean(r.get("projectid")) or _clean(r.get("unitid"))
        if pid is None:
            continue
        groups.setdefault(pid, []).append(r)
        kept += 1
    out: list[TerminalRecord] = []
    for pid, units in sorted(groups.items()):
        statuses = {u["_status"] for u in units}
        agg_status: RegistryStatus = (
            "operating" if "operating" in statuses
            else "construction" if "construction" in statuses else "mothballed"
        )
        first = next((u for u in units if u["_status"] == "operating"), units[0])
        caps = [float(u["capacityinmtpa"]) for u in units if u.get("capacityinmtpa") is not None]
        pref = canonical_prefecture(first.get("state_province")) or \
            canonical_prefecture(first.get("prefecture_district"))
        accs = {(u.get("accuracy") or "").strip().lower() for u in units}
        out.append(TerminalRecord(
            id=pid,
            name=_clean(first.get("terminalname")) or pid,
            name_ja=_clean(first.get("localnames")),
            prefecture=pref,
            area=area_for_prefecture(pref),
            lon=first["_pt"][0],
            lat=first["_pt"][1],
            location_accuracy="exact" if accs == {"exact"} else "approximate",
            owner=clean_owner(first.get("owner")),
            status=agg_status,
            capacity_mtpa=round(sum(caps), 3) if caps else None,
            units=len(units),
        ))
    return TerminalLoad(terminals=out, japan_rows=len(rows), japan_import_rows_kept=kept)


def load_terminals(lng_path: Path | None = None) -> TerminalLoad:
    source: Path | bytes = lng_path if lng_path is not None else fetch_terminals_bytes()
    return build_terminals(read_terminals_table(source))


# ---------------------------------------------------------------------------
# METI weekly stock
# ---------------------------------------------------------------------------


class StockWeek(BaseModel):
    model_config = ConfigDict(extra="forbid")

    week_ending: date
    tonnes: float


class StockResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    weeks: list[StockWeek]
    published: date | None
    note: str | None


@retry_transient
def fetch_stock_pdf(url: str = LNG_STOCK_URL) -> bytes:
    r = httpx.get(url, timeout=httpx.Timeout(30.0, read=60.0),
                  headers={"User-Agent": USER_AGENT}, follow_redirects=True)
    r.raise_for_status()
    return r.content


def pypdf_available() -> bool:
    try:
        import pypdf  # type: ignore[import-not-found]  # noqa: F401
    except ImportError:
        return False
    return True


def extract_pdf_text(data: bytes) -> str:
    import io

    import pypdf  # type: ignore[import-not-found]  # optional: not in pyproject yet

    reader = pypdf.PdfReader(io.BytesIO(data))
    return "\n".join((p.extract_text() or "") for p in reader.pages)


_REIWA_RE = re.compile(r"令和\s*(\d+)\s*年\s*(\d+)\s*月\s*(\d+)\s*日")
_WEEK_RE = re.compile(r"(\d{1,2})\s*/\s*(\d{1,2})\s*時点[ \t]+(\d+(?:\.\d+)?)(?![\d/])")


def parse_stock_text(text: str) -> StockResult:
    """Parse the PDF's text: weekly "M/D 時点 <万t>" pairs and the 令和 date.

    Year inference: weeks are listed oldest first and run up to the
    publication date; a week whose month is later than the publication month
    belongs to the previous year. Weeks with no value yet (e.g. "12/20 時点"
    followed by a line break) are skipped.
    """
    t = unicodedata.normalize("NFKC", text)
    m = _REIWA_RE.search(t)
    published = None
    if m:
        published = date(2018 + int(m.group(1)), int(m.group(2)), int(m.group(3)))
    weeks: list[StockWeek] = []
    if published is None:
        return StockResult(weeks=[], published=None, note="publication date not found")
    for wm in _WEEK_RE.finditer(t):
        mo, dd, val = int(wm.group(1)), int(wm.group(2)), float(wm.group(3))
        year = published.year if mo <= published.month else published.year - 1
        try:
            d = date(year, mo, dd)
        except ValueError:
            continue
        if d > published:
            continue
        weeks.append(StockWeek(week_ending=d, tonnes=val * 10_000.0))
    weeks = sorted({w.week_ending: w for w in weeks}.values(), key=lambda w: w.week_ending)
    return StockResult(weeks=weeks, published=published, note=None)


def load_stock() -> StockResult:
    """Fetch and parse the stock PDF, or return an empty result with a reason."""
    if not pypdf_available():
        return StockResult(
            weeks=[], published=None,
            note="pypdf is not installed in the worker environment, so the METI "
                 "LNG stock PDF was not parsed and the stock series is empty",
        )
    return parse_stock_text(extract_pdf_text(fetch_stock_pdf()))
