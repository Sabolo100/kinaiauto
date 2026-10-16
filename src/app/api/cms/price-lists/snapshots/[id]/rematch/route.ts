// POST /api/cms/price-lists/snapshots/[id]/rematch — re-run model matching (no AI cost).
import { NextResponse } from "next/server";
import { rematchSnapshot } from "@/lib/price-lists/review";

export const runtime = "nodejs";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    return NextResponse.json({ ok: true, ...(await rematchSnapshot(id)) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
