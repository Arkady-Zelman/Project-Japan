from __future__ import annotations

import math
from datetime import date, timedelta

import numpy as np
import pytest

from tracker.models import BookSpec, DayRecord
from tracker.stats import SHARPE_MIN_DAYS, rolling_stats

D0 = date(2027, 1, 1)


def recs(nets: list[float], pf: float | None = None) -> list[DayRecord]:
    return [
        DayRecord(delivery_date=D0 + timedelta(days=i), status="settled", net_pnl_jpy=n,
                  discharge_mwh=10.0, perfect_foresight_net_pnl_jpy=pf)
        for i, n in enumerate(nets)
    ]


def test_sharpe_known_series(spec: BookSpec) -> None:
    nets = [100.0, 300.0] * 10  # 20 days
    st = rolling_stats(recs(nets), spec)
    arr = np.array(nets)
    expected = arr.mean() / arr.std(ddof=1) * math.sqrt(365)
    assert st.n_days == 20 == SHARPE_MIN_DAYS
    assert st.sharpe_annualised == pytest.approx(expected, rel=1e-4)
    assert st.mean_daily_net == 200.0
    assert st.hit_rate == 1.0
    assert st.annualised_jpy_per_kw == pytest.approx(200 * 365 / 50000, abs=0.01)


def test_sharpe_none_below_min_days(spec: BookSpec) -> None:
    st = rolling_stats(recs([100.0, 300.0] * 9 + [5.0]), spec)
    assert st.n_days == 19
    assert st.sharpe_annualised is None
    assert rolling_stats(recs([50.0] * 25), spec).sharpe_annualised is None  # std == 0
    assert rolling_stats(recs([50.0]), spec).std_daily_net is None


def test_drawdown_and_extremes(spec: BookSpec) -> None:
    st = rolling_stats(recs([100.0, -50.0, -80.0, 200.0]), spec)
    assert st.max_drawdown_jpy == 130.0
    assert st.best_day == 200.0 and st.best_day_date == D0 + timedelta(days=3)
    assert st.worst_day == -80.0
    assert st.hit_rate == 0.5
    assert rolling_stats(recs([-10.0, 5.0]), spec).max_drawdown_jpy == 10.0
    assert rolling_stats(recs([10.0, 20.0]), spec).max_drawdown_jpy == 0.0


def test_capture_ratio_and_missed_days(spec: BookSpec) -> None:
    r = recs([100.0, 200.0], pf=400.0)
    r.append(DayRecord(delivery_date=D0 + timedelta(days=3), status="missed"))  # day 2 absent
    st = rolling_stats(r, spec)
    assert st.n_days == 4 and st.n_settled == 2 and st.n_missed == 2
    assert st.mean_daily_net == 75.0
    assert st.capture_ratio == pytest.approx(300 / 800)
    assert rolling_stats(recs([1.0], pf=0.0), spec).capture_ratio is None
    # cycles: 20 MWh / (100 * 0.8 * sqrt(0.85))
    assert st.equivalent_full_cycles == pytest.approx(20 / (80 * math.sqrt(0.85)), abs=1e-4)


def test_window_truncates(spec: BookSpec) -> None:
    st = rolling_stats(recs([1.0] * 100), spec, window=60)
    assert st.n_days == 60 and st.net_pnl_sum == 60.0
    assert st.model_dump(mode="json")["as_of"] == (D0 + timedelta(days=99)).isoformat()
