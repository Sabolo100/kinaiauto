import { NextRequest, NextResponse } from "next/server";
import { decideCandidate } from "@/lib/dealers/decisions";
import type { DecisionAction } from "@/lib/dealers/types";

export const runtime = "nodejs";
// accept "new" geocodes the address (≤ ~6 s with the Nominatim rate limit).
export const maxDuration = 60;

const ACTIONS: DecisionAction[] = ["accept", "merge", "reject", "defer", "archive", "reopen"];

/** { action, dealer_id? (merge), fields? (partial update), note?, propagate? (same place, other brands) } */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => null)) as {
    action?: DecisionAction; dealer_id?: string; fields?: string[]; note?: string; propagate?: boolean;
  } | null;
  if (!body?.action || !ACTIONS.includes(body.action)) {
    return NextResponse.json({ error: "Ismeretlen művelet" }, { status: 400 });
  }
  try {
    const res = await decideCandidate(id, body.action, {
      dealerId: body.dealer_id, fields: Array.isArray(body.fields) ? body.fields : undefined,
      note: body.note, propagate: Boolean(body.propagate),
    });
    return NextResponse.json(res);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
