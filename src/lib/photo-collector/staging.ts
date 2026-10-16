// Photo collector — remove a finished job's staging objects (car-photos/_staging/<jobId>/).
// Only after import, or with explicit confirmation. Candidate rows stay as provenance.
import "server-only";
import { db, jsonb } from "@/lib/db";
import { listAllKeys, removeObjects } from "@/lib/storage";
import { InputError } from "./jobs";

export function stagingPrefix(jobId: string): string {
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) throw new InputError("Érvénytelen futás-azonosító.");
  return `_staging/${jobId}/`;
}

export async function deleteStaging(jobId: string, opts: { confirm?: boolean } = {}): Promise<{ removed: number; keys: string[] }> {
  const sql = db();
  const [job] = await sql<{ status: string }[]>`select status from photo_crawl_jobs where id = ${jobId}`;
  if (!job) throw new InputError("A futás nem található.");
  if (job.status === "running" || job.status === "queued") throw new InputError("Futó vagy várakozó job stagingje nem törölhető.");
  const [{ pending }] = await sql<{ pending: number }[]>`
    select count(*)::int as pending from photo_candidates
    where job_id = ${jobId} and imported_photo_id is null
      and (decision = 'keep' or (decision is null and auto_status = 'selected'))`;
  if (pending > 0 && !opts.confirm) {
    throw new InputError(`${pending} kiválasztott kép még nincs importálva. Erősítsd meg a törlést, ha mégis törölni akarod.`);
  }
  const keys = (await listAllKeys("car-photos", stagingPrefix(jobId))).map((k) => k.key);
  for (let i = 0; i < keys.length; i += 900) await removeObjects("car-photos", keys.slice(i, i + 900));
  await sql`
    update photo_crawl_jobs
    set report = coalesce(report, '{}'::jsonb) || ${jsonb({ stagingDeletedAt: new Date().toISOString(), stagingRemoved: keys.length })},
        updated_at = now()
    where id = ${jobId}`;
  return { removed: keys.length, keys };
}
