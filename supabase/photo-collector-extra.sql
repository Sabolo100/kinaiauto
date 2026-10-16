-- NOTE: folded into supabase/data-refresh-tools.sql (section 7b) — running that file is enough.
-- ════════════════════════════════════════════════════════════════════════════
-- Photo collector — additive extras on top of supabase/data-refresh-tools.sql.
-- Run once as the DB owner (idempotent):
--   psql "$DATABASE_URL_ADMIN" -v ON_ERROR_STOP=1 -f supabase/photo-collector-extra.sql
--
-- photo_worker_heartbeats: the local Playwright worker (npm run photo-worker)
-- upserts a row every poll, so the CMS can show "worker online / offline" even
-- while no job is running. Optional: the worker and the CMS both tolerate the
-- table being absent (they just can't show the idle heartbeat).
-- ════════════════════════════════════════════════════════════════════════════
begin;

create table if not exists photo_worker_heartbeats (
  worker       text primary key,            -- "<hostname>:<pid>"
  last_seen    timestamptz not null default now(),
  current_job  uuid,
  started_at   timestamptz not null default now(),
  info         jsonb not null default '{}'::jsonb
);

-- review gallery + import queries
create index if not exists ix_photo_candidates_job_created on photo_candidates (job_id, created_at);

grant select, insert, update, delete on photo_worker_heartbeats to kinaiauto_rw;

commit;
