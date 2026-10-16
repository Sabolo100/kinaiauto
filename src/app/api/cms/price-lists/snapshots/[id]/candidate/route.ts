// POST /api/cms/price-lists/snapshots/[id]/candidate { key } — "Új modell jelölt":
// unmatched price-list model → discovered_models (reviewed in /c4m5s6/uj-modellek).
import { NextRequest, NextResponse } from "next/server";
import { createModelCandidate } from "@/lib/price-lists/review";

export const runtime = "nodejs";

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const b = (await req.json().catch(() => ({}))) as { key?: string };
  if (!b.key) return NextResponse.json({ error: "key kötelező" }, { status: 400 });
  try {
    return NextResponse.json({ ok: true, ...(await createModelCandidate(id, b.key)) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
