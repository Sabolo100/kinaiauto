// PATCH /api/cms/price-lists/sources/[id] { is_active?, label? } — sources are
// never deleted (their snapshots keep pointing at them); switch them off instead.
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";

export const runtime = "nodejs";

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const b = (await req.json().catch(() => ({}))) as { is_active?: boolean; label?: string | null };
  const patch: Record<string, unknown> = {};
  if (typeof b.is_active === "boolean") patch.is_active = b.is_active;
  if (b.label !== undefined) patch.label = b.label?.slice(0, 200) || null;
  if (!Object.keys(patch).length) return NextResponse.json({ error: "nincs módosítás" }, { status: 400 });
  try {
    const sql = db();
    const [row] = await sql`update price_sources set ${sql(patch)} where id = ${id} returning id, is_active, label`;
    if (!row) return NextResponse.json({ error: "forrás nem található" }, { status: 404 });
    return NextResponse.json({ ok: true, source: row });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
