import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { runUnit } from "@/lib/dealers/sync";

export const runtime = "nodejs";
// One unit = one page (fetch or headless render + a few LLM calls). Usually < 60 s.
export const maxDuration = 300;

export async function GET(_req: NextRequest, ctx: { params: Promise<{ runId: string }> }) {
  const { runId } = await ctx.params;
  try {
    const sql = db();
    const [run] = await sql`select * from dealer_sync_runs where id = ${runId}`;
    if (!run) return NextResponse.json({ error: "Nem található" }, { status: 404 });
    const logs = await sql`
      select l.id, l.source_id, l.url, l.parser, l.status, l.records_found, l.expected_count, l.content_hash,
             l.summary, l.error, l.created_at, b.name as brand_name
        from dealer_source_logs l left join brands b on b.id = l.brand_id
       where l.run_id = ${runId} order by l.created_at`;
    return NextResponse.json({ run, logs });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

/** Process one unit: { source_ids: [...], force?: boolean }. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ runId: string }> }) {
  const { runId } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { source_ids?: string[]; force?: boolean };
  if (!Array.isArray(body.source_ids) || !body.source_ids.length) {
    return NextResponse.json({ error: "source_ids kötelező" }, { status: 400 });
  }
  try {
    const results = await runUnit(runId, body.source_ids, { force: Boolean(body.force) });
    return NextResponse.json({ results });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
