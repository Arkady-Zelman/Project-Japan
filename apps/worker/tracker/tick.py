"""One idempotent tracker tick: create books, mark misses, settle, decide.

    python -m tracker.tick                       # live (writes; real clock only)
    python -m tracker.tick --dry-run             # no writes, honours the window
    python -m tracker.tick --dry-run --force-preview [--now ISO]
                                                 # no writes, preview the next open day

Live steps, per active book:
  (a) no active books -> create `default_books(first_trackable_date(now))`
  (c) every delivery day from inception to tomorrow-JST whose gate has passed
      and that has no position row -> 'missed' position with a reason
  (b) every open position whose JST day has ended and whose 48 prices are
      published -> settle (+ perfect-foresight benchmark + rolling stats);
      every missed position whose day has ended -> zero daily row
  (d) inside the decision window, if tomorrow has no position -> decide it,
      unless prices are stale (then report and let a later tick retry)

Step (c) runs before (b) so a day that is both newly missed and already over
gets its zero daily row in the same tick. Step (b) closes days strictly in
date order: each end-of-day row stores the trailing statistics as of that day,
so a later day is never written while an earlier one still waits for prices.

The live mode never accepts a simulated clock: `now` must be within two
minutes of the wall clock, and the position insert re-checks the gate against
the wall clock and the database clock (`tracker.store`).
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import UTC, date, datetime, timedelta
from typing import Any

import numpy as np

from common.audit import compute_run
from common.db import connect

from . import store
from .calendar import (
    date_range,
    first_trackable_date,
    gate_closure,
    gate_has_passed,
    jst_today,
    next_open_delivery_date,
    target_delivery_date,
)
from .forecast import FloatArray, InsufficientHistoryError
from .models import Book, BookSpec, DayRecord, Schedule, default_books
from .positions import (
    STALE_IF_OLDER_THAN_LAG,
    GateClosedError,
    build_schedule,
    freshness,
    latest_complete_day,
    perfect_foresight,
)
from .settle import settle_day, sha256_canonical
from .stats import rolling_stats

HISTORY_LOOKBACK_DAYS = 45
ROLLING_WINDOW = 60
MAX_CLOCK_SKEW = timedelta(minutes=2)


def _schedule_summary(s: Schedule, *, include_legs: bool) -> dict[str, Any]:
    out: dict[str, Any] = {
        "delivery_date": s.delivery_date.isoformat(),
        "gate_closure_utc": gate_closure(s.delivery_date).isoformat(),
        "data_cutoff_date": s.data_cutoff_date.isoformat(),
        "n_history_days": s.n_history_days,
        "n_legs": len(s.legs),
        "charge_mwh": s.charge_mwh,
        "discharge_mwh": s.discharge_mwh,
        "expected_net_pnl_jpy": str(s.expected_net_pnl_jpy),
        "inputs_hash": s.inputs_hash,
        "schedule_hash": s.schedule_hash,
    }
    if include_legs:
        out["legs"] = [
            [lg.slot_index, lg.side, lg.volume_mwh, lg.forecast_price_jpy_kwh] for lg in s.legs
        ]
    return out


# --------------------------------------------------------------------------
# Dry run / preview: reads only, never touches the strategy_* tables.
# --------------------------------------------------------------------------


def _preview(now: datetime, force_preview: bool) -> dict[str, Any]:
    target = target_delivery_date(now)
    report: dict[str, Any] = {
        "mode": "dry_run",
        "now_utc": now.isoformat(),
        "in_decision_window": target is not None,
        "force_preview": force_preview,
    }
    if target is None:
        if not force_preview:
            report["status"] = "outside_decision_window"
            return report
        target = next_open_delivery_date(now)
    report["target_delivery_date"] = target.isoformat()
    report["gate_closure_utc"] = gate_closure(target).isoformat()

    specs = default_books(first_trackable_date(now))
    report["books_source"] = "default_books (in memory)"
    books_out: dict[str, Any] = {}
    with connect() as conn:
        conn.read_only = True
        with conn.cursor() as cur:
            area_ids = store.load_area_ids(cur)
            holidays = store.load_holidays(cur, target - timedelta(days=400), target)
            for spec in specs:
                hist = store.load_history(
                    cur, area_ids[spec.area_code], target, HISTORY_LOOKBACK_DAYS
                )
                fr = freshness(hist, target)
                latest = latest_complete_day(hist, target)
                entry: dict[str, Any] = {
                    "forecast_method": spec.forecast_method,
                    "forecast_params": spec.forecast_params,
                    "price_freshness": fr,
                    "latest_complete_day": latest.isoformat() if latest else None,
                    "live_action": {
                        "fresh": "decide",
                        "needs_ingest": "ingest once, then decide",
                        "stale": "ingest once; if still stale, no position (missed after gate)",
                    }[fr],
                }
                try:
                    sched = build_schedule(spec, hist, holidays, target, now)
                    entry["schedule"] = _schedule_summary(sched, include_legs=True)
                except (InsufficientHistoryError, GateClosedError) as exc:
                    entry["error"] = f"{type(exc).__name__}: {exc}"
                books_out[spec.slug] = entry
        conn.rollback()
    report["books"] = books_out
    report["status"] = "preview_only_no_writes"
    return report


# --------------------------------------------------------------------------
# Live tick
# --------------------------------------------------------------------------


def _try_ingest(target: date, latest: date | None) -> dict[str, Any]:
    """One japanesepower.org ingest for a UTC window covering the gap."""
    from ingest.jepx_prices import ingest  # heavy deps; import only when needed

    since = latest if latest is not None else target - timedelta(days=30)
    start = max(since - timedelta(days=1), target - timedelta(days=30))
    end = target + timedelta(days=1)
    try:
        res = ingest(start, end)
        return {
            "window_utc": [start.isoformat(), end.isoformat()],
            "ok": True,
            "rows_inserted": res.rows_inserted,
        }
    except Exception as exc:  # external call; audited by ingest's own compute_run
        return {
            "window_utc": [start.isoformat(), end.isoformat()],
            "ok": False,
            "error": f"{type(exc).__name__}: {exc}"[:500],
        }


def _miss_reason(hist: dict[date, FloatArray], d: date) -> str:
    if not hist or d <= min(hist):  # outside the loaded window: cannot tell
        return "no_decision_before_gate"
    latest = latest_complete_day(hist, d)
    if latest is None or latest < d - timedelta(days=STALE_IF_OLDER_THAN_LAG):
        return "stale_prices"
    return "no_decision_before_gate"


def _close_days(
    conn: store.Connection, cur: store.Cursor, book: Book, today: date
) -> dict[str, Any]:
    """Step (b): settle open positions / write zero rows for missed ones."""
    spec: BookSpec = book.spec
    out: dict[str, Any] = {"settled": [], "missed_rows": [], "awaiting_prices": []}
    for pos in store.load_open_positions_due(cur, book.id, before=today):
        d = pos.delivery_date
        prior = store.load_day_records(
            cur, book.id, d - timedelta(days=ROLLING_WINDOW - 1), d - timedelta(days=1)
        )
        if pos.status == "missed":
            rec = DayRecord(delivery_date=d, status="missed")
            rolling = rolling_stats([*prior, rec], spec, ROLLING_WINDOW, as_of=d)
            if store.write_missed_day(conn, book.id, pos, rolling):
                out["missed_rows"].append(d.isoformat())
            continue
        prices = store.load_day_prices(cur, book.area_id, d)
        if prices is None:
            # Days are closed strictly in order. Each end-of-day row stores the
            # trailing statistics as of that day, so a later day must not be
            # written while an earlier one is still waiting for its prices.
            out["awaiting_prices"].append(d.isoformat())
            break
        prices = np.round(prices, 4)
        legs = store.load_legs(cur, pos.id)
        settled, daily = settle_day(
            legs, {i + 1: float(p) for i, p in enumerate(prices)}, spec.cost_params
        )
        _, pf = perfect_foresight(prices, spec, d)
        rec = DayRecord(
            delivery_date=d,
            status="settled",
            net_pnl_jpy=float(daily.net_pnl_jpy),
            gross_pnl_jpy=float(daily.gross_pnl_jpy),
            fee_jpy=float(daily.fee_jpy),
            impact_jpy=float(daily.impact_jpy),
            degradation_jpy=float(daily.degradation_jpy),
            discharge_mwh=float(daily.discharge_mwh),
            perfect_foresight_net_pnl_jpy=float(pf.net_pnl_jpy),
        )
        rolling = rolling_stats([*prior, rec], spec, ROLLING_WINDOW, as_of=d)
        prices_hash = sha256_canonical(
            {"area_code": spec.area_code, "delivery_date": d, "prices": prices}
        )
        if store.write_settlement(
            conn,
            book.id,
            pos,
            settled,
            daily,
            pf.net_pnl_jpy,
            [float(p) for p in prices],
            prices_hash,
            rolling,
        ):
            out["settled"].append(
                {"delivery_date": d.isoformat(), "net_pnl_jpy": str(daily.net_pnl_jpy)}
            )
    return out


def _live(now: datetime) -> dict[str, Any]:
    report: dict[str, Any] = {"mode": "live", "now_utc": now.isoformat(), "books": {}}
    today = jst_today(now)
    tomorrow = today + timedelta(days=1)
    target = target_delivery_date(now)
    report["target_delivery_date"] = target.isoformat() if target else None
    ingest_result: dict[str, Any] | None = None

    with connect(autocommit=True) as conn, conn.cursor() as cur:
        area_ids = store.load_area_ids(cur)
        books = store.load_books(cur)
        if not books:
            inception = first_trackable_date(now)
            report["books_created"] = store.insert_books(
                conn, default_books(inception), area_ids
            )
            report["inception_date"] = inception.isoformat()
            books = store.load_books(cur)
        holidays = store.load_holidays(cur, today - timedelta(days=400), tomorrow)

        for book in books:
            spec = book.spec
            br: dict[str, Any] = {"marked_missed": []}
            hist = store.load_history(cur, book.area_id, tomorrow, HISTORY_LOOKBACK_DAYS)

            # (c) days whose gate passed without a decision
            existing = store.position_dates(cur, book.id)
            for d in date_range(spec.inception_date, tomorrow):
                if d not in existing and gate_has_passed(d, now):
                    reason = _miss_reason(hist, d)
                    if store.mark_missed(conn, book.id, d, reason):
                        br["marked_missed"].append(
                            {"delivery_date": d.isoformat(), "reason": reason}
                        )

            # (b) settlement of days that have ended (delivery_date < today JST)
            br.update(_close_days(conn, cur, book, today))

            # (d) today's decision
            if target is None:
                br["decision"] = {"status": "outside_decision_window"}
            elif target < spec.inception_date:
                br["decision"] = {"status": "before_inception"}
            elif target in store.position_dates(cur, book.id):
                br["decision"] = {"status": "already_decided"}
            else:
                fr = freshness(hist, target)
                if fr != "fresh" and ingest_result is None:
                    ingest_result = _try_ingest(target, latest_complete_day(hist, target))
                    report["ingest"] = ingest_result
                if fr != "fresh":
                    hist = store.load_history(cur, book.area_id, tomorrow, HISTORY_LOOKBACK_DAYS)
                    fr = freshness(hist, target)
                latest = latest_complete_day(hist, target)
                if fr == "stale":
                    br["decision"] = {
                        "status": "stale_prices",
                        "latest_complete_day": latest.isoformat() if latest else None,
                        "note": "no position; a later tick retries until the gate",
                    }
                else:
                    try:
                        sched = build_schedule(spec, hist, holidays, target, datetime.now(UTC))
                        pid = store.insert_position_with_trades(conn, book, sched)
                        br["decision"] = {
                            "status": "decided" if pid else "not_inserted",
                            "position_id": pid,
                            **_schedule_summary(sched, include_legs=False),
                        }
                    except (InsufficientHistoryError, GateClosedError) as exc:
                        br["decision"] = {"status": type(exc).__name__, "error": str(exc)}
            report["books"][spec.slug] = br
    return report


def run_tick(
    now: datetime | None = None, *, dry_run: bool = False, force_preview: bool = False
) -> dict[str, Any]:
    """Run one tick. `force_preview` implies `dry_run` (preview only, no writes)."""
    real = datetime.now(UTC)
    if now is None:
        now = real
    if now.tzinfo is None:
        raise ValueError("now must be timezone-aware")
    if dry_run or force_preview:
        return _preview(now, force_preview)
    if abs(now - real) > MAX_CLOCK_SKEW:
        raise ValueError(
            "a live tick runs on the wall clock only; a simulated `now` is allowed "
            "only with dry_run=True (no back-filling)"
        )
    with compute_run("strategy_tracker_tick") as run:
        run.set_input({"now_utc": now.isoformat()})
        result = _live(now)
        run.set_output(json.loads(json.dumps(result, default=str)))
        return result


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m tracker.tick", description=__doc__.split("\n")[0])
    ap.add_argument("--dry-run", action="store_true", help="read only; no writes at all")
    ap.add_argument(
        "--force-preview",
        action="store_true",
        help="preview the next open delivery day ignoring the clock window (implies --dry-run)",
    )
    ap.add_argument("--now", help="ISO timestamp with offset; only with --dry-run")
    args = ap.parse_args(argv)
    dry = args.dry_run or args.force_preview
    now: datetime | None = None
    if args.now:
        if not dry:
            ap.error("--now is only allowed with --dry-run / --force-preview")
        now = datetime.fromisoformat(args.now)
        if now.tzinfo is None:
            ap.error("--now must include a UTC offset, e.g. 2026-12-17T09:00:00+09:00")
    result = run_tick(now, dry_run=dry, force_preview=args.force_preview)
    json.dump(result, sys.stdout, indent=2, default=str)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
