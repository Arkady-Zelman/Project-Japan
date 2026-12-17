"""Estimates: allocation of area output to assets, storage fill, LNG burn.

Everything here is derived. Each output carries its basis in the snapshot:
allocation → "allocated", storage fill and LNG burn → "modelled".
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta

from .models import AssetKind

# Reported area fuel → asset kinds that share it.
FUEL_TO_KINDS: dict[str, tuple[AssetKind, ...]] = {
    "nuclear": ("nuclear",),
    "lng": ("gas",),
    "coal": ("coal",),
    "oil": ("oil",),
    "hydro": ("hydro",),
    "geothermal": ("geothermal",),
    "biomass": ("biomass",),
    "solar": ("solar",),
    "wind": ("wind_onshore", "wind_offshore"),
    "pumped": ("pumped_hydro",),
}
SIGNED_FUELS = {"pumped"}
# Fuels whose registry holds only part of the fleet: there is no disclosure
# duty below 100 MW and the registry lists utility-scale plants only (about a
# third of Japan's installed solar). `allocate` is given the area's own recent
# peak output as a floor on the fleet size for these.
PARTIAL_COVERAGE_FUELS = ("hydro", "geothermal", "biomass", "solar", "wind")
# Fuels that count toward `attributed_share` (contract: thermal/nuclear/hydro).
ATTRIBUTION_FUELS = ("nuclear", "lng", "coal", "oil", "hydro")

PUMPED_EFFICIENCY = 0.70
BATTERY_EFFICIENCY = 0.85
TONNES_LNG_PER_MWH = 0.14


@dataclass
class AllocTarget:
    """One asset as seen by the allocator."""

    id: str
    kind: AssetKind
    weight_mw: float  # available capacity (disclosed) or registry operating capacity
    disclosed: bool


@dataclass
class AllocResult:
    outputs: dict[str, float]  # asset id → MW
    reported_mw: float
    attributed_mw: float
    attributed_disclosed_mw: float


def allocate(reported_mw: float, targets: Sequence[AllocTarget], *, signed: bool = False,
             fleet_mw: float = 0.0) -> AllocResult:
    """Share an area's reported output across assets pro rata to capacity.

    Each asset gets `w_i * min(1, X / max(W, F))` (W = sum of weights), so no
    asset exceeds its weight (available capacity) and the shares sum to at
    most X; the rest stays unattributed. For signed fuels (pumped storage) a
    negative X (pumping) is shared the same way with the sign kept, assuming
    pumping capacity equals generating capacity. For unsigned fuels a negative
    reported value (e.g. solar -3 MW at night, station load) is not shared:
    every asset gets 0 and the value stays unattributed.

    `fleet_mw` (F) is a floor on the capacity behind the reported value, taken
    from the area's own record: its highest reported output of that fuel in
    the trailing window. Where the registry holds the whole fleet, F is below
    W and changes nothing. Where it holds only part of it (X can exceed W),
    sharing X over the registry alone would put every asset at full capacity
    whenever X >= W; with F each asset runs at the fleet's present output as a
    share of its recent peak instead. That still overstates an asset at the
    moment of the peak, because a fleet's peak output is below its capacity.
    """
    targets = [t for t in targets if t.weight_mw > 0]
    total_w = sum(t.weight_mw for t in targets)
    x = reported_mw if signed else max(0.0, reported_mw)
    outputs: dict[str, float] = {}
    if total_w <= 0:
        return AllocResult(outputs={}, reported_mw=reported_mw, attributed_mw=0.0,
                           attributed_disclosed_mw=0.0)
    ratio = x / max(total_w, fleet_mw)
    ratio = max(-1.0, min(1.0, ratio))
    for t in targets:
        outputs[t.id] = t.weight_mw * ratio
    attributed = sum(outputs.values())
    disclosed = sum(outputs[t.id] for t in targets if t.disclosed)
    return AllocResult(outputs=outputs, reported_mw=reported_mw, attributed_mw=attributed,
                       attributed_disclosed_mw=disclosed)


def trailing_peak(values: Sequence[float]) -> float:
    """Highest reported output in the window, never below zero."""
    return max(0.0, max(values, default=0.0))


@dataclass
class FillResult:
    fill: float | None
    window_days: float


def storage_fill(series: Sequence[tuple[datetime, float]], efficiency: float,
                 slot_hours: float = 0.5) -> FillResult:
    """Position of modelled stored energy within its range over the series.

    `series` is (slot_start, signed MW), negative = pumping/charging. Stored
    energy E accumulates pumping MWh x efficiency minus generation MWh; slots
    absent from the series are skipped (treated as unknown, not as zero, so a
    gap shortens the record rather than adding a flat segment). E starts at 0
    before the first slot, so the range includes the starting point. Returns
    (E_now - min E) / (max E - min E), or None when the range is zero or there
    is no data. `window_days` is the span from the first slot start to the end
    of the last slot.
    """
    pts = sorted(series, key=lambda p: p[0])
    if not pts:
        return FillResult(fill=None, window_days=0.0)
    e = 0.0
    levels = [0.0]
    for _, mw in pts:
        mwh = mw * slot_hours
        e += -mwh * efficiency if mwh < 0 else -mwh
        levels.append(e)
    lo, hi = min(levels), max(levels)
    span = (pts[-1][0] + timedelta(hours=slot_hours)) - pts[0][0]
    days = round(span.total_seconds() / 86400.0, 2)
    if hi - lo <= 1e-9:
        return FillResult(fill=None, window_days=days)
    return FillResult(fill=round((levels[-1] - lo) / (hi - lo), 4), window_days=days)


def lng_burn_t_per_h(lng_mw: float | None) -> float | None:
    """Reported area LNG output (MW) x 0.14 t/MWh = tonnes LNG per hour."""
    if lng_mw is None:
        return None
    return round(max(0.0, lng_mw) * TONNES_LNG_PER_MWH, 1)


def share_by_capacity(total: float | None, caps: dict[str, float | None]
                      ) -> dict[str, float | None]:
    """Split `total` across keys pro rata to capacity; None where capacity is
    missing or when `total` is None. Keys with capacity share the whole total."""
    known = {k: v for k, v in caps.items() if v is not None and v > 0}
    s = sum(known.values())
    out: dict[str, float | None] = {}
    for k, v in caps.items():
        if total is None or k not in known or s <= 0:
            out[k] = None
        else:
            out[k] = round(total * (v or 0.0) / s, 1)
    return out


def implied_arrivals(stock: Sequence[tuple[str, float]], burn_t_per_h: float | None
                     ) -> float | None:
    """Latest weekly stock change (t) + national burn x 168 h; None unless both exist."""
    if burn_t_per_h is None or len(stock) < 2:
        return None
    ordered = sorted(stock, key=lambda p: p[0])
    delta = ordered[-1][1] - ordered[-2][1]
    return round(delta + burn_t_per_h * 168.0, 0)
