// GET /api/cms/models/[id]/price-history — model_price_history rows (newest first).
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const rows = await db()`
      select id, price_min_m_ft, price_max_m_ft, valid_from, valid_to, change_source, source_url, note
        from model_price_history where model_id = ${id}
       order by valid_from desc, id desc
       limit 200`;
    return NextResponse.json({ history: rows });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
