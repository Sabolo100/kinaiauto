import { NextRequest, NextResponse } from "next/server";
import { seedSources } from "@/lib/dealers/sources";

export const runtime = "nodejs";

/** "Alap források betöltése": insert the built-in registry ({ overwrite: true } also refreshes configs). */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { overwrite?: boolean };
  try {
    return NextResponse.json(await seedSources({ overwrite: Boolean(body.overwrite) }));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
