-- 009_asset_map.sql
-- Asset map (dashboard "Assets" tab): every generation and storage asset in
-- Japan with its live state, plus LNG import terminals.
-- Source of truth: BUILD_SPEC.md §18 (amendment 2026-12-17, pending operator sign-off).
--
-- The map is served from one pre-built document (AssetMapSnapshot, see
-- apps/web/src/lib/assetmap/types.ts) that the worker rebuilds every 30
-- minutes. It is stored gzip-compressed: the document is about 4.6 MB of JSON
-- for 11,000 assets and 0.25 MB compressed, and nothing queries inside it, so a
-- jsonb column would cost 18 times the write volume and read egress for no
-- benefit. What SQL users and the AI analyst need is in `summary`.

-- ------------------------------------------------------------
-- The served document. One row, replaced in place.
-- ------------------------------------------------------------
create table if not exists asset_map_snapshots (
  id text primary key check (id = 'latest'),
  generated_at timestamptz not null,            -- when the worker built the document
  schema_version int not null,                  -- AssetMapSnapshot.schema_version
  payload_gz bytea not null,                    -- gzip of the document's UTF-8 JSON
  payload_bytes int not null check (payload_bytes > 0),   -- size before compression
  summary jsonb not null,                       -- per-area output, LNG national figures, coverage
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- Upstream reads the worker re-uses between refreshes, so the 30-minute job
-- does not download slow-changing sources (plant registry, outage file) again
-- on every run. Worker-only: no read policy.
-- ------------------------------------------------------------
create table if not exists asset_map_source_cache (
  key text primary key,                         -- e.g. 'gem_registry', 'hjks_outages_csv'
  fetched_at timestamptz not null,
  payload_gz bytea not null,
  payload_bytes int not null check (payload_bytes >= 0)
);

-- ------------------------------------------------------------
-- Weekly LNG stock held by the large power utilities, as published by METI.
-- The PDF only carries the latest ten weeks or so; this table keeps the
-- history.
-- ------------------------------------------------------------
create table if not exists lng_stock_weekly (
  week_ending date primary key,
  stock_tonnes numeric(12,0) not null check (stock_tonnes >= 0),
  source_published date,                        -- publication date printed on the PDF
  first_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- RLS: read-only for signed-in users; writes are service-role only (Modal).
-- The AI analyst's role reads the summary and the stock series but not the
-- compressed document, which is opaque to SQL.
-- ------------------------------------------------------------
alter table asset_map_snapshots enable row level security;
alter table asset_map_source_cache enable row level security;
alter table lng_stock_weekly enable row level security;

drop policy if exists "auth_read_asset_map_snapshots" on asset_map_snapshots;
create policy "auth_read_asset_map_snapshots" on asset_map_snapshots
  for select to authenticated using (true);
drop policy if exists "agent_read_asset_map_snapshots" on asset_map_snapshots;
create policy "agent_read_asset_map_snapshots" on asset_map_snapshots
  for select to agent_readonly using (true);

drop policy if exists "auth_read_lng_stock_weekly" on lng_stock_weekly;
create policy "auth_read_lng_stock_weekly" on lng_stock_weekly
  for select to authenticated using (true);
drop policy if exists "agent_read_lng_stock_weekly" on lng_stock_weekly;
create policy "agent_read_lng_stock_weekly" on lng_stock_weekly
  for select to agent_readonly using (true);

revoke all on asset_map_snapshots from agent_readonly;
grant select (id, generated_at, schema_version, payload_bytes, summary, updated_at)
  on asset_map_snapshots to agent_readonly;
revoke all on asset_map_source_cache from agent_readonly, anon, authenticated;
