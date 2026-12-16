"""Trailing-window performance statistics for one book.

The window is calendar-contiguous: it covers every JST delivery day from
max(as_of - window + 1, first recorded day) to `as_of`. Days with no
record, and days recorded as 'missed', count as net 0.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from datetime import date, timedelta

import numpy as np

from .calendar import date_range
from .models import BookSpec, DayRecord, RollingStats

SHARPE_MIN_DAYS = 20
DAYS_PER_YEAR = 365


def _r(x: float, nd: int = 2) -> float:
    return round(float(x), nd) + 0.0


def rolling_stats(
    days: Sequence[DayRecord],
    spec: BookSpec,
    window: int = 60,
    as_of: date | None = None,
) -> RollingStats:
    if window < 1:
        raise ValueError("window must be >= 1")
    if as_of is None:
        if not days:
            raise ValueError("as_of is required when there are no records")
        as_of = max(r.delivery_date for r in days)
    lo = as_of - timedelta(days=window - 1)
    recorded = [r for r in days if lo <= r.delivery_date <= as_of]
    by_date = {r.delivery_date: r for r in recorded}
    start = max(lo, min(by_date)) if by_date else as_of
    calendar = date_range(start, as_of)

    settled = [by_date[d] for d in calendar if d in by_date and by_date[d].status == "settled"]
    net = np.array(
        [
            by_date[d].net_pnl_jpy if d in by_date and by_date[d].status == "settled" else 0.0
            for d in calendar
        ],
        dtype=np.float64,
    )
    n = len(calendar)
    mean = float(net.mean()) if n else None
    std = float(net.std(ddof=1)) if n >= 2 else None
    sharpe = None
    if mean is not None and std is not None and n >= SHARPE_MIN_DAYS and std > 0:
        sharpe = mean / std * math.sqrt(DAYS_PER_YEAR)

    cum = np.cumsum(net)
    peak = np.maximum.accumulate(np.concatenate([[0.0], cum]))[1:]
    max_dd = float(np.max(peak - cum)) if n else 0.0

    pf_sum = sum(r.perfect_foresight_net_pnl_jpy or 0.0 for r in settled)
    net_sum = float(net.sum())
    capture = net_sum / pf_sum if pf_sum > 0 else None

    discharge = sum(r.discharge_mwh for r in settled)
    usable = (
        spec.energy_mwh
        * (spec.soc_max_pct - spec.soc_min_pct)
        * math.sqrt(spec.round_trip_eff)
    )
    best_i = int(np.argmax(net)) if n else None
    worst_i = int(np.argmin(net)) if n else None

    return RollingStats(
        as_of=as_of,
        window_days=window,
        n_days=n,
        n_settled=len(settled),
        n_missed=n - len(settled),
        net_pnl_sum=_r(net_sum),
        gross_pnl_sum=_r(sum(r.gross_pnl_jpy for r in settled)),
        fee_sum=_r(sum(r.fee_jpy for r in settled)),
        impact_sum=_r(sum(r.impact_jpy for r in settled)),
        degradation_sum=_r(sum(r.degradation_jpy for r in settled)),
        mean_daily_net=_r(mean) if mean is not None else None,
        std_daily_net=_r(std) if std is not None else None,
        sharpe_annualised=_r(sharpe, 4) if sharpe is not None else None,
        hit_rate=_r(sum(1 for r in settled if r.net_pnl_jpy > 0) / len(settled), 4)
        if settled
        else None,
        best_day=_r(net[best_i]) if best_i is not None else None,
        best_day_date=calendar[best_i] if best_i is not None else None,
        worst_day=_r(net[worst_i]) if worst_i is not None else None,
        worst_day_date=calendar[worst_i] if worst_i is not None else None,
        max_drawdown_jpy=_r(max_dd),
        perfect_foresight_net_sum=_r(pf_sum),
        capture_ratio=_r(capture, 4) if capture is not None else None,
        discharge_mwh_sum=_r(discharge, 4),
        equivalent_full_cycles=_r(discharge / usable, 4),
        annualised_jpy_per_kw=_r(mean * DAYS_PER_YEAR / (spec.power_mw * 1000))
        if mean is not None
        else None,
    )
