// Price-list tool — read models for the CMS brand table / brand panel (server-only).
import "server-only";
import { db } from "@/lib/db";

export type BrandOverview = {
  id: string;
  name: string;
  slug: string;
  importer_site: string | null;
  models: number;
  sources: number;
  last_checked: string | null;
  last_snapshot: { id: string; status: string; fetched_at: string; error: string | null } | null;
  to_review: number;
  pending_items: number;
};

export async function brandsOverview(): Promise<BrandOverview[]> {
  const sql = db();
  return sql<BrandOverview[]>`
    select b.id, b.name, b.slug, b.importer_site,
           (select count(*)::int from models m where m.brand_id = b.id and m.archived_at is null) as models,
           (select count(*)::int from price_sources s where s.brand_id = b.id and s.is_active) as sources,
           (select max(s.last_checked_at) from price_sources s where s.brand_id = b.id) as last_checked,
           (select json_build_object('id', x.id, 'status', x.status, 'fetched_at', x.fetched_at, 'error', x.error)
              from price_list_snapshots x where x.brand_id = b.id order by x.fetched_at desc limit 1) as last_snapshot,
           (select count(*)::int from price_list_snapshots x where x.brand_id = b.id and x.status = 'parsed') as to_review,
           (select count(*)::int from price_list_items i join price_list_snapshots x on x.id = i.snapshot_id
             where x.brand_id = b.id and x.status = 'parsed' and i.decision = 'pending' and i.model_id is not null) as pending_items
      from brands b
     where b.is_active and b.archived_at is null
     order by b.sort_order, b.name`;
}

export type SourceRow = {
  id: string; url: string; kind: string; label: string | null; is_active: boolean; found_by: string | null;
  last_checked_at: string | null; last_status: string | null; last_error: string | null; created_at: string;
};
export type SnapshotListRow = {
  id: string; source_id: string | null; document_url: string; title: string | null; valid_from: string | null;
  status: string; error: string | null; fetched_at: string; applied_at: string | null; storage_path: string | null;
  items: number; matched: number; pending: number; same_as: string | null;
};

export async function brandDetail(brandId: string) {
  const sql = db();
  const [brand] = await sql<{ id: string; name: string; slug: string; importer_site: string | null }[]>`
    select id, name, slug, importer_site from brands where id = ${brandId}`;
  if (!brand) return null;
  const sources = await sql<SourceRow[]>`
    select id, url, kind, label, is_active, found_by, last_checked_at, last_status, last_error, created_at
      from price_sources where brand_id = ${brandId}
     order by is_active desc, last_status = 'parsed' desc, created_at`;
  const snapshots = await sql<SnapshotListRow[]>`
    select s.id, s.source_id, s.document_url, s.parsed #>> '{document,title}' as title,
           s.parsed #>> '{document,valid_from}' as valid_from, s.parsed ->> 'same_as' as same_as,
           s.status, s.error, s.fetched_at, s.applied_at, s.storage_path,
           count(i.id)::int as items, count(i.model_id)::int as matched,
           count(i.id) filter (where i.decision = 'pending' and i.model_id is not null)::int as pending
      from price_list_snapshots s left join price_list_items i on i.snapshot_id = s.id
     where s.brand_id = ${brandId}
     group by s.id
     order by s.fetched_at desc
     limit 60`;
  // models not covered by any current (latest-per-source, parsed/applied) snapshot
  const covered = await sql<{ model_id: string }[]>`
    with latest as (
      select distinct on (coalesce(s.source_id::text, s.document_url))
             case when s.status = 'unchanged' then (s.parsed ->> 'same_as')::uuid else s.id end as sid, s.status
        from price_list_snapshots s left join price_sources ps on ps.id = s.source_id
       where s.brand_id = ${brandId} and (ps.id is null or ps.is_active) and s.fetched_at > now() - interval '180 days'
       order by coalesce(s.source_id::text, s.document_url), s.fetched_at desc)
    select distinct i.model_id from price_list_items i join latest l on l.sid = i.snapshot_id
     where l.status in ('parsed','applied','unchanged') and i.model_id is not null`;
  const models = await sql<{ id: string; name: string; is_available: boolean }[]>`
    select id, name, is_available from models where brand_id = ${brandId} and archived_at is null order by name`;
  const cov = new Set(covered.map((c) => c.model_id));
  const parsedAny = snapshots.some((s) => ["parsed", "applied", "unchanged"].includes(s.status));
  return {
    brand,
    sources,
    snapshots,
    uncovered: parsedAny ? models.filter((m) => !cov.has(m.id)) : [],
  };
}
