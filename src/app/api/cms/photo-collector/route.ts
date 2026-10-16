// GET  /api/cms/photo-collector  → overview: jobs, brands, models, weak-photo models, worker heartbeats
// POST /api/cms/photo-collector  → enqueue a crawl job (the local worker picks it up)
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enqueueJob, listJobs, weakModels, workerHeartbeats } from "@/lib/photo-collector/jobs";
import { apiError } from "@/lib/photo-collector/api-util";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(req: NextRequest) {
  try {
    const light = req.nextUrl.searchParams.get("light") === "1"; // polling: jobs + workers only
    const sql = db();
    const [jobs, workers] = await Promise.all([listJobs(60), workerHeartbeats()]);
    if (light) return NextResponse.json({ jobs, workers });
    const [brands, models, weak] = await Promise.all([
      sql`select id, name, slug, importer_site from brands where archived_at is null order by sort_order, name`,
      sql`select id, name, slug, brand_id, source_url from models where archived_at is null order by name`,
      weakModels(),
    ]);
    return NextResponse.json({ jobs, workers, brands, models, weak });
  } catch (e) {
    return apiError(e);
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ error: "Érvénytelen kérés." }, { status: 400 });
  try {
    const job = await enqueueJob({
      brandId: typeof body.brand_id === "string" ? body.brand_id : null,
      brandName: typeof body.brand_name === "string" ? body.brand_name : null,
      modelId: typeof body.model_id === "string" ? body.model_id : null,
      modelName: typeof body.model_name === "string" ? body.model_name : null,
      urls: Array.isArray(body.urls) ? body.urls.filter((u: unknown) => typeof u === "string") : String(body.urls ?? ""),
      options: body.options ?? {},
    });
    return NextResponse.json({ ok: true, job });
  } catch (e) {
    return apiError(e);
  }
}
