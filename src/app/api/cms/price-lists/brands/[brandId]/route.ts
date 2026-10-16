// GET /api/cms/price-lists/brands/[brandId] — sources, snapshots, uncovered models of one brand.
import { NextResponse } from "next/server";
import { brandDetail } from "@/lib/price-lists/overview";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ brandId: string }> }) {
  const { brandId } = await ctx.params;
  try {
    const d = await brandDetail(brandId);
    if (!d) return NextResponse.json({ error: "márka nem található" }, { status: 404 });
    return NextResponse.json(d);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
