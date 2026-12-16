-- ============================================================
-- JEPX-Storage — forward-only strategy tracker (paper trading ledger)
-- Source of truth: BUILD_SPEC.md §17 (amendment 2026-12-17, pending operator sign-off).
--
-- Records what the day-ahead storage strategy *would* have traded, decided
-- before each JEPX gate closure (10:00 JST D-1) and settled against the
-- published area price after delivery day D ends.
--
-- Nothing here can be back-filled or edited afterwards. The worker enforces
-- that (apps/worker/tracker/positions.py, store.py) and so does this schema:
-- the guard triggers below stamp decisions with the database clock, refuse a
-- decision whose gate has closed, refuse an end-of-day row before the day has
-- ended, and refuse updates and deletes except the single settlement step.
-- A deliberate reset is `truncate strategy_books, strategy_positions,
-- strategy_trades, strategy_daily_pnl;` (row triggers do not fire on truncate).
--
-- Units: prices JPY/kWh, energy MWh, money JPY. Dates are JST delivery days.
-- ============================================================

-- One row per tracked strategy configuration. Parameters are immutable:
-- changing an assumption means inserting a new book (new slug + version) so
-- the history of the old one stays interpretable.
create table if not exists strategy_books (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,                    -- e.g. 'bos-da-v1-TK'
  name text not null,
  area_id uuid not null references areas(id),
  strategy_version text not null,               -- code version of the decision rule
  power_mw numeric(10,2) not null check (power_mw > 0),
  energy_mwh numeric(12,2) not null check (energy_mwh > 0),
  round_trip_eff numeric(4,3) not null check (round_trip_eff > 0 and round_trip_eff <= 1),
  soc_min_pct numeric(4,3) not null check (soc_min_pct >= 0 and soc_min_pct < 1),  -- fraction, as in assets.soc_min_pct
  soc_max_pct numeric(4,3) not null check (soc_max_pct > 0 and soc_max_pct <= 1),  -- fraction
  forecast_method text not null,                -- e.g. 'daytype_mean'
  forecast_params jsonb not null default '{}',
  cost_params jsonb not null,                   -- see data_dictionary for keys
  inception_date date not null,                 -- first JST delivery day tracked live
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  check (soc_max_pct > soc_min_pct)
);

-- One row per book per delivery day: the decision taken before gate closure.
create table if not exists strategy_positions (
  id uuid primary key default gen_random_uuid(),
  book_id uuid not null references strategy_books(id),
  delivery_date date not null,                  -- JST calendar day of delivery
  status text not null check (status in ('open','settled','missed')),
  decided_at timestamptz not null,              -- database clock at insert (set by trigger)
  gate_closure_at timestamptz not null,         -- 10:00 JST on delivery_date - 1 (set by trigger)
  data_cutoff_date date,                        -- latest JST delivery day of prices available to the decision
  n_history_days int,                           -- days of history the forecast averaged
  inputs_hash text,                             -- sha256 of canonical decision inputs
  schedule_hash text,                           -- sha256 of the stored schedule
  forecast_prices_jpy_kwh numeric(10,4)[],      -- the 48 forecast prices the schedule was built on
  expected_net_pnl_jpy numeric(15,2),           -- ex-ante, on the forecast curve
  miss_reason text,                             -- populated when status = 'missed'
  created_at timestamptz not null default now(),
  unique (book_id, delivery_date),
  -- A live decision is always stamped before its gate. 'missed' rows are
  -- written after the gate by definition and carry no schedule.
  constraint decided_before_gate check (status = 'missed' or decided_at < gate_closure_at),
  constraint forecast_has_48_slots check (
    forecast_prices_jpy_kwh is null or array_length(forecast_prices_jpy_kwh, 1) = 48
  )
);
create index if not exists strategy_positions_status_idx
  on strategy_positions (status, delivery_date);

-- The trade log: one row per slot leg (buy = charge, sell = discharge).
-- Forecast columns are written with the position; fill/settlement columns are
-- written once at end-of-day settlement and never updated afterwards.
create table if not exists strategy_trades (
  id bigserial primary key,
  position_id uuid not null references strategy_positions(id),
  book_id uuid not null references strategy_books(id),
  delivery_date date not null,
  slot_start timestamptz not null,
  slot_index smallint not null check (slot_index between 1 and 48),  -- JEPX slot number, 1 = 00:00-00:30 JST
  side text not null check (side in ('buy','sell')),
  volume_mwh numeric(12,4) not null check (volume_mwh > 0),          -- grid-side energy
  forecast_price_jpy_kwh numeric(10,4) not null,
  fill_price_jpy_kwh numeric(10,4),             -- published area day-ahead price
  gross_jpy numeric(15,2),                      -- signed cash flow: sell +, buy -
  fee_jpy numeric(15,2),
  impact_jpy numeric(15,2),
  degradation_jpy numeric(15,2),
  net_jpy numeric(15,2),                        -- gross - fee - impact - degradation
  settled_at timestamptz,
  unique (position_id, slot_start, side)
);
create index if not exists strategy_trades_book_slot_idx
  on strategy_trades (book_id, slot_start desc);

-- End-of-day record: one row per book per delivery day, written after the
-- delivery day has ended and all 48 prices are published. Immutable.
create table if not exists strategy_daily_pnl (
  id uuid primary key default gen_random_uuid(),
  book_id uuid not null references strategy_books(id),
  delivery_date date not null,
  position_id uuid references strategy_positions(id),
  status text not null check (status in ('settled','missed')),
  charge_mwh numeric(12,4) not null default 0,
  discharge_mwh numeric(12,4) not null default 0,
  revenue_jpy numeric(15,2) not null default 0,       -- sum of sell legs at fill price
  energy_cost_jpy numeric(15,2) not null default 0,   -- sum of buy legs at fill price
  gross_pnl_jpy numeric(15,2) not null default 0,     -- revenue - energy cost
  fee_jpy numeric(15,2) not null default 0,
  impact_jpy numeric(15,2) not null default 0,
  degradation_jpy numeric(15,2) not null default 0,
  net_pnl_jpy numeric(15,2) not null default 0,       -- gross - fee - impact - degradation
  expected_net_pnl_jpy numeric(15,2),                 -- copied from the position
  perfect_foresight_net_pnl_jpy numeric(15,2),        -- same asset + costs, realised prices known
  avg_buy_price_jpy_kwh numeric(10,4),
  avg_sell_price_jpy_kwh numeric(10,4),
  n_trades int not null default 0,
  settlement_prices_jpy_kwh numeric(10,4)[],          -- the 48 published prices the day was settled on
  prices_hash text,                                   -- sha256 of those 48 prices
  rolling_60d jsonb,                                  -- trailing-60-delivery-day statistics as of this day
  settled_at timestamptz not null default now(),
  unique (book_id, delivery_date),
  constraint settlement_has_48_slots check (
    settlement_prices_jpy_kwh is null or array_length(settlement_prices_jpy_kwh, 1) = 48
  )
);
create index if not exists strategy_daily_pnl_book_date_idx
  on strategy_daily_pnl (book_id, delivery_date desc);

-- Latest end-of-day row per book (the all-areas strip on the dashboard).
create or replace view strategy_latest_daily
  with (security_invoker = true) as
  select distinct on (d.book_id)
         d.book_id, d.delivery_date, d.status, d.net_pnl_jpy, d.rolling_60d, d.settled_at
    from strategy_daily_pnl d
   order by d.book_id, d.delivery_date desc;

-- ------------------------------------------------------------
-- Guards: the ledger is append-only and forward-only.
-- ------------------------------------------------------------

create or replace function strategy_books_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'strategy_books rows are never deleted (set is_active = false instead)';
  end if;
  if (to_jsonb(new) - array['is_active', 'name']) is distinct from
     (to_jsonb(old) - array['is_active', 'name']) then
    raise exception 'strategy_books parameters are immutable; insert a new book (new slug) instead';
  end if;
  return new;
end $$;

create or replace function strategy_positions_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'strategy_positions rows are never deleted';
  end if;
  if tg_op = 'INSERT' then
    -- The database decides when the decision was taken and when its gate closes.
    new.gate_closure_at := ((new.delivery_date - 1) + time '10:00') at time zone 'Asia/Tokyo';
    new.decided_at := now();
    if new.status = 'open' then
      if now() >= new.gate_closure_at then
        raise exception 'gate for delivery day % closed at %; positions are never back-filled',
          new.delivery_date, new.gate_closure_at;
      end if;
    elsif new.status = 'missed' then
      if now() < new.gate_closure_at then
        raise exception 'delivery day % cannot be recorded as missed before its gate', new.delivery_date;
      end if;
    else
      raise exception 'a position is inserted as open or missed, not %', new.status;
    end if;
    return new;
  end if;
  -- UPDATE: the only legal change is open -> settled, everything else untouched.
  if old.status = 'open' and new.status = 'settled'
     and (to_jsonb(new) - 'status') is not distinct from (to_jsonb(old) - 'status') then
    return new;
  end if;
  raise exception 'strategy_positions rows are immutable (only open -> settled is allowed)';
end $$;

create or replace function strategy_trades_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  settle_cols constant text[] := array[
    'fill_price_jpy_kwh', 'gross_jpy', 'fee_jpy', 'impact_jpy', 'degradation_jpy', 'net_jpy', 'settled_at'
  ];
begin
  if tg_op = 'DELETE' then
    raise exception 'strategy_trades rows are never deleted';
  end if;
  if tg_op = 'INSERT' then
    if new.settled_at is not null or new.fill_price_jpy_kwh is not null then
      raise exception 'a leg is inserted unsettled';
    end if;
    if not exists (
      select 1 from strategy_positions p
       where p.id = new.position_id and p.book_id = new.book_id
         and p.delivery_date = new.delivery_date
         and p.status = 'open' and now() < p.gate_closure_at
    ) then
      raise exception 'legs can only be added to an open position before its gate';
    end if;
    return new;
  end if;
  -- UPDATE: the one-time settlement fill.
  if old.settled_at is null and new.settled_at is not null
     and (to_jsonb(new) - settle_cols) is not distinct from (to_jsonb(old) - settle_cols) then
    return new;
  end if;
  raise exception 'strategy_trades rows are immutable (only the one-time settlement fill is allowed)';
end $$;

create or replace function strategy_daily_pnl_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'strategy_daily_pnl rows are immutable';
  end if;
  if now() < ((new.delivery_date + 1)::timestamp at time zone 'Asia/Tokyo') then
    raise exception 'delivery day % has not ended; its end-of-day row cannot be written yet',
      new.delivery_date;
  end if;
  return new;
end $$;

drop trigger if exists strategy_books_guard on strategy_books;
create trigger strategy_books_guard
  before update or delete on strategy_books
  for each row execute function strategy_books_guard();

drop trigger if exists strategy_positions_guard on strategy_positions;
create trigger strategy_positions_guard
  before insert or update or delete on strategy_positions
  for each row execute function strategy_positions_guard();

drop trigger if exists strategy_trades_guard on strategy_trades;
create trigger strategy_trades_guard
  before insert or update or delete on strategy_trades
  for each row execute function strategy_trades_guard();

drop trigger if exists strategy_daily_pnl_guard on strategy_daily_pnl;
create trigger strategy_daily_pnl_guard
  before insert or update or delete on strategy_daily_pnl
  for each row execute function strategy_daily_pnl_guard();

-- ------------------------------------------------------------
-- RLS — same pattern as the market tables: read-only for signed-in users and
-- for the AI agent's read-only role; writes are service-role only (Modal).
-- ------------------------------------------------------------
alter table strategy_books enable row level security;
alter table strategy_positions enable row level security;
alter table strategy_trades enable row level security;
alter table strategy_daily_pnl enable row level security;

do $$
declare t text;
begin
  for t in
    select unnest(array[
      'strategy_books','strategy_positions','strategy_trades','strategy_daily_pnl'
    ])
  loop
    execute format(
      'create policy "auth_read_%I" on %I for select to authenticated using (true);', t, t
    );
    execute format(
      'create policy "agent_read_%I" on %I for select to agent_readonly using (true);', t, t
    );
  end loop;
end$$;
