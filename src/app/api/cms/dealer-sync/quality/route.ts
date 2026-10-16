import { NextResponse } from "next/server";
import { qualityStats } from "@/lib/dealers/service";

export const runtime = "nodejs";

export async function GET() {
  try {
    return NextResponse.json(await qualityStats());
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
