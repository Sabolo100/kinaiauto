// Source registry (dealer_sources) CRUD + seeding from seed-sources.ts.
import "server-only";
import { db, jsonb } from "@/lib/db";
import { SEED_SOURCES } from "./seed-sources";
import { normKey } from "./text";
import { PARSER_KINDS, type DealerSource, type ParserKind, type SourceConfig } from "./types";

export type SourceInput = {
  brand_id?: string;
  url?: string;
  parser?: ParserKind;
  label?: string | null;
  config?: SourceConfig | string | null;
  expected_count?: number | string | null;
  is_active?: boolean;
};

function cleanInput(b: SourceInput, partial: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (b.url !== undefined) {
    const u = new URL(String(b.url).trim()); // throws on invalid
    if (!/^https?:$/.test(u.protocol)) throw new Error("Csak http(s) URL adható meg.");
    out.url = u.toString();
  } else if (!partial) throw new Error("URL kötelező.");
  if (b.brand_id !== undefined) out.brand_id = b.brand_id;
  else if (!partial) throw new Error("Márka kötelező.");
  if (b.parser !== undefined) {
    if (!PARSER_KINDS.includes(b.parser)) throw new Error(`Ismeretlen parser: ${b.parser}`);
    out.parser = b.parser;
  } else if (!partial) out.parser = "llm";
  if (b.label !== undefined) out.label = b.label ? String(b.label).trim() : null;
  if (b.config !== undefined) {
    const cfg = typeof b.config === "string" ? (b.config.trim() ? JSON.parse(b.config) : {}) : b.config ?? {};
    if (typeof cfg !== "object" || Array.isArray(cfg)) throw new Error("A config JSON objektum legyen.");
    out.config = jsonb(cfg);
  }
  if (b.expected_count !== undefined) {
    const n = b.expected_count === null || b.expected_count === "" ? null : Number(b.expected_count);
    if (n !== null && (!Number.isInteger(n) || n < 0)) throw new Error("A várt darabszám egész szám legyen.");
    out.expected_count = n;
  }
  if (b.is_active !== undefined) out.is_active = Boolean(b.is_active);
  return out;
}

export async function listSources() {
  return db()<(DealerSource & { brand_name: string; brand_slug: string })[]>`
    select s.*, b.name as brand_name, b.slug as brand_slug
      from dealer_sources s join brands b on b.id = s.brand_id
     order by b.name, s.parser, s.url`;
}

export async function createSource(b: SourceInput) {
  const row = cleanInput(b, false);
  const sql = db();
  const [s] = await sql<DealerSource[]>`insert into dealer_sources ${sql(row as never)} returning *`;
  return s;
}

export async function updateSource(id: string, b: SourceInput) {
  const row = cleanInput(b, true);
  if (!Object.keys(row).length) throw new Error("Nincs módosítandó mező.");
  const sql = db();
  const [s] = await sql<DealerSource[]>`update dealer_sources set ${sql(row as never)} where id = ${id} returning *`;
  return s ?? null;
}

/** Removing a source only removes configuration (logs keep their url; candidates are kept). */
export async function deleteSource(id: string) {
  await db()`delete from dealer_sources where id = ${id}`;
}

/** Insert the built-in seed list. Existing (brand, url) pairs are kept unless overwrite=true. */
export async function seedSources(opts: { overwrite?: boolean } = {}) {
  const sql = db();
  const brands = await sql<{ id: string; name: string; slug: string }[]>`select id, name, slug from brands where archived_at is null`;
  const find = (key: string) => brands.find((b) => b.slug === key || normKey(b.name) === normKey(key));
  let inserted = 0;
  let updated = 0;
  const skipped: string[] = [];
  for (const s of SEED_SOURCES) {
    const brand = find(s.brand);
    if (!brand) {
      skipped.push(`${s.brand}: nincs ilyen márka az adatbázisban`);
      continue;
    }
    const row = {
      brand_id: brand.id, url: s.url, parser: s.parser, label: s.label ?? null,
      config: jsonb(s.config ?? {}), expected_count: s.expected_count ?? null, is_active: s.is_active ?? true,
    };
    const res = opts.overwrite
      ? await sql`
          insert into dealer_sources ${sql(row as never)}
          on conflict (brand_id, url) do update
             set parser = excluded.parser, label = excluded.label, config = excluded.config,
                 expected_count = excluded.expected_count, is_active = excluded.is_active
          returning (xmax = 0) as inserted`
      : await sql`insert into dealer_sources ${sql(row as never)} on conflict (brand_id, url) do nothing returning true as inserted`;
    if (res.length && (res[0] as { inserted: boolean }).inserted) inserted++;
    else if (res.length) updated++;
  }
  // Brands without any source → reported so the editor can add a URL (parser 'llm').
  const [{ missing }] = await sql<{ missing: string[] | null }[]>`
    select array_agg(b.name order by b.name) as missing from brands b
     where b.archived_at is null and not exists (select 1 from dealer_sources s where s.brand_id = b.id)`;
  return { inserted, updated, skipped, brandsWithoutSource: missing ?? [] };
}
