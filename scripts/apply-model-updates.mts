// Apply a REVIEWED set of model changes (new models, renames, archives, field
// updates) in one logged transaction. Used after the discovery / price-list
// tools when an editor (or a verified research step) has confirmed the changes.
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/apply-model-updates.mts <changes.json> [--apply]
//
// Without --apply it only prints the plan. Every write goes through the audit
// triggers (data_change_log, model_price_history) with change_source = json.source.
// Nothing is ever deleted: discontinued models are archived (archived_at).
//
// changes.json:
// { "source": "data-refresh-2026-10",
//   "new_models": [{ "brand_slug","name","slug?","category_slug","drive_slug","is_available",
//                    "price_min_m_ft?","price_max_m_ft?","is_deal?","deal_text?","source_url?", "...any models column" }],
//   "renames":    [{ "model_id","name","reason?" }],
//   "archive":    [{ "model_id","reason" }],
//   "updates":    [{ "model_id","patch": { ...models columns }, "source_url?","note?" }],
//   "brand_updates": [{ "brand_slug","patch": { "importer_site?","importer_name?" } }] }
import { readFileSync } from "node:fs";
import { db } from "@/lib/db";

type Json = Record<string, unknown>;
const file = process.argv[2];
const apply = process.argv.includes("--apply");
if (!file) throw new Error("usage: apply-model-updates.mts <changes.json> [--apply]");
const spec = JSON.parse(readFileSync(file, "utf8")) as {
  source?: string;
  new_models?: Json[];
  renames?: { model_id: string; name: string; reason?: string }[];
  archive?: { model_id: string; reason: string }[];
  updates?: { model_id: string; patch: Json; source_url?: string; note?: string }[];
  brand_updates?: { brand_slug: string; patch: { importer_site?: string; importer_name?: string } }[];
};
const source = spec.source ?? "data-refresh-script";
const today = new Date().toISOString().slice(0, 10);

const MODEL_COLS = new Set([
  "name","slug","category_id","drive_id","price_min_m_ft","price_max_m_ft","is_deal","deal_text",
  "length_mm","width_mm","height_mm","wheelbase_mm","trunk_l","seats","power_hp","battery_kwh","range_km",
  "consumption_text","charging_ac_kw","charging_dc_kw","charging_text","acceleration_s","warranty_text",
  "warranty_years","warranty_km","battery_warranty_years","battery_warranty_km","is_available","is_featured",
  "source_url","meta_title","meta_description","data_updated_at","segment",
]);

const slugify = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\+/g, "-plus")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

const sql = db();
const [cats, drives, brands] = await Promise.all([
  sql<{ id: number; slug: string }[]>`select id, slug from categories`,
  sql<{ id: number; slug: string }[]>`select id, slug from drives`,
  sql<{ id: string; slug: string; name: string }[]>`select id, slug, name from brands`,
]);
const pick = (o: Json) => Object.fromEntries(Object.entries(o).filter(([k, v]) => MODEL_COLS.has(k) && v !== undefined));

const log: string[] = [];
await sql.begin(async (tx) => {
  await tx`select set_config('app.change_source', ${source}, true)`;

  for (const n of spec.new_models ?? []) {
    const brand = brands.find((b) => b.slug === n.brand_slug);
    if (!brand) throw new Error(`unknown brand ${n.brand_slug}`);
    const category = cats.find((c) => c.slug === n.category_slug);
    const drive = drives.find((d) => d.slug === n.drive_slug);
    if (!category || !drive) throw new Error(`bad category/drive for ${n.name}`);
    const exists = await tx`select id from models where brand_id = ${brand.id} and lower(name) = lower(${n.name as string})`;
    if (exists.length) { log.push(`= már létezik: ${brand.name} ${n.name}`); continue; }
    const base = (n.slug as string) || slugify(n.name as string);
    const used = new Set((await tx<{ slug: string }[]>`select slug from models where brand_id = ${brand.id}`).map((r) => r.slug));
    let slug = base; let i = 2;
    while (used.has(slug)) slug = `${base}-${i++}`;
    const row = { ...pick(n), slug, brand_id: brand.id, category_id: category.id, drive_id: drive.id,
      data_updated_at: (n.data_updated_at as string) ?? today };
    if (n.source_url) await tx`select set_config('app.price_source_url', ${n.source_url as string}, true)`;
    const [m] = await tx<{ id: string }[]>`insert into models ${tx(row)} returning id`;
    await tx`update discovered_models set status = 'promoted', promoted_model_id = ${m.id}, updated_at = now()
             where brand_id = ${brand.id} and status = 'pending' and kind = 'new_model'
               and regexp_replace(lower(name), '[^a-z0-9]', '', 'g') = regexp_replace(lower(${n.name as string}), '[^a-z0-9]', '', 'g')`;
    log.push(`+ új modell: ${brand.name} ${n.name} (${slug}) ${n.is_available ? "LÁTHATÓ" : "rejtett"} ${n.price_min_m_ft ?? "–"}–${n.price_max_m_ft ?? "–"} M Ft`);
  }

  for (const r of spec.renames ?? []) {
    const [old] = await tx<{ name: string }[]>`select name from models where id = ${r.model_id}`;
    if (!old) throw new Error(`no model ${r.model_id}`);
    await tx`update models set name = ${r.name} where id = ${r.model_id}`;
    log.push(`~ átnevezés: ${old.name} → ${r.name}${r.reason ? ` (${r.reason})` : ""}`);
  }

  for (const u of spec.updates ?? []) {
    const patch = pick(u.patch);
    if (!Object.keys(patch).length) continue;
    await tx`select set_config('app.price_source_url', ${u.source_url ?? ""}, true)`;
    await tx`select set_config('app.price_note', ${u.note ?? ""}, true)`;
    const [m] = await tx<{ name: string }[]>`update models set ${tx({ data_updated_at: today, ...patch })} where id = ${u.model_id} returning name`;
    if (!m) throw new Error(`no model ${u.model_id}`);
    log.push(`* frissítés: ${m.name}: ${Object.entries(patch).map(([k, v]) => `${k}=${v}`).join(", ")}`);
  }

  for (const bu of spec.brand_updates ?? []) {
    const patch = Object.fromEntries(Object.entries(bu.patch).filter(([k]) => k === "importer_site" || k === "importer_name"));
    const [b] = await tx<{ name: string }[]>`update brands set ${tx(patch)} where slug = ${bu.brand_slug} returning name`;
    if (!b) throw new Error(`no brand ${bu.brand_slug}`);
    log.push(`* márka: ${b.name}: ${Object.entries(patch).map(([k, v]) => `${k}=${v}`).join(", ")}`);
  }

  for (const a of spec.archive ?? []) {
    const [m] = await tx<{ name: string }[]>`update models set archived_at = coalesce(archived_at, now()) where id = ${a.model_id} returning name`;
    if (!m) throw new Error(`no model ${a.model_id}`);
    await tx`update discovered_models set status = 'archived', updated_at = now()
             where model_id = ${a.model_id} and kind = 'discontinued' and status = 'pending'`;
    log.push(`− archiválás: ${m.name} (${a.reason})`);
  }

  console.log(log.join("\n"));
  if (!apply) throw new Error("__DRY_RUN__");
}).catch((e) => {
  if ((e as Error).message !== "__DRY_RUN__") throw e;
  console.log("\n(próbafuttatás — semmi nem változott; élesítés: --apply)");
});
await sql.end();
