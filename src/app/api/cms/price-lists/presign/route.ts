// GET /api/cms/price-lists/presign?brandId=…&filename=… — presigned PUT for a
// manually uploaded price-list PDF (private pdf-uploads bucket). After parsing,
// the file is moved to its archive key price-lists/<brand>/<date>-<sha8>.pdf.
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { presignUpload } from "@/lib/storage";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const sp = new URL(req.url).searchParams;
  const brandId = sp.get("brandId");
  const filename = sp.get("filename") ?? "arlista.pdf";
  if (!brandId) return NextResponse.json({ error: "brandId kötelező" }, { status: 400 });
  try {
    const [b] = await db()<{ slug: string }[]>`select slug from brands where id = ${brandId}`;
    if (!b) return NextResponse.json({ error: "márka nem található" }, { status: 404 });
    const safe = filename.replace(/[^a-z0-9.\-_]/gi, "_").slice(-80);
    const path = `price-lists/_incoming/${b.slug}/${Date.now()}-${safe}`;
    const signedUrl = await presignUpload("pdf-uploads", path, "application/pdf");
    return NextResponse.json({ path, signedUrl });
  } catch (e) {
    return NextResponse.json({ error: `Presigned URL hiba: ${(e as Error).message}` }, { status: 500 });
  }
}
