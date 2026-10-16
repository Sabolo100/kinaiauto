// Which DB models a price-list line may be matched against (server-only).
//   • the brand's own models + models of brands sharing its importer host
//     (joint lists, e.g. Omoda + Jaecoo on omodajaecoo.hu)
//   • any other brand ONLY when the line explicitly starts with that brand's
//     name ("VOYAH DREAM" on dongfengmotor.hu's list)
import "server-only";
import { db } from "@/lib/db";
import { matchModel, rawTokens, type MatchModel, type MatchResult } from "./core";
import { bareHost } from "./http";

export type MatchContext = {
  brand: { id: string; name: string; slug: string; importer_site: string | null };
  models: MatchModel[]; // own + siblings
  others: { id: string; name: string; tokens: string[]; models: MatchModel[] }[];
};

export async function loadMatchContext(brandId: string): Promise<MatchContext> {
  const sql = db();
  const [brand] = await sql<MatchContext["brand"][]>`
    select id, name, slug, importer_site from brands where id = ${brandId}`;
  if (!brand) throw new Error("márka nem található");
  const host = brand.importer_site ? bareHost(brand.importer_site) : "";
  const brands = await sql<{ id: string; name: string; importer_site: string | null }[]>`
    select id, name, importer_site from brands where archived_at is null`;
  const rows = await sql<{ id: string; name: string; brand_id: string; brand_name: string }[]>`
    select m.id, m.name, m.brand_id, b.name as brand_name
      from models m join brands b on b.id = m.brand_id
     where m.archived_at is null
     order by b.sort_order, m.name`;
  const all: MatchModel[] = rows.map((r) => ({ id: r.id, name: r.name, brandId: r.brand_id, brandName: r.brand_name }));
  const sibling = new Set(
    brands.filter((b) => b.id === brand.id || (host && b.importer_site && bareHost(b.importer_site) === host)).map((b) => b.id),
  );
  return {
    brand,
    models: all.filter((m) => sibling.has(m.brandId)),
    others: brands
      .filter((b) => !sibling.has(b.id))
      .map((b) => ({ id: b.id, name: b.name, tokens: rawTokens(b.name), models: all.filter((m) => m.brandId === b.id) })),
  };
}

export function matchLine(
  ctx: MatchContext,
  it: { model_name: string; variant?: string | null; db_model_hint?: string | null; brand?: string | null },
): MatchResult & { name: string } {
  const lineBrand = it.brand?.trim() || null;
  const startsWithBrand = lineBrand && rawTokens(it.model_name).slice(0, rawTokens(lineBrand).length).join(" ") === rawTokens(lineBrand).join(" ");
  const name = lineBrand && !startsWithBrand ? `${lineBrand} ${it.model_name}` : it.model_name;
  const toks = rawTokens(name);
  const other = ctx.others.find((o) => o.tokens.length > 0 && o.tokens.length < toks.length && o.tokens.every((t, i) => toks[i] === t));
  const pool = other ? other.models : ctx.models;
  const r = matchModel({ model_name: name, variant: it.variant, db_model_hint: it.db_model_hint }, pool, other?.id ?? ctx.brand.id);
  return { ...r, name };
}
