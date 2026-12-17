# Efficiency review — 17 December 2026

**Scope.** Whole codebase: `apps/web` (about 10k lines), `apps/worker` (about 13k lines), migrations 001–007, and the live Supabase database (read-only queries). Three reviewers read the code in parallel (data plane, quant engines, web); I then re-checked their main findings against the code and the live database.

**How to read the evidence column.** "Measured" means a number taken from the live database, the running dev server or a local benchmark on 16–17 December. "Checked" means I read the cited lines myself. "Reviewer" means a reviewer read the lines and I did not re-check them. Dev-server timings were taken from a laptop outside Japan, so they overstate production latency; read them as proportional to the number of database round trips.

## Headline

The code is mostly tidy and the SQL itself is fast. The waste is somewhere else: several scheduled jobs do work that produces nothing, and a few pages pull tens of thousands of rows to draw 48 points.

1. **The forecast pipeline is running but producing nothing.** The daily forecast job has reported success in under three seconds every day since May while writing no forecast, because no model is active. The Forecast and Strategy tabs show a forecast made on 8 May for 1 May. The weekly GPU training run trains on five weeks of data, fails its gate, and is the reason no model is active (details in the methodology review).
2. **The daily regime job fails three runs in four** (235 of 306 runs in 30 days), by construction: it asks for 3 days of data and the model refuses anything under 200 observations.
3. **Prices arrive about 40 hours later than they are published**, because the ingest window is cut on UTC dates. The upstream file had all of 17 December at 10:42 JST on the 16th; the database's last slot was 08:30 JST on the 15th.
4. **Two dashboard requests take 16–29 seconds** because they page 48,000 rows through the API to compute 48 averages.
5. **Retention deletes the history the models are told to train on**, and the one table with no retention (`forecast_paths`) will fill the disk the moment forecasting works again.

## A. Jobs that run and achieve nothing

| # | Finding | Evidence | Fix | Effort |
|---|---|---|---|---|
| A1 | `forecast_vlstm_morning` runs daily, finishes in ~2.7 s with `{"skipped": "no_active_model"}` and status `done`, so health looks green. Last real forecast: 9 runs created 2026-05-08 with origin 2026-04-30 23:30 UTC. | Measured (`compute_runs`, `forecast_runs`); checked `vlstm/forecast.py:163-166` | Record a skip as its own status (or `failed`) and surface it on the Health tab; show forecast age on the Forecast and Strategy tabs; do not fall back silently to a stale run. | S |
| A2 | A failed weekly retrain removes the production model. `_persist_model` demotes the current `ready` model before it knows whether the new one passed. All 18 VLSTM models are now `deprecated`. | Checked `vlstm/train.py:149-154`; measured (`models`) | Demote only inside the `gate_pass` branch. | S |
| A3 | Even a passing retrain could not be served: the weekly job calls `train(...)` without `upload_storage=True`, so `artifact_url` is `file:///tmp/jepx-vlstm/weights.pt` inside the GPU container; the CPU inference container never sees that file. | Checked `modal_app.py:741-747`, `vlstm/forecast.py:63-78`; measured (`models.artifact_url`) | Always upload; have inference download by model id. | S |
| A4 | Live inference cannot build a window in any case. A window needs stack prices for all 48 *future* slots and for the last 168 slots, but the stack is built from metered demand that arrives 1–2 days late. The future-stack values are not even used. | Checked `vlstm/data.py:368-381`, `vlstm/forecast.py:209-212` | Drop the horizon-stack requirement; design features around what is published at decision time. | M |
| A5 | `regime_infer_daily` asks for `today-2 … today+1` (≤144 slots) while `JanczuraWeronMRS.__init__` raises below 200. 235 of 306 runs failed in 30 days (886 of 2,134 all-time). When it does run it refits from scratch and ignores the stored parameters. | Checked `modal_app.py:569`, `regime/jw_mrs.py:101-102`, `regime/infer_state.py:73-75`; measured | Run a forward filter with the stored parameters (cheap, causal, never under-sized). | S |
| A6 | `ingest_demand` downloads a multi-megabyte `demand.csv` every day that can no longer contribute a row (all nine areas now have their own source; the file ends 2024-03-31). | Reviewer (`ingest/demand.py:160-164`) | Skip the fetch when no real area needs the fallback. | S |
| A7 | The daily demo values a forecast whose horizon has passed (it runs 30 minutes before the forecast job, and the only forecast is from May) and adds a valuation, 48 decisions and four backtests a day with no retention. `backtests` is already 20 MB for 879 rows. | Reviewer (`demo/run_daily.py`); measured (`backtests` size) | Trigger the demo after a successful forecast; prune demo rows. | S |
| A8 | The `lsm_vlstm` backtest strategy selects columns that do not exist (`path_index`, `slot_ix`, `run_id`; the table has `path_id`, `slot_start`, `forecast_run_id`). | Checked `backtest/vlstm_paths.py:71-78` | Fix the query; add a test that runs it against the schema. | S |
| A9 | The rolling strategies act on half the slots: the action is reset to zero after every slot but re-planned every second slot, and the last 48 slots idle. The demo figures for "rolling" and "LSM" are understated. | Checked `backtest/strategies.py:215-218, 226`; reviewer | Hold the planned action until the next re-plan, or re-plan every slot. | S |
| A10 | Realtime refresh of the map never fires: `demand_actuals` is not in the `supabase_realtime` publication, yet two websocket channels subscribe to it. The "Live" badge refreshes on a 30-minute timer only. | Reviewer, measured (publication list) | Add the table (and debounce), or drop the channels. | S |

## B. Database

Measured on 16 December: 278 MB total, Postgres 17.6.

| Table | Size | Rows | Note |
|---|---|---|---|
| `generation_mix_actuals` | 82 MB (indexes 44) | 368k | indexes larger than the data |
| `stack_curves` | 62 MB | 35k | ~1.6 KB of JSON per slot, repeating names and fuel codes |
| `forecast_paths` | 52 MB (indexes 24) | 432k | one run; **no scheduled retention** |
| `backtests` | 20 MB | 879 | `trades_jsonb` per row |
| `jepx_spot_prices` | 15 MB (indexes 9.6) | 40k | four indexes, two redundant |

| # | Finding | Evidence | Fix | Effort |
|---|---|---|---|---|
| B1 | `forecast_paths` grows by 432,000 rows (~60 MB) per run and nothing prunes it: `prune_forecast_paths` exists but has no schedule and no caller. The 500 MB tier lasts about a week once forecasting works. | Checked `modal_app.py:97, 235-244`; measured size | Prune from the nightly sweep now. Better: store one `real[48]` per path, or a 48-row summary plus a binary matrix; no consumer except the LSM needs individual rows. | S / M |
| B2 | Retention keeps 90 days of prices, demand and generation, 30 days of regime states and 14 days of weather, while training is told to start in 2024 and calibration in 2023. The two price/demand tables are small (about 100 MB for three years). | Checked `modal_app.py:235-244, 655, 742`; measured spans | Keep prices, demand, weather and regime history long; spend retention on `forecast_paths` and `stack_curves`. | S |
| B3 | Nightly retention only starts if the stack build succeeds, and its 600 s statement timeout is discarded by the `commit` on the next line (`SET LOCAL` ends with the transaction). | Checked `modal_app.py:250-251, 514-536` | Run retention independently; use `SET` or set it inside each batch. | S |
| B4 | Deleting from `stack_curves` is slow because `stack_clearing_prices.stack_curve_id` references it without an index (and is never filled): 112 batched deletes took 36.5 s, 326 ms each. | Measured (`pg_stat_statements`, advisor "unindexed foreign keys") | Drop the unused column or index it. | S |
| B5 | Bulk writes go one statement per row: 464,220 single-row inserts into `generation_mix_actuals`, 522,937 into `regime_states`. | Measured (`pg_stat_statements`) | Multi-row `VALUES` or `COPY`; add `WHERE … IS DISTINCT FROM` so unchanged rows are not rewritten. | S |
| B6 | Lookup tables are scanned per row: `areas` 1.26 M sequential scans, `fuel_types` 0.64 M. Individually cheap, but it is the signature of per-row sub-selects and of every API route re-resolving an area code. | Measured (`pg_stat_user_tables`) | Resolve ids once per job/request; cache the nine areas in the web layer. | S |
| B7 | Redundant indexes: `stack_curves (area_id, slot_start desc)` duplicates the unique constraint; `jepx_spot_prices` has two overlapping area/slot indexes; the second `forecast_paths` index adds ~30%. Four indexes have never been used. | Reviewer; advisor "unused index" | One migration to drop them. | S |
| B8 | Nine RLS policies call `auth.uid()` per row; eight tables have two permissive policies for the same role and action. | Measured (advisor) | Wrap in `(select auth.uid())`; merge the policies. | S |
| B9 | The largest single consumer of database time is Supabase Realtime's change polling (139k calls, 797 s). It is the fixed price of having Realtime on. | Measured | Nothing to do unless Realtime is dropped; worth knowing when sizing. | — |
| B10 | `inputs_hash` for stack curves omits unit efficiency, O&M, carbon price and any algorithm version, so a change to those is skipped as a cache hit. | Reviewer (`stack/build_curve.py:563-573`) | Add a curve version constant and the per-unit cost to the hash. | S |

## C. Worker compute

| # | Finding | Evidence | Fix | Effort |
|---|---|---|---|---|
| C1 | Prices are ingested for `[yesterday, today)` in UTC, so the half of each JST day after 09:00 and everything already published for tomorrow are left for later runs. Lag at ingest time: about 40 hours. | Checked `modal_app.py:391-398`, `ingest/jepx_prices.py:68-72`; measured upstream headers and tail | Fetch `today-2 … today+2`; the upsert is idempotent. **Done in this change** because the tracker depends on it. | S |
| C2 | The same UTC cut loses 18 half-hours per area at every month boundary for demand and generation, and 9 hours a day on the Tohoku daily-file path. | Reviewer (`ingest/_area_supply.py`) | Use a trailing 7-day window and cover the JST span; the monthly file is downloaded anyway. | S |
| C3 | Grid operators' current-month files are treated as lagging monthlies, but eight of nine now update every 30–60 minutes. Polling them would make the whole dashboard near-real-time at no extra cost. | Measured by fetching all nine on 17 December | Poll hourly or half-hourly (used by the new asset map). | S |
| C4 | `ingest_jepx_prices` downloads and parses a 41 MB file (every row since 2010) to keep 480 rows; each retry downloads it again. The server supports `ETag` and byte ranges. | Checked; measured headers | Conditional request, or a ranged request for the tail. | S |
| C5 | VLSTM inference runs the LSTM 1,000 times per area to get one identical hidden state; only the last dropout layer is random. | Reviewer, benchmarked: 8.2 s and 4.5 GB versus 19 ms when the LSTM runs once per area | Run the LSTM once, repeat the last state, apply dropout and head. | S |
| C6 | LSM recompiles its Numba kernels on every cold start (`cache=False`): 3.8 s first call versus 0.18 s warm. That is most of the 22.7 s average seen in production once container start is included. | Checked `lsm/engine.py`; reviewer benchmark; measured (`compute_runs`) | `cache=True` plus a warm-up at image build. | S |
| C7 | `max_cycles_per_year` is loaded everywhere and enforced nowhere; the spec requires it. Every valuation and backtest is cycle-unconstrained. | Checked (`grep` of `lsm/engine.py`) | Enforce in the engine. | M |
| C8 | `models_weekly` holds a 4-CPU container idle while it waits on the GPU job, and both share a one-hour timeout. | Reviewer (`modal_app.py:679`) | `.spawn()` instead of `.remote()`. | S |
| C9 | Per-source ingest errors are dropped (`exclude={"errors"}`), so partial failures end as `done`. | Reviewer | Persist an error count and the first few errors; mark runs `partial`. | S |
| C10 | Fuel prices stop at 2026-03-01. The stack model and the forecaster's fuel channels have used March prices for nine months. An uncommitted fix sits in `ingest/fuel_prices.py`. | Measured (`fuel_prices`) | Deploy the fix and backfill; alert on stale sources. | S |
| C11 | No random seeds anywhere (training, the gate's Monte Carlo average, regime restarts), so the weekly gate verdict and regime labels are not reproducible. | Reviewer | Seed and record the seed. | S |
| C12 | Unscheduled ingest modules are broken: `jepx_intraday` and `generator_availability` construct `IngestResult` without required fields and would raise. | Reviewer | Fix or delete. | S |

## D. Web

Timings are warm, on the dev server.

| # | Finding | Evidence | Fix | Effort |
|---|---|---|---|---|
| D1 | `/api/forecast-paths` makes 48 sequential paged requests for 48,000 rows to return 9 KB: **24–29 s**. Paging orders by `slot_start` only, so pages can repeat or skip rows. | Reviewer, measured; checked the loop | One SQL function returning mean and percentiles per slot; or have the worker write the summary. | M |
| D2 | `/api/bos-strategy` (default source of the Strategy tab) has the same loop with no ordering at all: **16.4 s**. | Checked `bos-strategy/route.ts:194-207`; measured | Reuse D1's function. | S |
| D3 | The dashboard server render runs about 23 queries for data only the Health tab shows (an exact `count(*)` over 384k rows among them) and repeats them on every tab or region click, because tab changes go through `router.replace` on a `force-dynamic` page (70 KB per click). | Reviewer, measured | Change the URL with `history.replaceState`; load Health data lazily. | S–M |
| D4 | `/api/regional-balance` is requested four times on load in dev (two in production): the hook is mounted in both `DashboardClient` and `JapanRegionalMap`. The SQL takes 0.6 ms; the 0.7–1.6 s is round trips. | Reviewer, measured | Call the hook once and pass the rows down; fetch the first payload on the server. | S |
| D5 | No route sends `Cache-Control`, and the server client forces `no-store`, although the data changes every 30 minutes at most and the public dashboard is identical for everyone. | Reviewer | `s-maxage` with stale-while-revalidate on the public GET routes. | S |
| D6 | `z.coerce.boolean()` turns the string `"false"` into `true`, so the three overlay queries always run. | Reviewer, verified in a REPL | Parse `"true"`/`"false"` explicitly. | S |
| D7 | Recharts is in the first dashboard chunk anyway because `StrategyTab` and `RegionDetail` are imported statically, which defeats the lazy loading of the other panels. | Reviewer (dev chunk inspection) | `dynamic()` for those two and the Health components. | S |
| D8 | The SVG map ships 91 KB of path data (21 KB gzipped) with one-pixel steps, parses it with a regex on every mount, and renders Kyushu twice. | Reviewer | Simplify at build time; precompute centroids. | S |
| D9 | The Lab loads about 670 KB of `trades_jsonb` to draw four equity curves. | Reviewer, measured | Select only the columns used; downsample on the server. | S–M |
| D10 | Dead weight: unused `TooltipProvider` in the root layout, `posthog-js` imported even without a key, `date-fns` unused, Plotly only used by the shelved analyst, several components and four API routes with no caller. `/api/sentry-test` throws for any anonymous caller in production. | Reviewer | Remove; gate the Sentry test route. | S |
| D11 | Slow requests have no cancellation, so changing area mid-request lets an old response overwrite a newer one. TanStack Query is mandated by `apps/web/CLAUDE.md` but not installed. | Reviewer | AbortController now; adopt the mandated cache when convenient. | S |

Correctness problems found on the way (not efficiency):

- **Strategy tab, anonymous demo asset: the state-of-charge limits are 100 times too large.** The route passes `soc_min_pct: 10, soc_max_pct: 90`, but the engine multiplies them by energy as fractions (the database stores 0.10 and 0.95). The "100 MWh" battery therefore has 8,000 MWh of usable room and the capacity constraint never binds: the live response charges 470 MWh in a day and values the demo asset at ¥4.76M. Checked `bos-strategy/route.ts:120-126`, `lib/bos-strategy.ts:129-131`; measured on the running server.
- **Strategy engine: the spread applies the one-way efficiency where the round-trip efficiency belongs.** Volumes are booked with round-trip efficiency (`discharge_at += V * eta_round_trip`) but value uses `eta_one_way * F_j − F_i`. At 85% round trip that overstates revenue by 8.5% of the selling price and admits pairs that lose money. Checked `lib/bos-strategy.ts:158, 227`.
- Time zones are mixed: UTC labels on the hero, map and Strategy tab; browser-local time on Forecast and Regime; `region_history` groups days in UTC, so 00:00–09:00 JST lands on the previous day; the Stack inspector derives its date in UTC and then treats it as JST.
- Errors render as zeros in places (the VRE share card shows "0%" when the fetch fails).
- The Strategy tab's "Peak inventory … (x% SoC)" counts energy above the minimum level only: 80 MWh above a 10 MWh floor reads as 80% where the state of charge is 90%. A label, not a valuation error; not changed.

**Both Strategy tab errors are corrected in this change** (you asked for the leftovers to be finished). The demo battery's limits are now 0.10 and 0.90, the spread uses the round-trip efficiency, and the engine refuses limits that are not fractions. The fix lowers the displayed value of the demo battery, as it should:

| Source shown on the tab | Value before | Value after | Most energy held above the minimum level, before → after (room is 80 MWh) |
|---|---:|---:|---|
| Realised profile, next 48 half-hours | ¥2.69M | ¥0.85M (−68%) | 300 MWh → 80 MWh |
| Forecast (the 1 May run) | ¥4.78M | ¥1.18M (−75%) | 415 MWh → 80 MWh |

Before the fix the reported intrinsic value was 11% to 63% above the cash flow of the schedule it was reported for; after it the two are equal. Measured on the running dev server against the same data, same half-hour. A user's own asset was never affected by the limits error (the database stores fractions), only by the efficiency one. Nothing is committed: `git diff apps/web/src/lib/bos-strategy.ts apps/web/src/app/api/bos-strategy/route.ts` shows the whole change, and `git checkout --` on those two files undoes it.

## E. Done well — keep

Bulk loading (one query per area and table) in the stack and feature builders; advisory locks taken after network fetches, never across them; the pooler setting made in exactly one place; retry only around fetches and only on transient errors; batched, committed deletes in retention; SQL-side aggregation in `region_history` and `latest_full_coverage_slot` (0.6 ms — the pattern to copy for forecasts); lazy loading of the three heavy panels; Realtime channels cleaned up on unmount; the two-layer SQL safety for the analyst.

## F. Suggested order

1. A1–A5 and C10: stop the silent failures, so the Health tab tells the truth. All small.
2. C1–C3: fix the ingest windows. Small, and everything downstream becomes current.
3. B1–B3: retention that matches what the models need, before forecasting is switched back on.
4. D1–D5: the dashboard becomes fast; mostly one SQL function and a few headers.
5. The two Strategy tab fixes: done in this change, to be looked at before you commit.
6. The rest as convenient.

## Not determined

Production bundle sizes (needs a separate `next build` with the analyser); production latency per route (needs Vercel logs); real Modal run times and memory per function (Modal dashboard); whether PostgREST's row cap silently truncates the 28-day realised curve (depends on the project's `max_rows`).
