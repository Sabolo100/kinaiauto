// POST /api/cms/price-lists/find { brandId, useAi?: "auto"|"always"|"never" }
// Crawls ONE brand's official site(s) for price-list documents and saves the
// candidates into price_sources. One brand per request (client loops brands).
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { findPriceListSources, saveSources } from "@/lib/price-lists/finder";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { brandId?: string; useAi?: "auto" | "always" | "never" };
  if (!body.brandId) return NextResponse.json({ error: "brandId kötelező" }, { status: 400 });
  try {
    const [brand] = await db()<{ id: string; name: string; slug: string; importer_site: string | null }[]>`
      select id, name, slug, importer_site from brands where id = ${body.brandId}`;
    if (!brand) return NextResponse.json({ error: "márka nem található" }, { status: 404 });
    const useAi = body.useAi === "always" || body.useAi === "never" ? body.useAi : "auto";
    const r = await findPriceListSources(brand, { useAi });
    const inserted = await saveSources(brand.id, r.candidates);
    return NextResponse.json({
      ok: true,
      found: r.candidates.length,
      inserted,
      usedAi: r.usedAi,
      aiNote: r.aiNote ?? null,
      log: r.log,
      candidates: r.candidates.map((c) => ({ url: c.url, kind: c.kind, label: c.label, score: c.score, reasons: c.reasons, found_by: c.found_by })),
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
