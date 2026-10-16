import { NextRequest, NextResponse } from "next/server";
import { exportXlsx } from "@/lib/dealers/export";
import { exportRows } from "@/lib/dealers/service";

export const runtime = "nodejs";

/** Excel export with split contact columns. ?archived=1 includes archived/inactive dealers, ?brand_id= filters. */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  try {
    const rows = await exportRows({ includeArchived: sp.get("archived") === "1", brandId: sp.get("brand_id") });
    const buf = exportXlsx(rows);
    const name = `kinaiauto-kereskedok-${new Date().toISOString().slice(0, 10)}.xlsx`;
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
