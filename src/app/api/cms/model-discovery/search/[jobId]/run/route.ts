// POST /api/cms/model-discovery/search/[jobId]/run
// Three modes (body decides):
//   { brandId }      → research ONE brand, insert candidates, return quickly.
//                      Driven in a loop by the client so each request stays short
//                      and is immune to Vercel function timeouts (any plan).
//   { newBrands:true}→ research new Chinese brands entering the HU market.
//   { finalize:true} → mark the job completed.
//   {}               → legacy: process every brand in one request (fallback).
import { NextRequest, NextResponse } from "next/server";
import { db, jsonb } from "@/lib/db";
import { discoverNewBrands, discoverNewModelsForBrand, modelKey } from "@/lib/model-discovery";

export const runtime = "nodejs";
export const maxDuration = 300; // one brand (site fetch + 2–3 AI calls) or the new-brand research per call

type Progress = Record<string, { found: number; done: boolean; error?: string }>;
type JobRow = { id: string; status: string; brand_ids: string[]; progress: Progress; total_found: number; options?: Record<string, unknown> };

type JobOptions = { maxAgeDays?: number; officialCheck?: boolean; research?: boolean; newBrands?: boolean };

/** Research one brand, insert its new candidates + discontinuation proposals, update the job row. */
async function processBrand(job: JobRow, brandId: string): Promise<{ found: number; discontinued: number; brandName: string; lineup?: number; error?: string }> {
  const sql = db();
  const [brand] = await sql<{ id: string; name: string; importer_site: string | null }[]>`
    select id, name, importer_site from brands where id = ${brandId}`;

  const brandName = brand?.name ?? "";
  const progress: Progress = { ...(job.progress ?? {}) };
  const options = (job.options ?? {}) as JobOptions;

  // Mark "running" + which brand we're on right now.
  await sql`update model_discovery_jobs
    set status = 'running', current_brand = ${brandName}, updated_at = now() where id = ${job.id}`;

  const saveProgress = async (extra?: { total_found: number }) =>
    sql`update model_discovery_jobs
      set progress = ${jsonb(progress)},
          total_found = ${extra?.total_found ?? job.total_found},
          updated_at = now()
      where id = ${job.id}`;

  if (!brand) {
    progress[brandId] = { found: 0, done: true, error: "brand not found" };
    await saveProgress();
    return { found: 0, discontinued: 0, brandName, error: "brand not found" };
  }

  try {
    const models = await sql<{ id: string; name: string; archived: boolean }[]>`
      select id, name, archived_at is not null as archived from models where brand_id = ${brandId}`;

    const pendingRows = await sql<{ name: string; kind: string; model_id: string | null }[]>`
      select name, kind, model_id from discovered_models where brand_id = ${brandId} and status = 'pending'`;
    const pendingSet = new Set(pendingRows.filter((r) => r.kind === "new_model").map((r) => modelKey(r.name, brandName)));
    const pendingDisc = new Set(pendingRows.filter((r) => r.kind === "discontinued").map((r) => r.model_id));

    const allModels = await sql<{ id: string; name: string; brand: string; archived: boolean }[]>`
      select m.id, m.name, b.name as brand, m.archived_at is not null as archived
      from models m join brands b on b.id = m.brand_id`;
    const result = await discoverNewModelsForBrand(
      { name: brandName, importer_site: brand.importer_site },
      models,
      { maxAgeDays: options.maxAgeDays, officialCheck: options.officialCheck, research: options.research, allModels },
    );

    const toInsert = result.candidates.filter((c) => !pendingSet.has(modelKey(c.name, brandName)));
    for (const c of toInsert) {
      const official = c.sources.find((s) => s.kind === "official")?.url ?? null;
      await sql`insert into discovered_models
        (brand_id, name, category_guess, drive_guess, reason, sources, confidence, status, found_by_job, kind, provider, official_url)
        values (${brandId}, ${c.name}, ${c.category_guess}, ${c.drive_guess}, ${c.reason},
                ${jsonb(c.sources)}, ${c.confidence}, 'pending', ${job.id}, 'new_model', ${result.provider}, ${official})`;
    }
    const discInsert = result.discontinued.filter((d) => !pendingDisc.has(d.model_id));
    for (const d of discInsert) {
      await sql`insert into discovered_models
        (brand_id, name, reason, sources, confidence, status, found_by_job, kind, model_id, provider, official_url)
        values (${brandId}, ${d.name}, ${d.reason},
                ${jsonb(d.official_url ? [{ url: d.official_url, title: "Hivatalos magyar oldal", date: null, kind: "official" }] : [])},
                'medium', 'pending', ${job.id}, 'discontinued', ${d.model_id}, 'official-site', ${d.official_url})`;
    }
    const found = toInsert.length + discInsert.length;

    progress[brandId] = {
      found,
      done: true,
      ...(result.error ? { error: result.error } : {}),
    };
    // Remember models confirmed on this site (incl. sister brands) for finalize.
    (progress as Record<string, unknown>).__seen = [
      ...new Set([...(((progress as Record<string, unknown>).__seen as string[] | undefined) ?? []), ...result.seenModelIds]),
    ];
    const totalFound = Object.entries(progress).reduce((s, [k, p]) => s + (k === "__seen" ? 0 : p.found ?? 0), 0);
    await saveProgress({ total_found: totalFound });
    return { found: toInsert.length, discontinued: discInsert.length, brandName, lineup: result.lineup.models.length, error: result.error };
  } catch (e) {
    progress[brandId] = { found: 0, done: true, error: String(e) };
    await saveProgress();
    return { found: 0, discontinued: 0, brandName, error: String(e) };
  }
}

/** New Chinese brands on the Hungarian market → kind 'new_brand' rows (brand_id null). */
async function processNewBrands(job: JobRow): Promise<{ found: number; error?: string }> {
  const sql = db();
  const brands = await sql<{ name: string }[]>`select name from brands`;
  const pending = await sql<{ name: string }[]>`
    select name from discovered_models where kind = 'new_brand' and status in ('pending','dismissed')`;
  const res = await discoverNewBrands([...brands.map((b) => b.name), ...pending.map((p) => p.name)],
    Math.max((job.options as JobOptions | undefined)?.maxAgeDays ?? 183, 92));
  for (const b of res.brands) {
    await sql`insert into discovered_models
      (brand_id, name, reason, sources, confidence, status, found_by_job, kind, provider, official_url)
      values (null, ${b.name}, ${[b.reason, b.importer ? `Importőr: ${b.importer}` : null].filter(Boolean).join(" · ") || null},
              ${jsonb(b.sources)}, ${b.confidence}, 'pending', ${job.id}, 'new_brand', 'openai', ${b.site})`;
  }
  return { found: res.brands.length, error: res.error };
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await ctx.params;
  const sql = db();
  const body = await req.json().catch(() => ({} as Record<string, unknown>));

  const [jobRow] = await sql<JobRow[]>`select * from model_discovery_jobs where id = ${jobId}`;
  if (!jobRow) return NextResponse.json({ error: "job not found" }, { status: 404 });

  // ── Finalize ──
  if (body.finalize) {
    // A "discontinued" proposal is void if another brand's official site of
    // this job still lists the model (e.g. Voyah models on dongfengmotor.hu).
    const seen = ((jobRow.progress as Record<string, unknown>)?.__seen as string[] | undefined) ?? [];
    if (seen.length > 0) {
      await sql`update discovered_models
        set status = 'dismissed', reason = coalesce(reason, '') || ' — más hivatalos oldalon még szerepel', updated_at = now()
        where found_by_job = ${jobId} and kind = 'discontinued' and status = 'pending' and model_id = any(${seen})`;
    }
    await sql`update model_discovery_jobs
      set status = 'completed', current_brand = null, updated_at = now() where id = ${jobId}`;
    return NextResponse.json({ ok: true, finalized: true });
  }

  // ── New-brand research (client calls it once, before/after the brand loop) ──
  if (body.newBrands) {
    const res = await processNewBrands(jobRow);
    return NextResponse.json({ ok: true, ...res });
  }

  // ── Single brand (client-driven loop) ──
  if (typeof body.brandId === "string") {
    const res = await processBrand(jobRow, body.brandId);
    return NextResponse.json({ ok: true, ...res });
  }

  // ── Legacy: process all brands in one request ──
  if (jobRow.status === "completed" || jobRow.status === "running") {
    return NextResponse.json({ ok: true, skipped: true });
  }
  for (const brandId of jobRow.brand_ids ?? []) {
    await processBrand(jobRow, brandId);
    const [fresh] = await sql<{ progress: Progress; total_found: number }[]>`
      select progress, total_found from model_discovery_jobs where id = ${jobId}`;
    if (fresh) { jobRow.progress = fresh.progress; jobRow.total_found = fresh.total_found; }
    await new Promise((r) => setTimeout(r, 300));
  }
  await sql`update model_discovery_jobs
    set status = 'completed', current_brand = null, updated_at = now() where id = ${jobId}`;
  return NextResponse.json({ ok: true });
}
