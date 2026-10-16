// POST /api/cms/photo-collector/jobs/:id/import  { limit?: number, model_id?: string }
// Imports the next few effective-selected candidates into model_photos (idempotent).
// The client calls repeatedly until remaining = 0.
import { NextRequest, NextResponse } from "next/server";
import { assignModel } from "@/lib/photo-collector/jobs";
import { importBatch } from "@/lib/photo-collector/import";
import { apiError, badId, UUID_RE } from "@/lib/photo-collector/api-util";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return badId();
  const body = await req.json().catch(() => ({}));
  try {
    if (typeof body?.model_id === "string" && UUID_RE.test(body.model_id)) await assignModel(id, body.model_id);
    const limit = Number(body?.limit) || 4;
    const r = await importBatch(id, { limit });
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    return apiError(e);
  }
}
