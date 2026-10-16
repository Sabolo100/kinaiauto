import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { createRun } from "@/lib/dealers/sync";

export const runtime = "nodejs";

/** Recent runs (newest first). */
export async function GET() {
  try {
    const runs = await db()`
      select r.*, (select count(*)::int from dealer_source_logs l where l.run_id = r.id) as log_count
        from dealer_sync_runs r order by r.started_at desc limit 20`;
    return NextResponse.json({ runs });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

/** Create a run → the client then calls /run/[runId] once per unit, then /finalize. */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { brand_ids?: string[] };
  try {
    const brandIds = Array.isArray(body.brand_ids) ? body.brand_ids.filter((x) => typeof x === "string") : [];
    const { runId, units } = await createRun(brandIds);
    if (!units.length) {
      await db()`update dealer_sync_runs set status = 'done', finished_at = now(), error = 'Nincs aktív forrás' where id = ${runId}`;
      return NextResponse.json({ error: "A kiválasztott márkákhoz nincs aktív forrás (Források fül)." }, { status: 400 });
    }
    return NextResponse.json({ run_id: runId, units });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
