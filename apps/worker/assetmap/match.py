"""Match HJKS plants (Japanese names) to registry assets.

Normalisation (applied identically to both sides, see `normalize_plant_name`):
NFKC; whitespace removed (after picking the whitespace-separated token that
contains 発電所, if any, so "北陸電力 志賀原子力発電所" and "橘湾発電所 電源開発"
reduce to the plant); company prefixes removed (anything up to 株式会社 /
(株) / 合同会社, and the utility names in `_COMPANY_PREFIXES`); text from the
first 発電所 onward removed ("三隅発電所第1号機" → "三隅"); trailing unit
designators removed ("吉の浦1号" → "吉の浦"); trailing plant-type words
removed (原子力, 火力, 水力, 地熱, バイオマス); bracketed area tags removed
("新豊根発電所(中部)").

Matching runs per HJKS plant group (area, normalised name, coarse kind):
candidates are registry assets with an equal key (from any of their Japanese
names, or via the alias table) and a compatible kind. If some candidates are
in the same area, only those are kept; otherwise cross-area matches are
allowed (utilities own plants across area borders, e.g. TEPCO's hydro in
Nagano/Niigata). Ties go to the asset whose capacity is closest to the HJKS
plant's licensed total.
"""

from __future__ import annotations

import re
import unicodedata
from collections import defaultdict

from pydantic import BaseModel, ConfigDict

from .hjks import HjksUnit
from .models import AreaCode, AssetKind
from .registry import RegistryAsset

_COMPANY_PREFIXES = [
    "北海道電力", "東北電力", "東京電力フュエル&パワー", "東京電力リニューアブルパワー",
    "東京電力", "中部電力", "北陸電力", "関西電力", "中国電力", "四国電力", "九州電力",
    "沖縄電力", "電源開発", "J-POWER", "JERA",
]
_TYPE_SUFFIXES = ("原子力", "火力", "水力", "地熱", "バイオマス")

# HJKS 発電形式 kind → registry kinds it may match.
COMPATIBLE: dict[str, tuple[AssetKind, ...]] = {
    "nuclear": ("nuclear",),
    "gas": ("gas", "other", "oil", "coal"),
    "coal": ("coal", "other", "biomass", "gas"),
    "oil": ("oil", "gas", "other"),
    "hydro": ("hydro", "pumped_hydro"),
    "other": ("biomass", "other", "gas", "coal", "oil", "geothermal"),
}

# HJKS kind → registry kinds tried first (before the wider COMPATIBLE set).
PRIMARY: dict[str, tuple[AssetKind, ...]] = {
    "nuclear": ("nuclear",),
    "gas": ("gas",),
    "coal": ("coal",),
    "oil": ("oil",),
    "hydro": ("hydro", "pumped_hydro"),
    "other": ("biomass", "other", "geothermal"),
}

# Names that cannot match mechanically. Keys are normalised HJKS plant names,
# or "<name>@<normalised company>" for a plant whose name is shared by several
# companies' plants; values are the registry's English `plant_project_name`
# (exact), or None to keep that HJKS plant unplaced on purpose. Aliases are
# tried before the mechanical match. Each line says why.
ALIASES: dict[str, str | None] = {
    # GEM has no Japanese name for any nuclear plant: map the official
    # Japanese plant name to GEM's romanised name of the same site.
    "泊": "Tomari nuclear power plant",
    "東通": "Higashidori (Tohoku) nuclear power plant",  # HJKS unit is Tohoku EPCo's
    "女川": "Onagawa nuclear power plant",
    "東海第二": "Tokai nuclear power plant",  # GEM lists only Tokai No.2 as Tokai
    "柏崎刈羽": "Kashiwazaki Kariwa nuclear power plant",
    "浜岡": "Hamaoka nuclear power plant",
    "志賀": "Shika nuclear power plant",
    "敦賀": "Tsuruga nuclear power plant",
    "美浜": "Mihama nuclear power plant",
    "大飯": "Ohi nuclear power plant",
    "高浜": "Takahama nuclear power plant",
    "島根": "Shimane nuclear power plant",
    "伊方": "Ikata nuclear power plant",
    "玄海": "Genkai nuclear power plant",
    "川内": "Sendai nuclear power plant",  # only the nuclear 川内 is in the register
    # HJKS prefixes TEPCO's plant with the company short name "東京".
    "東京柏崎刈羽": "Kashiwazaki Kariwa nuclear power plant",
    # Thermal plants where GEM has no Japanese name, a different Japanese
    # name, or a truncated one. Each pairing is the same site and owner; the
    # capacity check is HJKS licensed total vs GEM total.
    "五井": "Shin Goi power station",  # JERA's rebuilt Goi, GEM 新五井; 2,340 = 2,340 MW
    "姫路天然ガス": "Himeji Natural Gas power station",  # no GEM local name; 1,245 = 1,245
    "福島天然ガス": "Soma Port Gas power station",  # GEM 福島ガス発電所; 1,180 = 1,180
    "君津共同": "Kimitsu power station",  # GEM local "君津"; 1,153 = 1,153
    "伊達": "Date power station",  # Hokkaido EPCo oil plant, no GEM local name; 700 = 700
    "大分共同": "Oita Co-operative power plant",  # no GEM local name; 657 = 657
    "鹿島共同": "Kashima Kyodo power station",  # GEM local "鹿島" (joint thermal)
    "戸畑共同": "Tobata power station",  # GEM 戸畑発電所, owner Kyushu co-operative; coal 415 = 415
    "ひびき": "Hibiki Natural Gas power plant",  # GEM ひびき天然ガス発電所; 623 vs 620
    "御坊": "Gobo power station",  # Kansai EPCo oil plant, no GEM local name
    "泉北天然ガス第一": "Senboku Natural Gas power plant",  # GEM "泉北天然" (truncated),
    "泉北天然ガス第二": "Senboku Natural Gas power plant",  # 555 + 554 = 1,109 MW
    "実証設備複合サイクル": "T-Point 2 power station",  # Mitsubishi Takasago demo CC; 566 = 566
    "広野igcc": "Hirono power station",  # GEM's Hirono coal (1,743) includes the 543 MW IGCC
    "勿来igcc": "Nakoso power station",  # GEM's Nakoso coal (1,975) includes the 525 MW IGCC
    "仙台": "Sendai Tohoku power station",  # Tohoku EPCo Sendai thermal; 468 = 468
    "川鉄千葉クリーンパワーステーション": "Kawatetsu Chiba Clean power station",  # literal
    "石川": "Ishikawa Uruma power station",  # Okinawa EPCo 石川 oil units; 353 = 353
    "石川石炭": "Ishikawa power station",  # GEM 石川発電所 (coal); 312 = 312
    "牧港": "Makiminato Thermal power plant",  # Okinawa EPCo, no GEM local name
    "苫小牧": "Tomakomai power station",  # Hokkaido EPCo oil, no GEM local name; 250 = 250
    "富山": "Toyama Thermal power station",  # Hokuriku EPCo oil, no GEM local name; 250 = 250
    "四日市霞": "Yokkaichi Kasumi power station",  # no GEM local name; 230 vs 233
    "和歌山共同": "Wakayama Joint power station",  # GEM local "和歌山"; 304 = 304
    "トクヤマ東": "Tokuyama East power station",  # GEM 徳山製造所 東発電所
    "宇部": "UBE Power Center power station",  # GEM ユービーイーパワーセンター; 216 = 216
    "酸素吹石炭ガス化複合発電実証試験": "Osaki CoolGen Project",  # 大崎クールジェン; 166 = 166
    "大分製鐵": "Nippon Steel Oita Works power station",  # 330 = 330
    "釜石": "Kamaishi Works power station",  # GEM 日本製鉄 釜石製鐵所
    "防府": "Chogoku Air Water Yamaguchi co-fire power station",  # GEM 防府バイオマス・石炭混焼
    "ひびき灘石炭・": "Hibikinida Biomass power station",  # GEM ひびき灘・バイオマス; 112 = 112
    "名古屋": "Nagoya power station",  # GEM 中山名古屋 (259) = HJKS 名古屋 149 +
    "名古屋第二": "Nagoya power station",  # 名古屋第二 110
    "水江": "Mizue Thermal power plant",  # 東亜石油 水江, no GEM local name
    "市原": "Ichihara power plant",  # ゼロワットパワー 市原; GEM local truncated "ゼロワットパワ"
    "茨城工場第一": "Ibaraki power plant",  # カナデビア 茨城工場; GEM owner Kanadevia; 226 vs 219
    # Mechanical match would pick a different plant with the same place name.
    "神栖": "Kamisu power station",  # HJKS 神栖火力 112 MW = GEM かみすパワー 112 MW
    #                                   (not GEM 神栖バイオマス, 50 MW)
    "広畑": "Hirohata Works power station",  # 日本製鉄 広畑 (GEM 広畑製鉄所), not
    #                                          GEM 広畑バイオマス (a separate 75 MW plant)
    "鹿島@日本製鉄": "Nippon Steel (NSC) Kashima Works power station",  # GEM 日本製鉄 鹿島製鐵所
    "鹿島@eneos": None,  # ENEOS refinery plant; the registry's 鹿島 entries are JERA's
    #                      鹿島火力 and 鹿島共同, different plants: leave unplaced
}


def normalize_plant_name(raw: str | None) -> str:
    """Reduce a plant name to its place-name core (see module docstring)."""
    if not raw:
        return ""
    s = unicodedata.normalize("NFKC", str(raw)).strip()
    tokens = [t for t in re.split(r"\s+", s) if t]
    idx = next((i for i, t in enumerate(tokens) if "発電所" in t), None)
    if len(tokens) > 1 and idx is not None:
        s = tokens[idx]
        # "大分 第2発電所": the token alone is only an ordinal; keep the place.
        if idx > 0 and s.startswith("第"):
            s = tokens[idx - 1] + s
    else:
        s = "".join(tokens)
    s = re.sub(r"[((][^))]*[))]", "", s)  # bracketed tags: (中部), (千葉地区)
    m = re.match(r"^.*?(株式会社|\(株\)|㈱|合同会社|有限会社)(.+)$", s)
    if m:
        s = m.group(2)
    s = re.sub(r"(株式会社|\(株\)|㈱)$", "", s)
    changed = True
    while changed:
        changed = False
        for p in _COMPANY_PREFIXES:
            if s.startswith(p) and len(s) > len(p):
                s = s[len(p):]
                changed = True
    i = s.find("発電所")
    if i > 0:
        s = s[:i]
    elif s.endswith("発電") and len(s) > 2:  # truncated "…発電" in some GEM names
        s = s[:-2]
    s = re.sub(r"(第?\d+号(機|系列|発電設備)?|第?\d+-\d+号|GT\d+号?)$", "", s)
    changed = True
    while changed:
        changed = False
        for suf in _TYPE_SUFFIXES:
            if s.endswith(suf) and len(s) > len(suf):
                s = s[: -len(suf)]
                changed = True
    return s.strip().lower()


class PlantGroup(BaseModel):
    """HJKS units of one plant (same area, normalised name, coarse kind, company)."""

    model_config = ConfigDict(extra="forbid")

    area: AreaCode | None
    key: str
    company_key: str
    kind: str
    plant_names: list[str]
    units: list[HjksUnit]

    @property
    def capacity_mw(self) -> float:
        return sum(u.capacity_mw for u in self.units)


class MatchResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    matched: dict[str, list[PlantGroup]]  # asset id → plant groups
    unmatched: list[PlantGroup]
    via_alias: list[str]
    via_company: list[str]
    unplaced_by_alias: list[str]


def group_units(units: list[HjksUnit]) -> list[PlantGroup]:
    groups: dict[tuple[AreaCode | None, str, str, str], PlantGroup] = {}
    for u in units:
        key = normalize_plant_name(u.plant_name)
        ckey = normalize_plant_name(u.company)
        gk = (u.area, key, u.kind, ckey)
        g = groups.get(gk)
        if g is None:
            g = PlantGroup(area=u.area, key=key, company_key=ckey, kind=u.kind,
                           plant_names=[], units=[])
            groups[gk] = g
        if u.plant_name not in g.plant_names:
            g.plant_names.append(u.plant_name)
        g.units.append(u)
    return list(groups.values())


def asset_keys(a: RegistryAsset) -> set[str]:
    keys: set[str] = set()
    for n in a.local_names:
        k = normalize_plant_name(n)
        if k:
            keys.add(k)
        # Local names can list several names in one string separated by spaces.
        for t in re.split(r"\s+", unicodedata.normalize("NFKC", n)):
            kt = normalize_plant_name(t)
            if kt and "発電所" in t:
                keys.add(kt)
    return keys


def _pick(cands: list[RegistryAsset], g: PlantGroup, kinds: tuple[AssetKind, ...]
          ) -> RegistryAsset | None:
    cands = [a for a in cands if a.kind in kinds]
    if not cands:
        return None
    same_area = [a for a in cands if a.area == g.area]
    if same_area:
        cands = same_area
    cands.sort(key=lambda a: (kinds.index(a.kind), abs(a.capacity_mw - g.capacity_mw)))
    return cands[0]


def match_plants(groups: list[PlantGroup], assets: list[RegistryAsset]) -> MatchResult:
    """Order of attempts per plant group:

    1. alias table ("name@company" first, then "name"); None = unplaced on purpose;
    2. normalised plant name against registry Japanese names, primary kinds;
    3. normalised company name against registry Japanese names (e.g. HJKS
       鹿島火力発電所 of 鹿島パワー株式会社 ↔ GEM "鹿島パワー"), compatible kinds;
    4. normalised plant name, compatible kinds.
    """
    by_key: dict[str, list[RegistryAsset]] = defaultdict(list)
    by_english: dict[str, list[RegistryAsset]] = defaultdict(list)
    for a in assets:
        for k in asset_keys(a):
            by_key[k].append(a)
        by_english[a.name].append(a)

    matched: dict[str, list[PlantGroup]] = defaultdict(list)
    unmatched: list[PlantGroup] = []
    via_alias: list[str] = []
    via_company: list[str] = []
    unplaced_by_alias: list[str] = []
    for g in groups:
        kinds = COMPATIBLE.get(g.kind, ())
        best: RegistryAsset | None = None
        alias_key = next((k for k in (f"{g.key}@{g.company_key}", g.key) if k in ALIASES), None)
        if alias_key is not None:
            target = ALIASES[alias_key]
            if target is None:
                unplaced_by_alias.append(g.plant_names[0])
                unmatched.append(g)
                continue
            best = _pick(by_english.get(target, []), g, kinds)
            if best is not None:
                via_alias.append(f"{g.plant_names[0]} → {best.name}")
        if best is None:
            best = _pick(by_key.get(g.key, []), g, PRIMARY.get(g.kind, ()))
        if best is None and g.company_key:
            best = _pick(by_key.get(g.company_key, []), g, kinds)
            if best is not None:
                via_company.append(f"{g.plant_names[0]} ({g.company_key}) → {best.name}")
        if best is None:
            best = _pick(by_key.get(g.key, []), g, kinds)
        if best is None:
            unmatched.append(g)
            continue
        matched[best.id].append(g)
    return MatchResult(matched=dict(matched), unmatched=unmatched, via_alias=via_alias,
                       via_company=via_company, unplaced_by_alias=unplaced_by_alias)
