"""Pre-inception forecast-method selection study. Analysis only.

This is NOT tracker data: it never writes to the database (it opens a
read-only connection) and its results go to a Markdown file only. It replays
the tick's decision rule over the available price history to choose
`DEFAULT_FORECAST_METHOD` / `DEFAULT_FORECAST_PARAMS` before the live ledger
starts.

    cd apps/worker && .venv/bin/python -m tracker.study [--out PATH]

For every area and every evaluation day with >= 28 prior complete days, each
candidate method builds the schedule exactly as the tick would
(`positions.build_schedule`, decided one minute before the gate), the
schedule is settled on the realised prices with the default costs, and the
perfect-foresight benchmark is computed on the same day.
"""

from __future__ import annotations

import argparse
import math
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np

from common.db import connect

from . import store
from .calendar import gate_closure, jst_today
from .forecast import InsufficientHistoryError
from .models import AREA_CODES, BookSpec, default_books
from .positions import build_schedule, freshness, perfect_foresight
from .settle import settle_day

DEFAULT_OUT = Path(
    "/private/tmp/claude-501/s/746852007093/scratchpad/tracker-study/method_selection.md"
)
MIN_PRIOR_DAYS = 28

# (label, method, params, complexity rank: lower = simpler)
CANDIDATES: list[tuple[str, str, dict[str, Any], int]] = [
    ("naive_d1", "naive_d1", {}, 0),
    ("recent_mean k=3", "recent_mean", {"k_days": 3}, 1),
    ("recent_mean k=7", "recent_mean", {"k_days": 7}, 1),
    ("weekday_slot_mean 28d", "weekday_slot_mean", {"lookback_days": 28}, 1),
    ("daytype_mean k=3", "daytype_mean", {"k_days": 3}, 2),
    ("daytype_mean k=5", "daytype_mean", {"k_days": 5}, 2),
    ("daytype_mean k=7", "daytype_mean", {"k_days": 7}, 2),
    ("daytype_mean k=10", "daytype_mean", {"k_days": 10}, 2),
]


@dataclass
class Obs:
    area: str
    day: date
    net: float
    pf_net: float
    abs_err_sum: float
    sq_err_sum: float


@dataclass
class Agg:
    obs: list[Obs] = field(default_factory=list)


def _mean_se(x: list[float]) -> tuple[float, float | None]:
    a = np.asarray(x, dtype=np.float64)
    if len(a) == 0:
        return math.nan, None
    se = float(a.std(ddof=1) / math.sqrt(len(a))) if len(a) >= 2 else None
    return float(a.mean()), se


def _summary(obs: list[Obs]) -> dict[str, float | int | None]:
    n = len(obs)
    if n == 0:
        return {"n": 0}
    slots = 48 * n
    pf = sum(o.pf_net for o in obs)
    return {
        "n": n,
        "mae": sum(o.abs_err_sum for o in obs) / slots,
        "rmse": math.sqrt(sum(o.sq_err_sum for o in obs) / slots),
        "mean_net": sum(o.net for o in obs) / n,
        "capture": sum(o.net for o in obs) / pf if pf > 0 else None,
        "hit": sum(1 for o in obs if o.net > 0) / n,
    }


def _paired(a: list[Obs], b: list[Obs]) -> tuple[float, float | None]:
    """Mean paired difference a - b in daily net, SE clustered by delivery day
    (areas on the same day are averaged first: they are not independent)."""
    bmap = {(o.area, o.day): o.net for o in b}
    per_day: dict[date, list[float]] = defaultdict(list)
    for o in a:
        key = (o.area, o.day)
        if key in bmap:
            per_day[o.day].append(o.net - bmap[key])
    return _mean_se([float(np.mean(v)) for v in per_day.values()])


def _spec_for(base: BookSpec, method: str, params: dict[str, Any]) -> BookSpec:
    return base.model_copy(update={"forecast_method": method, "forecast_params": dict(params)})


def run_study(out_path: Path = DEFAULT_OUT) -> dict[str, Any]:
    now = datetime.now(UTC)
    end = jst_today(now)
    results: dict[str, Agg] = {label: Agg() for label, *_ in CANDIDATES}
    coverage: dict[str, tuple[int, int, str, str]] = {}
    skipped_stale = 0

    with connect() as conn:
        conn.read_only = True
        with conn.cursor() as cur:
            area_ids = store.load_area_ids(cur)
            holidays = store.load_holidays(cur, date(2000, 1, 1), end + timedelta(days=1))
            histories = {
                code: store.load_history(cur, area_ids[code], end, lookback_days=3650)
                for code in AREA_CODES
            }
        conn.rollback()

    bases = {s.area_code: s for s in default_books(end)}
    for code in AREA_CODES:
        hist = histories[code]
        days = sorted(hist)
        evals = [d for i, d in enumerate(days) if i >= MIN_PRIOR_DAYS]
        coverage[code] = (
            len(days), len(evals),
            days[0].isoformat() if days else "-", days[-1].isoformat() if days else "-",
        )
        for d in evals:
            if freshness(hist, d) == "stale":
                skipped_stale += 1
                continue
            realised = np.round(hist[d], 4)
            fills = {i + 1: float(p) for i, p in enumerate(realised)}
            _, pf = perfect_foresight(realised, bases[code], d)
            decided_at = gate_closure(d) - timedelta(minutes=1)
            for label, method, params, _ in CANDIDATES:
                spec = _spec_for(bases[code], method, params)
                try:
                    sched = build_schedule(spec, hist, holidays, d, decided_at)
                except InsufficientHistoryError:
                    continue
                _, day = settle_day(sched.legs, fills, spec.cost_params)
                err = np.asarray(sched.forecast_prices_jpy_kwh) - realised
                results[label].obs.append(
                    Obs(
                        area=code, day=d, net=float(day.net_pnl_jpy),
                        pf_net=float(pf.net_pnl_jpy),
                        abs_err_sum=float(np.abs(err).sum()), sq_err_sum=float((err**2).sum()),
                    )
                )

    pooled = {label: _summary(results[label].obs) for label, *_ in CANDIDATES}
    vs_naive = {
        label: _paired(results[label].obs, results["naive_d1"].obs) for label, *_ in CANDIDATES
    }
    best = max(pooled, key=lambda k: float(pooled[k].get("mean_net") or -math.inf))
    vs_best = {label: _paired(results[label].obs, results[best].obs) for label, *_ in CANDIDATES}
    rank = {label: r for label, _, _, r in CANDIDATES}
    within = [
        label for label in pooled
        if label == best or (vs_best[label][1] is not None
                             and abs(vs_best[label][0]) <= (vs_best[label][1] or 0.0))
    ]
    chosen = min(within, key=lambda k: (rank[k], -float(pooled[k].get("mean_net") or 0.0)))
    chosen_method = next((m, p) for lbl, m, p, _ in CANDIDATES if lbl == chosen)

    md = _render(pooled, vs_naive, vs_best, best, within, chosen, results, coverage, skipped_stale)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(md, encoding="utf-8")
    return {
        "out": str(out_path),
        "best_by_mean_net": best,
        "within_one_se_of_best": within,
        "chosen": chosen,
        "chosen_method": chosen_method[0],
        "chosen_params": chosen_method[1],
        "pooled": pooled,
    }


def _f(x: float | int | None, nd: int = 0) -> str:
    if x is None or (isinstance(x, float) and math.isnan(x)):
        return "-"
    return f"{x:,.{nd}f}"


def _render(
    pooled: dict[str, dict[str, Any]],
    vs_naive: dict[str, tuple[float, float | None]],
    vs_best: dict[str, tuple[float, float | None]],
    best: str,
    within: list[str],
    chosen: str,
    results: dict[str, Agg],
    coverage: dict[str, tuple[int, int, str, str]],
    skipped_stale: int,
) -> str:
    lines = [
        "# Strategy tracker: forecast-method selection study",
        "",
        f"Generated {datetime.now(UTC).isoformat(timespec='seconds')} "
        "by `python -m tracker.study`.",
        "Analysis only, not tracker data. Asset: 50 MW / 100 MWh, round-trip 0.85, SoC 10-90%,",
        "costs fee 0.03 + impact 0.10 JPY/kWh per side, degradation 2,000 JPY/MWh discharged.",
        "Schedules are built exactly as the live tick (`positions.build_schedule`), settled on",
        "realised day-ahead area prices. Evaluation days need >= 28 prior complete days.",
        f"Days skipped as stale (latest price day older than D-3): {skipped_stale}.",
        "",
        "Paired differences are in JPY of daily net PnL; their SE is clustered by delivery day",
        "(the 9 areas of one day are averaged first, since they are strongly correlated).",
        "",
        "## Pooled over the 9 areas",
        "",
        "| method | area-days | MAE JPY/kWh | RMSE JPY/kWh | mean daily net JPY | capture | "
        "share net>0 | diff vs naive_d1 (SE) | diff vs best (SE) |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for label, p in pooled.items():
        dn, sn = vs_naive[label]
        db, sb = vs_best[label]
        lines.append(
            f"| {label} | {p.get('n', 0)} | {_f(p.get('mae'), 3)} | {_f(p.get('rmse'), 3)} | "
            f"{_f(p.get('mean_net'))} | {_f(p.get('capture'), 3)} | {_f(p.get('hit'), 3)} | "
            f"{_f(dn)} ({_f(sn)}) | {_f(db)} ({_f(sb)}) |"
        )
    lines += [
        "",
        f"Best by pooled mean daily net: **{best}**. Within one SE of the best: "
        f"{', '.join(within)}.",
        f"Selected (simplest within one SE; simplicity naive_d1 < recent/weekday < daytype): "
        f"**{chosen}**.",
        "",
        "## Per area",
        "",
        "| area | method | days | MAE | RMSE | mean daily net JPY | capture | share net>0 | "
        "diff vs naive_d1 (SE) |",
        "|---|---|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for code in AREA_CODES:
        naive = [o for o in results["naive_d1"].obs if o.area == code]
        for label in pooled:
            obs = [o for o in results[label].obs if o.area == code]
            s = _summary(obs)
            dm, ds = _paired(obs, naive)
            lines.append(
                f"| {code} | {label} | {s.get('n', 0)} | {_f(s.get('mae'), 3)} | "
                f"{_f(s.get('rmse'), 3)} | {_f(s.get('mean_net'))} | {_f(s.get('capture'), 3)} | "
                f"{_f(s.get('hit'), 3)} | {_f(dm)} ({_f(ds)}) |"
            )
    lines += [
        "", "## Data coverage", "",
        "| area | complete days | evaluation days | first | last |",
        "|---|---:|---:|---|---|",
    ]
    for code, (n, ne, first, last) in coverage.items():
        lines.append(f"| {code} | {n} | {ne} | {first} | {last} |")
    lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m tracker.study")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = ap.parse_args(argv)
    res = run_study(args.out)
    print(f"wrote {res['out']}")
    print(f"best by mean daily net: {res['best_by_mean_net']}")
    print(f"within one SE of best: {res['within_one_se_of_best']}")
    print(f"selected: {res['chosen']} -> {res['chosen_method']} {res['chosen_params']}")
    for label, p in res["pooled"].items():
        print(
            f"  {label:24s} n={p.get('n')} mae={_f(p.get('mae'), 3)} "
            f"mean_net={_f(p.get('mean_net'))} capture={_f(p.get('capture'), 3)}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
