"""Name normalisation and plant matching on real HJKS / GEM names."""

from __future__ import annotations

from datetime import datetime

import pytest

from assetmap.areas import JST
from assetmap.hjks import build_state
from assetmap.match import group_units, match_plants, normalize_plant_name
from assetmap.registry import build_registry, read_gipt_table


@pytest.mark.parametrize(
    ("raw", "key"),
    [
        ("三隅発電所第１号機", "三隅"),
        ("島根原子力発電所第２号機", "島根"),
        ("吉の浦1号", "吉の浦"),
        ("北陸電力　志賀原子力発電所", "志賀"),  # ideographic space + company prefix
        ("橘湾発電所 電源開発", "橘湾"),  # GEM: company after the plant
        ("電源開発橘湾火力発電所", "橘湾"),  # HJKS: company before the plant
        ("東京電力フュエル＆パワー株式会社五井火力発電所６号機", "五井"),
        ("ＪＦＥスチール株式会社　東日本製鉄所（京浜地区）扇島火力発電所", "東日本製鉄所扇島"),
        ("電源開発新豊根発電所（中部）", "新豊根"),
        ("黒部川第二発電所", "黒部川第二"),  # kanji ordinal kept
        ("大分 第２発電所", "大分第2"),  # bare ordinal token keeps its place name
        ("川崎天然ガス発電", "川崎天然ガス"),  # GEM's truncated name
        ("田原バイオマス発電所", "田原"),
        ("勿来ＩＧＣＣ発電所", "勿来igcc"),
    ],
)
def test_normalize_plant_name(raw, key):
    assert normalize_plant_name(raw) == key


@pytest.fixture
def matched(fixtures):
    reg = build_registry(read_gipt_table(fixtures / "gipt_japan_sample.parquet"))
    st = build_state((fixtures / "hjks_units_sample.csv").read_bytes(),
                     (fixtures / "hjks_outages_sample.csv").read_bytes(),
                     datetime(2026, 12, 17, 4, 30, tzinfo=JST))
    groups = group_units(st.units)
    res = match_plants(groups, reg.assets)
    by_id = {a.id: a for a in reg.assets}
    pairs = {
        name: by_id[aid].name
        for aid, gl in res.matched.items() for g in gl for name in g.plant_names
    }
    return res, pairs, st


def test_every_nuclear_unit_is_placed(matched):
    res, pairs, st = matched
    nuclear = [u for u in st.units if u.kind == "nuclear"]
    placed = {u.plant_name for g in (g for gl in res.matched.values() for g in gl)
              for u in g.units if u.kind == "nuclear"}
    assert {u.plant_name for u in nuclear} == placed
    assert pairs["東京柏崎刈羽"] == "Kashiwazaki Kariwa nuclear power plant"
    assert pairs["川内原子力発電所"] == "Sendai nuclear power plant"
    assert pairs["東通原子力発電所"] == "Higashidori (Tohoku) nuclear power plant"


def test_same_name_plants_split_by_company_and_capacity(matched):
    _, pairs, _ = matched
    # Two 松浦 plants (Kyushu EPCo 1,700 MW, J-POWER 2,000 MW) stay distinct.
    assert pairs["松浦発電所"] == "Matsuura Kyushu power station"
    assert pairs["電源開発松浦火力発電所"] == "Matsuura J-POWER power station"


def test_shared_place_name_resolved_by_kind_company_and_alias(matched):
    res, pairs, _ = matched
    by_company = {g.company_key: g for gl in res.matched.values() for g in gl}
    assert "鹿島パワー" in by_company  # coal 鹿島火力 of 鹿島パワー → GEM "鹿島パワー"
    assert any("Kashima Works power station" in v for v in res.via_company)
    assert pairs["神栖火力発電所"] == "Kamisu power station"  # alias, not the 50 MW biomass
    assert "鹿島発電所" in res.unplaced_by_alias  # ENEOS: deliberately unplaced


def test_hydro_matches_by_japanese_name(matched):
    _, pairs, _ = matched
    assert pairs["電源開発御母衣発電所"] == "Miboro hydroelectric plant"
    assert pairs["電源開発新豊根発電所(中部)"] == "Shintoyone hydroelectric plant"
