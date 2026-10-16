import { NextRequest, NextResponse } from "next/server";
import { buildRunReport } from "@/lib/dealers/report";

export const runtime = "nodejs";

/** Markdown report of a run (download). */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ runId: string }> }) {
  const { runId } = await ctx.params;
  try {
    const md = await buildRunReport(runId);
    return new NextResponse(md, {
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="kereskedo-frissites-${runId.slice(0, 8)}.md"`,
      },
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
