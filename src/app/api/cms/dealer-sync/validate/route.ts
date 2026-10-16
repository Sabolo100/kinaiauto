import { NextResponse } from "next/server";
import { runValidation } from "@/lib/dealers/service";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Recompute dealers.verification_status + validation_issues for every dealer. */
export async function POST() {
  try {
    return NextResponse.json(await runValidation());
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
