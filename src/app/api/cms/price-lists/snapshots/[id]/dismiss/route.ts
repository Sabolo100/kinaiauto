// POST /api/cms/price-lists/snapshots/[id]/dismiss — mark a snapshot as not relevant.
import { NextResponse } from "next/server";
import { dismissSnapshot } from "@/lib/price-lists/review";

export const runtime = "nodejs";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    await dismissSnapshot(id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
