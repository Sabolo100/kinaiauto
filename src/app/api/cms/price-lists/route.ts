// GET /api/cms/price-lists — brand table of the price-list tool.
import { NextResponse } from "next/server";
import { brandsOverview } from "@/lib/price-lists/overview";
import { HAS_AI } from "@/lib/ai";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ brands: await brandsOverview(), hasAi: HAS_AI });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
