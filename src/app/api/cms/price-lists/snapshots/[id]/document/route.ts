// GET /api/cms/price-lists/snapshots/[id]/document — the archived PDF copy
// (private bucket, streamed through the CMS so it stays behind CMS auth).
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { downloadObject } from "@/lib/storage";

export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const [s] = await db()<{ storage_path: string | null; document_url: string }[]>`
      select storage_path, document_url from price_list_snapshots where id = ${id}`;
    if (!s?.storage_path) return NextResponse.json({ error: "nincs archivált PDF" }, { status: 404 });
    const buf = await downloadObject("pdf-uploads", s.storage_path);
    const name = s.storage_path.split("/").slice(-2).join("-");
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${name}"`,
        "Cache-Control": "private, max-age=300",
      },
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
