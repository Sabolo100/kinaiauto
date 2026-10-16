import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";

export const runtime = "nodejs";

/**
 * Review queue. ?status=open (pending+deferred, default) | pending | deferred | decided | all,
 * ?brand_id=, ?kind=. Each row embeds the current dealer snapshot for the diff view.
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const status = sp.get("status") ?? "open";
  const brandId = sp.get("brand_id");
  const kind = sp.get("kind");
  try {
    const sql = db();
    const statusCond =
      status === "all" ? sql`true`
      : status === "decided" ? sql`c.status in ('accepted','merged','rejected')`
      : status === "open" ? sql`c.status in ('pending','deferred')`
      : sql`c.status = ${status}`;
    const candidates = await sql`
      select c.*, b.name as brand_name, s.label as source_label, s.url as source_url_cfg, s.parser as source_parser,
             case when d.id is null then null else json_build_object(
               'id', d.id, 'name', d.name, 'zip_code', d.zip_code, 'city', d.city, 'street', d.street,
               'email', d.email, 'phone', d.phone, 'extra_emails', d.extra_emails, 'extra_phones', d.extra_phones,
               'website', d.website, 'lat', d.lat, 'lng', d.lng, 'is_active', d.is_active, 'archived_at', d.archived_at,
               'manual_override', d.manual_override) end as dealer
        from dealer_candidates c
        join brands b on b.id = c.brand_id
        left join dealer_sources s on s.id = c.source_id
        left join dealers d on d.id = c.dealer_id
       where ${statusCond}
         and ${brandId ? sql`c.brand_id = ${brandId}` : sql`true`}
         and ${kind ? sql`c.kind = ${kind}` : sql`true`}
       order by b.name, case c.kind when 'parser_error' then 0 when 'count_gap' then 1 when 'new' then 2
                when 'conflict' then 3 when 'update' then 4 else 5 end, c.created_at desc
       limit 1000`;
    // Merge targets for "new" candidates: the brand's dealers.
    const brandIds = [...new Set(candidates.filter((c) => c.kind === "new").map((c) => c.brand_id as string))];
    const dealers = brandIds.length
      ? await sql`select id, brand_id, name, city, street, is_active from dealers where brand_id in ${sql(brandIds)} order by name`
      : [];
    const [counts] = await sql`
      select count(*) filter (where status = 'pending')::int as pending,
             count(*) filter (where status = 'deferred')::int as deferred,
             count(*) filter (where status in ('accepted','merged','rejected'))::int as decided
        from dealer_candidates`;
    return NextResponse.json({ candidates, dealers, counts });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
