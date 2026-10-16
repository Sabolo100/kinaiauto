-- ════════════════════════════════════════════════════════════════════════════
-- Data refresh tooling (2026-10): history / audit log, price-list tool, dealer
-- updater, photo collector, model-discovery v2.
--
-- Run ONCE as the database owner (postgres) — the app roles cannot run DDL:
--   psql "$DATABASE_URL_ADMIN" -v ON_ERROR_STOP=1 -f supabase/data-refresh-tools.sql
-- Idempotent: safe to re-run.
--
-- Principle: NO DATA LOSS. Every UPDATE/DELETE on the core tables is written to
-- data_change_log (old + new values of the changed fields), price changes get a
-- dedicated time series (model_price_history), things that disappear from the
-- market are archived (archived_at), never deleted.
-- ════════════════════════════════════════════════════════════════════════════
begin;

-- ─── 1. Generic change log ───────────────────────────────────────────────────
create table if not exists data_change_log (
  id             bigserial primary key,
  table_name     text not null,
  row_id         uuid,
  op             text not null check (op in ('INSERT','UPDATE','DELETE')),
  changed_fields text[],
  old_values     jsonb,
  new_values     jsonb,
  -- set by the app per transaction: select set_config('app.change_source','price-list',true)
  change_source  text,
  changed_at     timestamptz not null default now()
);
create index if not exists ix_data_change_log_row on data_change_log (table_name, row_id, changed_at desc);
create index if not exists ix_data_change_log_time on data_change_log (changed_at desc);

create or replace function log_data_change() returns trigger
language plpgsql as $$
declare
  o jsonb; n jsonb; k text;
  oc jsonb := '{}'::jsonb; nc jsonb := '{}'::jsonb; fields text[] := '{}';
  src text := coalesce(nullif(current_setting('app.change_source', true), ''), 'db:' || current_user);
begin
  if TG_OP = 'INSERT' then
    insert into data_change_log (table_name, row_id, op, new_values, change_source)
    values (TG_TABLE_NAME, NEW.id, 'INSERT', to_jsonb(NEW), src);
    return NEW;
  elsif TG_OP = 'DELETE' then
    insert into data_change_log (table_name, row_id, op, old_values, change_source)
    values (TG_TABLE_NAME, OLD.id, 'DELETE', to_jsonb(OLD), src);
    return OLD;
  end if;
  o := to_jsonb(OLD); n := to_jsonb(NEW);
  for k in select jsonb_object_keys(n) loop
    if k = 'updated_at' then continue; end if;
    if (o -> k) is distinct from (n -> k) then
      fields := fields || k;
      oc := oc || jsonb_build_object(k, o -> k);
      nc := nc || jsonb_build_object(k, n -> k);
    end if;
  end loop;
  if coalesce(array_length(fields, 1), 0) = 0 then return NEW; end if;
  insert into data_change_log (table_name, row_id, op, changed_fields, old_values, new_values, change_source)
  values (TG_TABLE_NAME, NEW.id, 'UPDATE', fields, oc, nc, src);
  return NEW;
end $$;

do $$
declare t text;
begin
  foreach t in array array['brands','models','model_engine_options','model_trims','model_photos','dealers','dealer_contacts'] loop
    execute format('drop trigger if exists trg_%1$s_changelog on %1$I', t);
    execute format('create trigger trg_%1$s_changelog after insert or update or delete on %1$I
                    for each row execute function log_data_change()', t);
  end loop;
end $$;

-- ─── 2. Price history (time series of the model-level price band) ────────────
create table if not exists model_price_history (
  id             bigserial primary key,
  model_id       uuid not null references models(id),   -- no cascade: history outlives edits
  price_min_m_ft numeric,
  price_max_m_ft numeric,
  valid_from     timestamptz not null default now(),
  valid_to       timestamptz,                           -- null = current price
  change_source  text,
  source_url     text,
  note           text,
  created_at     timestamptz not null default now()
);
create index if not exists ix_model_price_history_model on model_price_history (model_id, valid_from desc);

create or replace function track_model_price() returns trigger
language plpgsql as $$
begin
  if TG_OP = 'UPDATE'
     and OLD.price_min_m_ft is not distinct from NEW.price_min_m_ft
     and OLD.price_max_m_ft is not distinct from NEW.price_max_m_ft then
    return NEW;
  end if;
  update model_price_history set valid_to = now()
   where model_id = NEW.id and valid_to is null;
  if NEW.price_min_m_ft is not null or NEW.price_max_m_ft is not null then
    insert into model_price_history (model_id, price_min_m_ft, price_max_m_ft, change_source, source_url, note)
    values (NEW.id, NEW.price_min_m_ft, NEW.price_max_m_ft,
            coalesce(nullif(current_setting('app.change_source', true), ''), 'db:' || current_user),
            nullif(current_setting('app.price_source_url', true), ''),
            nullif(current_setting('app.price_note', true), ''));
  end if;
  return NEW;
end $$;

drop trigger if exists trg_models_price_history on models;
create trigger trg_models_price_history after insert or update of price_min_m_ft, price_max_m_ft on models
  for each row execute function track_model_price();

-- Seed: the prices collected in spring become the first (open) history entry.
insert into model_price_history (model_id, price_min_m_ft, price_max_m_ft, valid_from, change_source, source_url, note)
select m.id, m.price_min_m_ft, m.price_max_m_ft,
       coalesce(m.data_updated_at::timestamptz, m.created_at), 'seed', m.source_url,
       'Kiinduló ár (2026 tavaszi adatgyűjtés)'
  from models m
 where (m.price_min_m_ft is not null or m.price_max_m_ft is not null)
   and not exists (select 1 from model_price_history h where h.model_id = m.id);

-- ─── 3. Hidden models must really be hidden ──────────────────────────────────
-- The CMS checkbox says "Elérhető (publikusan látható)", but v_models only
-- filtered archived_at. New, not-yet-reviewed models are created with
-- is_available = false, so the view must honour it (v_brand_summary already does).
do $$
declare def text;
begin
  def := pg_get_viewdef('v_models'::regclass);
  if position('is_available)' in def) = 0 and position('AND m.is_available' in def) = 0 then
    if position('WHERE (m.archived_at IS NULL);' in def) = 0 then
      raise exception 'v_models: unexpected definition, patch by hand';
    end if;
    def := replace(def, 'WHERE (m.archived_at IS NULL);', 'WHERE ((m.archived_at IS NULL) AND m.is_available);');
    execute 'create or replace view v_models as ' || def;
  end if;
end $$;

-- ─── 4. Price-list tool ──────────────────────────────────────────────────────
create table if not exists price_sources (
  id              uuid primary key default gen_random_uuid(),
  brand_id        uuid not null references brands(id),
  url             text not null,
  kind            text not null default 'page' check (kind in ('pdf','page')),
  label           text,
  is_active       boolean not null default true,
  found_by        text,               -- 'crawl' | 'search' | 'manual'
  last_checked_at timestamptz,
  last_sha256     text,
  last_status     text,
  last_error      text,
  created_at      timestamptz not null default now(),
  unique (brand_id, url)
);

create table if not exists price_list_snapshots (
  id            uuid primary key default gen_random_uuid(),
  brand_id      uuid not null references brands(id),
  source_id     uuid references price_sources(id) on delete set null,
  source_url    text,                -- page where the document was found
  document_url  text not null,       -- the PDF / page actually parsed
  storage_path  text,                -- pdf-uploads/<key> copy of the PDF
  sha256        text,
  content_type  text,
  raw_text      text,
  parsed        jsonb,
  llm_model     text,
  status        text not null default 'fetched'
                check (status in ('fetched','parsed','unchanged','applied','error','dismissed')),
  error         text,
  fetched_at    timestamptz not null default now(),
  applied_at    timestamptz
);
create index if not exists ix_price_list_snapshots_brand on price_list_snapshots (brand_id, fetched_at desc);
create index if not exists ix_price_list_snapshots_sha on price_list_snapshots (sha256);

create table if not exists price_list_items (
  id                uuid primary key default gen_random_uuid(),
  snapshot_id       uuid not null references price_list_snapshots(id) on delete cascade,
  brand_id          uuid not null references brands(id),
  model_id          uuid references models(id),
  model_name_raw    text not null,
  variant           text,
  list_price_huf    bigint,
  promo_price_huf   bigint,
  price_note        text,
  match_confidence  text,             -- 'exact' | 'fuzzy' | 'none'
  decision          text not null default 'pending'
                    check (decision in ('pending','apply','ignore','applied')),
  created_at        timestamptz not null default now()
);
create index if not exists ix_price_list_items_snapshot on price_list_items (snapshot_id);

-- ─── 5. Dealer updater ───────────────────────────────────────────────────────
alter table dealers
  add column if not exists archived_at         timestamptz,
  add column if not exists missing_from_source boolean not null default false,
  add column if not exists verification_status text,          -- ok | warning | error
  add column if not exists validation_issues   jsonb not null default '[]'::jsonb,
  add column if not exists manual_override     jsonb not null default '{}'::jsonb,
  add column if not exists geocoded_at         timestamptz,
  add column if not exists geo_provider        text;

create table if not exists dealer_sources (
  id              uuid primary key default gen_random_uuid(),
  brand_id        uuid not null references brands(id),
  url             text not null,
  parser          text not null default 'llm'
                  check (parser in ('llm','single','json_api','browser','marker')),
  label           text,
  config          jsonb not null default '{}'::jsonb,
  expected_count  integer,
  is_active       boolean not null default true,
  last_run_at     timestamptz,
  last_status     text,
  last_error      text,
  last_hash       text,
  created_at      timestamptz not null default now(),
  unique (brand_id, url)
);

create table if not exists dealer_sync_runs (
  id          uuid primary key default gen_random_uuid(),
  status      text not null default 'running' check (status in ('running','done','error')),
  brand_ids   jsonb not null default '[]'::jsonb,
  stats       jsonb not null default '{}'::jsonb,
  error       text,
  started_at  timestamptz not null default now(),
  finished_at timestamptz
);

create table if not exists dealer_source_logs (
  id             bigserial primary key,
  run_id         uuid references dealer_sync_runs(id) on delete cascade,
  source_id      uuid references dealer_sources(id) on delete set null,
  brand_id       uuid references brands(id),
  url            text,
  parser         text,
  status         text not null,     -- ok | error | dynamic_source_needs_adapter | unchanged
  records_found  integer not null default 0,
  expected_count integer,
  content_hash   text,
  summary        text,
  error          text,
  created_at     timestamptz not null default now()
);
create index if not exists ix_dealer_source_logs_run on dealer_source_logs (run_id);

create table if not exists dealer_candidates (
  id          uuid primary key default gen_random_uuid(),
  run_id      uuid references dealer_sync_runs(id) on delete set null,
  source_id   uuid references dealer_sources(id) on delete set null,
  brand_id    uuid not null references brands(id),
  dealer_id   uuid references dealers(id),
  kind        text not null check (kind in ('new','update','missing','conflict','count_gap','parser_error')),
  payload     jsonb not null default '{}'::jsonb,   -- parsed dealer from the source
  diff        jsonb not null default '{}'::jsonb,   -- field -> {old,new}
  reason      text,
  status      text not null default 'pending'
              check (status in ('pending','accepted','merged','rejected','deferred')),
  created_at  timestamptz not null default now(),
  decided_at  timestamptz
);
create index if not exists ix_dealer_candidates_status on dealer_candidates (status, brand_id);

-- ─── 6. Photo collector ──────────────────────────────────────────────────────
alter table model_photos
  add column if not exists sha256          text,
  add column if not exists source_page_url text,
  add column if not exists original_url    text,
  add column if not exists crawl_job_id    uuid;
create index if not exists ix_model_photos_sha on model_photos (model_id, sha256);

create table if not exists photo_crawl_jobs (
  id           uuid primary key default gen_random_uuid(),
  brand_id     uuid references brands(id),
  model_id     uuid references models(id),
  brand_name   text not null,
  model_name   text not null,
  source_urls  jsonb not null default '[]'::jsonb,
  options      jsonb not null default '{}'::jsonb,
  status       text not null default 'queued'
               check (status in ('queued','running','done','partial','error','cancelled')),
  progress     jsonb not null default '{}'::jsonb,
  report       jsonb,
  error        text,
  worker       text,
  created_at   timestamptz not null default now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  updated_at   timestamptz not null default now()
);
create index if not exists ix_photo_crawl_jobs_status on photo_crawl_jobs (status, created_at);

create table if not exists photo_candidates (
  id                uuid primary key default gen_random_uuid(),
  job_id            uuid not null references photo_crawl_jobs(id) on delete cascade,
  staging_path      text not null,           -- car-photos/_staging/<job>/<file>
  file_name         text,
  sha256            text not null,
  phash             text,
  width             integer,
  height            integer,
  format            text,
  file_size_kb      integer,
  score             integer,
  auto_status       text not null check (auto_status in ('selected','needs_review','rejected')),
  rejection_reason  text,
  decision          text check (decision in ('keep','reject')),
  kind              text,                    -- model_photos.kind chosen by the editor
  kind_ai           text,                    -- AI suggestion
  is_primary        boolean not null default false,
  source_page_url   text,
  original_url      text,
  final_url         text,
  found_by          jsonb not null default '[]'::jsonb,
  variants          jsonb not null default '[]'::jsonb,
  imported_photo_id uuid,
  imported_at       timestamptz,
  created_at        timestamptz not null default now(),
  unique (job_id, sha256)
);
create index if not exists ix_photo_candidates_job on photo_candidates (job_id, auto_status);

-- ─── 7. Model discovery v2 ───────────────────────────────────────────────────
alter table discovered_models
  add column if not exists kind       text not null default 'new_model',  -- new_model | discontinued | new_brand
  add column if not exists model_id   uuid references models(id),          -- discontinued: which model
  add column if not exists provider   text,
  add column if not exists price_hint text,
  add column if not exists official_url text;
alter table discovered_models alter column brand_id drop not null;          -- new_brand rows have no brand yet
alter table model_discovery_jobs add column if not exists options jsonb not null default '{}'::jsonb;

-- ─── 7b. Extras (photo worker heartbeat, dealer source log payloads) ─────────
create table if not exists photo_worker_heartbeats (
  worker       text primary key,            -- "<hostname>:<pid>"
  last_seen    timestamptz not null default now(),
  current_job  uuid,
  started_at   timestamptz not null default now(),
  info         jsonb not null default '{}'::jsonb
);
create index if not exists ix_photo_candidates_job_created on photo_candidates (job_id, created_at);
alter table dealer_source_logs
  add column if not exists records  jsonb,
  add column if not exists warnings jsonb;
create index if not exists ix_dealer_candidates_identity
  on dealer_candidates (brand_id, kind, (payload ->> '_identity'));
create index if not exists ix_dealer_source_logs_source
  on dealer_source_logs (source_id, created_at desc);

-- ─── 8. Grants (app roles) ───────────────────────────────────────────────────
grant select, insert, update, delete on
  data_change_log, model_price_history, price_sources, price_list_snapshots, price_list_items,
  dealer_sources, dealer_sync_runs, dealer_source_logs, dealer_candidates,
  photo_crawl_jobs, photo_candidates, photo_worker_heartbeats
  to kinaiauto_rw;
grant usage, select on all sequences in schema public to kinaiauto_rw;
-- public site may show price history later
grant select on model_price_history, v_models to kinaiauto_ro;

commit;
