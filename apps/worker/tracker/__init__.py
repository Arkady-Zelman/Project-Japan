"""Forward-only paper-trading ledger for a day-ahead battery strategy on JEPX.

Each morning before the 10:00 JST gate the tracker fixes a charge/discharge
schedule for the next delivery day from a causal price forecast; after the day
has ended it settles that schedule against the published area prices.
Nothing is ever back-filled: a position may only be written while
`now < gate_closure(delivery_date)` (see `tracker.positions`).

Pure modules (no I/O): calendar, models, forecast, optimize, settle, stats,
positions. Database side: store, tick. Analysis only: study.
"""
