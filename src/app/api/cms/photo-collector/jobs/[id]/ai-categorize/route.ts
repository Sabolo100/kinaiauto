// POST /api/cms/photo-collector/jobs/:id/ai-categorize  { after?: string, force?: boolean }
// One batch (~8 images, low detail) per request; the client loops with `after` until remaining = 0.
import { NextRequest, NextResponse } from "next/server";
import { aiCategorizeBatch } from "@/lib/photo-collector/ai-categorize";
import { apiError, badId, UUID_RE } from "@/lib/photo-collector/api-util";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return badId();
  const body = await req.json().catch(() => ({}));
  const after = typeof body?.after === "string" && UUID_RE.test(body.after) ? body.after : null;
  try {
    const r = await aiCategorizeBatch(id, { after, force: Boolean(body?.force) });
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    return apiError(e);
  }
}
