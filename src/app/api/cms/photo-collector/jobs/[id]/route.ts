// GET   /api/cms/photo-collector/jobs/:id  → job + candidates (review gallery)
// PATCH /api/cms/photo-collector/jobs/:id  → { action: "requeue" | "cancel" | "assign_model", model_id? }
import { NextRequest, NextResponse } from "next/server";
import { assignModel, cancelJob, getCandidates, getJob, requeueJob } from "@/lib/photo-collector/jobs";
import { apiError, badId, UUID_RE } from "@/lib/photo-collector/api-util";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return badId();
  try {
    const job = await getJob(id);
    if (!job) return NextResponse.json({ error: "A futás nem található." }, { status: 404 });
    const candidates = await getCandidates(id);
    return NextResponse.json({ job, candidates });
  } catch (e) {
    return apiError(e);
  }
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return badId();
  const body = await req.json().catch(() => null);
  try {
    switch (body?.action) {
      case "requeue":
        return NextResponse.json({ ok: true, job: await requeueJob(id) });
      case "cancel":
        return NextResponse.json({ ok: true, job: await cancelJob(id) });
      case "assign_model":
        if (typeof body.model_id !== "string" || !UUID_RE.test(body.model_id)) return badId();
        return NextResponse.json({ ok: true, job: await assignModel(id, body.model_id) });
      default:
        return NextResponse.json({ error: "Ismeretlen művelet." }, { status: 400 });
    }
  } catch (e) {
    return apiError(e);
  }
}
