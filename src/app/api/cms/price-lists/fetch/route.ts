// POST /api/cms/price-lists/fetch — download + parse ONE document.
//   { sourceId, force? }                                   a saved price_source
//   { brandId, url, force? }                               manual URL (saved as source, found_by=manual)
//   { brandId, storagePath, filename?, originUrl?, force? } PDF uploaded via /presign
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { processDocument } from "@/lib/price-lists/fetch-parse";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const b = (await req.json().catch(() => ({}))) as {
    sourceId?: string; brandId?: string; url?: string; storagePath?: string; filename?: string; originUrl?: string; force?: boolean;
  };
  try {
    const force = Boolean(b.force);
    if (b.sourceId) {
      const [s] = await db()<{ brand_id: string }[]>`select brand_id from price_sources where id = ${b.sourceId}`;
      if (!s) return NextResponse.json({ error: "forrás nem található" }, { status: 404 });
      return NextResponse.json({ ok: true, ...(await processDocument({ brandId: s.brand_id, sourceId: b.sourceId, force })) });
    }
    if (!b.brandId) return NextResponse.json({ error: "brandId kötelező" }, { status: 400 });
    if (b.storagePath) {
      if (!b.storagePath.startsWith("price-lists/")) return NextResponse.json({ error: "érvénytelen storagePath" }, { status: 400 });
      return NextResponse.json({
        ok: true,
        ...(await processDocument({ brandId: b.brandId, storagePath: b.storagePath, filename: b.filename, originUrl: b.originUrl?.trim() || null, force })),
      });
    }
    if (b.url) {
      try {
        const u = new URL(b.url.trim());
        if (!/^https?:$/.test(u.protocol)) throw new Error();
      } catch {
        return NextResponse.json({ error: "érvénytelen URL" }, { status: 400 });
      }
      return NextResponse.json({ ok: true, ...(await processDocument({ brandId: b.brandId, url: b.url.trim(), force })) });
    }
    return NextResponse.json({ error: "sourceId, url vagy storagePath szükséges" }, { status: 400 });
  } catch (e) {
    console.error("[price-lists/fetch]", e);
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
