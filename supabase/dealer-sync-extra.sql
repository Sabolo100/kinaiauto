-- NOTE: folded into supabase/data-refresh-tools.sql (section 7b) — running that file is enough.
-- ════════════════════════════════════════════════════════════════════════════
-- Dealer updater ("Kereskedő-frissítés") — additive extras on top of
-- supabase/data-refresh-tools.sql section 5. Idempotent; run as the DB owner:
--   psql "$DATABASE_URL_ADMIN" -v ON_ERROR_STOP=1 -f supabase/dealer-sync-extra.sql
--
-- • dealer_source_logs.records : parsed records of the source (lets an
--   unchanged page skip the LLM on the next run, and shows what was parsed).
-- • dealer_source_logs.warnings: parser warnings (filtered hallucinations,
--   skipped service-only locations, …).
-- • expression index for the idempotent candidate upsert (payload->>'_identity').
-- The code works without this file too (records/warnings are then not stored).
-- ════════════════════════════════════════════════════════════════════════════
begin;

alter table dealer_source_logs
  add column if not exists records  jsonb,
  add column if not exists warnings jsonb;

create index if not exists ix_dealer_candidates_identity
  on dealer_candidates (brand_id, kind, (payload ->> '_identity'));

create index if not exists ix_dealer_source_logs_source
  on dealer_source_logs (source_id, created_at desc);

commit;
