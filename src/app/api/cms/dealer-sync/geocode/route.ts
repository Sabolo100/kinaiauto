import { NextRequest, NextResponse } from "next/server";
import { geocodeMissing } from "@/lib/dealers/service";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Geocode a small batch of dealers without GPS (Nominatim, ≤ 1 req/s). The
 * client loops while `remaining > 0`, pausing between requests.
 * Body: { limit?: 1..10 (default 5), retry_failed?: boolean, ids?: string[] }
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { limit?: number; retry_failed?: boolean; ids?: string[] };
  try {
    return NextResponse.json(await geocodeMissing({ limit: body.limit, retryFailed: Boolean(body.retry_failed), ids: body.ids }));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
