// Photo collector — import reviewed candidates into the model's photo set.
// Effective-selected (decision 'keep', or auto 'selected' without a reject) →
// copy car-photos/_staging/<job>/<file> to the regular model-photo path
// (<brand-slug>/<model-slug>/<kind>-<timestamp>.<ext>, same as the CMS upload),
// insert model_photos with provenance inside withChangeSource("photo-collector").
// Idempotent per (model_id, sha256). Short chunks → client-driven loop.
import "server-only";
import { db } from "@/lib/db";
import { withChangeSource } from "@/lib/change-source";
import { downloadObject, removeObjects, uploadObject } from "@/lib/storage";
import { InputError } from "./jobs";
import { contentTypeForExt } from "./naming";
import { effectiveKind, KIND_ALT } from "./shared";

type Cand = {
  id: string;
  staging_path: string;
  sha256: string;
  width: number | null;
  height: number | null;
  kind: string | null;
  kind_ai: string | null;
  is_primary: boolean;
  source_page_url: string | null;
  original_url: string | null;
  score: number | null;
};

export type ImportResult = {
  imported: number;
  already: number;
  failed: number;
  remaining: number;
  /** candidates of this job imported so far (incl. earlier runs) */
  importedTotal: number;
  errors: string[];
  photos: { candidate_id: string; photo_id: string; storage_path: string; status: "imported" | "already" }[];
};

const EFFECTIVE_SELECTED = `(decision = 'keep' or (decision is null and auto_status = 'selected'))`;

/** "Jaecoo" + "Jaecoo 5" → "Jaecoo 5"; "BYD" + "Seal" → "BYD Seal". */
export function displayName(brand: string, model: string): string {
  return model.toLowerCase().startsWith(brand.toLowerCase()) ? model : `${brand} ${model}`;
}

let lastTs = 0;
function uniqueTs(): number {
  const now = Date.now();
  lastTs = now > lastTs ? now : lastTs + 1;
  return lastTs;
}

export async function importBatch(jobId: string, opts: { limit?: number } = {}): Promise<ImportResult> {
  const sql = db();
  const [job] = await sql<{ id: string; model_id: string | null }[]>`select id, model_id from photo_crawl_jobs where id = ${jobId}`;
  if (!job) throw new InputError("A futás nem található.");
  if (!job.model_id) throw new InputError("Importálás előtt rendeld a futást egy CMS modellhez.");
  const [model] = await sql<{ id: string; name: string; slug: string; brand_name: string; brand_slug: string }[]>`
    select m.id, m.name, m.slug, b.name as brand_name, b.slug as brand_slug
    from models m join brands b on b.id = m.brand_id where m.id = ${job.model_id}`;
  if (!model) throw new InputError("A hozzárendelt modell nem található.");

  const cands = await sql<Cand[]>`
    select id, staging_path, sha256, width, height, kind, kind_ai, is_primary, source_page_url, original_url, score
    from photo_candidates
    where job_id = ${jobId} and imported_photo_id is null and ${sql.unsafe(EFFECTIVE_SELECTED)}
    order by is_primary desc, score desc nulls last, created_at
    limit ${Math.max(1, Math.min(20, opts.limit ?? 4))}`;

  const res: ImportResult = { imported: 0, already: 0, failed: 0, remaining: 0, importedTotal: 0, errors: [], photos: [] };

  for (const c of cands) {
    // 1. fast idempotency check (same image already on this model)
    const [dup] = await sql<{ id: string; storage_path: string }[]>`
      select id, storage_path from model_photos where model_id = ${model.id} and sha256 = ${c.sha256} limit 1`;
    if (dup) {
      await sql`update photo_candidates set imported_photo_id = ${dup.id}, imported_at = now() where id = ${c.id}`;
      res.already++;
      res.photos.push({ candidate_id: c.id, photo_id: dup.id, storage_path: dup.storage_path, status: "already" });
      continue;
    }

    const kind = effectiveKind(c);
    const ext = (c.staging_path.split(".").pop() ?? "jpg").toLowerCase();
    const key = `${model.brand_slug}/${model.slug}/${kind}-${uniqueTs()}.${ext}`;
    try {
      const buf = await downloadObject("car-photos", c.staging_path);
      await uploadObject("car-photos", key, buf, contentTypeForExt(ext));
    } catch (e) {
      res.failed++;
      res.errors.push(`${c.staging_path.split("/").pop()}: ${(e as Error).message}`);
      continue;
    }

    try {
      const out = await withChangeSource(
        "photo-collector",
        async (tx) => {
          // serialise imports per model (parallel tabs / CLI) and re-check under the lock
          await tx`select pg_advisory_xact_lock(hashtext(${`model_photos:${model.id}`}))`;
          const [again] = await tx<{ id: string; storage_path: string }[]>`
            select id, storage_path from model_photos where model_id = ${model.id} and sha256 = ${c.sha256} limit 1`;
          if (again) {
            await tx`update photo_candidates set imported_photo_id = ${again.id}, imported_at = now() where id = ${c.id}`;
            return { status: "already" as const, id: again.id, path: again.storage_path };
          }
          const [{ next_sort, has_primary }] = await tx<{ next_sort: number; has_primary: boolean }[]>`
            select coalesce(max(sort_order), -1)::int + 1 as next_sort, coalesce(bool_or(is_primary), false) as has_primary
            from model_photos where model_id = ${model.id}`;
          let primary = false;
          if (c.is_primary) {
            await tx`update model_photos set is_primary = false where model_id = ${model.id} and is_primary = true`;
            primary = true;
          } else if (!has_primary && (kind === "exterior" || kind === "hero")) {
            primary = true; // the model has no cover yet → first imported exterior becomes it
          }
          const [row] = await tx<{ id: string }[]>`
            insert into model_photos (model_id, kind, storage_path, alt_text, width, height, is_primary, sort_order,
                                      sha256, source_page_url, original_url, crawl_job_id)
            values (${model.id}, ${kind}, ${key}, ${`${displayName(model.brand_name, model.name)} – ${KIND_ALT[kind]}`},
                    ${c.width}, ${c.height}, ${primary}, ${next_sort},
                    ${c.sha256}, ${c.source_page_url}, ${c.original_url}, ${jobId})
            returning id`;
          await tx`update photo_candidates set imported_photo_id = ${row.id}, imported_at = now() where id = ${c.id}`;
          return { status: "imported" as const, id: row.id, path: key };
        },
        { sourceUrl: c.source_page_url, note: `photo-collector job ${jobId}` },
      );
      if (out.status === "already") {
        await removeObjects("car-photos", [key]).catch(() => undefined);
        res.already++;
      } else res.imported++;
      res.photos.push({ candidate_id: c.id, photo_id: out.id, storage_path: out.path, status: out.status });
    } catch (e) {
      await removeObjects("car-photos", [key]).catch(() => undefined);
      res.failed++;
      res.errors.push(`${c.staging_path.split("/").pop()}: ${(e as Error).message}`);
    }
  }

  const [counts] = await sql<{ remaining: number; imported: number }[]>`
    select count(*) filter (where imported_photo_id is null and ${sql.unsafe(EFFECTIVE_SELECTED)})::int as remaining,
           count(*) filter (where imported_photo_id is not null)::int as imported
    from photo_candidates where job_id = ${jobId}`;
  // failed rows stay "remaining"; don't let the client loop forever on them
  res.remaining = res.imported + res.already === 0 && res.failed > 0 ? 0 : counts.remaining;
  res.importedTotal = counts.imported;
  return res;
}
