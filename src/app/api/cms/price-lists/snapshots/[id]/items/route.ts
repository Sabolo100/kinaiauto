// PATCH /api/cms/price-lists/snapshots/[id]/items
//   { itemIds, decision: "pending"|"ignore" }  include / exclude lines from min–max
//   { itemIds, modelId: uuid|null }            manual model assignment
import { NextRequest, NextResponse } from "next/server";
import { setItemDecisions, setItemModel } from "@/lib/price-lists/review";

export const runtime = "nodejs";

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const b = (await req.json().catch(() => ({}))) as { itemIds?: string[]; decision?: string; modelId?: string | null };
  const ids = Array.isArray(b.itemIds) ? b.itemIds.filter((x) => typeof x === "string") : [];
  if (!ids.length) return NextResponse.json({ error: "itemIds kötelező" }, { status: 400 });
  try {
    if (b.modelId !== undefined) return NextResponse.json({ ok: true, updated: await setItemModel(id, ids, b.modelId || null) });
    if (b.decision === "pending" || b.decision === "ignore") {
      return NextResponse.json({ ok: true, updated: await setItemDecisions(id, ids, b.decision) });
    }
    return NextResponse.json({ error: "decision vagy modelId szükséges" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
