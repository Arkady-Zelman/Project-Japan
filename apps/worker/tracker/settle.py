"""Deterministic settlement arithmetic (decimal.Decimal) and canonical hashing.

Per leg, each money component is quantised to 0.01 JPY with ROUND_HALF_EVEN:

    buy  gross = -(volume_mwh * 1000 * fill_price)
    sell gross = +(volume_mwh * 1000 * fill_price)
    fee        =   volume_mwh * 1000 * exchange_fee_jpy_kwh   (both sides)
    impact     =   volume_mwh * 1000 * price_impact_jpy_kwh   (both sides)
    degradation=   volume_mwh * degradation_jpy_mwh           (sell legs only)
    net        =   gross - fee - impact - degradation

Daily totals are exact sums of the rounded leg values.
"""

from __future__ import annotations

import hashlib
import json
import math
from collections.abc import Mapping, Sequence
from datetime import date, datetime
from decimal import ROUND_HALF_EVEN, Decimal
from typing import Any

import numpy as np
from pydantic import BaseModel

from .calendar import slot_starts
from .models import CostParams, DailyPnl, Leg, SettledLeg

CENT = Decimal("0.01")
PRICE_Q = Decimal("0.0001")
VOLUME_Q = Decimal("0.0001")
KWH_PER_MWH = Decimal(1000)


def _dec(x: float | Decimal | int, q: Decimal | None = None) -> Decimal:
    if isinstance(x, Decimal):
        d = x
    elif isinstance(x, int):
        d = Decimal(x)
    else:
        if not math.isfinite(x):
            raise ValueError(f"non-finite number {x!r}")
        d = Decimal(repr(float(x)))
    return d.quantize(q, rounding=ROUND_HALF_EVEN) if q is not None else d


def _money(x: Decimal) -> Decimal:
    return x.quantize(CENT, rounding=ROUND_HALF_EVEN)


def settle_leg(leg: Leg, fill_price: float | Decimal, costs: CostParams) -> SettledLeg:
    vol = _dec(leg.volume_mwh, VOLUME_Q)
    price = _dec(fill_price, PRICE_Q)
    kwh = vol * KWH_PER_MWH
    sign = Decimal(1) if leg.side == "sell" else Decimal(-1)
    gross = _money(sign * kwh * price)
    fee = _money(kwh * _dec(costs.exchange_fee_jpy_kwh))
    impact = _money(kwh * _dec(costs.price_impact_jpy_kwh))
    degradation = (
        _money(vol * _dec(costs.degradation_jpy_mwh)) if leg.side == "sell" else Decimal("0.00")
    )
    return SettledLeg(
        slot_index=leg.slot_index,
        slot_start=leg.slot_start,
        side=leg.side,
        volume_mwh=leg.volume_mwh,
        forecast_price_jpy_kwh=leg.forecast_price_jpy_kwh,
        fill_price_jpy_kwh=price,
        gross_jpy=gross,
        fee_jpy=fee,
        impact_jpy=impact,
        degradation_jpy=degradation,
        net_jpy=gross - fee - impact - degradation,
    )


def _vwap(legs: Sequence[SettledLeg]) -> Decimal | None:
    vol = sum((_dec(lg.volume_mwh, VOLUME_Q) for lg in legs), Decimal(0))
    if vol == 0:
        return None
    notional = sum(
        (_dec(lg.volume_mwh, VOLUME_Q) * lg.fill_price_jpy_kwh for lg in legs), Decimal(0)
    )
    return (notional / vol).quantize(PRICE_Q, rounding=ROUND_HALF_EVEN)


def totals(settled: Sequence[SettledLeg]) -> DailyPnl:
    buys = [lg for lg in settled if lg.side == "buy"]
    sells = [lg for lg in settled if lg.side == "sell"]
    zero = Decimal("0.00")
    revenue = sum((lg.gross_jpy for lg in sells), zero)
    energy_cost = -sum((lg.gross_jpy for lg in buys), zero)
    return DailyPnl(
        charge_mwh=sum((_dec(lg.volume_mwh, VOLUME_Q) for lg in buys), Decimal("0.0000")),
        discharge_mwh=sum((_dec(lg.volume_mwh, VOLUME_Q) for lg in sells), Decimal("0.0000")),
        revenue_jpy=revenue,
        energy_cost_jpy=energy_cost,
        gross_pnl_jpy=sum((lg.gross_jpy for lg in settled), zero),
        fee_jpy=sum((lg.fee_jpy for lg in settled), zero),
        impact_jpy=sum((lg.impact_jpy for lg in settled), zero),
        degradation_jpy=sum((lg.degradation_jpy for lg in settled), zero),
        net_pnl_jpy=sum((lg.net_jpy for lg in settled), zero),
        avg_buy_price_jpy_kwh=_vwap(buys),
        avg_sell_price_jpy_kwh=_vwap(sells),
        n_trades=len(settled),
    )


def settle_day(
    legs: Sequence[Leg],
    fill_prices_by_slot_index: Mapping[int, float | Decimal],
    costs: CostParams,
) -> tuple[list[SettledLeg], DailyPnl]:
    missing = sorted({lg.slot_index for lg in legs} - set(fill_prices_by_slot_index))
    if missing:
        raise KeyError(f"no fill price for slot(s) {missing}")
    settled = [settle_leg(lg, fill_prices_by_slot_index[lg.slot_index], costs) for lg in legs]
    return settled, totals(settled)


def expected_net_pnl(
    legs: Sequence[Leg], forecast_prices: Sequence[float], costs: CostParams
) -> Decimal:
    """Ex-ante net PnL of `legs` if the forecast curve cleared, same arithmetic."""
    prices = {i + 1: float(p) for i, p in enumerate(forecast_prices)}
    _, day = settle_day(legs, prices, costs)
    return day.net_pnl_jpy


def legs_from_schedule(
    d: date,
    charge_mwh: Sequence[float] | np.ndarray,
    discharge_mwh: Sequence[float] | np.ndarray,
    prices: Sequence[float] | np.ndarray,
) -> list[Leg]:
    """Turn per-slot volumes into legs (buy before sell within a slot)."""
    starts = slot_starts(d)
    legs: list[Leg] = []
    for i in range(48):
        for side, vol in (("buy", float(charge_mwh[i])), ("sell", float(discharge_mwh[i]))):
            if vol >= 0.05 - 1e-12:
                legs.append(
                    Leg(
                        slot_index=i + 1,
                        slot_start=starts[i],
                        side=side,  # type: ignore[arg-type]
                        volume_mwh=round(vol, 4),
                        forecast_price_jpy_kwh=round(float(prices[i]), 4),
                    )
                )
    return legs


# --------------------------------------------------------------------------
# Canonical hashing
# --------------------------------------------------------------------------


def _canon(obj: Any) -> Any:
    if isinstance(obj, BaseModel):
        return _canon(obj.model_dump(mode="python"))
    if isinstance(obj, Mapping):
        return {str(k): _canon(v) for k, v in obj.items()}
    if isinstance(obj, np.ndarray):
        return [_canon(x) for x in obj.tolist()]
    if isinstance(obj, (list, tuple)):
        return [_canon(x) for x in obj]
    if isinstance(obj, (set, frozenset)):
        return sorted(_canon(x) for x in obj)
    if isinstance(obj, bool) or obj is None or isinstance(obj, str):
        return obj
    if isinstance(obj, (int, np.integer)):
        return int(obj)
    if isinstance(obj, (float, np.floating)):
        f = float(obj)
        if not math.isfinite(f):
            raise ValueError("cannot hash non-finite float")
        return "f:" + repr(round(f, 8) + 0.0)  # +0.0 folds -0.0 into 0.0
    if isinstance(obj, Decimal):
        return "d:" + format(obj.normalize(), "f")
    if isinstance(obj, (datetime, date)):
        return obj.isoformat()
    raise TypeError(f"cannot canonicalise {type(obj).__name__}")


def sha256_canonical(obj: Any) -> str:
    """sha256 of a canonical JSON rendering (sorted keys, compact separators,
    floats as repr of their value rounded to 8 decimals)."""
    payload = json.dumps(_canon(obj), sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(payload.encode("ascii")).hexdigest()
