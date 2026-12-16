from __future__ import annotations

from datetime import UTC, date, datetime, timedelta

import numpy as np
import pytest

from tracker.calendar import JST, gate_closure, target_delivery_date
from tracker.models import BookSpec
from tracker.positions import GateClosedError, assert_before_gate, build_schedule, freshness
from tracker.tick import main, run_tick

D = date(2026, 12, 18)


def history() -> dict[date, np.ndarray]:
    base = 12 + 6 * np.sin(np.linspace(0, 2 * np.pi, 48))
    return {D - timedelta(days=i): base + i * 0.01 for i in range(1, 40)}


def test_position_refused_at_and_after_gate(spec: BookSpec) -> None:
    g = gate_closure(D)
    for now in (g, g + timedelta(microseconds=1), g + timedelta(days=3)):
        with pytest.raises(GateClosedError):
            build_schedule(spec, history(), set(), D, now)
        with pytest.raises(GateClosedError):
            assert_before_gate(D, now)


def test_position_allowed_before_gate(spec: BookSpec) -> None:
    now = gate_closure(D) - timedelta(microseconds=1)
    s = build_schedule(spec, history(), set(), D, now)
    assert s.delivery_date == D
    assert s.data_cutoff_date == D - timedelta(days=1)
    assert s.legs and s.expected_net_pnl_jpy > 0
    again = build_schedule(spec, history(), set(), D, now - timedelta(hours=1))
    assert (again.inputs_hash, again.schedule_hash) == (s.inputs_hash, s.schedule_hash)


def test_no_target_outside_window() -> None:
    for hh, mm in ((0, 0), (8, 29), (9, 55), (10, 0), (10, 5), (18, 0)):
        assert target_delivery_date(datetime(2026, 12, 17, hh, mm, tzinfo=JST)) is None


def test_freshness() -> None:
    h = history()
    assert freshness(h, D) == "fresh"
    h.pop(D - timedelta(days=1))
    assert freshness(h, D) == "needs_ingest"
    for i in (2, 3):
        h.pop(D - timedelta(days=i))
    assert freshness(h, D) == "stale"


def test_live_tick_rejects_simulated_clock() -> None:
    with pytest.raises(ValueError, match="wall clock"):
        run_tick(datetime(2026, 1, 1, 9, 0, tzinfo=UTC))


def test_cli_rejects_now_without_dry_run() -> None:
    with pytest.raises(SystemExit):
        main(["--now", "2026-12-17T09:00:00+09:00"])
