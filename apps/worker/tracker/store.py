"""Database access for the strategy tracker.

Reads: jepx_spot_prices, areas, jp_holidays, and the four strategy_* tables
(migration 008). Writes go only to the strategy_* tables, each write group in
its own transaction that first takes `advisory_lock(cur, "strategy_tracker")`.
Writes are insert-only for decisions (`on conflict do nothing`), so replaying a
tick never rewrites a decision. Connections are expected to be opened with
`common.db.connect(autocommit=True)`; write helpers open explicit
transactions with `conn.transaction()`.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

import numpy as np
import psycopg
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict

from common.lock import advisory_lock

from .calendar import day_start, gate_closure
from .forecast import FloatArray
from .models import (
    Book,
    BookSpec,
    CostParams,
    DailyPnl,
    DayRecord,
    Leg,
    RollingStats,
    Schedule,
    SettledLeg,
)
from .positions import assert_before_gate

LOCK_NAME = "strategy_tracker"

Cursor = psycopg.Cursor[Any]
Connection = psycopg.Connection[Any]


class PositionRow(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    id: str
    delivery_date: date
    status: str
    expected_net_pnl_jpy: Decimal | None
    has_daily_row: bool


# --------------------------------------------------------------------------
# Market data (read-only)
# --------------------------------------------------------------------------


def load_area_ids(cur: Cursor) -> dict[str, str]:
    cur.execute("select code, id from areas")
    return {str(code): str(i) for code, i in cur.fetchall()}


def load_history(
    cur: Cursor, area_id: str, end_date: date, lookback_days: int = 45
) -> dict[date, FloatArray]:
    """Complete JST delivery days in [end_date - lookback_days + 1, end_date].

    One query; a day is kept only when it has exactly 48 non-null day-ahead
    prices.
    """
    start_date = end_date - timedelta(days=lookback_days - 1)
    cur.execute(
        """
        select (p.slot_start at time zone 'Asia/Tokyo')::date as d,
               array_agg(p.price_jpy_kwh::float8 order by p.slot_start) as prices
          from jepx_spot_prices p
         where p.area_id = %s
           and p.auction_type = 'day_ahead'
           and p.slot_start >= %s
           and p.slot_start < %s
         group by 1
        having count(*) = 48 and count(p.price_jpy_kwh) = 48
         order by 1
        """,
        (area_id, day_start(start_date), day_start(end_date + timedelta(days=1))),
    )
    out: dict[date, FloatArray] = {}
    for d, prices in cur.fetchall():
        arr = np.asarray(prices, dtype=np.float64)
        if arr.shape == (48,) and np.all(np.isfinite(arr)):
            out[d] = arr
    return out


def load_day_prices(cur: Cursor, area_id: str, d: date) -> FloatArray | None:
    return load_history(cur, area_id, d, lookback_days=1).get(d)


def load_holidays(cur: Cursor, start: date, end: date) -> set[date]:
    cur.execute("select date from jp_holidays where date between %s and %s", (start, end))
    return {row[0] for row in cur.fetchall()}


# --------------------------------------------------------------------------
# Books
# --------------------------------------------------------------------------


def _spec_from_row(row: tuple[Any, ...]) -> Book:
    (
        book_id, area_id, area_code, slug, name, version, power, energy, eff,
        soc_min, soc_max, method, params, costs, inception, active,
    ) = row
    spec = BookSpec(
        slug=slug,
        name=name,
        area_code=area_code,
        strategy_version=version,
        power_mw=float(power),
        energy_mwh=float(energy),
        round_trip_eff=float(eff),
        soc_min_pct=float(soc_min),
        soc_max_pct=float(soc_max),
        forecast_method=method,
        forecast_params=dict(params or {}),
        cost_params=CostParams.model_validate(costs),
        inception_date=inception,
    )
    return Book(id=str(book_id), area_id=str(area_id), is_active=bool(active), spec=spec)


def load_books(cur: Cursor, *, active_only: bool = True) -> list[Book]:
    cur.execute(
        """
        select b.id, b.area_id, a.code, b.slug, b.name, b.strategy_version,
               b.power_mw, b.energy_mwh, b.round_trip_eff, b.soc_min_pct, b.soc_max_pct,
               b.forecast_method, b.forecast_params, b.cost_params, b.inception_date,
               b.is_active
          from strategy_books b
          join areas a on a.id = b.area_id
         where (not %s) or b.is_active
         order by b.slug
        """,
        (active_only,),
    )
    return [_spec_from_row(r) for r in cur.fetchall()]


def insert_books(conn: Connection, specs: list[BookSpec], area_ids: dict[str, str]) -> int:
    """Insert books by slug; existing slugs are left untouched."""
    inserted = 0
    with conn.transaction(), conn.cursor() as cur:
        advisory_lock(cur, LOCK_NAME)
        for s in specs:
            if s.area_code not in area_ids:
                raise KeyError(f"unknown area code {s.area_code}")
            cur.execute(
                """
                insert into strategy_books
                  (slug, name, area_id, strategy_version, power_mw, energy_mwh,
                   round_trip_eff, soc_min_pct, soc_max_pct, forecast_method,
                   forecast_params, cost_params, inception_date)
                values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                on conflict (slug) do nothing
                """,
                (
                    s.slug, s.name, area_ids[s.area_code], s.strategy_version,
                    s.power_mw, s.energy_mwh, s.round_trip_eff, s.soc_min_pct,
                    s.soc_max_pct, s.forecast_method, Jsonb(s.forecast_params),
                    Jsonb(s.cost_params.model_dump()), s.inception_date,
                ),
            )
            inserted += cur.rowcount
    return inserted


# --------------------------------------------------------------------------
# Positions and trades
# --------------------------------------------------------------------------


def position_dates(cur: Cursor, book_id: str) -> set[date]:
    cur.execute("select delivery_date from strategy_positions where book_id = %s", (book_id,))
    return {r[0] for r in cur.fetchall()}


def insert_position_with_trades(conn: Connection, book: Book, schedule: Schedule) -> str | None:
    """Insert an 'open' position and its legs in one transaction.

    Returns the new position id, or None when a position for (book, day)
    already exists or the database clock says the gate has passed. The gate is
    checked four times: wall clock here, database `now()` in the INSERT's
    WHERE clause, the `strategy_positions_guard` trigger (which also stamps
    `decided_at` and `gate_closure_at` itself) and the `decided_before_gate`
    CHECK.
    """
    d = schedule.delivery_date
    gate = gate_closure(d)
    with conn.transaction(), conn.cursor() as cur:
        advisory_lock(cur, LOCK_NAME)
        assert_before_gate(d, datetime.now(UTC))
        cur.execute(
            """
            insert into strategy_positions
              (book_id, delivery_date, status, decided_at, gate_closure_at,
               data_cutoff_date, n_history_days, inputs_hash, schedule_hash,
               forecast_prices_jpy_kwh, expected_net_pnl_jpy)
            select %s, %s, 'open', now(), %s, %s, %s, %s, %s, %s::numeric[], %s
             where now() < %s
            on conflict (book_id, delivery_date) do nothing
            returning id
            """,
            (
                book.id, d, gate, schedule.data_cutoff_date, schedule.n_history_days,
                schedule.inputs_hash, schedule.schedule_hash,
                schedule.forecast_prices_jpy_kwh, schedule.expected_net_pnl_jpy, gate,
            ),
        )
        row = cur.fetchone()
        if row is None:
            return None
        position_id = str(row[0])
        if schedule.legs:
            cur.executemany(
                """
                insert into strategy_trades
                  (position_id, book_id, delivery_date, slot_start, slot_index, side,
                   volume_mwh, forecast_price_jpy_kwh)
                values (%s, %s, %s, %s, %s, %s, %s, %s)
                """,
                [
                    (
                        position_id, book.id, d, lg.slot_start, lg.slot_index, lg.side,
                        lg.volume_mwh, lg.forecast_price_jpy_kwh,
                    )
                    for lg in schedule.legs
                ],
            )
    return position_id


def mark_missed(conn: Connection, book_id: str, d: date, reason: str) -> bool:
    """Record that no decision was taken for day d. Only after its gate."""
    gate = gate_closure(d)
    with conn.transaction(), conn.cursor() as cur:
        advisory_lock(cur, LOCK_NAME)
        cur.execute(
            """
            insert into strategy_positions
              (book_id, delivery_date, status, decided_at, gate_closure_at, miss_reason)
            select %s, %s, 'missed', now(), %s, %s
             where now() >= %s
            on conflict (book_id, delivery_date) do nothing
            """,
            (book_id, d, gate, reason, gate),
        )
        return cur.rowcount == 1


def load_open_positions_due(cur: Cursor, book_id: str, before: date) -> list[PositionRow]:
    """Positions with delivery_date < `before` that still need a daily row:
    'open' ones (to settle) and 'missed' ones lacking their zero row."""
    cur.execute(
        """
        select p.id, p.delivery_date, p.status, p.expected_net_pnl_jpy,
               (d.id is not null) as has_daily
          from strategy_positions p
          left join strategy_daily_pnl d
            on d.book_id = p.book_id and d.delivery_date = p.delivery_date
         where p.book_id = %s
           and p.delivery_date < %s
           and (p.status = 'open' or (p.status = 'missed' and d.id is null))
         order by p.delivery_date
        """,
        (book_id, before),
    )
    return [
        PositionRow(
            id=str(i), delivery_date=d, status=s, expected_net_pnl_jpy=e, has_daily_row=h
        )
        for i, d, s, e, h in cur.fetchall()
    ]


def load_legs(cur: Cursor, position_id: str) -> list[Leg]:
    cur.execute(
        """
        select slot_index, slot_start, side, volume_mwh::float8, forecast_price_jpy_kwh::float8
          from strategy_trades
         where position_id = %s
         order by slot_index, side
        """,
        (position_id,),
    )
    return [
        Leg(
            slot_index=si, slot_start=ss, side=side, volume_mwh=v, forecast_price_jpy_kwh=fp
        )
        for si, ss, side, v, fp in cur.fetchall()
    ]


def load_day_records(cur: Cursor, book_id: str, start: date, end: date) -> list[DayRecord]:
    cur.execute(
        """
        select delivery_date, status, net_pnl_jpy::float8, gross_pnl_jpy::float8,
               fee_jpy::float8, impact_jpy::float8, degradation_jpy::float8,
               discharge_mwh::float8, perfect_foresight_net_pnl_jpy::float8
          from strategy_daily_pnl
         where book_id = %s and delivery_date between %s and %s
         order by delivery_date
        """,
        (book_id, start, end),
    )
    return [
        DayRecord(
            delivery_date=r[0], status=r[1], net_pnl_jpy=r[2], gross_pnl_jpy=r[3],
            fee_jpy=r[4], impact_jpy=r[5], degradation_jpy=r[6], discharge_mwh=r[7],
            perfect_foresight_net_pnl_jpy=r[8],
        )
        for r in cur.fetchall()
    ]


def write_settlement(
    conn: Connection,
    book_id: str,
    position: PositionRow,
    settled: list[SettledLeg],
    daily: DailyPnl,
    perfect_foresight_net_jpy: Decimal,
    settlement_prices: list[float],
    prices_hash: str,
    rolling: RollingStats,
) -> bool:
    """Fill the trade rows, mark the position settled and insert the daily row.

    `settlement_prices` are the 48 published prices the day is settled on. They
    are stored with the row so the end-of-day record stays verifiable after
    `jepx_spot_prices` is pruned or revised.
    """
    if len(settlement_prices) != 48:
        raise ValueError("settlement needs the day's 48 prices")
    with conn.transaction(), conn.cursor() as cur:
        advisory_lock(cur, LOCK_NAME)
        for lg in settled:
            cur.execute(
                """
                update strategy_trades
                   set fill_price_jpy_kwh = %s, gross_jpy = %s, fee_jpy = %s,
                       impact_jpy = %s, degradation_jpy = %s, net_jpy = %s,
                       settled_at = now()
                 where position_id = %s and slot_start = %s and side = %s
                   and settled_at is null
                """,
                (
                    lg.fill_price_jpy_kwh, lg.gross_jpy, lg.fee_jpy, lg.impact_jpy,
                    lg.degradation_jpy, lg.net_jpy, position.id, lg.slot_start, lg.side,
                ),
            )
        cur.execute(
            "update strategy_positions set status = 'settled' where id = %s and status = 'open'",
            (position.id,),
        )
        cur.execute(
            """
            insert into strategy_daily_pnl
              (book_id, delivery_date, position_id, status, charge_mwh, discharge_mwh,
               revenue_jpy, energy_cost_jpy, gross_pnl_jpy, fee_jpy, impact_jpy,
               degradation_jpy, net_pnl_jpy, expected_net_pnl_jpy,
               perfect_foresight_net_pnl_jpy, avg_buy_price_jpy_kwh,
               avg_sell_price_jpy_kwh, n_trades, settlement_prices_jpy_kwh, prices_hash,
               rolling_60d)
            values (%s, %s, %s, 'settled', %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                    %s, %s, %s, %s::numeric[], %s, %s)
            on conflict (book_id, delivery_date) do nothing
            """,
            (
                book_id, position.delivery_date, position.id, daily.charge_mwh,
                daily.discharge_mwh, daily.revenue_jpy, daily.energy_cost_jpy,
                daily.gross_pnl_jpy, daily.fee_jpy, daily.impact_jpy, daily.degradation_jpy,
                daily.net_pnl_jpy, position.expected_net_pnl_jpy, perfect_foresight_net_jpy,
                daily.avg_buy_price_jpy_kwh, daily.avg_sell_price_jpy_kwh, daily.n_trades,
                settlement_prices, prices_hash, Jsonb(rolling.model_dump(mode="json")),
            ),
        )
        return cur.rowcount == 1


def write_missed_day(
    conn: Connection, book_id: str, position: PositionRow, rolling: RollingStats
) -> bool:
    """Zero daily row for a missed delivery day."""
    with conn.transaction(), conn.cursor() as cur:
        advisory_lock(cur, LOCK_NAME)
        cur.execute(
            """
            insert into strategy_daily_pnl
              (book_id, delivery_date, position_id, status, rolling_60d)
            values (%s, %s, %s, 'missed', %s)
            on conflict (book_id, delivery_date) do nothing
            """,
            (book_id, position.delivery_date, position.id, Jsonb(rolling.model_dump(mode="json"))),
        )
        return cur.rowcount == 1
