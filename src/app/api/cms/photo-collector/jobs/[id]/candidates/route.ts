// PATCH /api/cms/photo-collector/jobs/:id/candidates
//   { ids: string[], decision?: "keep"|"reject"|null, kind?: string|null, is_primary?: boolean }
// Keep/Reject/category/cover edits — persisted immediately, single or bulk.
import { NextRequest, NextResponse } from "next/server";
import { updateCandidates } from "@/lib/photo-collector/jobs";
import { apiError, badId, UUID_RE } from "@/lib/photo-collector/api-util";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return badId();
  const body = await req.json().catch(() => null);
  if (!body || !Array.isArray(body.ids)) return NextResponse.json({ error: "Érvénytelen kérés." }, { status: 400 });
  try {
    const patch: Parameters<typeof updateCandidates>[2] = {};
    if ("decision" in body) patch.decision = body.decision;
    if ("kind" in body) patch.kind = body.kind;
    if ("is_primary" in body) patch.is_primary = body.is_primary;
    const updated = await updateCandidates(id, body.ids, patch);
    return NextResponse.json({ ok: true, updated });
  } catch (e) {
    return apiError(e);
  }
}
