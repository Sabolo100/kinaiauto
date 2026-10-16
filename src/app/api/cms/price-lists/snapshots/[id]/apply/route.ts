// POST /api/cms/price-lists/snapshots/[id]/apply
//   { models: [{ model_id, price: boolean, deal: "set"|"keep"|"clear" }] }
// Values are recomputed server-side; writes are tagged change_source=price-list
// (model_price_history keeps the old band).
import { NextRequest, NextResponse } from "next/server";
import { applySnapshot, type ApplySelection } from "@/lib/price-lists/review";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const b = (await req.json().catch(() => ({}))) as { models?: ApplySelection[] };
  const sel = (b.models ?? []).filter(
    (m) => m && typeof m.model_id === "string" && ["set", "keep", "clear"].includes(m.deal),
  ).map((m) => ({ model_id: m.model_id, price: Boolean(m.price), deal: m.deal }));
  if (!sel.length) return NextResponse.json({ error: "nincs kiválasztott modell" }, { status: 400 });
  try {
    return NextResponse.json({ ok: true, ...(await applySnapshot(id, sel)) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
