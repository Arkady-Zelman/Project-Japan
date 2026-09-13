"""VLSTM inference must not abort when the 24h horizon has no stack rows.

Twice-daily `forecast_vlstm_*` origins sit at "now". `stack_run_daily` only
writes slots that already have demand, so `[origin, origin+24h)` never has
`stack_clearing_prices`. The old `build_feature_window(..., with_target=False)`
loop treated that as a hole and returned None — every area skipped inference.

Training still requires horizon price + stack (those are the labels).
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

from vlstm.data import (
    AREA_INDEX,
    HORIZON_SLOTS,
    LOOKBACK_SLOTS,
    SLOT_MIN,
    _AreaCache,
    build_feature_window,
)

DATA_PY = Path(__file__).resolve().parents[1] / "vlstm" / "data.py"


def _cache_with_lookback(origin: datetime) -> _AreaCache:
    cache = _AreaCache(
        area_id="00000000-0000-0000-0000-000000000001",
        area_code="TK",
        start=origin - timedelta(minutes=SLOT_MIN * LOOKBACK_SLOTS),
        end=origin + timedelta(minutes=SLOT_MIN * HORIZON_SLOTS),
    )
    for i in range(LOOKBACK_SLOTS):
        slot = origin - timedelta(minutes=SLOT_MIN * (LOOKBACK_SLOTS - i))
        cache.price_kwh[slot] = 12.0
        cache.stack_kwh[slot] = 10.0
    return cache


def test_inference_succeeds_without_future_stack() -> None:
    origin = datetime(2026, 9, 13, 22, 0, tzinfo=UTC)
    cache = _cache_with_lookback(origin)

    window = build_feature_window(cache, origin, with_target=False)

    assert window is not None
    assert window.y is None
    assert window.area_index == AREA_INDEX["TK"]
    assert len(window.X) == LOOKBACK_SLOTS
    assert len(window.stack_horizon_kwh) == HORIZON_SLOTS
    # Carry the last lookback stack so the vector stays aligned.
    assert window.stack_horizon_kwh == [10.0] * HORIZON_SLOTS


def test_training_still_requires_horizon_stack() -> None:
    origin = datetime(2026, 9, 13, 22, 0, tzinfo=UTC)
    cache = _cache_with_lookback(origin)

    assert build_feature_window(cache, origin, with_target=True) is None

    for j in range(HORIZON_SLOTS):
        slot = origin + timedelta(minutes=SLOT_MIN * j)
        cache.stack_kwh[slot] = 11.0
        cache.price_kwh[slot] = 13.0

    trained = build_feature_window(cache, origin, with_target=True)
    assert trained is not None
    assert trained.y is not None
    assert len(trained.y) == HORIZON_SLOTS
    assert trained.stack_horizon_kwh == [11.0] * HORIZON_SLOTS


def test_inference_still_fails_closed_on_lookback_holes() -> None:
    origin = datetime(2026, 9, 13, 22, 0, tzinfo=UTC)
    cache = _cache_with_lookback(origin)
    hole = origin - timedelta(minutes=SLOT_MIN * 3)
    del cache.stack_kwh[hole]

    assert build_feature_window(cache, origin, with_target=False) is None


def test_inference_fail_open_is_in_source() -> None:
    """Static guard so a later edit cannot re-require horizon stack."""
    source = DATA_PY.read_text()
    assert "if with_target:" in source
    assert "last_known_stack" in source
    assert "must not require horizon stack" in source
