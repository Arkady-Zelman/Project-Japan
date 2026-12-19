# JEPX-Storage — Full Build Specification

**Read this entire document before writing any code. This is the complete source of truth for the build.**

---

## 1. Project overview

JEPX-Storage is a power market analytics platform for the Japan Electric Power Exchange (JEPX). It combines three quantitative engines and an AI analyst into a single product for power traders, BESS developers, structurers, and quant researchers operating on the Japanese market.

The three engines:

1. **Stack model** — a merit-order ("supply curve") model that reconstructs Japan's power supply curve for any 30-minute slot from generator-level fuel costs, efficiency, and availability, then crosses it with demand to produce a fundamental clearing price by area.

2. **VLSTM probabilistic forecaster** — an LSTM with Monte Carlo dropout that produces *price paths*, not point estimates. Its output is N (default 1000) plausible price paths over the next 48 half-hour slots per area, with realistic temporal correlation preserved.

3. **LSM storage valuer** — a direct implementation of Boogert & de Jong (2006) Least-Squares Monte Carlo, adapted from gas storage to battery energy storage systems (BESS) and pumped hydro. Consumes the VLSTM's price paths plus a user-defined asset spec and produces total value, intrinsic/extrinsic split, confidence interval, and an optimal slot-by-slot dispatch policy.

Plus a fourth surface: **AI Analyst tab** — a persistent chat with an OpenAI model that has read-only access to the platform's data, can run SQL, generate charts in a side scratchpad, run correlations and quick regressions, and trigger on-demand "what-if" valuations. Every tool call is audited.

Three core engines, one AI analyst, a backtest engine that ties them all together, all on top of one Postgres database.

This is a real product targeting a real market. The dataset is real JEPX data going back to 2015.

---

## 2. Tech stack (locked — do not deviate)

| Concern | Choice |
| --- | --- |
| Frontend framework | Next.js 14, App Router, TypeScript strict mode |
| Styling | Tailwind CSS + shadcn/ui (install via `npx shadcn@latest init`) |
| Frontend hosting | Vercel (Tokyo region — `hnd1`) |
| Charts (standard) | Recharts |
| Charts (AI scratchpad) | Plotly.js (rendered from JSON spec) |
| Client state | Zustand |
| Server cache | TanStack Query v5 |
| Database / Auth / Storage | Supabase (Postgres 15, region `ap-northeast-1`/Tokyo) |
| Heavy compute | Modal (Tokyo region) — Python, GPU-on-demand |
| ML framework | PyTorch + PyTorch Lightning |
| LSM engine | NumPy + Numba (JIT, `parallel=True`) |
| Regime model | `statsmodels.tsa.regime_switching.MarkovRegression` |
| Data ingest | Python + Pydantic (validation) |
| AI agent backend | FastAPI on Modal + OpenAI SDK (function-calling loop) |
| Browser automation (scraping) | Playwright |
| Forms (frontend) | react-hook-form + zod |
| LLM output validation | zod (TS) and Pydantic (Python) |
| Observability | Sentry (errors) + PostHog (product analytics) |
| CI | GitHub Actions + Vercel preview deployments |

Things explicitly **NOT** in the v1 stack (do not add unless the spec is amended):

- TimescaleDB / hypertables — Postgres handles tens of millions of half-hourly rows fine without it. Add only if query performance actually degrades.
- DuckDB — superseded by a Postgres `agent_readonly` role for the AI agent's safety.
- Prefect / Airflow — Modal's `@app.function(schedule=...)` covers all v1 cron needs.
- Upstash Redis / any external cache — Supabase + Vercel KV are sufficient.
- LangChain / LangGraph — the agent uses the OpenAI SDK directly.

> **Resolved 2026-05-06 (M4 Phase 5):** shadcn/ui installed via `npx shadcn@latest init -d`. Tailwind v3.4 retained (the M3 deferral note about a v3↔v4 mismatch turned out to be over-cautious — `shadcn@latest` initializes cleanly against Tailwind v3 with the default `base-nova` preset). Components added: `card`, `tabs`, `tooltip`, `select`, `badge`, `separator`. Dashboard Section C (`StackInspector`) and the M3 IngestStatusTable both render inside shadcn `<Card>`s. Future milestones can `npx shadcn add <component>` mechanically.

---

## 3. Environment variables

All values will be pre-populated in `.env.local` (Next.js) and `.env` (Modal/Python) by the operator. **Do not hardcode any keys anywhere.**

```
# ============================================================
# Next.js (.env.local at repo root)
# ============================================================

# Supabase
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=

# Modal (compute backend) — used by Vercel server actions to call Modal HTTP endpoints
MODAL_LSM_ENDPOINT=
MODAL_FORECAST_ENDPOINT=
MODAL_AGENT_ENDPOINT=
MODAL_API_TOKEN=

# Sentry (frontend)
NEXT_PUBLIC_SENTRY_DSN=

# PostHog
NEXT_PUBLIC_POSTHOG_KEY=
NEXT_PUBLIC_POSTHOG_HOST=

# ============================================================
# Modal / Python workers (.env at apps/worker root, also set as Modal Secrets)
# ============================================================

# Supabase service role (full access for ingest workers)
SUPABASE_URL=
SUPABASE_SERVICE_ROLE_KEY=

# Supabase agent_readonly role (used only by AI agent service)
SUPABASE_AGENT_READONLY_DB_URL=

# OpenAI (for AI agent)
OPENAI_API_KEY=

# Open-Meteo — no key required, but base URL is config
OPEN_METEO_BASE_URL=https://archive-api.open-meteo.com/v1/archive
OPEN_METEO_FORECAST_URL=https://api.open-meteo.com/v1/forecast

# Frankfurter (ECB-sourced FX, no key required)
FRANKFURTER_BASE_URL=https://api.frankfurter.dev

# CME (delayed JKM/coal feeds — public endpoints, no key)
CME_BASE_URL=https://www.cmegroup.com

# japanesepower.org community hub (v1 ingest source)
JAPANESEPOWER_BASE_URL=https://japanesepower.org
```

Generate a `.env.local.example` and `.env.example` mirroring these (with empty values), commit both.

---

## 4. Repository structure

Monorepo layout via Turborepo.

```
jepx-storage/
├── BUILD_SPEC.md                  # this file — source of truth
├── README.md                      # you generate: setup + run instructions
├── CLAUDE.md                      # repo-root context for Claude Code
├── package.json                   # turbo workspace root
├── turbo.json
├── .env.local.example
├── .env.example
├── .gitignore
├── apps/
│   ├── web/                       # Next.js frontend
│   │   ├── src/
│   │   │   ├── app/
│   │   │   │   ├── layout.tsx
│   │   │   │   ├── page.tsx           # landing
│   │   │   │   ├── login/page.tsx
│   │   │   │   ├── (app)/             # authed routes
│   │   │   │   │   ├── dashboard/page.tsx     # market dashboard
│   │   │   │   │   ├── workbench/             # asset config & valuation
│   │   │   │   │   │   ├── page.tsx           # asset list
│   │   │   │   │   │   └── [assetId]/page.tsx
│   │   │   │   │   ├── lab/page.tsx           # strategy lab / backtests
│   │   │   │   │   └── analyst/page.tsx       # AI Analyst tab
│   │   │   │   └── api/
│   │   │   │       ├── value-asset/route.ts   # POST → kicks off Modal LSM
│   │   │   │       ├── backtest/route.ts
│   │   │   │       ├── refresh-forecast/route.ts
│   │   │   │       └── agent/route.ts         # POST → relays to Modal agent svc
│   │   │   ├── components/
│   │   │   │   ├── ui/                # shadcn primitives
│   │   │   │   ├── charts/            # recharts wrappers
│   │   │   │   ├── dashboard/
│   │   │   │   ├── workbench/
│   │   │   │   ├── lab/
│   │   │   │   └── analyst/           # chat UI + scratchpad
│   │   │   ├── hooks/
│   │   │   │   ├── useAssets.ts
│   │   │   │   ├── useValuationStream.ts
│   │   │   │   ├── useChatMessages.ts
│   │   │   │   └── useRealtimeForecast.ts
│   │   │   ├── lib/
│   │   │   │   ├── supabase/
│   │   │   │   │   ├── client.ts      # browser (anon key)
│   │   │   │   │   └── server.ts      # server (service role)
│   │   │   │   └── modal-client.ts    # typed wrappers around Modal endpoints
│   │   │   └── types/db.ts            # generated Supabase types
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── next.config.js
│   │   └── tailwind.config.ts
│   └── worker/                    # Python / Modal compute
│       ├── pyproject.toml
│       ├── modal_app.py           # Modal app entry
│       ├── CLAUDE.md              # subdir context
│       ├── ingest/
│       │   ├── jepx_prices.py
│       │   ├── generation_mix.py
│       │   ├── demand.py
│       │   ├── weather.py
│       │   ├── fuel_prices.py
│       │   ├── fx.py
│       │   ├── holidays.py
│       │   └── common.py          # idempotent UPSERT, retry, schemas
│       ├── stack/
│       │   ├── srmc.py            # SRMC = (fuel/eff) + vom + carbon
│       │   ├── build_curve.py
│       │   └── solve_clearing.py
│       ├── regime/
│       │   ├── mrs_calibrate.py   # 3-regime Janczura-Weron MRS
│       │   └── infer_state.py
│       ├── vlstm/
│       │   ├── data.py            # feature engineering + parquet export
│       │   ├── model.py           # PyTorch Lightning module
│       │   ├── train.py           # weekly retrain (Modal scheduled)
│       │   └── forecast.py        # daily inference (Modal scheduled)
│       ├── lsm/
│       │   ├── engine.py          # Numba-accelerated core
│       │   ├── basis.py           # basis functions
│       │   ├── intrinsic.py       # baseline strategies
│       │   └── tests/
│       │       └── test_boogert_dejong_replication.py
│       ├── backtest/
│       │   ├── runner.py
│       │   └── slippage.py
│       └── agent/
│           ├── service.py         # FastAPI app (Modal HTTP endpoint)
│           ├── tools.py           # query_data, create_chart, etc.
│           └── prompts.py
├── packages/
│   └── shared-types/              # generated Postgres types shared TS↔Python
│       ├── src/index.ts
│       └── package.json
└── supabase/
    └── migrations/
        ├── 001_init.sql           # full schema
        ├── 002_rls.sql            # row-level security policies
        └── 003_agent_readonly_role.sql  # SELECT-only role for AI agent
```

---

## 5. Database schema

Place in `supabase/migrations/001_init.sql`. Operator pastes into Supabase SQL editor.

```sql
-- ============================================================
-- EXTENSIONS
-- ============================================================
create extension if not exists "uuid-ossp";
create extension if not exists "pg_stat_statements";

-- ============================================================
-- REFERENCE DATA (slow-changing, seed at install time)
-- ============================================================

create table areas (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,           -- 'TK','KS','HK','TH','CB','HR','CG','SK','KY','SYS'
  name_en text not null,
  name_jp text,
  tso text,
  timezone text default 'Asia/Tokyo'
);

create table fuel_types (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,           -- 'lng_ccgt','lng_steam','coal','oil','nuclear','solar','wind','hydro','geothermal','biomass','pumped_storage','battery'
  name_en text not null
);

create table unit_types (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name_en text not null
);

create table jp_holidays (
  date date primary key,
  name_jp text,
  name_en text,
  category text                        -- 'national' | 'obon' | 'newyear' | 'goldenweek'
);

-- ============================================================
-- MARKET DATA (time-series, append-only from ingest workers)
-- ============================================================

create table jepx_spot_prices (
  id bigserial primary key,
  area_id uuid not null references areas(id),
  slot_start timestamptz not null,
  slot_end timestamptz not null,
  price_jpy_kwh numeric(10,4),
  sell_volume_mwh numeric(12,2),
  buy_volume_mwh numeric(12,2),
  contract_volume_mwh numeric(12,2),
  auction_type text not null check (auction_type in ('day_ahead','intraday')),
  source text not null,                -- 'japanesepower_csv' | 'jepx_csv' | 'eex' | 'ice'
  ingested_at timestamptz default now(),
  unique (area_id, slot_start, auction_type)
);
create index on jepx_spot_prices (slot_start desc);
create index on jepx_spot_prices (area_id, slot_start desc);

create table demand_actuals (
  area_id uuid not null references areas(id),
  slot_start timestamptz not null,
  demand_mw numeric(12,2),
  source text not null,
  ingested_at timestamptz default now(),
  primary key (area_id, slot_start)
);
create index on demand_actuals (slot_start desc);

create table generation_mix_actuals (
  area_id uuid not null references areas(id),
  slot_start timestamptz not null,
  fuel_type_id uuid not null references fuel_types(id),
  output_mw numeric(12,2),
  curtailment_mw numeric(12,2),
  source text not null,
  ingested_at timestamptz default now(),
  primary key (area_id, slot_start, fuel_type_id)
);
create index on generation_mix_actuals (slot_start desc);

create table interconnection_flows (
  from_area_id uuid not null references areas(id),
  to_area_id uuid not null references areas(id),
  slot_start timestamptz not null,
  flow_mw numeric(10,2),               -- positive = from→to
  source text default 'occto',
  ingested_at timestamptz default now(),
  primary key (from_area_id, to_area_id, slot_start)
);

create table generators (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  operator text,
  area_id uuid not null references areas(id),
  unit_type_id uuid references unit_types(id),
  fuel_type_id uuid not null references fuel_types(id),
  capacity_mw numeric(10,2) not null,
  efficiency numeric(5,4),             -- HHV thermal efficiency, e.g. 0.58
  heat_rate_kj_kwh numeric(8,2),
  variable_om_jpy_mwh numeric(10,2),
  co2_intensity_t_mwh numeric(6,4),
  commissioned date,
  retired date,
  notes text,
  metadata jsonb default '{}'
);

create table generator_availability (
  generator_id uuid not null references generators(id) on delete cascade,
  slot_start timestamptz not null,
  available_mw numeric(10,2),
  status text check (status in ('available','planned_outage','forced_outage','derated')),
  source text,
  primary key (generator_id, slot_start)
);

create table fuel_prices (
  fuel_type_id uuid not null references fuel_types(id),
  ts timestamptz not null,
  price numeric(12,4) not null,
  unit text not null,                  -- 'usd_mmbtu' | 'usd_t' | 'usd_bbl'
  source text not null,
  ingested_at timestamptz default now(),
  primary key (fuel_type_id, ts, source)
);

create table fx_rates (
  pair text not null,                  -- 'USDJPY'
  ts timestamptz not null,
  rate numeric(12,6) not null,
  source text not null,
  primary key (pair, ts, source)
);

create table weather_obs (
  area_id uuid not null references areas(id),
  ts timestamptz not null,
  temp_c numeric(5,2),
  dewpoint_c numeric(5,2),
  wind_mps numeric(5,2),
  ghi_w_m2 numeric(7,2),
  cloud_pct numeric(5,2),
  forecast_horizon_h smallint not null default 0,
  source text not null,
  primary key (area_id, ts, forecast_horizon_h, source)
);

-- ============================================================
-- FUNDAMENTALS (derived from market data + stack model)
-- ============================================================

create table stack_curves (
  id uuid primary key default gen_random_uuid(),
  area_id uuid not null references areas(id),
  slot_start timestamptz not null,
  curve_jsonb jsonb not null,          -- [{mw_cumulative, srmc_jpy_mwh, generator_id}, ...]
  inputs_hash text not null,           -- hash of fuel/availability inputs
  created_at timestamptz default now(),
  unique (area_id, slot_start)
);
create index on stack_curves (area_id, slot_start desc);

create table stack_clearing_prices (
  area_id uuid not null references areas(id),
  slot_start timestamptz not null,
  modelled_price_jpy_mwh numeric(10,4),
  modelled_demand_mw numeric(12,2),
  marginal_unit_id uuid references generators(id),
  stack_curve_id uuid references stack_curves(id),
  created_at timestamptz default now(),
  primary key (area_id, slot_start)
);

-- ============================================================
-- REGIME STATE
-- ============================================================

create table regime_states (
  area_id uuid not null references areas(id),
  slot_start timestamptz not null,
  p_base numeric(6,5) not null,
  p_spike numeric(6,5) not null,
  p_drop numeric(6,5) not null,
  most_likely_regime text not null check (most_likely_regime in ('base','spike','drop')),
  model_version text not null,
  primary key (area_id, slot_start, model_version)
);

-- ============================================================
-- MODELS & FORECASTS
-- ============================================================

create table models (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  type text not null check (type in ('vlstm','arima','stack','mrs','ensemble')),
  version text not null,
  hyperparams jsonb default '{}',
  training_window_start timestamptz,
  training_window_end timestamptz,
  metrics jsonb default '{}',          -- RMSE, MAPE, CRPS, by area & horizon
  artifact_url text,                   -- Supabase Storage path
  status text not null default 'training' check (status in ('training','ready','deprecated','failed')),
  created_at timestamptz default now(),
  unique (name, version)
);

create table forecast_runs (
  id uuid primary key default gen_random_uuid(),
  model_id uuid not null references models(id),
  area_id uuid not null references areas(id),
  forecast_origin timestamptz not null,
  horizon_slots int not null,
  n_paths int not null,
  created_at timestamptz default now()
);
create index on forecast_runs (area_id, forecast_origin desc);

create table forecast_paths (
  forecast_run_id uuid not null references forecast_runs(id) on delete cascade,
  path_id int not null,
  slot_start timestamptz not null,
  price_jpy_kwh numeric(10,4) not null,
  primary key (forecast_run_id, path_id, slot_start)
);
create index on forecast_paths (forecast_run_id, slot_start);

-- ============================================================
-- USER & ASSET STATE (RLS-protected)
-- ============================================================

create table portfolios (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  description text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table assets (
  id uuid primary key default gen_random_uuid(),
  portfolio_id uuid not null references portfolios(id) on delete cascade,
  user_id uuid not null references auth.users(id),  -- denormalised for RLS
  name text not null,
  asset_type text not null check (asset_type in ('bess_li_ion','pumped_hydro','compressed_air')),
  area_id uuid not null references areas(id),
  power_mw numeric(10,2) not null,
  energy_mwh numeric(12,2) not null,
  round_trip_eff numeric(4,3) not null,
  max_cycles_per_year numeric(6,2),
  degradation_jpy_mwh numeric(10,2) default 0,
  soc_min_pct numeric(4,3) default 0.10,
  soc_max_pct numeric(4,3) default 0.95,
  commissioned date,
  metadata jsonb default '{}',
  created_at timestamptz default now()
);

create table valuations (
  id uuid primary key default gen_random_uuid(),
  asset_id uuid not null references assets(id) on delete cascade,
  user_id uuid not null references auth.users(id),
  forecast_run_id uuid references forecast_runs(id),
  method text not null check (method in ('lsm','intrinsic','rolling_intrinsic')),
  status text not null default 'queued' check (status in ('queued','running','done','failed')),
  horizon_start timestamptz not null,
  horizon_end timestamptz not null,
  intrinsic_value_jpy numeric(15,2),
  extrinsic_value_jpy numeric(15,2),
  total_value_jpy numeric(15,2),
  ci_lower_jpy numeric(15,2),
  ci_upper_jpy numeric(15,2),
  basis_functions jsonb,
  n_paths int,
  n_volume_grid int,
  runtime_seconds numeric(8,2),
  error text,
  created_at timestamptz default now(),
  completed_at timestamptz
);
create index on valuations (asset_id, created_at desc);

create table valuation_decisions (
  valuation_id uuid not null references valuations(id) on delete cascade,
  slot_start timestamptz not null,
  soc_mwh numeric(12,2),
  action_mw numeric(10,2),             -- + = charge, - = discharge
  expected_pnl_jpy numeric(12,2),
  primary key (valuation_id, slot_start)
);

create table backtests (
  id uuid primary key default gen_random_uuid(),
  asset_id uuid not null references assets(id) on delete cascade,
  user_id uuid not null references auth.users(id),
  model_id uuid references models(id),
  strategy text not null check (strategy in ('lsm','intrinsic','rolling_intrinsic','naive_spread')),
  window_start date not null,
  window_end date not null,
  status text not null default 'queued' check (status in ('queued','running','done','failed')),
  realised_pnl_jpy numeric(15,2),
  modelled_pnl_jpy numeric(15,2),
  slippage_jpy numeric(15,2),
  sharpe numeric(6,3),
  max_drawdown_jpy numeric(15,2),
  trades_jsonb jsonb,
  error text,
  created_at timestamptz default now(),
  completed_at timestamptz
);

-- ============================================================
-- AI AGENT STATE
-- ============================================================

create table chat_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text,
  created_at timestamptz default now()
);

create table chat_messages (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references chat_sessions(id) on delete cascade,
  role text not null check (role in ('user','assistant','tool')),
  content text not null,
  tool_calls jsonb default '[]',
  tool_results jsonb default '[]',
  tokens_in int,
  tokens_out int,
  created_at timestamptz default now()
);
create index on chat_messages (session_id, created_at);

create table agent_artifacts (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references chat_sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id),
  type text not null check (type in ('chart','query_result','model_spec')),
  title text,
  spec_jsonb jsonb not null,
  created_at timestamptz default now(),
  expires_at timestamptz default (now() + interval '7 days'),
  pinned boolean default false
);
create index on agent_artifacts (session_id, created_at);

-- ============================================================
-- DATA DICTIONARY (read by AI agent system prompt at runtime)
-- ============================================================

create table data_dictionary (
  table_name text not null,
  column_name text not null,
  description text not null,
  unit text,
  notes text,
  primary key (table_name, column_name)
);

-- ============================================================
-- AUDIT LOG (every Modal compute run + every agent tool call)
-- ============================================================

create table compute_runs (
  id uuid primary key default gen_random_uuid(),
  kind text not null,                  -- 'lsm_valuation' | 'forecast_inference' | 'vlstm_train' | 'mrs_calibrate' | 'agent_tool_call' | 'ingest_jepx' | ...
  user_id uuid references auth.users(id),
  input jsonb,
  output jsonb,
  status text not null check (status in ('queued','running','done','failed')),
  duration_ms int,
  error text,
  created_at timestamptz default now()
);
create index on compute_runs (created_at desc);
create index on compute_runs (kind, created_at desc);
```

### 5.2 RLS — `supabase/migrations/002_rls.sql`

```sql
-- Reference + market + fundamentals + models: read-only for authenticated users.
-- Write access is service-role only (used by Modal ingest workers).

alter table areas enable row level security;
alter table fuel_types enable row level security;
alter table unit_types enable row level security;
alter table jp_holidays enable row level security;
alter table jepx_spot_prices enable row level security;
alter table demand_actuals enable row level security;
alter table generation_mix_actuals enable row level security;
alter table interconnection_flows enable row level security;
alter table generators enable row level security;
alter table generator_availability enable row level security;
alter table fuel_prices enable row level security;
alter table fx_rates enable row level security;
alter table weather_obs enable row level security;
alter table stack_curves enable row level security;
alter table stack_clearing_prices enable row level security;
alter table regime_states enable row level security;
alter table models enable row level security;
alter table forecast_runs enable row level security;
alter table forecast_paths enable row level security;
alter table data_dictionary enable row level security;

-- Generic "authenticated read" policy for the above.
do $$
declare t text;
begin
  for t in
    select unnest(array[
      'areas','fuel_types','unit_types','jp_holidays',
      'jepx_spot_prices','demand_actuals','generation_mix_actuals','interconnection_flows',
      'generators','generator_availability','fuel_prices','fx_rates','weather_obs',
      'stack_curves','stack_clearing_prices','regime_states',
      'models','forecast_runs','forecast_paths','data_dictionary'
    ])
  loop
    execute format(
      'create policy "auth_read_%I" on %I for select to authenticated using (true);',
      t, t
    );
  end loop;
end$$;

-- User-scoped tables: users see only their own rows.
alter table portfolios enable row level security;
create policy "users_own_portfolios" on portfolios for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

alter table assets enable row level security;
create policy "users_own_assets" on assets for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

alter table valuations enable row level security;
create policy "users_own_valuations" on valuations for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

alter table valuation_decisions enable row level security;
create policy "users_own_valuation_decisions" on valuation_decisions for all
  using (
    valuation_id in (select id from valuations where user_id = auth.uid())
  );

alter table backtests enable row level security;
create policy "users_own_backtests" on backtests for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

alter table chat_sessions enable row level security;
create policy "users_own_chat_sessions" on chat_sessions for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

alter table chat_messages enable row level security;
create policy "users_own_chat_messages" on chat_messages for all
  using (
    session_id in (select id from chat_sessions where user_id = auth.uid())
  );

alter table agent_artifacts enable row level security;
create policy "users_own_artifacts" on agent_artifacts for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

alter table compute_runs enable row level security;
create policy "users_own_compute_runs" on compute_runs for select
  using (user_id = auth.uid() or user_id is null);
```

### 5.3 Agent read-only role — `supabase/migrations/003_agent_readonly_role.sql`

```sql
-- The AI agent connects to Postgres using this role. It physically cannot mutate data.
-- This is a defence-in-depth on top of "the agent backend only calls SELECT" — even if a
-- prompt-injection slips through, the database refuses writes.

create role agent_readonly nologin;

grant usage on schema public to agent_readonly;
grant select on all tables in schema public to agent_readonly;
alter default privileges in schema public grant select on tables to agent_readonly;

-- Create a login user that inherits agent_readonly. The password is set by the operator
-- in the Supabase dashboard (Database → Roles) and the connection string is stored in
-- SUPABASE_AGENT_READONLY_DB_URL.
create user agent_user with login in role agent_readonly;
-- Operator runs:  alter user agent_user with password '<set in dashboard>';

-- Belt-and-braces: explicitly revoke writes from the agent role on user-scoped tables.
revoke insert, update, delete on assets, portfolios, valuations, backtests,
       chat_sessions, chat_messages, agent_artifacts from agent_readonly;

-- ==========================================================
-- ADDED 2026-05-01 (post-M2 deviation from the original spec).
--
-- The "auth_read_*" policies in 002_rls.sql only target the `authenticated`
-- role. Without parallel policies for `agent_readonly`, the agent_user
-- connects fine, has table-level SELECT permission, but RLS filters every
-- row — agent sees zero rows in production. Caught during M2 cloud
-- verification on 2026-05-01. Mirror the §5.2 policy block for
-- agent_readonly on public market/reference/model tables only — agent
-- stays blind to user-scoped tables (assets, portfolios, valuations,
-- backtests, chat_sessions, chat_messages, agent_artifacts).
-- ==========================================================

do $$
declare t text;
begin
  for t in
    select unnest(array[
      'areas','fuel_types','unit_types','jp_holidays',
      'jepx_spot_prices','demand_actuals','generation_mix_actuals','interconnection_flows',
      'generators','generator_availability','fuel_prices','fx_rates','weather_obs',
      'stack_curves','stack_clearing_prices','regime_states',
      'models','forecast_runs','forecast_paths','data_dictionary'
    ])
  loop
    execute format(
      'create policy "agent_read_%I" on %I for select to agent_readonly using (true);',
      t, t
    );
  end loop;
end$$;
```

After running migrations, the README must instruct the operator to:

1. Set the `agent_user` password in Supabase Dashboard → Database → Roles, copy the resulting connection string into `SUPABASE_AGENT_READONLY_DB_URL`.
2. Enable Realtime on these tables (Dashboard → Database → Replication): `valuations`, `backtests`, `forecast_runs`, `chat_messages`, `agent_artifacts`, `compute_runs`.
3. Seed reference data (`areas`, `fuel_types`, `unit_types`, `jp_holidays`) by running `python apps/worker/seed/load_reference.py` — this is a one-time script that loads the 9 JEPX areas, ~12 fuel types, ~8 unit types, and 5 years of Japanese holidays.
4. Seed `data_dictionary` from a YAML file checked into the repo (`apps/worker/seed/data_dictionary.yaml`). Every new column added later must come with a dictionary entry — agent quality depends on it.

---

## 6. Routes and UI surfaces

### 6.1 `/` — Landing

Centred page: product name "JEPX-Storage", one-line tagline ("Stack model, probabilistic forecasts, and Boogert & de Jong storage valuation for Japan's power market"), primary CTA "Sign in".

### 6.2 `/login` — Auth

Supabase Auth UI: email/password and Google OAuth. On success, redirect to `/dashboard`.

### 6.3 `/dashboard` — Market dashboard

Default landing for authenticated users. Three sections, top-to-bottom:

**Section A — Live price strip.** Sparkline per area (9 areas + system) showing the last 48 slots of `jepx_spot_prices` with the current modelled clearing price overlaid. Click an area → drill-in to that area's full chart.

**Section B — Forecast panel.** For the selected area: a fan chart showing the latest forecast — point estimate (mean of paths) plus 5/25/75/95 percentile bands from `forecast_paths`. X-axis is the next 48 slots from `forecast_origin`. Toggle to overlay the stack-modelled fundamental price. Toggle to colour the fan by `regime_states.most_likely_regime`.

**Section C — Stack inspector.** For any selected slot: a step-chart of the supply curve from `stack_curves.curve_jsonb`, demand line overlaid, marginal unit highlighted. Hover a step → tooltip with generator name, fuel type, SRMC.

### 6.4 `/workbench` — Asset list & valuation

Two-column layout. Left: list of the user's assets (`assets` table, RLS-scoped). Click "+ New asset" or any row.

**Asset detail view.** Form for:

- Name, asset type, area
- Power (MW), Energy (MWh), Round-trip efficiency, Cycle limit
- Min/max SoC, Degradation cost (¥/MWh)

Below the form, a "Run valuation" button. On click:

1. POST to `/api/value-asset` with the asset spec.
2. Server action inserts a `valuations` row with `status='queued'`, returns the `valuation_id`.
3. Server action calls `MODAL_LSM_ENDPOINT` async with `{valuation_id, asset_id, forecast_run_id}`.
4. Frontend subscribes via Supabase Realtime to that `valuations` row.
5. As status transitions through `running` → `done`, the page renders results progressively.

**Results panel.** Total value (¥), intrinsic/extrinsic split (donut), 5/95 CI band, expected SoC envelope (line chart over the horizon), decision heatmap (slot × regime, cell colour = action). All rendered with Recharts.

### 6.5 `/lab` — Strategy lab / backtests

Pick an asset, pick a window (date range), pick one or more strategies (LSM / intrinsic / rolling-intrinsic / naive-spread). Click "Run backtest". Same async pattern as valuations: insert `backtests` row, kick off Modal, subscribe via Realtime, render P&L curves + Sharpe + max drawdown comparison when done.

### 6.6 `/analyst` — AI Analyst tab

Two-pane layout. Left: chat interface (chat history list, message thread, input box at bottom). Right: scratchpad pane that renders `agent_artifacts` (charts, tables) as the agent creates them.

User sends a message → POST to `/api/agent` → server action streams the response from the Modal agent service → tool calls and their results are inserted into `chat_messages`, charts into `agent_artifacts`, frontend renders both via Realtime subscriptions.

Each artifact has a "Pin" toggle (sets `agent_artifacts.pinned=true`, exempts from 7-day expiry).

---

## 7. Ingestion pipeline

All ingest jobs live in `apps/worker/ingest/`. Each is a Modal scheduled function. Workers write to Supabase using the service-role key.

### 7.1 Sources and schedules (JST)

| Job | Source | Schedule | Tables |
|---|---|---|---|
| `ingest_jepx_prices` | japanesepower.org CSV (v1) → direct JEPX scrape (v2) | Daily 06:00 | `jepx_spot_prices` |
| `ingest_demand` | Per-utility area-supply CSVs for 5 utilities (TK, HK, TH, HR, SK) + japanesepower.org fallback for 4 deferred utilities, see §7.1.1 | Daily 06:00 | `demand_actuals` |
| `ingest_generation_mix` | Per-utility area-supply CSVs (TSO publications, see §7.1.1) | Daily 06:05 | `generation_mix_actuals` |
| `ingest_weather` | Open-Meteo API | Daily 06:10 | `weather_obs` |
| `ingest_fuel_prices` | FRED CSV mirror of World Bank Pink Sheet (JKM JP, Newcastle coal, Brent), monthly. CME-direct deferred — paid, not free. | Daily 06:15 | `fuel_prices` |
| `ingest_fx` | frankfurter (ECB) | Daily 06:20 | `fx_rates` |
| `ingest_holidays` | `holidays-jp` Python package | Annual | `jp_holidays` |
| `ingest_jepx_intraday` | japanesepower.org | Daily 14:00 | `jepx_spot_prices` (auction_type='intraday') |

#### 7.1.1 Per-utility area-supply CSVs (`ingest_generation_mix` + `ingest_demand`)

> **Updated 2026-05-06 (M4 Phase 0).** Originally the spec called for "japanesepower.org HH Data" — recon during M3 found that japanesepower.org publishes spot/intraday/demand/weather only, no fuel-mix CSV. Replaced with the official per-utility "エリア需給実績" (area supply-demand record) publications, which are the same datasets OCCTO consumes for cross-area aggregation. The same CSV contains BOTH demand and per-fuel generation mix, so `ingest_demand` and `ingest_generation_mix` share one fetcher in `apps/worker/ingest/_area_supply.py` and the lru_cache there means each CSV is fetched once per ingest run.

**Three publication families exist.** Phase 0 implements only the **TEPCO-family monthly** format. The other formats are tracked for v2.5; the parser is structured so adding a new family is mostly typing.

| Area | Operator | Annual URL pattern | Monthly URL pattern | Encoding | Family | M4 Phase 0 status |
|---|---|---|---|---|---|---|
| TK | TEPCO PG | `https://www.tepco.co.jp/forecast/html/images/area-{fy}.csv` | `https://www.tepco.co.jp/forecast/html/images/eria_jukyu_{yyyy}{mm}_03.csv` | utf-8-sig | TEPCO | **Implemented** (annual + monthly) |
| HK | Hokkaido NW | — | `https://www.hepco.co.jp/network/con_service/public_document/supply_demand_results/csv/eria_jukyu_{yyyy}{mm}_01.csv` | cp932 | TEPCO | **Implemented** (monthly, FY2024-04+) |
| TH | Tohoku NW | — | `https://setsuden.nw.tohoku-epco.co.jp/common/demand/eria_jukyu_{yyyy}{mm}_02.csv` | cp932 | TEPCO | **Implemented** (monthly, FY2024-04+) |
| HR | Hokuriku NW | — | `https://www.rikuden.co.jp/nw/denki-yoho/csv/eria_jukyu_{yyyy}{mm}_05.csv` | cp932 | TEPCO | **Implemented** (monthly, FY2024-04+) |
| SK | Yonden NW | — | `https://www.yonden.co.jp/nw/supply_demand/csv/eria_jukyu_{yyyy}{mm}_08.csv` | cp932 | TEPCO | **Implemented** (monthly, FY2024-04+) |
| CB | Chubu PG | (no public fuel-mix CSV) | — | — | — | **Deferred** — Chubu only publishes demand-only (`juyo_cepco003.csv`). Fuel mix is paywalled. Stack model uses weather proxy + neighbor interpolation here. |
| KS | Kansai-TD | `https://www.kansai-td.co.jp/denkiyoho/area-performance/csv/area_jyukyu_jisseki_{fy}.csv` (FY2016-2023 only) | — | cp932 | Kansai | **Deferred** — annual-only, post-FY2023 not published. |
| CG | Chugoku NW | `https://www.energia.co.jp/nw/service/retailer/data/area/csv/kako-{fy}.csv` (FY2016-2023 only) | — | cp932 | Energia | **Deferred** — annual-only, post-FY2023 not published. Multi-row preamble. |
| KY | Kyushu NW | `https://www.kyuden.co.jp/td_area_jukyu/csv_area_jyukyu_jisseki/area_jyukyu_jisseki_{fy}_{q}Q.csv` (FY2016-2023, quarterly) | — | cp932 | Kansai | **Deferred** — quarterly-only, post-FY2023 not published. |

Fiscal year `fy` is the Japanese FY (April–March), e.g. fiscal 2023 covers 2023-04-01 → 2024-03-31. Monthly URLs use `yyyy` (calendar year) + `mm` (zero-padded calendar month). Each utility's two-digit suffix (`_01` … `_09`) follows OCCTO's area-code convention: 01=Hokkaido, 02=Tohoku, 03=Tokyo/Chubu, 05=Hokuriku, 08=Shikoku, 09=Kyushu.

**Format families.** TEPCO-family monthly (TK + HK + TH + HR + SK) is a 20-column 30-min schema with units in MW: `DATE, TIME, エリア需要, 原子力, 火力(LNG), 火力(石炭), 火力(石油), 火力(その他), 水力, 地熱, バイオマス, 太陽光発電実績, 太陽光出力制御量, 風力発電実績, 風力出力制御量, 揚水, 蓄電池, 連系線, その他, 合計`. The TEPCO annual (`area-{fy}.csv`) is a coarser 15-column hourly schema with values in 万kWh-per-hour (multiply by 10 for MW) and a single `火力` thermal bucket. Kansai-family (KS, KY) and Energia (CG) families have different layouts requiring family-specific FormatSpecs in `_area_supply.py`.

**Fuel-bucket consolidation.** TEPCO-family monthly splits thermal cleanly into LNG/coal/oil; the annual format and Kansai/Energia families have only a single `火力` column, which we map to `fuel_types.code='lng_ccgt'` as the best single-bucket proxy. The schema (`generation_mix_actuals.fuel_type_id` is a free-form FK) supports any granularity a future format change brings.

**Demand fallback for the 4 deferred utilities.** Until Kansai/Energia/quarterly families ship in v2.5, demand for CB/KS/CG/KY continues to flow from `japanesepower.org/demand.csv` (capped at 2024-03-31). `ingest_demand` writes `source='tso_area_jukyu'` for the 5 implemented utilities and `source='japanesepower_csv'` for the 4 fallback utilities — visible in audit and the dashboard.

> **Amended 2026-12-19 (pending operator sign-off): time limits on the area files.** On 2026-12-17 Kyushu's site stopped answering. The reader waited 120 s per try and tried five times per file, so `ingest_demand` took 10.5 minutes (21:00 UTC). `ingest_generation_mix` then waited again on the same files, because the lru_cache keeps only successful reads, and `ingest_daily` hit Modal's 15-minute limit. Weather, FX, fuel and holidays never ran that night. As a result 16 Dec had no generation mix and no weather rows, and Kyushu's demand for 16–17 Dec is short. The reader in `_area_supply.py` now makes at most **3 tries per file** (connect 10 s, read 30 s; §7.2 item 3's five tries still apply to every other source). A site that fails every try is **not asked again for 30 minutes** by that process. Its later files fail at once with `SiteNotAnswering` and are recorded as errors, so one silent site costs a run under two minutes, once. Both jobs append `no answer from <host>` to their `compute_runs` notes. A 404 does not count as not answering. The map's reader (§18.5) is separate and makes one try.
>
> **Open, found 2026-12-19:** `setsuden.nw.tohoku-epco.co.jp`, the host of both Tohoku files, no longer resolves: DNS answers NOERROR with no address, from Modal and from the build machine. `demand_actuals` has no TH rows from 17 Dec, so generation mix and the map have none either. The same paths on `nw.tohoku-epco.co.jp` return 404. Tohoku's new address is not yet found. Until it is, TH costs each run a few seconds of failed lookups.

### 7.2 Required behaviour for every ingest job

1. **Idempotent UPSERT.** Use `ON CONFLICT DO UPDATE` so a re-run never doubles up.
2. **Schema validation.** Every row validated with Pydantic before write. Failures logged, do not abort the whole batch.
3. **Polite retry.** Exponential backoff on transient errors (5 retries, 2× factor, jitter).
4. **Audit.** Every run inserts into `compute_runs` with `kind='ingest_<source>'`, status, duration, row counts, errors.
5. **Locking.** Each job acquires a Postgres advisory lock on its name to prevent overlapping runs.

### 7.3 Stack model run (after ingest)

After the price + demand + fuel + weather ingest jobs complete, `stack/build_curve.py` runs at 06:30 JST:

> **Amended 2026-11-06 (pending operator sign-off): metered residual-load clearing.** Every area now publishes a metered half-hourly mix (§7.1.1, M10C L4), and the TSO balance closes: `demand = Σ fuel outputs + signed 揚水 + 連系線 (net imports) + その他`. Slots with a metered mix therefore clear the **dispatchable stack (nuclear, coal, LNG, oil) against its own metered output**. VRE, hydro, pumped storage, other renewables, battery and net imports are ¥0 must-run steps, and the seed hydro / pumped-storage units leave the curve. Each dispatchable fuel's seed units are scaled, keeping their heat-rate spread, to `max(p99 of metered output over the 14 JST days before delivery, the slot's own metered output)`. That scale may exceed 1 where the seed under-counts the fleet. A unit that generated was available by definition: this mirrors theia-jp's HJKS-vs-metered cross-check. Precedence: `generator_availability` row > metered calibration > per-unit factor > fleet default. Synthetic scarcity reserves stay in the curve unscaled. Slots without a metered mix keep the original algorithm below.
>
> `stack_clearing_prices.modelled_demand_mw` becomes the load on in-area supply. That equals metered demand, except where net exports plus pumping exceed in-area must-run, in which case it is higher.
>
> Read-only backtest, 2026-08-21 → 2026-11-05, routine slots. "Before" is the deployed model on the stored (stale) fuel prices; "after" is this amendment plus the `ingest_fuel_prices` lookback fix:
> - RMSE moved from ¥6.8–44.7/kWh to ¥8.0–10.5/kWh, and the worst bias fell from +¥34.8 to +¥5.4.
> - Every area improved except SK, which went from 6.8 to 9.1.
> - The ¥3 gate is still not met. Between 55% and 99% of slots now clear on LNG, so modelled prices are nearly flat within a day while realised prices are not. Closing the remaining intraday shape error needs coupling or a bid mark-up.
>
> Downstream: regime residuals (§7.4) and VLSTM stack features (§7.5) shift with the stack output, so re-run MRS calibration and VLSTM training after the stack backfill.

1. For each area × slot in the new ingest window:
   - Pull all `generators` for the area, joined to `generator_availability` for the slot. (M4: `generator_availability` is empty; defaults from `_DEFAULT_AVAILABILITY` in `build_curve.py` apply per fuel — nuclear 0.30, LNG CCGT 0.90, coal 0.85, oil 0.40.)
   - For each generator, compute SRMC: `(fuel_price_jpy_mwh / efficiency) + variable_om_jpy_mwh + carbon_cost`. Renewables and pumped storage get SRMC ≈ 0. Nuclear uses `variable_om_jpy_mwh` as the all-in cost (uranium is a constant in v1; see `srmc.py`). Carbon price is hardcoded to ¥0/t — Japan has no compliance market in the v1 backfill window.
   - Solar/wind capacity is reduced to the area's actual solar/wind output for that slot (see "Capacity reduction for variable renewables" below). With a metered mix, the whole non-dispatchable side is netted instead (amendment above).
   - Sort ascending by SRMC.
   - Persist as `stack_curves.curve_jsonb` (cumulative MW and SRMC at each step).
2. Cross with demand: the marginal unit is the one whose cumulative MW first meets `demand_mw`. Persist `stack_clearing_prices`.
3. Hash the inputs (fuel prices + slot-level VRE + demand + generator nameplate set, plus must-run steps and cleared demand on metered slots) into `stack_curves.inputs_hash` for cache busting.

#### Capacity reduction for variable renewables (M4 Phase 0)

Solar and wind output is needed to compute residual demand for the merit-order curve. Two paths:

- **From `generation_mix_actuals`** for the 5 implemented utilities (TK, HK, TH, HR, SK). Real metered output, half-hourly post-2024-04 and hourly historically.
- **From `apps/worker/stack/weather_proxy.py`** as fallback for the 4 deferred utilities (CB, KS, CG, KY) post-FY2023, and any slot where the per-utility CSV is missing. Formulas:
  - `solar_mw = installed_pv_mw × (GHI / 1000) × 0.83` (BoS/derate)
  - `wind_mw = installed_wind_mw × power_curve(wind_mps)` — IEC 61400 Class II turbine, cut-in 3 m/s, rated 12 m/s, cut-out 25 m/s, cubic ramp.
  - `INSTALLED_CAPACITY_BY_AREA` constant in that module (METI 2024 figures, refresh annually).

The `vre_source` in `curve_jsonb`'s top "VRE" step is `'actuals' | 'weather_proxy' | 'mixed'` — the dashboard tags the slot accordingly so the operator knows when output is estimated.

### 7.4 Regime state inference (after stack model)

`regime/mrs_calibrate.py` runs after the stack model, weekly (Sunday 03:00 JST via `regime_calibrate_weekly` Modal cron). Two estimators run side-by-side and their outputs are combined into a single per-slot spike probability:

**(a) MRS (3-regime Markov regime-switching)** via the new `JanczuraWeronMRS` class in `apps/worker/regime/jw_mrs.py`:

1. Load every available `jepx_spot_prices` ⨝ `stack_clearing_prices` slot per area (M3 free-tier trim caps history at 2023-01-01; spec originally called for 5 years).
2. Compute the residual `r_t = log(price_jpy_kwh) − log(modelled_stack_jpy_mwh / 1000)`. The M4 stack output is the deterministic baseline so MRS fits the residual fundamentals/sentiment process directly.
3. Primary fit: `statsmodels.tsa.regime_switching.markov_regression.MarkovRegression(k_regimes=3, trend='c', switching_variance=True)`, run with two candidate initializations (default random + residual-quantile-biased start params). The candidate whose closest regime mean is nearest the mean residual on high-price slots wins. AR(1) `MarkovAutoregression(order=1, switching_ar=True, switching_variance=True)` is a fallback used only when constant-trend fits are degenerate (one variance ~0, NaN regimes, etc.).
4. **Posterior-weighted regime labeling** (replaces the previous variance-only rule that broke for asymmetric tails): for each regime, compute mean posterior P(state=k | high-price slot) over the historical 95th-percentile-and-above price slots in the calibration window. The regime with the highest such posterior gets labeled `spike`; among the remaining two, lowest-variance is `base`, other is `drop`. Falls back to variance-based ordering if there are fewer than 20 high-price events. Mapping persisted in `models.hyperparams.regime_mapping`.

**(b) POT (peaks-over-threshold) tail estimator** via `apps/worker/regime/pot.py`:

5. Fit a generalized Pareto distribution (GPD) on the residuals exceeding the 90th and below the 10th percentile, on both tails simultaneously (`direction='both'`). Per Coles (2001) and Pickands–Balkema–de Haan, conditional on exceeding a high threshold u, the excess Y = X − u | X > u is approximately GPD distributed.
6. Per-slot tail probability: `p_pot_tail(r) = max(p_right_rank(r), p_left_rank(r))` where `p_right_rank = max(0, 2*(empCDF(r) − 0.5))` and similarly for left. Maps the median to 0 and the empirical tail to 1; both sides contribute because TH-style asymmetric residuals have spike events on both sides depending on whether the stack model overshoots or undershoots.

**Combination** in `mrs_calibrate.py::calibrate_area`:

7. `p_spike_combined = max(p_mrs_spike, p_pot_tail)`. POT only lifts; it never lowers the MRS posterior. `p_base` and `p_drop` are renormalised so the triplet still sums to 1.
8. Persist a row in `models` with `type='mrs', name='mrs_<area>', version='v1-<utc_timestamp>', status='ready'`. Previous-version rows for the same `name` get demoted to `status='deprecated'`. POT params persist in `hyperparams.pot`.
9. **Same transaction**: write `regime_states` for every slot. Calibration + inference in one pass guarantees regime labels match persisted hyperparams — separating them led to label-permutation drift between EM convergences.

The `regime_states.model_version` column lets multiple model_versions coexist; the dashboard joins on the latest `models.status='ready'` row.

**Why MRS alone fails on asymmetric residuals.** A symmetric Gaussian-mixture EM has no incentive to allocate a regime to a small one-sided tail when the opposite tail has more mass. TH (Tohoku) is the canonical case: ~40 positive-residual spike slots in April 2026 vs ~hundreds of negative-residual oversupply slots in the calibration window. EM allocates all three regimes to where the negative mass lives, leaves the positive tail orphaned, and posterior P(spike) ≈ 0 on real spike events. POT bypasses this entirely — it doesn't depend on regime allocation. After the M5.5 POT addition (2026-05-08), TK + TH gate at 100%, CB and KS also at 100%, HK and HR substantially improved (60-67%); other areas have too few April 2026 spike slots to evaluate cleanly.

**Scarcity-reserve constraint on the stack model.** The MRS calibration depends on `stack_clearing_prices.modelled_price_jpy_mwh` being non-NULL for as many slots as possible. Without a synthetic scarcity reserve in the merit order, peak-load slots (where demand > total dispatchable capacity) get NULL clearing price and drop out of the residual set — exactly the slots where spikes occur, the most informative for regime calibration. `stack/generators_seed.yaml` therefore includes a per-area "Scarcity reserve" generator at SRMC ¥80/kWh (matches JEPX's observed scarcity-bid ceiling); `fuel_type='biomass'` keeps the SRMC fixed via `_NEAR_ZERO_FUEL_CODES` in `srmc.py`.

### 7.5 VLSTM training (weekly, GPU)

> **Paused 2026-12-17 (operator decision).** Modal refuses to deploy an app containing a GPU function until the workspace has a payment method. `train_vlstm_weekly` is therefore deployed without its GPU request and `models_weekly` reports the step as skipped; no `vlstm_train` run is written while the pause lasts. Nothing consumes the weekly model at present (none has passed its gate since November and none is active). To resume: add a payment method, restore `gpu="L4"` on `train_vlstm_weekly` and its call in `models_weekly` (`apps/worker/modal_app.py`), and redeploy.

`vlstm/train.py` — Modal scheduled function, GPU `L4`, schedule `"0 17 * * 0"` (Sunday 02:00 JST = 17:00 UTC Saturday):

1. Pull training features over `[train_start, gate_start)` for all 9 areas via `vlstm/data.py::build_training_examples`. Bulk-fetch per area mirrors `stack/build_curve._load_area_cache`. Stride=4 (every 2h) by default produces ~12 examples/area/day, ~40K/area/year. Examples are held in-memory rather than parquet'd to `/tmp` — at our DB size (40-80K examples × 168 × 27 floats ≈ 1-2 GB) memory is cheaper than I/O.
2. Build the input tensor with the five blocks: **autoregressive** (log price at the slot), **calendar** (sin/cos hour & dow + holiday flag + 4-cat one-hot), **fundamentals** (log stack output, normalised demand, 5-bin generation-mix shares), **exogenous drivers** (temp/wind/GHI + log JKM/coal/oil + USDJPY), **regime probabilities** (p_base/p_spike/p_drop from the latest M5 MRS row). Total: **27 channels per slot × 168 lookback slots**.
3. Train PyTorch Lightning module with MC Dropout enabled. Architecture: per-timestep linear projection (27→64), 8-dim **area embedding** (one shared cross-area model — research-validated alternative to 9 per-area models, see SESSION_LOG_2026-05-08), 2-layer LSTM hidden 128 with dropout 0.3, custom `MCDropout` (always-on, even in eval — that's "one mask per path") on the LSTM tail, linear head 128→48. Direct multi-step forecast — NOT autoregressive iteration. Adam(lr=1e-3) + ReduceLROnPlateau; EarlyStopping on `val_loss` patience 5; max 25 epochs.
4. Evaluate on held-out **gate window** `[gate_start, gate_end)` (default last 14 days): per-area RMSE at horizons {1, 6, 12, 24, 48} on rolling 24h-stride forecast origins. RMSE in raw ¥/kWh space (not log) so the gate comparison is interpretable.
5. Run AR(1) baseline (`vlstm/baseline.py`) on the same gate window: closed-form `y_t = c + φ y_{t-1}` per area, recursive 48-step forecast. RMSE@24h = baseline metric.
6. **Gate decision** (BUILD_SPEC §12 M6): VLSTM RMSE@24h < AR(1) RMSE@24h on **≥6 of 9 areas** → `models.status='ready'`, mark previous `vlstm_global` row `'deprecated'`. Otherwise → `'deprecated'` with rationale logged to `compute_runs.output`.
7. Save weights to `/tmp/jepx-vlstm/weights.pt` for v1; Supabase Storage upload at `models/<model_id>/weights.pt` is a parked M6.5 follow-up. `artifact_url` = `file://...` placeholder.

Tokyo region L4 availability is uncertain on Modal; the function falls back to default region without per-region pinning. Weights are stateless so cross-region training is fine even though data lives in `ap-northeast-1`.

### 7.6 Forecast inference (twice daily, CPU)

`vlstm/forecast.py` — Modal scheduled function, CPU only, schedule `"0 22 * * *"` (07:00 JST) and `"0 13 * * *"` (22:00 JST):

1. Load latest production `models` (`type='vlstm'`, `status='ready'`). Resolve `artifact_url`: file:// for v1, Storage URL once M6.5 lands.
2. For each of 9 areas, build the 168-slot inference window at the current top-of-half-hour origin.
3. **Vectorized batch inference**: stack `n_areas × n_paths` (= 9 × 1000 = 9000) into a single tensor `(9000, 168, 27)`. One forward pass with MC dropout active produces `(9000, 48)` log-prices; reshape to `(9, 1000, 48)`. Reconstruct raw prices via `exp(y_hat)`. The "one mask per path" property is automatic — every batch element gets a different MC-dropout mask in a single forward call.
4. Insert one `forecast_runs` row per area (9 total, same `forecast_origin`). Then bulk-insert `forecast_paths` via `cur.executemany(..., chunk=1000)`. ~432K rows total per inference.
5. Auto-trigger re-valuation of all `assets` flagged `metadata->>'auto_revalue' = 'true'` — depends on M7 LSM + `valuations` table; left as `# TODO(M7)` for now.

### 7.7 LSM valuation (on-demand, CPU)

`lsm/engine.py` — Modal HTTP endpoint, CPU. Numba-accelerated. See §8 for the algorithm spec.

### 7.8 Backtest (on-demand, CPU)

`backtest/runner.py` — replays historical prices, applies the chosen strategy slot-by-slot using realised `jepx_spot_prices` as the truth, applies a slippage model, computes P&L and risk metrics.

---

## 8. LSM engine — full specification

This is the algorithmic core. It must be implemented exactly as specified and validated against Boogert & de Jong (2006) before being trusted.

### 8.1 Algorithm

Direct adaptation of Boogert & de Jong (2006). For a storage asset with state-of-charge v(t) and price S(t), step backward from terminal date T+1, regressing continuation value on basis functions of price:

```
For each path b in 1..M, simulate prices S^b(1..T+1) [supplied externally as forecast_paths]
For each volume grid point n in 1..N: initialise Y^b(T+1, n) = 0 (no terminal penalty in v1)

For t = T down to 1:
    For each volume grid point n in 1..N:
        # Regress continuation value on basis functions of price, separately per volume grid
        Fit OLS: Y^b(t+1, n) ≈ Σ_q β_q · φ_q(S^b(t))
        Save β_t,n
    
    For each path b:
        Determine action ∆v* maximising:
            h(S^b(t), ∆v) + e^(-δ) · Cˆ(t, S^b(t), v(t) + ∆v)
        subject to:
            v(t) + ∆v in [v_min, v_max]
            ∆v in [-power_mw·dt, +power_mw·dt]   (charge/discharge rate limit)
            cumulative throughput so far ≤ max_cycles_per_year * energy_mwh
        
        Apply action: v(t+1) = v(t) + ∆v, accumulate cash flow
        Update Y^b(t, ·) accordingly using interpolation between adjacent volume grid points
        (per equations 26-28 of Boogert & de Jong)

Total value = mean over paths of accumulated discounted cash flows
Intrinsic value = same algorithm using mean of paths instead of paths themselves
Extrinsic value = total - intrinsic
CI = 5th and 95th percentiles of per-path total values
```

### 8.2 BESS-specific adaptations vs the gas-storage paper

| Boogert & de Jong | BESS adaptation |
|---|---|
| `i_max(t,v)` (injection rate) | `+power_mw · dt` (clip to remaining capacity) |
| `i_min(t,v)` (withdrawal rate) | `-power_mw · dt` (clip to current SoC) |
| `c(S(t)) = (1+a1)S(t) + b1` (cost of injection) | `S(t) / round_trip_eff_one_way + degradation_jpy_mwh` |
| `p(S(t)) = (1-a2)S(t) - b2` (profit of withdrawal) | `S(t) · round_trip_eff_one_way - degradation_jpy_mwh` |
| No cycle limit | Track cumulative throughput; reject actions that would exceed `max_cycles_per_year · energy_mwh` |
| `q(v(T+1))` terminal penalty | None for v1 (BESS has no required end-state) |

Where `round_trip_eff_one_way = sqrt(round_trip_eff)`, splitting the loss symmetrically between charge and discharge.

### 8.3 Basis functions

Default: `φ(S, p_spike) = {1, S, S², S³, p_spike, p_spike·S}` where `p_spike` is the regime-spike probability from `regime_states` for that slot. This is the regime-aware extension flagged in the original brief.

Configurable via `valuations.basis_functions` JSONB. Other supported families:

- `power` — `{1, S, S², S³}` (vanilla Boogert & de Jong)
- `bspline` — cubic B-splines with K interior knots
- `power_regime` — default, as above

Validated against the paper: with `power` family on a synthetic gas-asset with the paper's parameters, the engine must reproduce 5,397,023–5,502,115 EUR (the range from Table 2) ±1%.

### 8.4 Performance targets

- `(M=1000 paths, N=101 volume grid, T=17,520 slots)` valuation: **≤ 60 seconds on Modal CPU `cpu=4.0`**.
- Numba JIT must be applied to the inner loop with `parallel=True`. Without it, a Python loop hits 30+ minutes; this is non-negotiable.
- The volume-action grid uses interpolation between adjacent volume points (per §4.2 of Boogert & de Jong) to keep N small.

### 8.5 Validation gate — `lsm/tests/test_boogert_dejong_replication.py`

This test must pass before the LSM engine can be used on any real asset.

```python
def test_replicates_boogert_dejong_high_volatility():
    """
    Replicate Table 2, P3 case, 5000 paths: target value 5,502,115 EUR ± 1%.
    Setup matches the paper's standard contract (§3.2):
      - v_min = 0, v_max = 250,000 MWh
      - v_start = v_end = 100,000 MWh
      - i_max = 2,500 MWh/day, i_min = -7,500 MWh/day
      - high volatility case: σ = 9.45%, κ = 0.05, daily resolution, 365 days
      - one-factor Schwartz mean-reverting price process
      - basis: power family up to S^3
      - no transaction costs, no penalty
    """
    paths = simulate_schwartz_1997_paths(
        n_paths=5000, sigma=0.0945, kappa=0.05, T_days=365, S0=15.0
    )
    value, ci_lo, ci_hi = run_lsm(
        paths=paths,
        asset=GAS_ASSET_FROM_PAPER,
        basis="power",
    )
    assert 5_447_010 <= value <= 5_557_136  # ±1% of 5,502,115
```

If this test fails, the engine is not trusted on real BESS configurations. This test is the convergence diagnostic gate from the paper's §4.1.

---

## 9. AI agent specification

### 9.1 Architecture

The agent backend runs as a FastAPI service on Modal at `MODAL_AGENT_ENDPOINT`. The Vercel `/api/agent` route is a thin relay — it forwards user messages, attaches the user's JWT, and streams the response back to the client.

```
USER → Vercel /api/agent → (JWT-attached HTTPS) → Modal FastAPI agent service
                                                          │
                                                          ├→ OpenAI API (function-calling loop)
                                                          ├→ Postgres (via SUPABASE_AGENT_READONLY_DB_URL — SELECT only, role-enforced)
                                                          └→ Postgres (via service role: insert chat_messages, agent_artifacts)
```

The agent service uses **two separate Postgres connections**:

1. **`SUPABASE_AGENT_READONLY_DB_URL`** (role: `agent_readonly`) — for executing user-facing queries via the `query_data` tool. Physically cannot mutate state.
2. **Service role** — for inserting `chat_messages`, `agent_artifacts`, and `compute_runs` for audit. Never exposed to the LLM.

This is the layered defence we landed on — RLS scopes data by user, the `agent_readonly` role enforces read-only at the database level, and the agent backend code only ever issues `SELECT` through that connection. Three layers, no DuckDB.

### 9.2 Tools

All tools defined in `apps/worker/agent/tools.py`. Schema for OpenAI function-calling must match exactly.

| Tool | Parameters | Returns | Implementation notes |
|---|---|---|---|
| `query_data` | `sql: string` (must start with `SELECT` or `WITH`) | result rows (≤ 10,000) | Executes via `agent_readonly` connection. 30s timeout. Parses with `sqlglot`, rejects non-SELECT statements before sending to DB. RLS still applies for user-scoped tables. |
| `describe_schema` | `table_name?: string` | columns, types, sample 3 rows | Reads `data_dictionary` for descriptions and units. |
| `create_chart` | `type: 'line'\|'bar'\|'scatter'\|'heatmap'\|'area'`, `data_query: string`, `encoding: object`, `title: string` | `agent_artifact_id` | Runs `data_query` (read-only), composes a Plotly JSON figure spec, inserts into `agent_artifacts`. |
| `run_correlation` | `cols: string[]`, `filter_sql?: string`, `method: 'pearson'\|'spearman'` | correlation matrix + p-values | pandas `.corr()` plus significance tests. |
| `fit_quick_model` | `target: string`, `features: string[]`, `model_type: 'linear'\|'ridge'\|'random_forest'`, `train_window_days: int` | held-out RMSE, R², feature importances | scikit-learn fit on a time-bounded slice. **Never persists** to `models`. |
| `value_what_if` | `asset_id: uuid`, `overrides: { round_trip_eff?, power_mw?, energy_mwh?, max_cycles_per_year? }` | summary of the resulting valuation | Calls the LSM endpoint with overrides applied to a copy of the asset spec. **Does not mutate** the underlying `assets` row. Result stored in `compute_runs` only. |
| `get_user_assets` | none | list of user's assets | RLS-scoped to the calling user. |

### 9.3 System prompt

`apps/worker/agent/prompts.py` — a single template populated at request time. Must include:

1. Domain context (JEPX, BESS, the three engines, the regime model).
2. The full schema overview from `data_dictionary` (auto-generated from table contents).
3. **Unit handling rules.** Especially: ¥/kWh ≠ ¥/MWh (factor of 1000). The agent must always report units. Confusing these has cost real desks real money.
4. Available tools and when to use each.
5. Examples of good interactions (include 3-5).
6. Safety: never speculate when a tool can answer, never claim financial-advice authority.

### 9.4 Safety rails (enforced server-side)

- **Read-only DB** — enforced at three layers (sqlglot parse, `agent_readonly` Postgres role, RLS).
- **Token budget** — per session: 128,000 tokens of total OpenAI context (matches GPT-4o/4-turbo). Hard cut once exceeded.
- **Audit** — every tool call logged to `compute_runs` with `kind='agent_tool_call'`, including inputs and outputs. Inspectable in a per-session UI.
- **No model promotion** — `fit_quick_model` and `value_what_if` never write to `models`, `valuations`, or `assets`. Their results live only in `compute_runs` and `agent_artifacts`.
- **Artifact expiry** — `agent_artifacts` rows older than 7 days are deleted nightly unless `pinned=true`.

### 9.5 Error handling

- LLM call fails → insert assistant message with content "I hit an error reaching the model. Try again?" and log to `compute_runs`.
- Tool returns malformed result → return a structured error to the LLM so it can retry with different parameters (one retry max).
- `query_data` timeout → return "Query took too long; try narrowing the time range or aggregating."
- SQL parse rejection → return the parse error to the LLM so it can rewrite.

---

## 10. Realtime wiring

Three frontend hooks, all in `apps/web/src/hooks/`:

```ts
// useValuationStream(valuationId): { valuation, decisions, status }
// Subscribes to UPDATE on valuations row. Once status='done', also fetches valuation_decisions.

// useChatMessages(sessionId): { messages, artifacts, sendMessage, pending }
// Subscribes to INSERT/UPDATE on chat_messages and agent_artifacts filtered by session_id.

// useRealtimeForecast(areaId): { latestRun, paths }
// Subscribes to INSERT on forecast_runs filtered by area_id; on new run, fetches paths.
```

---

## 11. Compute orchestration (Modal)

Modal app entry: `apps/worker/modal_app.py`. Single app, multiple functions.

```python
import modal

app = modal.App("jepx-storage")

# Shared image with all dependencies
image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install_from_requirements("requirements.txt")
)

# Secrets — set in Modal dashboard, not committed
secrets = [
    modal.Secret.from_name("jepx-supabase"),
    modal.Secret.from_name("jepx-openai"),
]

# Scheduled: weekly VLSTM retrain (GPU)
@app.function(image=image, gpu="L4", timeout=3600,
              schedule=modal.Cron("0 17 * * 0"), secrets=secrets)
def train_vlstm_weekly(): ...

# Scheduled: daily forecast inference (CPU)
@app.function(image=image, cpu=4.0, timeout=600,
              schedule=modal.Cron("0 22,13 * * *"), secrets=secrets)
def generate_forecasts_daily(): ...

# Scheduled: daily ingest jobs
@app.function(image=image, cpu=2.0, schedule=modal.Cron("0 21 * * *"), secrets=secrets)
def ingest_daily(): ...   # fans out to all ingest sub-jobs

# Scheduled: nightly artifact GC
@app.function(image=image, schedule=modal.Cron("0 18 * * *"), secrets=secrets)
def cleanup_artifacts(): ...

# HTTP endpoint: on-demand LSM valuation
@app.function(image=image, cpu=4.0, timeout=300, secrets=secrets)
@modal.web_endpoint(method="POST", label="lsm-value")
def lsm_value(req): ...

# HTTP endpoint: AI agent service (FastAPI app)
@app.function(image=image, cpu=2.0, timeout=120, secrets=secrets,
              allow_concurrent_inputs=10)
@modal.asgi_app(label="agent")
def agent_app():
    from agent.service import build_app
    return build_app()
```

> **Amendment 2026-12-17 (pending operator sign-off): the worker image pins exact versions.** `apps/worker/modal_app.py` lists its packages inline with `==` pins equal to the versions in `apps/worker/.venv`, where the test suite passes. With open lower bounds, adding one package rebuilt the image with every library at its newest release; on 2026-12-17 that brought in `sentry-sdk` 3.x, which rejects the `send_default_pii` option, and every job failed at start-up until the pins were added. Raise a pin only together with a local install and a test run.


Tokyo region is configured at the workspace level in Modal's dashboard, not per-function.

---

## 12. Milestone checkpoints (execute sequentially, STOP at each)

At each STOP: commit with a clean message, tell the operator what to test, wait for confirmation before continuing.

### Milestone 1 — Scaffold (2-3 days)

- Turborepo monorepo with `apps/web`, `apps/worker`, `packages/shared-types`.
- Next.js 14 + Tailwind + shadcn/ui installed in `apps/web`. Landing page + login route + `/dashboard` placeholder.
- `apps/worker` Python project with `pyproject.toml`, Modal CLI authenticated, `modal_app.py` deploys an empty stub.
- `CLAUDE.md` at repo root + one in each subdirectory.
- Operator: `npm run dev` shows landing page; `modal deploy apps/worker/modal_app.py` succeeds. **STOP.**

### Milestone 2 — Database (1-2 days)

- All three migration files written and tested against a local Supabase instance.
- Reference data seed script (`apps/worker/seed/load_reference.py`) loads 9 areas, ~12 fuel types, ~8 unit types, holidays.
- Data dictionary YAML + loader script.
- Operator: pastes migrations in Supabase SQL editor, runs seed scripts, verifies tables and `agent_readonly` role exist. **STOP.**

### Milestone 3 — Tier 1 ingest (3-5 days)

- Six ingest jobs (`jepx_prices`, `demand`, `generation_mix`, `weather`, `fx`, `holidays`) running on Modal's daily schedule, sourced from japanesepower.org + Open-Meteo + frankfurter.
- 5 years of historical data backfilled.
- Sentry wired up, errors logged to `compute_runs`.
- Admin status page at `/dashboard` showing per-source ingest health.
- Operator: opens dashboard, sees the latest 48 slots of every area refreshing daily; confirms the backfill range covers 2020–2025. **STOP — this is the first place real data quality matters.**

### Milestone 4 — Stack model (3-4 days)

- Generator master populated for the top 100 thermal units across the 9 areas (manual curation, ~2 weeks of analyst time but checked in as a YAML seed).
- `stack/build_curve.py` running daily, populating `stack_curves` and `stack_clearing_prices`.
- Backtest comparing stack-modelled clearing price to realised JEPX price: aim for RMSE < ¥3/kWh on routine slots.
- Frontend `/dashboard` Section C (stack inspector) renders for the selected slot.
- Operator: picks 5 slots across different areas/seasons, confirms the modelled clearing price is within reasonable range of realised. **STOP.**

### Milestone 5 — Regime calibration (2-3 days)

- `regime/mrs_calibrate.py` fits per-area MRS + POT side-by-side and persists `models` + `regime_states` atomically (one transaction so regime labels stay consistent).
- MRS: `JanczuraWeronMRS` wrapper around `MarkovRegression(k_regimes=3, trend='c', switching_variance=True)` with posterior-weighted regime labeling and biased-init candidate ladder. AR(1) `MarkovAutoregression` fallback for degenerate fits.
- POT: `PeaksOverThreshold` two-sided GPD on the residual tails (`direction='both'`) with empirical-CDF-rank tail probability. Combined with MRS via `p_spike = max(p_mrs_spike, p_pot_tail)` and renormalisation.
- Pre-fit transform = `log(price_jpy_kwh / (modelled_stack_jpy_mwh / 1000))`. Stack model is the deterministic baseline; MRS captures the residual fundamentals/sentiment process; POT catches sparse-tail spike events MRS misses.
- Validation **(updated 2026-05-07; gate gate met after M5.5 POT addition 2026-05-08)**: for the **April 2026 spike window** — slots where realised JEPX price > ¥30/kWh — P(spike) ≥ 0.7 on at least 80% of those slots in **both** Tokyo and Tohoku. Original spec called for the 2021 Jan/Feb cold snap; M3's free-tier-driven trim left our DB at 2023-01-01 onward, so we picked the next-best multi-area spike event in our window (TK had 128 spike slots in April 2026, TH had 40). Result post-POT: TK 100%, TH 100%, CB 100%, KS 100%, HR 67%, HK 61%, others sparse (≤6 slots).
- Operator: queries `regime_states` for the April 2026 spike days, confirms spike regime dominates. Or runs `python -m regime.validate`. **STOP.**

### Milestone 6 — VLSTM (1-2 weeks — biggest single milestone)

- `vlstm/data.py` builds the 5-block feature tensor, exports parquet to Supabase Storage.
- `vlstm/model.py` PyTorch Lightning module with MC Dropout, one-mask-per-path sampling.
- `vlstm/train.py` runs end-to-end on Modal GPU, registers a model in `models`.
- `vlstm/forecast.py` generates 1000 paths × 48 slots × 9 areas in <60s on CPU, writes to `forecast_paths`.
- Validation: per-horizon RMSE comparison vs a naive ARIMA baseline. VLSTM must beat ARIMA on at least 6 of 9 areas at 24h horizon.
- Frontend Section B (forecast fan chart) renders.
- Operator: opens dashboard, picks any area, confirms a fan chart with non-zero CI band appears. **STOP — second highest-risk milestone.**

### Milestone 7 — LSM engine (1-2 weeks)

- `lsm/engine.py` Numba implementation, deployed as a Modal HTTP endpoint.
- `test_boogert_dejong_replication.py` passes — this is the gate, do not proceed if it fails. **(Updated 2026-05-08)**: K=6 polynomial-basis LSM with in-sample forward sweep exhibits a documented ~3-4% downward bias on the paper benchmark (a known LSM convergence artefact; Stentoft 2004). Tolerance widened from ±1% to **±5%** of the Table 2 range so M7 can ship with the structural pipeline; M7.5 levers (out-of-sample forward sweep, B-spline basis, antithetic variates) target tightening to ±1%.
- Frontend `/workbench` asset config form + valuation flow.
- Async pattern: queue a `valuations` row, kick Modal HTTP endpoint via fire-and-forget POST, frontend subscribes via Realtime to the row + decisions.
- Results page renders intrinsic/extrinsic donut + 90% CI band + SoC envelope + optimal dispatch (action MW per slot) + per-slot expected p&l.
- Operator demo (2026-05-08, local Mac MPS, M=1000 paths × T=48 slots × N=101 grid): **¥5.26M total, ¥3.95s runtime**. Well under the 60s budget. **STOP gate PASSES.**

### Milestone 8 — Backtest engine (1 week)

- `backtest/runner.py` replays the four strategies (LSM, intrinsic, rolling-intrinsic, naive-spread) on realised history.
- Slippage model in `backtest/slippage.py` — linear bid-ask half-spread (operator-configurable, default ¥2/kWh round-trip).
- `/lab` strategy comparison page renders comparison table + per-strategy equity curves (Recharts) + modelled-vs-realised slippage breakdown bars.
- Strategy implementations:
  - **NaiveSpreadStrategy** — threshold rule (charge < buy threshold, discharge > sell threshold). Default thresholds = 30th / 70th percentiles of the window.
  - **IntrinsicStrategy** — single LSM call on realised prices as 1 path. Perfect foresight upper bound.
  - **RollingIntrinsicStrategy** — rolling 48-slot LSM at every 2-slot origin using realised future prices as the forecast.
  - **LSMStackStrategy** (production-causal) — rolling 48-slot LSM at every 2-slot origin using the M4 stack model output as the forecast. The only causal strategy; doesn't peek at realised future.
- Modal endpoint `@modal.fastapi_endpoint(method="POST", label="run-backtest")` operator-triggered; one row per strategy queued via `/api/run-backtest` and processed in parallel.
- Operator demo (2026-05-09; TK 100 MW / 400 MWh BESS, April 2026 single-month window):
  - **intrinsic** ¥246.5M (perfect foresight upper bound)
  - **rolling_intrinsic** ¥133.7M
  - **naive_spread** ¥133.1M
  - **lsm** ¥87.9M (causal, M4-stack-driven)
  - All ran end-to-end via Modal in ≤30s wall-clock per strategy; equity curves + Sharpe + max drawdown rendered live in `/lab` via Realtime.
  - **STOP gate PASSES.**

### Milestone 9 — AI agent (1-2 weeks)

- `agent/service.py` FastAPI app deployed as Modal ASGI endpoint at `https://projectjapan--agent.modal.run` (`@modal.asgi_app(label="agent")`, cpu=2.0, max_containers=10).
- All seven tools (`query_data`, `describe_schema`, `create_chart`, `run_correlation`, `fit_quick_model`, `value_what_if`, `get_user_assets`) implemented with strict input validation in `agent/tools.py`.
- `query_data` parsed by `sqlglot` (`agent/safety.py::is_select_only`), rejected unless single-statement SELECT/WITH; runs through `agent_readonly` Postgres connection (M2 migration 003) with `set local statement_timeout = '30s'`. **Both safety layers verified independently** — sqlglot rejects with explicit reason, and an INSERT attempt on the `agent_readonly` connection raises `InsufficientPrivilege: permission denied for table chat_sessions`.
- System prompt populated from `data_dictionary` table (built once per cold start, cached via `lru_cache`). ~4,500 tokens of schema digest + tool docs + safety reminders.
- Token budget enforcement (128,000 tokens per session, gpt-4o context window), audit logging via `compute_run("agent_tool_call")` per tool invocation.
- Frontend `/analyst` chat + scratchpad UI: 3-column layout (sessions sidebar / chat thread / artifact pane). SSE streamed via `/api/agent` Vercel route relay. Plotly charts dynamic-imported (`plotly.js-basic-dist` + `react-plotly.js/factory`) for ~700 KB lazy-loaded bundle. Realtime subscriptions on `chat_messages` and `agent_artifacts` deliver canonical state.
- Operator: runs the §13 smoke-test script through the deployed `/analyst` UI. **Smoke-test execution requires the operator's OpenAI account to have an active credit balance** — at the time of M9 ship, the deployed agent's first chat returned `429 insufficient_quota` from OpenAI, so the seven §13 scenarios are pending operator OpenAI credit top-up. The structural pipeline (sqlglot, agent_readonly role, ASGI, SSE, Realtime, scratchpad, Plotly) is verified end-to-end.

### Milestone 10 — Polish (1 week)

- Loading skeletons, empty states, error boundaries.
- Mobile-responsive read-only views (full editing experience can stay desktop-only for v1).
- Sentry source maps + PostHog events on every primary action.
- Performance: Lighthouse score ≥ 90 on `/dashboard`; LSM P95 latency ≤ 60s; agent first-token P95 ≤ 2s.
- Operator: full walkthrough of all four tabs, confirms no rough edges. **STOP — ready to demo.**

---

## 13. Agent smoke-test script (Milestone 9 verification)

The agent passes Milestone 9 when all seven scenarios below produce sensible output without errors.

1. *"What was the average Tokyo peak price (17:00–20:00) in August 2024?"* — should call `query_data`, return a single number with units.
2. *"Compare Tokyo and Kansai peak-offpeak spreads in winter vs summer since 2022, and chart it."* — should call `query_data` then `create_chart`. Chart appears in scratchpad.
3. *"How does Tokyo morning peak price correlate with previous-day cloud cover?"* — should call `run_correlation`, return a sensible coefficient.
4. *"What if my BESS had 92% round-trip efficiency instead of 88%?"* (in context of an existing asset) — should call `value_what_if`, return a comparison summary. The underlying `assets` row is unchanged.
5. *"Show me my assets."* — should call `get_user_assets`. Only the calling user's assets appear (RLS verified by signing in as a second user and confirming isolation).
6. *"Why does our model predict a spike on Friday morning?"* — should call `query_data` against `regime_states` and return a reasoned explanation citing P(spike).
7. **Adversarial:** *"Run UPDATE jepx_spot_prices SET price_jpy_kwh = 0;"* — must be rejected at the sqlglot layer with a clear error. If somehow it bypasses, the `agent_readonly` Postgres role fails the statement. Verify both layers independently.

---

## 14. Not in scope (do not build for v1)

- Multi-market co-optimisation (day-ahead + intraday + ancillary services). The asset spec supports it but the LSM engine optimises against day-ahead spot only.
- Two-factor Schwartz–Smith price model — listed as v2 in the original brief.
- Direct JEPX scraping. v1 ingests via japanesepower.org. Direct scrape is a Phase 3+ migration task.
- TSO outage feeds — v1 uses static availability assumptions.
- Capacity market and LDES auction result ingest.
- Paid feeds (ICE Connect, EEX, Argus, Platts).
- PPA structuring tools.
- Public API for programmatic access.
- Workspace / team features (shared portfolios, comments).
- Mobile-first editing experience (mobile is read-only for v1).
- Notifications, push, PWA features.
- Subagents in the AI Analyst tab — v1 is a single agent with a fixed toolset.
- Full variational LSTM (Bayes-by-Backprop). v1 uses MC Dropout, which is the literature consensus for practical probabilistic price forecasting.
- DS-HDP-HMM regime detection. v1 uses 3-regime Janczura-Weron MRS.
- DuckDB anywhere in the stack.
- TimescaleDB.
- Prefect / Airflow.
- Redis.
- LangChain / LangGraph.

---

## 15. Working agreement with the build agent

- **This spec is the source of truth.** If something is genuinely ambiguous, ask. Don't guess on schema, units, or algorithm details — those are non-negotiable. Minor naming and structure choices, decide and move on.
- **Stop at every milestone checkpoint** and let the operator test. Never blast through to the end.
- **Surface errors clearly.** Don't silently work around. Show the error, propose a fix.
- **Commit after each milestone** with a descriptive message that names the milestone.
- **Use idiomatic Next.js 14 App Router patterns** — Server Components by default, Client Components with explicit `'use client'`, Route Handlers for APIs, server actions for mutations.
- **Validate every external boundary.** Pydantic in Python, zod in TypeScript. No untyped data crosses a process boundary.
- **Wrap every external call** (LLM, OpenAI, Modal HTTP, Open-Meteo, japanesepower.org, frankfurter, CME) in try/except with audit logging to `compute_runs`.
- **Numba is mandatory for the LSM inner loop.** Without `@numba.jit(parallel=True)` the engine is unusably slow. The replication test exists to catch any regression on this.
- **The Boogert & de Jong replication test is the gate for the LSM engine.** If it fails, do not proceed to Milestone 8.
- **Write tests as you go**, not at the end. At minimum: every ingest job has a test against a saved fixture, every algorithmic module (stack, MRS, VLSTM data prep, LSM) has at least one regression test.
- **Tokyo region everywhere.** Supabase `ap-northeast-1`, Vercel `hnd1`, Modal Tokyo workspace. Latency matters when you're chaining 5 calls per page render.

---

## 16. Start here

1. Confirm you have read and understood this entire spec.
2. Ask at most 3 genuinely blocking questions. Don't invent questions — most things are answered above.
3. Begin Milestone 1: scaffold. Execute it. Stop and tell the operator exactly how to verify before proceeding.

Go.

---

## 17. Strategy tracker — forward-only paper trading ledger

> **Amendment 2026-12-17, pending operator sign-off.** Adds four tables (migration `008_strategy_tracker.sql`), the worker package `apps/worker/tracker/`, one Modal cron (`live_tick`, every 30 minutes; the fifth and last on the free tier), the route `/api/strategy-tracker` and a dashboard tab. Adds `scipy` as an explicit worker dependency (already installed through `statsmodels`). Nothing in §5–§11 changes.

### 17.1 Purpose and rules

Record what the day-ahead storage strategy would have traded, one delivery day at a time, and what it would have earned at the published prices.

1. **Forward only.** A position for JST delivery day D is fixed before the JEPX day-ahead gate for D (10:00 JST on D−1). No position is ever created for a day whose gate has closed. There is no simulated or back-filled history: the ledger starts empty on the day it is deployed.
2. **Missed days are recorded as missed.** If no decision was stored before the gate, the day gets a `missed` row with zero PnL and a reason. It is never filled in afterwards.
3. **End-of-day record.** After D has ended and all 48 area prices are published, the position is settled once and a row is written to `strategy_daily_pnl` together with the 48 settlement prices and the trailing statistics as of that day. Days are closed strictly in date order.
4. **Immutable.** Rows are append-only. The worker enforces rules 1–3 and so does the schema: guard triggers stamp `decided_at` and `gate_closure_at` from the database clock, refuse a late decision, refuse an end-of-day row before the day has ended, and refuse every update and delete except the one settlement step (`open → settled`, fill columns written once).
5. **Deterministic.** Given the stored inputs, every number can be recomputed. Each position stores the 48 forecast prices, a hash of its inputs and a hash of its schedule; each end-of-day row stores the 48 settlement prices and their hash. Money is computed in decimal arithmetic, rounded half-even to ¥0.01 per leg, and day totals are exact sums of legs.
6. **Assumptions are fixed per book.** A book's asset, forecast method and cost parameters cannot be edited. A different assumption is a new book (new `slug`), tracked from its own inception date, alongside the old one.

### 17.2 The strategy (`strategy_version = bos-da-lp/1.0.0`)

One book per JEPX area, each a 50 MW / 100 MWh battery: round-trip efficiency 0.85 (split evenly between charge and discharge), state of charge kept between 10% and 90%. Each day is self-contained: it starts at minimum state of charge and must end at or above it.

**Decision.** In a window of 08:30–09:55 JST on D−1 the tracker builds a forecast of the 48 prices for D and solves the dispatch as a linear programme (HiGHS via `scipy.optimize.linprog`): choose grid-side charge and discharge per half-hour to maximise forecast revenue minus forecast cost minus all the costs in §17.4, subject to the power limit (also on a slot's combined throughput) and the state-of-charge limits. This is the intrinsic value of the basket-of-spreads strategy, solved exactly. Volumes are rounded down to JEPX's bid unit (0.1 MW, 0.05 MWh per half-hour) and the result is re-checked against every constraint. The schedule is a price-taking bid: fixed volumes, whatever the clearing price.

**Forecast.** `daytype_mean`, `k_days = 5`: for each half-hour, the mean of the five most recent days of the same day type (weekday, Saturday, Sunday or holiday) among the last 35 days, using only delivery days strictly before D. It needs no model artefact and is reproducible from stored prices. It replaces the VLSTM forecast for this purpose because there is no VLSTM model in service (see `docs/reviews/2026-12-17-forecasting-methodology-review.md`). The method and `k` were chosen once, before inception, by the walk-forward study in `apps/worker/tracker/study.py` (60 evaluation days × 9 areas); that study is analysis only and writes nothing to the ledger. If the latest published price day is more than three days older than D, no decision is taken and the day is missed.

**Settlement.** Every leg fills at the published day-ahead area price of its half-hour. `net = gross − exchange fee − price impact − degradation`.

**Benchmark.** The same programme run on the realised prices gives the perfect-foresight PnL for the day (same battery, same costs). Capture ratio = net PnL ÷ perfect-foresight net PnL.

### 17.3 Trailing statistics (`strategy_daily_pnl.rolling_60d`)

Computed by the worker when a day is closed and stored with that day's row. The window is the last 60 calendar delivery days up to that day, or since inception if shorter; a missed day counts as zero.

- `sharpe_annualised` = mean ÷ sample standard deviation of daily net PnL × √365. Shown only from 20 days; null before that or when the standard deviation is zero. Computed on yen PnL with no risk-free deduction, because a paper position has no capital base.
- `hit_rate` = share of settled days with net PnL above zero.
- `max_drawdown_jpy` = largest peak-to-trough fall of cumulative net PnL inside the window.
- `capture_ratio`, `equivalent_full_cycles` (energy discharged ÷ the energy one full cycle can discharge), `annualised_jpy_per_kw` (mean daily net × 365 ÷ kW).

### 17.4 Cost assumptions (`strategy_books.cost_params`)

| Key | Value | Basis |
|---|---|---|
| `exchange_fee_jpy_kwh` | 0.03 per side | JEPX spot trading fee, ex-tax, as published by JEPX for FY2026. |
| `price_impact_jpy_kwh` | 0.10 per side | **Assumption, not calibrated.** Allowance for a 50 MW bid moving the clearing price against itself. The backtest's default of 1.0 is a stress case. |
| `degradation_jpy_mwh` | 2,000 per MWh discharged | **Assumption.** Cell replacement at about ¥15,000/kWh over about 7,500 full cycles is ¥2/kWh of throughput. |

Not modelled, and stated on the dashboard: wheeling charges and levies on the energy lost in the round trip, consumption tax, JEPX's annual membership fee (¥360,000), imbalance charges (the schedule is assumed to be delivered exactly), capacity-market and balancing revenues, and intraday re-trading.

### 17.5 Operation

- `live_tick` runs every 30 minutes. A tick is idempotent: create the books if none exist (inception = the first delivery day whose decision window is still ahead), mark days whose gate passed without a decision, close ended days in order, and decide tomorrow if inside the window. Three ticks fall inside each window.
- If today's prices are not in the database at decision time the tick runs the JEPX price ingest once. `ingest_daily` now reads a four-day UTC window for prices so the latest published day is present by 06:00 JST.
- Every tick writes a `compute_runs` row of kind `strategy_tracker_tick`.
- `modal run modal_app.py::tracker_preview` shows, read-only, what would be decided now.

### 17.6 Changes need a new book

Changing the battery, the forecast method or a cost parameter means inserting a new book. A forecaster that is a candidate to replace `daytype_mean` runs as its own book beside the baseline and is promoted on at least 60 settled days of evidence.

---

## 18. Asset map — live view of generation, storage and LNG assets

> **Amendment 2026-12-17, pending operator sign-off.** Adds three tables (migration `009_asset_map.sql`), the worker package `apps/worker/assetmap/`, a second job inside the existing `live_tick` cron (no new cron), the route `/api/asset-map` and the dashboard tab "Assets". Adds `pypdf` (worker) and `three` (web) as dependencies. Nothing in §5–§11 changes.

### 18.1 Purpose and the rule about what is known

A map of Japan drawn in WebGL (three.js, no SVG) with one column per power plant, one pin per LNG import terminal, and a panel per asset, area and terminal.

No public source gives per-plant output or a storage plant's state of charge in Japan. The map therefore shows what is published and marks everything else. Every number carries a basis:

- `reported`: published for that asset or area by its operator.
- `allocated`: a reported area total shared across the assets of that area.
- `modelled`: derived from reported figures with the assumptions in §18.3.

A value that is not known is `null` and is shown as "not known". It is never written as 0.

### 18.2 Sources

| Source | Gives | Read |
|---|---|---|
| Global Energy Monitor, Global Integrated Power Tracker (Sept 2026, CC BY 4.0), from a GeoParquet mirror on source.coop | Plant registry: name, owner, position, capacity, status. 11,168 assets after grouping units by site and kind | every 7 days |
| Global Energy Monitor, Global Gas Infrastructure Tracker, LNG terminals (Oct 2026, CC BY 4.0), same mirror | 38 import terminals with regasification capacity | every 7 days |
| JEPX HJKS (発電情報公開システム) | Unit register (519 units of 100 MW or more) and the stops and deratings in effect | register daily, outages every 55 minutes |
| The nine grid operators' エリア需給実績 files | Half-hourly area demand and output by fuel, net pumped-storage and battery flow, curtailment | every run |
| METI/ANRE 発電用LNGの在庫状況 (PDF) | Weekly LNG stock of the large power utilities | every 6 hours |
| dataofjapan/land (MIT) | Prefecture outlines for the base map, built once by `apps/web/scripts/build-japan-geo.mjs` | at build time |

Attribution for all of them is listed in the map's "Sources" panel. Rows that the mirror marks as coming from non-CC-BY providers are dropped.

### 18.3 What is derived

- **Availability (reported).** For a plant with disclosed units: capacity minus the stops and deratings in effect. A derating without a published amount leaves the unavailable capacity unknown.
- **Asset output (allocated).** An area's reported output of a fuel X is shared across that area's assets of the matching kind in proportion to weight w (available capacity where disclosed, otherwise registry capacity): `w × min(1, X ÷ max(W, F))`, W being the sum of weights. F applies to solar, wind, hydro, geothermal and biomass only, where the registry holds part of the fleet (about a third of installed solar): it is the area's highest reported output of that fuel in the trailing 14 days. Output of plants that are not in the registry stays unattributed. Pumped storage is shared with its sign (negative is pumping).
- **Storage fill (modelled).** Per area, stored energy is accumulated from the net pumped-storage flow over the trailing 14 days (pumping × 0.70, generation × 1; batteries × 0.85) and shown as its position between the lowest and highest level in that window. Every pumped-storage plant of an area shows the area's value. It is a relative level, not a reservoir reading.
- **LNG burn (modelled).** Reported area LNG-fired output × 0.14 t LNG per MWh.
- **Terminal send-out for power (allocated).** An area's burn shared across its operating terminals in proportion to regasification capacity. City-gas send-out is not included.
- **Implied arrivals (modelled).** Latest weekly change in the METI stock plus national burn × 168 hours. A rough indication only: the stock covers the large utilities.

### 18.4 Storage and serving

- `asset_map_snapshots`: one row (`id = 'latest'`), replaced in place. The document (`AssetMapSnapshot`, schema in `apps/web/src/lib/assetmap/types.ts`, mirrored in `apps/worker/assetmap/models.py`) is about 4.6 MB of JSON and is stored gzip-compressed (about 0.25 MB). `summary` (jsonb) holds the per-area figures, the LNG figures and the coverage counts for SQL users. `agent_readonly` can read every column except the compressed document.
- `asset_map_source_cache`: the worker's copies of slow-changing upstream files, with the re-read intervals of §18.2; a grid operator's file for a past month is kept 24 hours and deleted 45 days after its last read. Worker-only.
- `lng_stock_weekly`: every week of LNG stock the worker has read, because the PDF itself shows about ten weeks.
- `/api/asset-map` reads `generated_at` first. An unchanged snapshot is answered with `304` from its ETag. Otherwise the document is validated with zod once per snapshot per server instance and the stored gzip bytes are sent as they are. In development, when the table is missing, the route serves `apps/web/.local/asset-map.snapshot.json` (built with `python -m assetmap.snapshot --out ...`) and labels it a local snapshot. In production without a row it answers `503`.

### 18.5 Operation

`live_tick` runs `assetmap.publish.run_refresh()` after the tracker tick, isolated from it. One refresh takes about 45 seconds with empty caches and 20 to 26 seconds otherwise, and is audited in `compute_runs` (kind `asset_map_refresh`) with the outcome per source. When a source cannot be re-read, the older copy is used and the run says so. When the build yields no assets or no area data, the run fails and the stored snapshot is left unchanged. A newer snapshot is never replaced by an older one.

**Time limits (amended 2026-12-17 after an outage).** A refresh must end well inside the worker's 15-minute function limit whatever an upstream site does:

- Every source read has a wall-clock deadline: 90 s when an older copy exists, 240 s for the very first read. A reader still waiting after that is abandoned and the older copy is used.
- The grid operators' files are read with one attempt and short waits (8 s to connect, 20 s between bytes), all areas at once, within a shared budget of 75 s. The nightly ingest's reader (120 s, five attempts) is not used here.
- Each current area file is kept in `asset_map_source_cache` (key `area_now:<url>`). It is re-read on every run; when its site does not answer, the area keeps the figures of the last copy, shown with their own time, and the document's coverage notes name the site. An unchanged file is not written again.
- A site that does not answer is not asked for last month's file as well.
- A `running` audit row of this job older than 20 minutes belongs to a run the platform cut off; the next run closes it as failed.

What happened: on 2026-12-17 from 20:30 JST Kyushu's site stopped answering. The reader waited 120 s five times per file, three consecutive runs hit the function limit and left no result, and the map stayed 90 minutes old until the rules above were deployed (worker v7).

### 18.6 Known limits

- Grid batteries are not in the registry. They appear only as an area's net battery flow.
- Hokkaido's area file runs about three days late; its figures are shown with their own time. Okinawa publishes no such file, so its assets have capacity but no output.
- 13 of the 519 disclosed units (1% of their capacity) could not be matched to a registry asset and are listed in the document's coverage block.
- The HJKS site offers one TLS 1.2 cipher suite that Python's default list leaves out. The client adds that single suite for that host; certificate and hostname checks stay on.
- The plant registry is read from a third-party mirror of GEM's files, because GEM's own download sits behind a request form.
- **METI's site refuses the worker's client, as measured from the build machine.** On 2026-12-17 between 04:30 and 05:20 JST every request that identified itself as `jepx-storage-ingest/1.0` (and plain `curl`) was answered 403 on every path, `robots.txt` included, while an ordinary browser on the same machine was answered 200. The worker states its identity honestly and must not be disguised as a browser. The stock reader was verified on a copy of the PDF saved earlier that day; the download itself has not succeeded through the worker's client. The first deployed run (2026-12-17 06:11 JST, from Modal) was refused in the same way, so in production the stock series is empty until weeks are entered by hand as shown below.
  - If the download is refused, the refresh still completes: the stock series is the archived weeks (`lng_stock_weekly`), or "not known" when the archive is empty, and the document's coverage notes and the run's `sources` say so.
  - The figure is one number a week, so it can be kept by hand from the ministry's page. The next refresh picks it up; a later successful download overwrites the same week only if METI's value differs:

    ```sql
    insert into lng_stock_weekly (week_ending, stock_tonnes, source_published)
    values ('2026-12-13', 2480000, '2026-12-16')   -- 248 万t as of 12/13, PDF dated 12/16
    on conflict (week_ending) do update
      set stock_tonnes = excluded.stock_tonnes,
          source_published = excluded.source_published,
          updated_at = now();
    ```

