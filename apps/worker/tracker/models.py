"""Frozen Pydantic models for the strategy tracker.

Units: prices JPY/kWh, energy MWh (grid side), money JPY. State-of-charge
bounds are FRACTIONS in [0, 1] (the DB column is named *_pct but stores the
fraction, numeric(4,3)).
"""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

AREA_CODES: tuple[str, ...] = ("TK", "HK", "TH", "CB", "HR", "KS", "CG", "SK", "KY")
STRATEGY_VERSION = "bos-da-lp/1.0.0"

# Chosen by the pre-inception method-selection study (`python -m tracker.study`,
# run 2026-12-17 JST on 2026-09-18..2026-12-14, 60 evaluation days x 9 areas):
# daytype_mean k=5 had the highest pooled mean daily net (JPY 1.02M, capture
# 0.62) vs naive_d1 JPY 0.60M (+417k, SE 72k clustered by day). k=7 and k=10
# were within 1.5 and 0.4 SE of it; recent_mean k=7 was 2.2 SE behind.
DEFAULT_FORECAST_METHOD = "daytype_mean"
DEFAULT_FORECAST_PARAMS: dict[str, Any] = {"k_days": 5}

Side = Literal["buy", "sell"]
DayStatus = Literal["settled", "missed"]


class _Frozen(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")


class CostParams(_Frozen):
    exchange_fee_jpy_kwh: float = Field(default=0.03, ge=0)
    price_impact_jpy_kwh: float = Field(default=0.10, ge=0)
    degradation_jpy_mwh: float = Field(default=2000.0, ge=0)


class BookSpec(_Frozen):
    slug: str
    name: str
    area_code: str
    strategy_version: str
    power_mw: float = Field(gt=0)
    energy_mwh: float = Field(gt=0)
    round_trip_eff: float = Field(gt=0, le=1)
    soc_min_pct: float = Field(ge=0, lt=1)
    soc_max_pct: float = Field(gt=0, le=1)
    forecast_method: str
    forecast_params: dict[str, Any] = Field(default_factory=dict)
    cost_params: CostParams = Field(default_factory=CostParams)
    inception_date: date

    @model_validator(mode="after")
    def _soc_order(self) -> BookSpec:
        if self.soc_max_pct <= self.soc_min_pct:
            raise ValueError("soc_max_pct must exceed soc_min_pct")
        return self


class Book(_Frozen):
    """A book as stored in `strategy_books` (spec + identifiers)."""

    id: str
    area_id: str
    is_active: bool = True
    spec: BookSpec


class Leg(_Frozen):
    slot_index: int = Field(ge=1, le=48)
    slot_start: datetime
    side: Side
    volume_mwh: float = Field(gt=0)
    forecast_price_jpy_kwh: float


class Schedule(_Frozen):
    delivery_date: date
    legs: list[Leg]
    forecast_prices_jpy_kwh: list[float] = Field(min_length=48, max_length=48)
    expected_net_pnl_jpy: Decimal
    inputs_hash: str
    schedule_hash: str
    data_cutoff_date: date
    n_history_days: int

    @property
    def charge_mwh(self) -> float:
        return round(sum(leg.volume_mwh for leg in self.legs if leg.side == "buy"), 4)

    @property
    def discharge_mwh(self) -> float:
        return round(sum(leg.volume_mwh for leg in self.legs if leg.side == "sell"), 4)


class SettledLeg(_Frozen):
    slot_index: int = Field(ge=1, le=48)
    slot_start: datetime
    side: Side
    volume_mwh: float
    forecast_price_jpy_kwh: float
    fill_price_jpy_kwh: Decimal
    gross_jpy: Decimal
    fee_jpy: Decimal
    impact_jpy: Decimal
    degradation_jpy: Decimal
    net_jpy: Decimal


class DailyPnl(_Frozen):
    """Totals of one settled day; every money field is the exact sum of legs."""

    charge_mwh: Decimal = Decimal("0")
    discharge_mwh: Decimal = Decimal("0")
    revenue_jpy: Decimal = Decimal("0")
    energy_cost_jpy: Decimal = Decimal("0")
    gross_pnl_jpy: Decimal = Decimal("0")
    fee_jpy: Decimal = Decimal("0")
    impact_jpy: Decimal = Decimal("0")
    degradation_jpy: Decimal = Decimal("0")
    net_pnl_jpy: Decimal = Decimal("0")
    avg_buy_price_jpy_kwh: Decimal | None = None
    avg_sell_price_jpy_kwh: Decimal | None = None
    n_trades: int = 0


class DayRecord(_Frozen):
    """One row of `strategy_daily_pnl` as needed by rolling statistics."""

    delivery_date: date
    status: DayStatus
    net_pnl_jpy: float = 0.0
    gross_pnl_jpy: float = 0.0
    fee_jpy: float = 0.0
    impact_jpy: float = 0.0
    degradation_jpy: float = 0.0
    discharge_mwh: float = 0.0
    perfect_foresight_net_pnl_jpy: float | None = None


class RollingStats(_Frozen):
    as_of: date
    window_days: int
    n_days: int
    n_settled: int
    n_missed: int
    net_pnl_sum: float
    gross_pnl_sum: float
    fee_sum: float
    impact_sum: float
    degradation_sum: float
    mean_daily_net: float | None
    std_daily_net: float | None
    sharpe_annualised: float | None
    hit_rate: float | None
    best_day: float | None
    best_day_date: date | None
    worst_day: float | None
    worst_day_date: date | None
    max_drawdown_jpy: float
    perfect_foresight_net_sum: float
    capture_ratio: float | None
    discharge_mwh_sum: float
    equivalent_full_cycles: float
    annualised_jpy_per_kw: float | None


def default_books(inception_date: date) -> list[BookSpec]:
    """The nine v1 books: one 50 MW / 100 MWh battery per JEPX area."""
    return [
        BookSpec(
            slug=f"bos-da-v1-{code}",
            name=f"BESS day-ahead v1 ({code}) 50 MW / 100 MWh",
            area_code=code,
            strategy_version=STRATEGY_VERSION,
            power_mw=50.0,
            energy_mwh=100.0,
            round_trip_eff=0.85,
            soc_min_pct=0.10,
            soc_max_pct=0.90,
            forecast_method=DEFAULT_FORECAST_METHOD,
            forecast_params=dict(DEFAULT_FORECAST_PARAMS),
            cost_params=CostParams(),
            inception_date=inception_date,
        )
        for code in AREA_CODES
    ]
