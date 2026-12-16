# Forecasting methodology review — 17 December 2026

**Question asked.** Does the methodology we use for forecasting hold up?

**Answer.** No. There is no working forecast in production, and the design would not produce a trustworthy one even if the jobs ran. None of the three accuracy gates the project set for itself is met. The parts that do hold up are the storage valuation engine (its replication test passes) and the idea of trading a basket of intraday spreads; both are let down by what feeds them.

This is why the new strategy tracker does not use the VLSTM forecast. It uses a simple, causal forecast that can be reproduced from stored prices, and it is built so that a better forecaster can be run next to it and promoted on live evidence (section 5).

**Evidence labels.** "Measured" = number taken from the live database or a local run on 16–17 December. "Checked" = I read the cited code. "Reviewer" = found by the engine reviewer, not re-checked by me. "Judgment" = my reading of the method, not a measurement.

## 1. What the methodology is

```
fuel + FX + demand + generation mix ──► stack model ──► modelled clearing price
                                                            │
realised prices ──► 3-regime Markov switching ──► regime probabilities
                                                            │
168 half-hours × 27 channels (price, demand, weather, stack, regime, calendar, FX)
                                                            ▼
                         VLSTM with MC dropout ──► 1,000 "paths" × 48 half-hours × 9 areas
                                                            │
                         ┌──────────────────────────────────┴───────────────┐
                         ▼                                                  ▼
          LSM storage valuation (value, dispatch)        basket-of-spreads strategy (Strategy tab)
```

## 2. Where it stands today

| Gate (from `CLAUDE.md`) | Target | Today | Evidence |
|---|---|---|---|
| VLSTM beats a naive time-series model at 24 h | ≥ 6 of 9 areas | **0 of 9.** 18 training runs, 18 failures. Three areas cannot be scored at all. | Measured (`models`) |
| Stack model RMSE vs realised price | < ¥3/kWh | **¥9–43/kWh** depending on area | Measured, table below |
| LSM replicates Boogert & de Jong | pass | pass (10 s) | Reviewer ran the test |

Measured accuracy, ¥/kWh. Stack and "same slot yesterday" are over every half-hour in the database (16 September – 14 December). VLSTM and AR(1) are the gate figures from the last training run (13 December): the single half-hour 24 h ahead, 8 forecast origins for VLSTM and 13 for AR(1). Compare within a pair of columns, not across pairs.

| Area | Mean price | Stack bias | Stack RMSE | Same slot yesterday RMSE | VLSTM RMSE at 24 h | AR(1) RMSE at 24 h |
|---|---|---|---|---|---|---|
| Tokyo | 28.5 | +15.1 | 28.6 | 7.0 | 18.1 | 6.3 |
| Chubu | 27.7 | −5.3 | 11.3 | 7.8 | 15.0 | 4.3 |
| Kansai | 21.3 | +7.0 | 18.8 | 8.5 | 9.1 | 7.4 |
| Chugoku | 18.1 | +33.6 | 43.1 | 7.5 | 9.8 | 8.2 |
| Hokuriku | 21.5 | +15.1 | 25.8 | 8.5 | 9.6 | 7.3 |
| Shikoku | 15.9 | −4.9 | 10.0 | 8.1 | 10.8 | 10.3 |
| Kyushu | 17.6 | −4.4 | 9.1 | 7.0 | not scored | 8.3 |
| Tohoku | 23.9 | +2.1 | 16.8 (58% of slots modelled) | 10.0 | not scored | 10.8 |
| Hokkaido | 22.8 | −5.4 | 14.2 (9% of slots modelled) | 11.3 | not scored | 10.5 |

Two readings of that table. The stack model is not close: in Chugoku it is on average ¥34/kWh too high, nearly twice the mean price. And copying yesterday's price for the same half-hour is more accurate than the stack model in every area and more accurate than the VLSTM in every area where the VLSTM could be scored.

What users see (measured):

- The only forecast in the database was created on 8 May for 1 May. The Forecast tab and the Strategy tab present it as current.
- The daily forecast job has reported success every morning since, in about 2.7 seconds, while writing nothing (`{"skipped": "no_active_model"}`).
- Every VLSTM model is `deprecated`. The stored weights of the latest one are a path inside a container that no longer exists.
- Regime probabilities stop on 11 December; 235 of the last 306 regime runs failed.
- Fuel prices stop on 1 March.

## 3. Does the design hold up? Component by component

### 3.1 The forecast is not aimed at the decision

The only decision this platform models is a day-ahead bid: all 48 half-hours of day D are fixed at 10:00 JST on D-1 and clear at once. A forecast for that decision must be issued before 10:00 on D-1, cover 00:00–24:00 JST of D, and use only what is published by then.

The VLSTM instead forecasts "the next 48 half-hours from an arbitrary origin" (the job runs at 07:00 JST; the one stored forecast starts at 08:30 JST). Half of that horizon is today, whose prices were published yesterday morning. The model is being asked to predict numbers that are already known, and it is scored on them. (Checked: `vlstm/forecast.py`, `modal_app.py:719`; judgment on the consequence.)

### 3.2 Training data: three months, mostly placeholders

- Training is asked to start in January 2024, but retention keeps 90 days. The last run trained on 3,988 windows and validated on 504. (Measured.)
- Weather is kept for 14 days and missing values are filled with zero. Regime probabilities are kept for 30 days and missing values are filled with (⅓, ⅓, ⅓). So across almost the whole training period the weather inputs are zero, and across the validation fortnight they are real values (weather rows begin 1 December; the gate window was 29 November – 13 December). The model is tested on inputs it never saw. (Checked `vlstm/data.py`; measured dates.)
- No input is normalised. Demand in tens of thousands of MW, irradiance in hundreds, prices in tens and 0/1 flags enter the same LSTM raw. (Checked.)

This is enough to explain the figures above: the VLSTM is ¥12–17/kWh off at 30 minutes ahead in Tokyo and Chubu, where an AR(1) is ¥1–4 off.

### 3.3 Leakage and skew

- The regime inputs are **smoothed** probabilities: each value uses prices from after its own timestamp, and the model that produces them is calibrated on data running past the training cut. In live use only filtered probabilities exist. (Checked `regime/infer_state.py`; reviewer.)
- The regime model is refitted from scratch on each run instead of using stored parameters: the 30 days of regime history in the database carry 34 different model versions, so "spike" on one day and "spike" on another are not the same state. (Measured; checked.)
- Demand is scaled by a mean taken over the whole window, future included. (Checked.)
- Weekday and holiday flags are computed on UTC dates, which is the wrong day for 09:00 JST and earlier: 37.5% of half-hours. (Checked.)
- Validation windows overlap the training windows by 24 hours. (Checked `vlstm/train.py`.)
- A window can only be built if stack prices exist for the 48 **future** half-hours. They never do in live use, because the stack is built from metered demand that arrives a day or two later. The feature is not even used. This is also why three areas with patchy stack coverage cannot be scored. (Checked `vlstm/data.py:368-381`.)

### 3.4 The target

The model predicts log price with a floor of ¥0.01. Solar-hour prices in Shikoku and Kyushu sit at ¥0.01, which is −4.6 in logs, so a handful of near-zero half-hours dominate the loss. It shows in the last run: Shikoku's log-price error for the first thirteen horizons is 2.7–3.8, a factor of 15–45 in price. (Measured, `models.metrics`; checked the target in `vlstm/data.py`.) Slots with a price of exactly zero are dropped altogether.

### 3.5 The "paths" are not price paths

Dropout is applied once, to the last hidden vector, and the 1,000 paths are 1,000 random masks of that one vector pushed through a linear layer. (Checked `vlstm/model.py`.)

- They describe the network's uncertainty about its own weights, not how prices move. Nothing checks them against realised prices: no coverage, no pinball loss, no CRPS.
- The storage valuer treats them as scenarios in which information arrives half-hour by half-hour. In the day-ahead market it does not: a day's 48 prices are revealed together. A half-hourly exercise rule on these paths therefore prices a flexibility the day-ahead auction does not offer. Real optionality exists between days and in the intraday market, and neither is modelled. (Judgment.)

### 3.6 The gate cannot tell a good model from a bad one

- It scores one half-hour (the 48th) per origin, over 8 origins for the VLSTM and 13 for the baseline: different samples, and far too few. (Measured.)
- The baseline is an AR(1) on raw price run forward 48 steps, which decays to the long-run mean. It knows nothing about time of day. A same-slot-yesterday or same-weekday profile is the honest floor for electricity prices, and the standard benchmark in the literature is a regularised autoregression with calendar and exogenous terms (LEAR; Lago, Marcjasz, De Schutter and Weron, 2021).
- No random seeds are set, so two runs of the same gate can disagree. (Reviewer.)
- Failing the gate removes the previous model from service (`vlstm/train.py:149-154`), so every failed attempt makes things worse.

### 3.7 The stack model

Failing its gate by a factor of three to fourteen. Likely causes, in the order I would test them: fuel prices frozen at March; no interconnector flows, so each area must cover its own demand and a scarcity unit sets the price in areas that import (large positive bias in Chugoku, Tokyo and Hokuriku); coverage holes in Hokkaido and Tohoku. I have not run the experiments that would separate these. An uncommitted rework of the curve builder is in the working tree and is not assessed here.

### 3.8 The strategy on top (Strategy tab)

- Value was overstated by using one-way efficiency in the spread while booking volumes at round-trip efficiency. (Checked in `lib/bos-strategy.ts`.) **Corrected in this change.**
- The anonymous demo battery had 8,000 MWh of usable room instead of 80 MWh because state-of-charge limits were passed as 10 and 90 instead of 0.10 and 0.90: it charged 470 MWh a day into a 100 MWh battery. (Measured on the running server.) **Corrected in this change.** With both corrections the demo battery's displayed value falls by 68% (realised profile) and 75% (forecast), and the reported intrinsic value now equals the cash flow of the schedule.
- The "extrinsic" add-on values each spread as an at-the-money option whose time to expiry is the gap between the two legs, applied to a standard deviation that is already a terminal one, and is added to the intrinsic value. Once the bids are in, a day-ahead schedule has no optionality to exercise, so this term has no trade behind it. (Checked; judgment.)
- Pairs are chosen greedily, capped at 80, not solved exactly.
- Inputs: the 1 May forecast, or a 28-day average profile bucketed on UTC weekdays.

### 3.9 What holds

The LSM engine reproduces the published benchmark. The regime model is a reasonable description of spikes and drops once it is run causally with fixed parameters. The basket-of-spreads idea is the right frame for a day-ahead battery: its intrinsic part is exactly a linear programme, which is what the tracker solves.

## 4. What a forecaster for this strategy must do

1. **One target.** The 48 half-hourly day-ahead prices for delivery day D (JST), issued by 09:30 JST on D-1.
2. **Only published inputs.** Prices through D-1, weather forecasts for D, calendar in JST, the grid operators' own demand forecasts, fuel and FX as of D-1. Stamp every input with its publication time and refuse anything later than the cut-off.
3. **History.** At least two years. Prices and demand for three years are about 100 MB; retention should be spent on forecast paths and stack curves instead.
4. **Honest baselines, same sample.** Same slot yesterday, same slot last week, a day-type profile, and LEAR. Score every candidate on the same origins, at least 60 distinct days, rolling forward.
5. **Metrics that match the use.** Error relative to the naive forecast (rMAE) with a Diebold–Mariano test, and the one that pays: **capture ratio**, the net PnL of the schedule chosen on the forecast divided by the net PnL of the schedule chosen with perfect foresight, for the same battery and costs. A battery earns on the shape of the day, not the level, and a forecast can have a poor RMSE and a good capture ratio or the reverse.
6. **If paths are needed**, build them from a model of forecast errors that is checked for calibration (coverage of the 50% and 90% bands, pinball loss, CRPS), with one decision per day, not per half-hour.
7. **Reproducible.** Seeds, normalisation constants and feature list saved with the weights; weights in durable storage.
8. **Promotion on live evidence.** A candidate runs as its own book in the tracker next to the baseline book and is promoted only if it wins over at least 60 settled days. A failed candidate never displaces the model in service.

## 5. What the tracker uses instead

The tracker's forecast for day D is a profile built from prices already published at decision time. It needs no model artefact, runs in milliseconds and can be recomputed exactly from the stored prices, which is what "calculated deterministically" requires. The choice among profile methods was made by a study on the stored history before any position was taken; that study is analysis only and nothing from it is written to the tracker's tables. Its result is in the appendix.

## 6. Order of work

1. Stop the silent failures and the stale forecast on screen (efficiency review, A1–A5).
2. Fix retention and the ingest windows so history accumulates.
3. Re-aim the forecaster at the day-ahead decision (section 4, items 1–2) and replace the gate (items 4–5). A LEAR baseline is a day's work and will probably beat the current network.
4. Fix the stack model's bias with interconnector flows and current fuel prices before feeding it to anything.
5. Only then revisit the network, the paths and the LSM coupling.
6. Retire or re-derive the Strategy tab's extrinsic term. (Its two arithmetic errors, efficiency and state-of-charge units, are corrected in this change.)

## Not determined

Whether the VLSTM architecture could beat LEAR with clean data (untestable until 2 and 3 are done). How much of the stack error each suspected cause explains. Whether intraday trading would add enough value to justify modelling it.

## Appendix: the study that chose the tracker's forecast

Run on 2026-12-16 with `cd apps/worker && .venv/bin/python -m tracker.study`. It reads the stored day-ahead prices, writes a Markdown file and nothing else: no row of it is in the tracker's tables.

**Set-up.** The stored history is 88 complete days per area (2026-09-18 to 2026-12-14). Each candidate needs 28 earlier days, which leaves 60 evaluation days per area (2026-10-16 to 2026-12-14), 540 area-days in all. For every area-day and every candidate, the schedule was built exactly as the live tick builds it (same battery, same linear programme, decided one minute before the gate), settled on the realised area prices with the tracker's costs, and compared with the perfect-foresight schedule for the same day.

**Candidates.** `naive_d1` is yesterday's prices. `recent_mean` is the mean of the last k days per half-hour. `weekday_slot_mean` is the mean of the same weekday over 28 days. `daytype_mean` is the mean of the last k days of the same day type (weekday, Saturday, Sunday or holiday).

**Pooled over the nine areas**

| Method | MAE ¥/kWh | RMSE ¥/kWh | Mean daily net ¥ | Capture | Days with net > 0 | Gain over `naive_d1` ¥ (SE) | Gap to the best ¥ (SE) |
|---|---:|---:|---:|---:|---:|---:|---:|
| `naive_d1` | 6.06 | 9.14 | 603,684 | 0.369 | 71% | — | −417,056 (71,610) |
| `recent_mean` k=3 | 6.09 | 8.52 | 830,000 | 0.507 | 79% | 226,316 (60,836) | −190,740 (37,866) |
| `recent_mean` k=7 | 5.94 | 8.03 | 956,265 | 0.584 | 83% | 352,581 (70,623) | −64,475 (29,333) |
| `weekday_slot_mean` 28d | 7.59 | 9.70 | 938,088 | 0.573 | 86% | 334,404 (73,815) | −82,652 (35,066) |
| `daytype_mean` k=3 | 6.26 | 8.53 | 948,961 | 0.580 | 83% | 345,276 (67,072) | −71,780 (22,078) |
| **`daytype_mean` k=5** | 6.21 | 8.24 | **1,020,740** | **0.623** | 85% | 417,056 (71,610) | — |
| `daytype_mean` k=7 | 6.48 | 8.52 | 1,000,188 | 0.611 | 85% | 396,504 (72,013) | −20,552 (13,651) |
| `daytype_mean` k=10 | 6.69 | 8.71 | 1,013,562 | 0.619 | 85% | 409,878 (71,709) | −7,178 (18,132) |

Money is per book (50 MW / 100 MWh) per day. Capture is net PnL divided by the perfect-foresight net PnL. Standard errors are clustered by delivery day: the nine areas of one day are averaged first, because they move together.

**The selected method by area**

| Area | Capture, `naive_d1` | Capture, `daytype_mean` k=5 | Mean daily net ¥ | Gain over `naive_d1` ¥ (SE) | Days with net > 0 |
|---|---:|---:|---:|---:|---:|
| Tokyo | 0.316 | 0.572 | 577,831 | 258,770 (87,732) | 82% |
| Hokkaido | 0.263 | 0.555 | 1,156,484 | 609,449 (98,815) | 88% |
| Tohoku | 0.454 | 0.705 | 1,178,709 | 419,300 (106,708) | 83% |
| Chubu | 0.330 | 0.631 | 661,491 | 315,632 (89,394) | 75% |
| Hokuriku | 0.316 | 0.527 | 872,947 | 350,219 (104,823) | 83% |
| Kansai | 0.325 | 0.535 | 863,003 | 338,636 (106,250) | 83% |
| Chugoku | 0.395 | 0.683 | 1,249,690 | 527,401 (107,538) | 92% |
| Shikoku | 0.374 | 0.616 | 1,209,430 | 475,792 (121,201) | 87% |
| Kyushu | 0.516 | 0.762 | 1,417,076 | 458,304 (102,990) | 95% |

**What the study supports**

1. Averaging several days beats using yesterday alone. Every averaging method is ahead of `naive_d1` by 3.7 to 5.8 standard errors pooled, and the selected method is ahead in all nine areas.
2. Price error does not rank the methods by money. `weekday_slot_mean` has the worst MAE and RMSE of the eight and the fourth-best PnL; `recent_mean` k=3 has nearly the best MAE and the second-worst PnL. This is the measured case for section 4, item 5: gate a forecaster on capture ratio, not on RMSE.
3. The selection rule was fixed before the run: the highest pooled mean daily net, and among methods within one standard error of it the simplest. That gives `daytype_mean` with k = 5.

**What it does not support**

- A ranking among `daytype_mean` k = 5, 7 and 10. They are within about one standard error of each other. k = 5 is best in five areas (Tokyo, Tohoku, Hokuriku, Chugoku, Kyushu), k = 10 in three (Hokkaido, Kansai, Shikoku) and `weekday_slot_mean` in one (Chubu).
- The level of ¥1.02 million a day (about ¥7,450 per kW-year). It is the best of eight methods on the sample that chose it, so it is biased upwards, and the sample is 60 days of one autumn and early winter. No summer, no spring, no fuel-price regime other than the present one.
- Any claim about live results. The tracker's own record, which starts empty, is the only unbiased measure. The study's numbers are not shown on the Tracker tab.

Retention keeps about three months of prices today, so the study cannot be extended backwards. Fixing retention (efficiency review, B2) is what would let it be repeated on a full year.

