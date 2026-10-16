// Photo collector — server-side job queries (CMS API + worker CLI).
import "server-only";
import { db, jsonb } from "@/lib/db";
import { assertPublicUrl } from "./net-safety";
import {
  checkSourceUrlList,
  clampOptions,
  PHOTO_KINDS,
  STALE_RUNNING_MINUTES,
  type CandidateRow,
  type JobListRow,
  type JobOptions,
  type JobRow,
} from "./shared";

export class InputError extends Error {
  name = "InputError";
}

export type EnqueueInput = {
  brandId?: string | null;
  brandName?: string | null;
  modelId?: string | null;
  modelName?: string | null;
  urls: string[] | string;
  options?: Partial<Record<keyof JobOptions, unknown>>;
};

/** Validate + insert a queued crawl job. Throws InputError with a Hungarian message on bad input. */
export async function enqueueJob(input: EnqueueInput): Promise<JobRow> {
  const sql = db();
  const text = Array.isArray(input.urls) ? input.urls.join("\n") : input.urls ?? "";
  const { urls, errors } = checkSourceUrlList(text);
  if (errors.length) throw new InputError(errors.map((e) => `${e.input}: ${e.error}`).join("\n"));
  if (urls.length === 0) throw new InputError("Adj meg legalább egy forrás URL-t.");
  if (urls.length > 20) throw new InputError("Legfeljebb 20 forrás URL adható meg egy futásban.");
  for (const u of urls) {
    try {
      await assertPublicUrl(u);
    } catch (e) {
      throw new InputError(`${u}: ${(e as Error).message}`);
    }
  }

  let brandId = input.brandId || null;
  let modelId = input.modelId || null;
  let brandName = (input.brandName ?? "").trim();
  let modelName = (input.modelName ?? "").trim();

  if (modelId) {
    const [m] = await sql<{ id: string; name: string; brand_id: string; brand_name: string }[]>`
      select m.id, m.name, m.brand_id, b.name as brand_name
      from models m join brands b on b.id = m.brand_id where m.id = ${modelId}`;
    if (!m) throw new InputError("A kiválasztott modell nem található.");
    brandId = m.brand_id;
    brandName = m.brand_name;
    modelName = m.name;
  } else if (brandId) {
    const [b] = await sql<{ name: string }[]>`select name from brands where id = ${brandId}`;
    if (!b) throw new InputError("A kiválasztott márka nem található.");
    brandName = b.name;
  } else if (brandName) {
    // free-text brand: link it if the name matches an existing brand
    const [b] = await sql<{ id: string; name: string }[]>`
      select id, name from brands where lower(name) = lower(${brandName}) limit 1`;
    if (b) {
      brandId = b.id;
      brandName = b.name;
    }
  }
  if (!brandName) throw new InputError("Add meg a márkát.");
  if (!modelName) throw new InputError("Add meg a modellt.");
  if (!modelId && brandId) {
    const [m] = await sql<{ id: string; name: string }[]>`
      select id, name from models where brand_id = ${brandId} and lower(name) = lower(${modelName}) limit 1`;
    if (m) {
      modelId = m.id;
      modelName = m.name;
    }
  }

  const options = clampOptions(input.options ?? {});
  const [job] = await sql<JobRow[]>`
    insert into photo_crawl_jobs (brand_id, model_id, brand_name, model_name, source_urls, options, status, progress)
    values (${brandId}, ${modelId}, ${brandName.slice(0, 120)}, ${modelName.slice(0, 160)},
            ${jsonb(urls)}, ${jsonb(options)}, 'queued', ${jsonb({})})
    returning *`;
  return job;
}

export async function listJobs(limit = 60): Promise<JobListRow[]> {
  const sql = db();
  return sql<JobListRow[]>`
    select j.*,
           m.slug as model_slug, b.slug as brand_slug,
           coalesce(c.n_total, 0)::int    as n_total,
           coalesce(c.n_selected, 0)::int as n_selected,
           coalesce(c.n_review, 0)::int   as n_review,
           coalesce(c.n_rejected, 0)::int as n_rejected,
           coalesce(c.n_imported, 0)::int as n_imported
    from photo_crawl_jobs j
    left join models m on m.id = j.model_id
    left join brands b on b.id = j.brand_id
    left join lateral (
      select count(*) as n_total,
             count(*) filter (where coalesce(case decision when 'keep' then 'selected' when 'reject' then 'rejected' end, auto_status) = 'selected') as n_selected,
             count(*) filter (where decision is null and auto_status = 'needs_review') as n_review,
             count(*) filter (where coalesce(case decision when 'keep' then 'selected' when 'reject' then 'rejected' end, auto_status) = 'rejected') as n_rejected,
             count(*) filter (where imported_photo_id is not null) as n_imported
      from photo_candidates pc where pc.job_id = j.id
    ) c on true
    order by j.created_at desc
    limit ${limit}`;
}

export async function getJob(id: string): Promise<(JobRow & { model_slug: string | null; brand_slug: string | null }) | null> {
  const sql = db();
  const [job] = await sql<(JobRow & { model_slug: string | null; brand_slug: string | null })[]>`
    select j.*, m.slug as model_slug, b.slug as brand_slug
    from photo_crawl_jobs j
    left join models m on m.id = j.model_id
    left join brands b on b.id = j.brand_id
    where j.id = ${id}`;
  return job ?? null;
}

export async function getCandidates(jobId: string): Promise<CandidateRow[]> {
  const sql = db();
  return sql<CandidateRow[]>`
    select pc.*, mp.storage_path as imported_path
    from photo_candidates pc
    left join model_photos mp on mp.id = pc.imported_photo_id
    where pc.job_id = ${jobId}
    order by pc.score desc nulls last, pc.created_at asc`;
}

/** Re-queue a failed job or one stuck in 'running' (no heartbeat for STALE_RUNNING_MINUTES). */
export async function requeueJob(id: string): Promise<JobRow> {
  const sql = db();
  const [row] = await sql<JobRow[]>`
    update photo_crawl_jobs
    set status = 'queued', error = null, worker = null, started_at = null, finished_at = null,
        progress = ${jsonb({ message: "újra sorba állítva" })}, updated_at = now()
    where id = ${id}
      and (status in ('error', 'cancelled')
           or (status = 'running' and updated_at < now() - make_interval(mins => ${STALE_RUNNING_MINUTES})))
    returning *`;
  if (!row) throw new InputError("Csak hibás, megszakított vagy 30 percnél régebben elakadt futás állítható újra sorba.");
  return row;
}

export async function cancelJob(id: string): Promise<JobRow> {
  const sql = db();
  const [row] = await sql<JobRow[]>`
    update photo_crawl_jobs set status = 'cancelled', finished_at = now(), updated_at = now()
    where id = ${id} and status = 'queued' returning *`;
  if (!row) throw new InputError("Csak várakozó (queued) futás vonható vissza.");
  return row;
}

/** Link a (free-text) job to an existing CMS model before import. */
export async function assignModel(jobId: string, modelId: string): Promise<JobRow> {
  const sql = db();
  const [m] = await sql<{ id: string; brand_id: string }[]>`select id, brand_id from models where id = ${modelId}`;
  if (!m) throw new InputError("A modell nem található.");
  const [row] = await sql<JobRow[]>`
    update photo_crawl_jobs set model_id = ${m.id}, brand_id = ${m.brand_id}, updated_at = now()
    where id = ${jobId} returning *`;
  if (!row) throw new InputError("A futás nem található.");
  return row;
}

export type WeakModel = {
  model_id: string;
  model: string;
  model_slug: string;
  brand_id: string;
  brand: string;
  source_url: string | null;
  importer_site: string | null;
  photo_count: number;
  kinds: string[];
  has_primary: boolean;
  problems: string[];
};

/** Active models whose photo set looks weak: < 6 photos, no interior/dashboard, no exterior, or no cover. */
export async function weakModels(): Promise<WeakModel[]> {
  const sql = db();
  const rows = await sql<Omit<WeakModel, "problems">[]>`
    select m.id as model_id, m.name as model, m.slug as model_slug, b.id as brand_id, b.name as brand,
           m.source_url, b.importer_site,
           count(p.id)::int as photo_count,
           coalesce(array_agg(distinct p.kind) filter (where p.kind is not null), '{}') as kinds,
           coalesce(bool_or(p.is_primary), false) as has_primary
    from models m
    join brands b on b.id = m.brand_id
    left join model_photos p on p.model_id = m.id
    where m.archived_at is null and b.archived_at is null
    group by m.id, b.id
    order by b.sort_order, b.name, m.name`;
  const out: WeakModel[] = [];
  for (const r of rows) {
    const problems: string[] = [];
    if (r.photo_count < 6) problems.push(`csak ${r.photo_count} fotó`);
    if (!r.kinds.some((k) => k === "interior" || k === "dashboard")) problems.push("nincs belső/műszerfal");
    if (!r.kinds.some((k) => k === "exterior" || k === "hero" || k === "rear")) problems.push("nincs külső");
    if (!r.has_primary) problems.push("nincs borítókép");
    if (problems.length) out.push({ ...r, problems });
  }
  return out;
}

export type WorkerBeat = { worker: string; last_seen: string; current_job: string | null; seconds_ago: number };

/** Most recent worker heartbeats (table from supabase/photo-collector-extra.sql; [] if absent). */
export async function workerHeartbeats(): Promise<WorkerBeat[]> {
  try {
    return await db()<WorkerBeat[]>`
      select worker, last_seen, current_job,
             extract(epoch from (now() - last_seen))::int as seconds_ago
      from photo_worker_heartbeats
      where last_seen > now() - interval '1 day'
      order by last_seen desc limit 5`;
  } catch {
    return [];
  }
}

export type CandidatePatch = {
  decision?: "keep" | "reject" | null;
  kind?: string | null;
  is_primary?: boolean;
};

/** Review edits (single or bulk). Ids must belong to the job; at most one primary per job. */
export async function updateCandidates(jobId: string, ids: string[], patch: CandidatePatch): Promise<number> {
  const sql = db();
  const clean = [...new Set(ids.filter((x) => typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x)))];
  if (clean.length === 0) throw new InputError("Nincs kijelölt kép.");
  if (clean.length > 1000) throw new InputError("Túl sok kép egyszerre.");
  const set: Record<string, unknown> = {};
  if (patch.decision !== undefined) {
    if (patch.decision !== null && patch.decision !== "keep" && patch.decision !== "reject") throw new InputError("Érvénytelen döntés.");
    set.decision = patch.decision;
  }
  if (patch.kind !== undefined) {
    if (patch.kind !== null && !(PHOTO_KINDS as readonly string[]).includes(patch.kind)) throw new InputError("Érvénytelen kategória.");
    set.kind = patch.kind;
  }
  if (patch.is_primary !== undefined) {
    if (patch.is_primary && clean.length !== 1) throw new InputError("Borítóképnek csak egy kép jelölhető.");
    set.is_primary = Boolean(patch.is_primary);
  }
  if (Object.keys(set).length === 0) throw new InputError("Nincs módosítandó mező.");
  return sql.begin(async (tx) => {
    if (set.is_primary === true) {
      await tx`update photo_candidates set is_primary = false where job_id = ${jobId} and is_primary = true`;
    }
    const res = await tx`
      update photo_candidates set ${tx(set)}
      where job_id = ${jobId} and id in ${tx(clean)} and imported_photo_id is null`;
    return res.count;
  }) as Promise<number>;
}
