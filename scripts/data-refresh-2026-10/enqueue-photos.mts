// 2026-10 data refresh — queue photo-collector jobs for
//   • every model created by the refresh (created today, still hidden), and
//   • the models with a weak photo set (data-refresh/photo-targets.json).
// The local worker (`npm run photo-worker -- --once`) then crawls them; the
// editor reviews / imports in CMS → Fotógyűjtő.
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/data-refresh-2026-10/enqueue-photos.mts
import { readFileSync } from "node:fs";
import { db } from "@/lib/db";
import { enqueueJob } from "@/lib/photo-collector/jobs";

const sql = db();
const targets = JSON.parse(
  readFileSync(new URL("../../../data-refresh/photo-targets.json", import.meta.url), "utf8"),
) as { model_id: string; url: string }[];

const fresh = await sql<{ id: string; url: string | null }[]>`
  select id, source_url as url from models
  where created_at::date = current_date and archived_at is null`;
const queued = await sql<{ model_id: string }[]>`
  select model_id from photo_crawl_jobs where status in ('queued','running') and model_id is not null`;
const skip = new Set(queued.map((q) => q.model_id));

const todo = new Map<string, string>();
for (const m of fresh) if (m.url) todo.set(m.id, m.url);
for (const t of targets) if (t.url && !todo.has(t.model_id)) todo.set(t.model_id, t.url);

for (const [modelId, url] of todo) {
  if (skip.has(modelId)) continue;
  // PDFs are price lists, not model pages
  if (/\.pdf($|\?)/i.test(url)) {
    console.log(`kihagyva (PDF forrás): ${modelId}`);
    continue;
  }
  try {
    const job = await enqueueJob({ modelId, urls: [url] });
    console.log(`+ ${job.brand_name} ${job.model_name} ← ${url}`);
  } catch (e) {
    console.log(`HIBA ${modelId} ${url}: ${(e as Error).message}`);
  }
}
await sql.end();
