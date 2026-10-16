import { NextRequest, NextResponse } from "next/server";
import { loadBrands } from "@/lib/dealers/sync";
import { createSource, listSources } from "@/lib/dealers/sources";
import { HAS_AI } from "@/lib/ai";

export const runtime = "nodejs";

export async function GET() {
  try {
    const [sources, brands] = await Promise.all([listSources(), loadBrands()]);
    return NextResponse.json({ sources, brands, hasAi: HAS_AI });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

/** Add a source. Minimal body: { brand_id, url } → parser 'llm'. */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ error: "invalid body" }, { status: 400 });
  try {
    const source = await createSource(body);
    return NextResponse.json({ source });
  } catch (e) {
    const msg = (e as Error).message;
    const dup = /duplicate key/i.test(msg);
    return NextResponse.json({ error: dup ? "Ez az URL már szerepel ennél a márkánál." : msg }, { status: dup ? 409 : 400 });
  }
}
