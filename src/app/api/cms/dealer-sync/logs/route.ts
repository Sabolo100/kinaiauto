import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";

export const runtime = "nodejs";

/** Source log: ?run_id=… or the latest N entries (?limit=, ?source_id=). */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const runId = sp.get("run_id");
  const sourceId = sp.get("source_id");
  const limit = Math.min(Number(sp.get("limit") ?? 100) || 100, 500);
  try {
    const sql = db();
    const logs = await sql`
      select l.id, l.run_id, l.source_id, l.url, l.parser, l.status, l.records_found, l.expected_count,
             l.content_hash, l.summary, l.error, l.created_at, b.name as brand_name
        from dealer_source_logs l left join brands b on b.id = l.brand_id
       where ${runId ? sql`l.run_id = ${runId}` : sql`true`}
         and ${sourceId ? sql`l.source_id = ${sourceId}` : sql`true`}
       order by l.created_at desc limit ${limit}`;
    return NextResponse.json({ logs });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
