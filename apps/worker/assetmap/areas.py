"""Grid areas, prefecture → area mapping, and time helpers shared by the package."""

from __future__ import annotations

import re
import unicodedata
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

from .models import AreaCode

JST = ZoneInfo("Asia/Tokyo")
USER_AGENT = "jepx-storage-ingest/1.0"

AREA_ORDER: list[AreaCode] = ["HK", "TH", "TK", "CB", "HR", "KS", "CG", "SK", "KY", "OK"]

AREA_NAMES: dict[AreaCode, tuple[str, str]] = {
    "HK": ("Hokkaido", "北海道"),
    "TH": ("Tohoku", "東北"),
    "TK": ("Tokyo", "東京"),
    "CB": ("Chubu", "中部"),
    "HR": ("Hokuriku", "北陸"),
    "KS": ("Kansai", "関西"),
    "CG": ("Chugoku", "中国"),
    "SK": ("Shikoku", "四国"),
    "KY": ("Kyushu", "九州"),
    "OK": ("Okinawa", "沖縄"),
}

# HJKS "エリア" column → area code.
HJKS_AREA: dict[str, AreaCode] = {ja: code for code, (_, ja) in AREA_NAMES.items()}

_PREFECTURES: dict[AreaCode, list[str]] = {
    "HK": ["Hokkaido"],
    "TH": ["Aomori", "Iwate", "Miyagi", "Akita", "Yamagata", "Fukushima", "Niigata"],
    "TK": [
        "Ibaraki", "Tochigi", "Gunma", "Saitama", "Chiba", "Tokyo", "Kanagawa",
        "Yamanashi", "Shizuoka",
    ],
    "CB": ["Nagano", "Gifu", "Aichi", "Mie"],
    "HR": ["Toyama", "Ishikawa", "Fukui"],
    "KS": ["Shiga", "Kyoto", "Osaka", "Hyogo", "Nara", "Wakayama"],
    "CG": ["Tottori", "Shimane", "Okayama", "Hiroshima", "Yamaguchi"],
    "SK": ["Tokushima", "Kagawa", "Ehime", "Kochi"],
    "KY": ["Fukuoka", "Saga", "Nagasaki", "Kumamoto", "Oita", "Miyazaki", "Kagoshima"],
    "OK": ["Okinawa"],
}
PREFECTURE_TO_AREA: dict[str, AreaCode] = {
    pref: area for area, prefs in _PREFECTURES.items() for pref in prefs
}

# Spelling found in the GEM registry that is a plain typo of a prefecture
# name ("Hokkadio Prefecture" on several Hokkaido wind farms).
_PREFECTURE_TYPOS = {"Hokkadio": "Hokkaido"}


def canonical_prefecture(raw: str | None) -> str | None:
    """Return the English prefecture name, or None if `raw` is not one.

    Accepts the registry's variants: "Hyōgo" (macron), "Fukui Prefecture",
    "Gunma Prefecture", "Hokkadio Prefecture" (typo). Region names
    ("Kantō region"), counties and towns are not prefectures and give None.
    """
    if raw is None:
        return None
    s = str(raw).strip()
    if not s or s.lower() == "nan":
        return None
    s = unicodedata.normalize("NFKD", s)
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = re.sub(r"\s+(Prefecture|Pref\.?|-ken|-fu|-to)$", "", s, flags=re.I).strip()
    s = _PREFECTURE_TYPOS.get(s, s)
    return s if s in PREFECTURE_TO_AREA else None


def area_for_prefecture(pref: str | None) -> AreaCode | None:
    return PREFECTURE_TO_AREA.get(pref) if pref else None


def iso_utc(dt: datetime | None) -> str | None:
    """ISO-8601 UTC with a trailing Z, or None."""
    if dt is None:
        return None
    if dt.tzinfo is None:
        raise ValueError("naive datetime passed to iso_utc")
    return dt.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
