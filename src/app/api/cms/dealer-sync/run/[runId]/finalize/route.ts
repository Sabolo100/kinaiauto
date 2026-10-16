import { NextRequest, NextResponse } from "next/server";
import { finalizeRun } from "@/lib/dealers/sync";
import { runValidation } from "@/lib/dealers/service";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Missing-dealer + brand-level count-gap detection, then re-validation. */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ runId: string }> }) {
  const { runId } = await ctx.params;
  try {
    const stats = await finalizeRun(runId);
    const validation = await runValidation();
    return NextResponse.json({ stats, validation });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
