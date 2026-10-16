// DELETE /api/cms/photo-collector/jobs/:id/staging  { confirm?: boolean }
// Removes car-photos/_staging/<id>/ — refused while selected images are not imported unless confirmed.
import { NextRequest, NextResponse } from "next/server";
import { deleteStaging } from "@/lib/photo-collector/staging";
import { apiError, badId, UUID_RE } from "@/lib/photo-collector/api-util";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return badId();
  const body = await req.json().catch(() => ({}));
  try {
    const r = await deleteStaging(id, { confirm: Boolean(body?.confirm) });
    return NextResponse.json({ ok: true, removed: r.removed });
  } catch (e) {
    return apiError(e);
  }
}
