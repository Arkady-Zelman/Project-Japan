"""Exact day-ahead dispatch LP for one battery and one JST delivery day.

Variables per slot t = 1..48: grid-side charge c_t and discharge d_t (MWh),
each in [0, power_mw * 0.5]. With a = sqrt(round_trip_eff):

    c_t + d_t <= power_mw * 0.5              (one inverter: its rating bounds
                                              the slot's total throughput)
    s_t = s_{t-1} + a * c_t - d_t / a,      s_0 = soc_min * E
    soc_min * E <= s_t <= soc_max * E        for all t
    s_48 >= s_0                              (day is self-contained)

The throughput row never binds at positive prices (charging and discharging in
one slot loses money), but it keeps the schedule physical if prices go deeply
negative and the LP would otherwise be paid to burn energy in both directions.

Objective (JPY): maximise sum_t 1000 * [d_t (p_t - fee - impact)
                                         - c_t (p_t + fee + impact)]
                              - degradation_jpy_mwh * d_t

Inside the LP only, p_t is perturbed by +1e-7 * t so ties between equally
priced slots resolve deterministically (earliest charge, latest discharge).

The LP solution is then quantised to the JEPX bid granularity of 0.1 MW =
0.05 MWh per half-hour slot, rounding DOWN and walking the state of charge
forward so the result satisfies every constraint (checked by
`check_feasible` before returning). The same function produces the
perfect-foresight benchmark when fed realised prices.
"""

from __future__ import annotations

import math

import numpy as np
import numpy.typing as npt
from scipy.optimize import linprog  # type: ignore[import-untyped]

from .models import BookSpec

FloatArray = npt.NDArray[np.float64]

N_SLOTS = 48
SLOT_HOURS = 0.5
VOLUME_STEP_MWH = 0.05
STEPS_PER_MWH = 20  # 1 / VOLUME_STEP_MWH, kept integral to avoid float drift
TIE_BREAK = 1e-7
FEAS_TOL_MWH = 1e-9
_FLOOR_EPS_STEPS = 1e-6  # absorbs LP float noise like 24.99999999 -> 25.00


class InfeasibleScheduleError(AssertionError):
    pass


def _bounds(spec: BookSpec) -> tuple[float, float, float, float]:
    a = math.sqrt(spec.round_trip_eff)
    s_min = spec.soc_min_pct * spec.energy_mwh
    s_max = spec.soc_max_pct * spec.energy_mwh
    vmax = spec.power_mw * SLOT_HOURS
    return a, s_min, s_max, vmax


def _solve_lp(prices: FloatArray, spec: BookSpec) -> tuple[FloatArray, FloatArray]:
    a, s_min, s_max, vmax = _bounds(spec)
    s0 = s_min
    cost = spec.cost_params
    fee = cost.exchange_fee_jpy_kwh + cost.price_impact_jpy_kwh
    p = prices + TIE_BREAK * np.arange(1, N_SLOTS + 1, dtype=np.float64)

    # minimise: c * 1000 (p + fee) - d * (1000 (p - fee) - degradation)
    obj = np.concatenate([1000.0 * (p + fee), -(1000.0 * (p - fee) - cost.degradation_jpy_mwh)])

    lower = np.tril(np.ones((N_SLOTS, N_SLOTS)))
    cum = np.hstack([a * lower, -lower / a])  # row t: s_t - s_0
    throughput = np.hstack([np.eye(N_SLOTS), np.eye(N_SLOTS)])  # row t: c_t + d_t
    a_ub = np.vstack([cum, -cum, -cum[-1:], throughput])
    b_ub = np.concatenate(
        [
            np.full(N_SLOTS, s_max - s0),
            np.full(N_SLOTS, s0 - s_min),
            np.zeros(1),
            np.full(N_SLOTS, vmax),
        ]
    )
    res = linprog(
        obj, A_ub=a_ub, b_ub=b_ub, bounds=[(0.0, vmax)] * (2 * N_SLOTS), method="highs"
    )
    if res.status != 0:
        raise RuntimeError(f"dispatch LP failed: {res.message}")
    x = np.asarray(res.x, dtype=np.float64)
    return np.clip(x[:N_SLOTS], 0.0, vmax), np.clip(x[N_SLOTS:], 0.0, vmax)


def _floor_steps(x: float, eps: float = 0.0) -> int:
    return max(0, math.floor(x * STEPS_PER_MWH + eps))


def quantise(
    charge: FloatArray, discharge: FloatArray, spec: BookSpec
) -> tuple[FloatArray, FloatArray]:
    """Round to 0.05 MWh multiples (down), clipping to the reachable state of charge."""
    a, s_min, s_max, vmax = _bounds(spec)
    slot_steps = _floor_steps(vmax, _FLOOR_EPS_STEPS)
    s = s_min
    c_out = np.zeros(N_SLOTS)
    d_out = np.zeros(N_SLOTS)
    for t in range(N_SLOTS):
        nc = _floor_steps(float(charge[t]), _FLOOR_EPS_STEPS)
        nc = min(nc, slot_steps, _floor_steps((s_max - s) / a, 1e-9))
        c = nc / STEPS_PER_MWH
        nd = _floor_steps(float(discharge[t]), _FLOOR_EPS_STEPS)
        nd = min(nd, slot_steps - nc, _floor_steps((s + a * c - s_min) * a, 1e-9))
        d = nd / STEPS_PER_MWH
        s = s + a * c - d / a
        c_out[t] = c
        d_out[t] = d
    return c_out, d_out


def soc_path(charge: FloatArray, discharge: FloatArray, spec: BookSpec) -> FloatArray:
    """State of charge s_0..s_48 (49 values)."""
    a, s_min, _, _ = _bounds(spec)
    return np.concatenate([[s_min], s_min + np.cumsum(a * charge - discharge / a)])


def check_feasible(
    charge: FloatArray, discharge: FloatArray, spec: BookSpec, tol: float = FEAS_TOL_MWH
) -> list[str]:
    """Return a list of constraint violations (empty when feasible)."""
    _, s_min, s_max, vmax = _bounds(spec)
    errs: list[str] = []
    if charge.shape != (N_SLOTS,) or discharge.shape != (N_SLOTS,):
        return ["schedule must have 48 slots"]
    for name, v in (("charge", charge), ("discharge", discharge)):
        if np.any(v < 0):
            errs.append(f"{name} negative")
        if np.any(v > vmax + tol):
            errs.append(f"{name} exceeds power limit {vmax}")
        steps = v * STEPS_PER_MWH
        if np.any(np.abs(steps - np.round(steps)) > 1e-6):
            errs.append(f"{name} not a multiple of {VOLUME_STEP_MWH} MWh")
    if np.any(charge + discharge > vmax + tol):
        errs.append(f"charge + discharge exceeds the slot throughput limit {vmax}")
    s = soc_path(charge, discharge, spec)
    if np.any(s < s_min - tol):
        errs.append(f"state of charge below minimum (min {s.min():.6f} < {s_min})")
    if np.any(s > s_max + tol):
        errs.append(f"state of charge above maximum (max {s.max():.6f} > {s_max})")
    if s[-1] < s[0] - tol:
        errs.append("end state of charge below start")
    return errs


def optimal_schedule(prices: FloatArray, spec: BookSpec) -> tuple[FloatArray, FloatArray]:
    """Grid-side (charge_mwh, discharge_mwh) per slot, quantised and feasible."""
    prices = np.asarray(prices, dtype=np.float64)
    if prices.shape != (N_SLOTS,) or not np.all(np.isfinite(prices)):
        raise ValueError("prices must be 48 finite values")
    c_lp, d_lp = _solve_lp(prices, spec)
    charge, discharge = quantise(c_lp, d_lp, spec)
    errs = check_feasible(charge, discharge, spec)
    if errs:
        raise InfeasibleScheduleError("; ".join(errs))
    return charge, discharge
