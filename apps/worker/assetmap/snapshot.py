"""Build the AssetMapSnapshot and write it to disk.

    python -m assetmap.snapshot --out PATH [--gipt-path P] [--lng-path P]

`build_snapshot(now, fetchers)` takes every external read as an injected
callable so tests can run it offline on fixtures. The CLI wires the real
fetchers (GEM parquet download unless a local path is given, HJKS, the nine
grid operators' CSVs, METI's stock PDF) and writes
`served_from: "local-snapshot"`. No database access.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from . import area_live, estimate, hjks, lng, match, registry
from .area_live import AreaSeries
from .areas import AREA_NAMES, AREA_ORDER, iso_utc
from .estimate import AllocTarget
from .hjks import HjksState, HjksUnit
from .lng import StockResult, TerminalLoad
from .models import (
    AreaCode,
    AreaFuelOutput,
    AreaLive,
    AreaStorage,
    Asset,
    AssetMapSnapshot,
    AssetUnit,
    Basis,
    Coverage,
    LngAssumptions,
    LngBlock,
    LngNational,
    LngStockWeek,
    LngTerminal,
    SourceNote,
    UnplacedUnit,
)
from .registry import RegistryAsset, RegistryLoad

GEM_LICENCE = (
    "CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). © Global Energy Monitor."
)
HJKS_TERMS = (
    "© Japan Electric Power Exchange (JEPX). HJKS terms: 利用する場合は、出所を明示した上で"
    "ご利用下さい (state the source when using the content)."
)
TSO_TERMS = (
    "Published on the grid operator's website; reuse is subject to that site's terms of "
    "use, which were not reviewed for this build."
)
METI_TERMS = (
    "Agency for Natural Resources and Energy (METI) website; reuse is subject to the "
    "site's terms of use, which were not reviewed for this build."
)


@dataclass
class Fetchers:
    """External reads, injected so the build is testable offline."""

    registry: Callable[[], RegistryLoad]
    terminals: Callable[[], TerminalLoad]
    hjks_units: Callable[[], bytes | str]
    hjks_outages: Callable[[datetime], bytes | str]
    area: Callable[[str, datetime], AreaSeries]
    stock: Callable[[], StockResult]


def live_fetchers(gipt_path: Path | None = None, lng_path: Path | None = None) -> Fetchers:
    return Fetchers(
        registry=lambda: registry.load_registry(gipt_path),
        terminals=lambda: lng.load_terminals(lng_path),
        hjks_units=hjks.fetch_units_csv,
        hjks_outages=hjks.fetch_outages_csv,
        area=lambda code, now: area_live.read_area(code, now),
        stock=lng.load_stock,
    )


def _r(x: float | None, nd: int = 1) -> float | None:
    return None if x is None else round(x, nd)


def _unit_label(name: str) -> str:
    """Unit name without HJKS's grid tags, e.g. "勿来8号機（東北系）" → "勿来8号機"."""
    s = unicodedata.normalize("NFKC", name)
    return re.sub(r"\([^)]*系\)$", "", s).strip()


def _merge_units(groups: list[match.PlantGroup]) -> tuple[list[AssetUnit], int]:
    """HJKS units of one asset → AssetUnit list.

    A unit registered twice under different grid tags (勿来 8/9号機 appear as
    （東北系） and （東京系）, each with the full 600 MW) is kept once, with the
    larger unavailable capacity. When an asset gathers several HJKS plant
    names, unit labels are prefixed with the plant name so "1号機" of two
    plants stay distinct.
    """
    plants = {n for g in groups for n in g.plant_names}
    multi = len(plants) > 1
    merged: dict[tuple[str, str], tuple[HjksUnit, str]] = {}
    dupes = 0
    for g in groups:
        for u in g.units:
            label = _unit_label(u.unit_name)
            key = (u.plant_name, label)
            if key in merged:
                # Same physical unit listed under two grid tags: show it once,
                # untagged, with the more severe live state.
                dupes += 1
                prev, _ = merged[key]
                worse = (u.live.unavailable_mw or 0.0) > (prev.live.unavailable_mw or 0.0)
                keep = u if worse else prev
                merged[key] = (keep, f"{u.plant_name} {label}" if multi else label)
                continue
            merged[key] = (u, f"{u.plant_name} {u.unit_name}" if multi else u.unit_name)
    units = [
        AssetUnit(name=shown, capacity_mw=round(u.capacity_mw, 3), live=u.live)
        for u, shown in merged.values()
    ]
    return units, dupes


@dataclass
class _Work:
    reg: RegistryAsset
    area: AreaCode | None
    disclosed: bool
    units: list[AssetUnit]
    available_mw: float | None
    output_mw: float | None = None
    output_basis: Basis | None = None
    fill: float | None = None
    fill_basis: Basis | None = None


def build_snapshot(now: datetime, fetchers: Fetchers,
                   served_from: str = "local-snapshot") -> AssetMapSnapshot:
    now = now.astimezone(UTC)
    notes: list[str] = []

    # --- registry -----------------------------------------------------------
    reg = fetchers.registry()

    # --- HJKS ---------------------------------------------------------------
    state: HjksState | None
    try:
        state = hjks.build_state(fetchers.hjks_units(), fetchers.hjks_outages(now), now)
    except Exception as e:  # noqa: BLE001 - degrade: no live unit state
        state = None
        notes.append(f"HJKS could not be read ({type(e).__name__}: {e}); no asset carries "
                     "live unit state in this snapshot.")
    groups = match.group_units(state.units) if state else []
    mres = match.match_plants(groups, reg.assets)

    # --- assets -------------------------------------------------------------
    work: list[_Work] = []
    merged_dupes = 0
    for a in reg.assets:
        gl = mres.matched.get(a.id, [])
        if gl:
            units, d = _merge_units(gl)
            merged_dupes += d
            # A derate with no published amount (unavailable_mw is null) is
            # counted as fully available here: an upper bound, stated in coverage.
            avail = sum(
                u.capacity_mw - ((u.live.unavailable_mw or 0.0) if u.live else 0.0) for u in units
            )
            areas = {g.area for g in gl if g.area}
            area: AreaCode | None
            if a.area in areas:
                area = a.area
            elif areas:
                area = max(gl, key=lambda g: g.capacity_mw).area
            else:
                area = a.area
            work.append(_Work(reg=a, area=area, disclosed=True, units=units,
                              available_mw=round(avail, 3)))
        else:
            work.append(_Work(reg=a, area=a.area, disclosed=False, units=[], available_mw=None))

    # --- areas: live series ------------------------------------------------
    series: dict[str, AreaSeries] = {}
    for code in AREA_ORDER:
        try:
            series[code] = fetchers.area(code, now)
        except Exception as e:  # noqa: BLE001
            series[code] = AreaSeries(area=code, slots=[], urls=[], errors=[repr(e)])

    areas_out: list[AreaLive] = []
    burn_by_area: dict[AreaCode, float | None] = {}
    for code in AREA_ORDER:
        s = series[code]
        latest = s.latest
        name, name_ja = AREA_NAMES[code]
        in_area = [w for w in work if w.area == code]
        attributed_disc = 0.0
        attribution_base = 0.0
        if latest is not None:
            for fuel, kinds in estimate.FUEL_TO_KINDS.items():
                assets_k = [w for w in in_area if w.reg.kind in kinds]
                if fuel not in latest.fuels:
                    continue  # column blank in this file: those assets stay null
                x = latest.fuels[fuel]
                targets = [
                    AllocTarget(
                        id=w.reg.id, kind=w.reg.kind, disclosed=w.disclosed,
                        weight_mw=(w.available_mw or 0.0) if w.disclosed
                        else w.reg.operating_capacity_mw,
                    )
                    for w in assets_k if w.disclosed or w.reg.status == "operating"
                ]
                fleet = (
                    estimate.trailing_peak([sl.fuels[fuel] for sl in s.slots if fuel in sl.fuels])
                    if fuel in estimate.PARTIAL_COVERAGE_FUELS else 0.0
                )
                res = estimate.allocate(x, targets, signed=fuel in estimate.SIGNED_FUELS,
                                        fleet_mw=fleet)
                for w in assets_k:
                    if w.reg.id in res.outputs:
                        w.output_mw = _r(res.outputs[w.reg.id])
                        w.output_basis = "allocated"
                    elif w.disclosed or w.reg.status == "operating":
                        # Zero weight (all units out, or zero capacity): no share.
                        w.output_mw = 0.0
                        w.output_basis = "allocated"
                if fuel in estimate.ATTRIBUTION_FUELS:
                    attributed_disc += res.attributed_disclosed_mw
                    attribution_base += max(0.0, x)
        # storage
        pumped = [(sl.slot_start, sl.fuels["pumped"]) for sl in s.slots if "pumped" in sl.fuels]
        battery = [(sl.slot_start, sl.fuels["battery"]) for sl in s.slots
                   if "battery" in sl.fuels]
        pf = estimate.storage_fill(pumped, estimate.PUMPED_EFFICIENCY)
        bf = estimate.storage_fill(battery, estimate.BATTERY_EFFICIENCY)
        for w in in_area:
            if w.reg.kind == "pumped_hydro" and pf.fill is not None:
                w.fill, w.fill_basis = pf.fill, "modelled"
            if w.reg.kind == "battery" and bf.fill is not None:
                w.fill, w.fill_basis = bf.fill, "modelled"
        lng_mw = latest.fuels.get("lng") if latest else None
        burn = estimate.lng_burn_t_per_h(lng_mw)
        burn_by_area[code] = burn
        areas_out.append(AreaLive(
            code=code, name=name, name_ja=name_ja,
            slot_start=iso_utc(latest.slot_start) if latest else None,
            demand_mw=_r(latest.demand_mw) if latest else None,
            by_fuel=[AreaFuelOutput(fuel=f, output_mw=v) for f, v in latest.fuels.items()]
            if latest else [],
            solar_curtailed_mw=latest.curtailed.get("solar") if latest else None,
            wind_curtailed_mw=latest.curtailed.get("wind") if latest else None,
            attributed_share=round(attributed_disc / attribution_base, 4)
            if latest and attribution_base > 0 else None,
            storage=AreaStorage(
                pumped_net_mw=latest.fuels.get("pumped") if latest else None,
                battery_net_mw=latest.fuels.get("battery") if latest else None,
                pumped_fill=pf.fill, battery_fill=bf.fill,
                fill_window_days=max(pf.window_days, bf.window_days),
            ),
            lng_burn_t_per_h=burn,
        ))

    assets_out = [
        Asset(
            id=w.reg.id, name=w.reg.name, name_ja=w.reg.name_ja, kind=w.reg.kind,
            area=w.area, status=w.reg.status, capacity_mw=w.reg.capacity_mw,
            lat=w.reg.lat, lon=w.reg.lon, location_accuracy=w.reg.location_accuracy,
            owner=w.reg.owner, prefecture=w.reg.prefecture, start_year=w.reg.start_year,
            disclosed=w.disclosed, units=w.units, available_mw=w.available_mw,
            output_mw=w.output_mw, output_basis=w.output_basis,
            fill=w.fill, fill_basis=w.fill_basis,
        )
        for w in work
    ]

    # --- LNG ----------------------------------------------------------------
    try:
        tl = fetchers.terminals()
        terminals = tl.terminals
        if not terminals:
            notes.append("GEM's LNG terminal file had no Japan import terminals with status "
                         "operating/construction/mothballed; the terminal list is empty.")
    except Exception as e:  # noqa: BLE001
        terminals = []
        notes.append(f"LNG terminals could not be read ({type(e).__name__}); the terminal "
                     "list is empty.")
    sendout: dict[str, float | None] = {}
    for code in AREA_ORDER:
        ops = {t.id: t.capacity_mtpa for t in terminals
               if t.area == code and t.status == "operating"}
        sendout.update(estimate.share_by_capacity(burn_by_area.get(code), ops))
    terminals_out = [
        LngTerminal(
            id=t.id, name=t.name, name_ja=t.name_ja, area=t.area, lat=t.lat, lon=t.lon,
            location_accuracy=t.location_accuracy, owner=t.owner, status=t.status,
            capacity_mtpa=t.capacity_mtpa, sendout_t_per_h=sendout.get(t.id),
            sendout_basis="allocated" if sendout.get(t.id) is not None else None,
        )
        for t in terminals
    ]
    burns = [b for b in burn_by_area.values() if b is not None]
    national_burn = round(sum(burns), 1) if burns else None
    try:
        stock = fetchers.stock()
    except Exception as e:  # noqa: BLE001
        stock = StockResult(weeks=[], published=None,
                            note=f"METI stock PDF could not be read ({type(e).__name__})")
    if stock.note:
        notes.append(f"LNG stock: {stock.note}.")
    arrivals = estimate.implied_arrivals(
        [(w.week_ending.isoformat(), w.tonnes) for w in stock.weeks], national_burn)
    missing_burn = [c for c in AREA_ORDER if burn_by_area.get(c) is None]
    lng_note = (
        "Burn = reported area LNG-fired output (MW) x 0.14 t LNG/MWh: 1 MWh of electricity "
        "at about 50% fleet efficiency needs about 7.2 GJ of fuel, and LNG carries about "
        "52-55 GJ/t (HHV). It is a snapshot rate at each area's latest half-hour, not a "
        "weekly average. The METI stock covers the large power utilities only, so implied "
        "arrivals (latest weekly stock change + burn x 168 h) are a rough indication only. "
        "Terminal send-out shares each area's burn across that area's operating terminals "
        "pro rata to regasification capacity (city-gas send-out is not included)."
    )
    if missing_burn:
        lng_note += (" Areas without LNG burn (no data or no LNG column): "
                     f"{', '.join(missing_burn)}.")
    national = LngNational(
        stock=[LngStockWeek(week_ending=w.week_ending.isoformat(), tonnes=w.tonnes)
               for w in stock.weeks],
        stock_source_updated=stock.published.isoformat() if stock.published else None,
        burn_t_per_h=national_burn,
        implied_arrivals_t_per_week=arrivals,
        assumptions=LngAssumptions(tonnes_lng_per_mwh=estimate.TONNES_LNG_PER_MWH,
                                   note=lng_note),
    )

    # --- coverage -----------------------------------------------------------
    unplaced = [
        UnplacedUnit(area=g.area or "", plant=u.plant_name, unit=u.unit_name,
                     capacity_mw=round(u.capacity_mw, 3), kind=g.kind)
        for g in mres.unmatched for u in g.units
    ]
    placed_units = sum(len(g.units) for gl in mres.matched.values() for g in gl)
    total_units = len(state.units) if state else 0
    notes.extend(_coverage_notes(reg, state, mres, series, merged_dupes, work))

    sources = _sources(now, state, series, stock, terminals_out)

    return AssetMapSnapshot(
        schema_version=1,
        generated_at=iso_utc(now) or "",
        served_from="database" if served_from == "database" else "local-snapshot",
        areas=areas_out,
        assets=assets_out,
        lng=LngBlock(terminals=terminals_out, national=national),
        sources=sources,
        coverage=Coverage(
            assets_total=len(assets_out),
            disclosed_units_total=total_units,
            disclosed_units_placed=placed_units,
            unplaced_units=unplaced,
            notes=notes,
        ),
    )


def _coverage_notes(reg: RegistryLoad, state: HjksState | None, mres: match.MatchResult,
                    series: dict[str, AreaSeries], merged_dupes: int,
                    work: list[_Work]) -> list[str]:
    n: list[str] = []
    n.append(
        f"Registry: GEM Global Integrated Power Tracker, {reg.rows_kept} Japan unit rows kept "
        f"(operating/construction/mothballed), {reg.rows_dropped_provenance} dropped because "
        "GEM flags them as wiki-solar or TransitionZero sourced (non-CC-BY), aggregated to "
        "one asset per GEM location and kind. Utility-scale solar is GEM's coverage, not "
        "every PV plant in Japan; rooftop and small PV are absent."
    )
    n.append(
        "Area of an asset: the exchange's area for plants matched to HJKS; otherwise the "
        "registry prefecture mapped to a grid area. This is approximate at borders: "
        "Shizuoka is split between Tokyo (50 Hz, east of the Fuji River) and Chubu (60 Hz) "
        "but is mapped to Tokyo; Fukui's nuclear plants belong to Kansai (matched ones take "
        "HJKS's area); some plants sell into another area (e.g. TEPCO hydro in Nagano/Niigata, "
        "Joban's Nakoso in both Tohoku and Tokyo)."
    )
    if reg.assets_area_from_neighbours or reg.assets_without_area:
        n.append(
            f"{reg.assets_without_prefecture} registry assets name no prefecture (GEM gives a "
            f"city or county instead, mostly hydro, wind and geothermal). "
            f"{reg.assets_area_from_neighbours} of them took the grid area shared by their "
            f"{registry.NEIGHBOUR_K} nearest assets with a known prefecture (all within "
            f"{registry.NEIGHBOUR_MAX_KM:.0f} km); {reg.assets_without_area} remain without "
            "an area (unless matched to HJKS) and get no allocated output."
        )
    if state is not None:
        n.append(
            "Live unit state: JEPX HJKS. A stop or derate is in effect when its start "
            "(停止日時) is at or before now and its expected return date (復旧予定日) is "
            "empty or later than today (a return dated today counts as returned, as in the "
            "exchange's own filter). Only the latest revision of a record is used. "
            f"{state.in_effect_records} records in effect; {state.superseded_dropped} "
            "superseded revisions dropped; records for units no longer registered ignored "
            f"({state.in_effect_unregistered_ignored})."
        )
        if state.old_open_ended_in_effect:
            n.append(
                f"{state.old_open_ended_in_effect} open-ended HJKS stops in effect started more "
                "than two years ago (long-term shutdowns, including most nuclear). Some may be "
                "stale records the operator never closed; they are shown as published."
            )
        if state.derates_without_amount:
            n.append(
                f"{state.derates_without_amount} units are derated without a published amount; "
                "their unavailable capacity is left empty, and their plant's available "
                "capacity counts them in full (an upper bound)."
            )
        cap = {k: 0.0 for k in match.COMPATIBLE}
        hit = {k: 0.0 for k in match.COMPATIBLE}
        cnt = {k: 0 for k in match.COMPATIBLE}
        hcnt = {k: 0 for k in match.COMPATIBLE}
        for u in state.units:
            cap[u.kind] = cap.get(u.kind, 0.0) + u.capacity_mw
            cnt[u.kind] = cnt.get(u.kind, 0) + 1
        for gl in mres.matched.values():
            for g in gl:
                hit[g.kind] = hit.get(g.kind, 0.0) + g.capacity_mw
                hcnt[g.kind] = hcnt.get(g.kind, 0) + len(g.units)
        parts = [
            f"{k} {hcnt[k]}/{cnt[k]} units, {hit[k]:,.0f}/{cap[k]:,.0f} MW"
            for k in cap if cnt.get(k)
        ]
        tot_mw, tot_hit = sum(cap.values()), sum(hit.values())
        n.append(
            "HJKS plants placed on the map (matched to a registry asset by normalised "
            "Japanese name, compatible kind and, where possible, area; "
            f"{len(mres.via_alias)} via the alias table in assetmap/match.py): "
            + "; ".join(parts)
            + f". Overall {tot_hit:,.0f} of {tot_mw:,.0f} MW "
            f"({(tot_hit / tot_mw * 100 if tot_mw else 0):.1f}%). Unplaced units have no "
            "coordinates and are listed in unplaced_units, not drawn."
        )
        if merged_dupes:
            n.append(
                f"{merged_dupes} HJKS units registered twice under two grid areas (勿来 8 and 9 "
                "号機, （東北系）/（東京系）, 600 MW each) are shown once on the asset."
            )
    n.append(
        "Asset output_mw (basis allocated): each area's reported output for a fuel at its "
        "latest half-hour is shared across that area's assets of the matching kind pro rata "
        "to available capacity (disclosed assets: capacity minus HJKS stops/derates; others: "
        "registry operating capacity), never above an asset's available capacity; any "
        "excess stays unattributed. Fuels: 原子力→nuclear, 火力(LNG)→gas, 火力(石炭)→coal, "
        "火力(石油)→oil, 水力→hydro, 地熱→geothermal, バイオマス→biomass, 太陽光→solar, "
        "風力→wind (onshore+offshore), 揚水→pumped_hydro (signed, negative = pumping, "
        "pumping capacity assumed equal to generating capacity). 火力(その他) (by-product "
        "gas etc.) is not allocated, so kind 'other' has no output. Registry capacities and "
        "real dispatch differ, so these are indications, not metered unit output."
    )
    solar_mw = sum(w.reg.operating_capacity_mw for w in work if w.reg.kind == "solar")
    n.append(
        f"The registry's operating utility-scale solar totals {solar_mw:,.0f} MW, far below "
        "Japan's installed PV, and it is incomplete for small hydro, biomass and wind too. "
        "For solar, wind, hydro, geothermal and biomass an area's reported output is "
        "therefore shared over the larger of the registry capacity and that area's highest "
        f"reported output of the fuel in the trailing {area_live.FILL_WINDOW_DAYS} days: where the "
        "registry is the smaller, each asset is shown at the area fleet's present output as "
        "a share of its recent peak, and the output of plants that are not in the registry "
        "stays unattributed. At the moment of the peak this overstates an asset, because a "
        "fleet's peak output is below its capacity."
    )
    n.append(
        "attributed_share: share of an area's reported nuclear + LNG + coal + oil + hydro "
        "output that the allocation placed on HJKS-disclosed assets."
    )
    n.append(
        "Storage fill (basis modelled): from each area's signed 揚水 (pumped storage) series "
        "over the trailing days of the current month's file (up to 14), stored energy E(t) "
        "accumulates pumping MWh x 0.70 minus generation MWh; fill = (E_now - min E) / "
        "(max E - min E) over that window, null if the range is zero. Same for 蓄電池 "
        "(batteries) with 0.85. Every pumped-hydro asset in an area gets the area's fill. "
        "This is a position within the recent cycle, not a reservoir level: the window "
        "starts from an unknown level, real round-trip losses vary by plant, and inflows "
        "and spills are ignored."
    )
    for code in AREA_ORDER:
        s = series[code]
        if s.latest is None:
            why = "; ".join(s.errors[:2]) if s.errors else "no usable rows"
            n.append(f"{code}: no area output this snapshot ({why}); its assets' outputs "
                     "and its storage fill are null.")
    no_area = sum(1 for w in work if w.area is None)
    if no_area:
        n.append(f"{no_area} assets have no grid area; their output is null.")
    n.append(
        "Okinawa (OK) is not a JEPX area and its operator's CSV is not wired in this "
        "build; Okinawa assets are drawn without live output."
    )
    return n


def _sources(now: datetime, state: HjksState | None, series: dict[str, AreaSeries],
             stock: StockResult, terminals: list[LngTerminal]) -> list[SourceNote]:
    out = [
        SourceNote(
            id="gem_gipt",
            label="Global Energy Monitor, Global Integrated Power Tracker, September 2026 "
                  "release (GeoParquet mirror by portolan-mirrors on source.coop)",
            url=registry.GIPT_URL,
            licence=GEM_LICENCE,
            as_of="2026-09",
            processing="Filtered to Japan and to status operating/construction/mothballed; "
                       "rows flagged wiki-solar or TransitionZero sourced removed; unit rows "
                       "summed per location and kind; type/technology/fuel mapped to asset "
                       "kinds; prefectures mapped to grid areas (some inferred from nearby "
                       "assets); matched plants given the exchange's area and live unit state.",
        ),
        SourceNote(
            id="gem_lng_terminals",
            label="Global Energy Monitor, Global Gas Infrastructure Tracker, LNG terminals, "
                  "October 2026 release (GeoParquet mirror on source.coop)",
            url=lng.LNG_TERMINALS_URL,
            licence=GEM_LICENCE,
            as_of="2026-10",
            processing="Filtered to Japan import terminals with status operating/"
                       "construction/mothballed; units summed per terminal (capacityinmtpa); "
                       "prefectures mapped to grid areas; send-out estimated (see notes)."
            + ("" if terminals else " No terminals were kept in this snapshot."),
        ),
        SourceNote(
            id="jepx_hjks",
            label="JEPX 発電情報公開システム (HJKS): unit register and outage disclosures",
            url="https://hjks.jepx.or.jp/hjks/",
            licence=HJKS_TERMS,
            as_of=iso_utc(state.latest_update) if state and state.latest_update else None,
            processing="Stops and derates in effect at snapshot time derived from the "
                       "published records (latest revision per record); units merged to "
                       "plants and matched to registry assets by name.",
        ),
    ]
    tso_names = {
        "HK": "Hokkaido Electric Power Network", "TH": "Tohoku Electric Power Network",
        "TK": "TEPCO Power Grid", "CB": "Chubu Electric Power Grid",
        "HR": "Hokuriku Electric Power Transmission & Distribution",
        "KS": "Kansai Transmission and Distribution", "CG": "Chugoku Electric Power Network",
        "SK": "Shikoku Electric Power Transmission & Distribution",
        "KY": "Kyushu Electric Power Transmission and Distribution",
    }
    for code, label in tso_names.items():
        s = series.get(code)
        url = s.urls[-1] if s and s.urls else (
            area_live._area_supply.AREA_SOURCES[code].monthly_url_pattern or "")
        out.append(SourceNote(
            id=f"tso_{code.lower()}",
            label=f"{label}: エリア需給実績 (area supply and demand, half-hourly)",
            url=url,
            licence=TSO_TERMS,
            as_of=iso_utc(s.latest.slot_start) if s and s.latest else None,
            processing="Latest half-hour with data read as reported (slot start in UTC; "
                       "Kyushu's period-end labels shifted back 30 min); output shared "
                       "across assets and storage fill / LNG burn modelled from it.",
        ))
    out.append(SourceNote(
        id="meti_lng_stock",
        label="METI/ANRE 発電用LNGの在庫状況 (weekly LNG stock of the large power utilities)",
        url=lng.LNG_STOCK_URL,
        licence=METI_TERMS,
        as_of=stock.weeks[-1].week_ending.isoformat() if stock.weeks else None,
        processing="Weekly values converted from 万t to tonnes; implied arrivals modelled."
        if stock.weeks else "Not parsed in this snapshot (see coverage notes).",
    ))
    return out


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="Build the asset-map snapshot JSON.")
    p.add_argument("--out", required=True, type=Path)
    p.add_argument("--gipt-path", type=Path, default=None,
                   help="local copy of the GEM power-plants parquet (default: download)")
    p.add_argument("--lng-path", type=Path, default=None,
                   help="local copy of the GEM lng-terminals parquet (default: download)")
    args = p.parse_args(argv)
    snap = build_snapshot(datetime.now(UTC), live_fetchers(args.gipt_path, args.lng_path))
    payload = snap.model_dump(mode="json")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
                        encoding="utf-8")
    size = args.out.stat().st_size
    print(f"wrote {args.out} ({size:,} bytes): {len(snap.assets)} assets, "
          f"{snap.coverage.disclosed_units_placed}/{snap.coverage.disclosed_units_total} "
          f"HJKS units placed, {len(snap.lng.terminals)} LNG terminals")
    for a in snap.areas:
        print(f"  {a.code} slot_start={a.slot_start} attributed_share={a.attributed_share} "
              f"lng_burn_t_per_h={a.lng_burn_t_per_h} pumped_fill={a.storage.pumped_fill}")
    return 0


if __name__ == "__main__":
    sys.exit(main())


__all__ = ["Fetchers", "build_snapshot", "live_fetchers", "main"]
