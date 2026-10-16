// GET /api/cms/price-lists/snapshots/[id] — review view (items grouped per model,
// current vs proposed, unmatched groups, possibly discontinued models).
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { loadSnapshotView } from "@/lib/price-lists/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const view = await loadSnapshotView(id);
    if (!view) return NextResponse.json({ error: "snapshot nem található" }, { status: 404 });
    // all models of the brand (+ siblings already matched) for manual re-assignment
    const models = await db()<{ id: string; name: string }[]>`
      select id, name from models where brand_id = ${view.brand.id} and archived_at is null order by name`;
    const { raw_text: _omit, ...snapshot } = view.snapshot as typeof view.snapshot & { raw_text?: string };
    return NextResponse.json({ ...view, snapshot, models });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
