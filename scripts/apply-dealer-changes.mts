// Apply a REVIEWED set of dealer changes in one logged transaction (audit
// triggers → data_change_log). Dry-run unless --apply. Nothing is deleted:
// dealers that are no longer sales points are archived (is_active=false).
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/apply-dealer-changes.mts <changes.json> [--apply]
//
// { "updates":[{id,label,patch{email,extra_emails,extra_phones,phone,website,street}}],
//   "archive":[{id,reason}], "new":[{brand,name,zip,city,street,email,phone,website,lat,lng,source_url}],
//   "checked":[id…] }   // ids confirmed on the official list today → last_checked_at
import { readFileSync } from "node:fs";
import { db, jsonb } from "@/lib/db";

type Patch = Record<string, unknown>;
const spec = JSON.parse(readFileSync(process.argv[2], "utf8")) as {
  updates: { id: string; label: string; patch: Patch }[];
  archive: { id: string; reason: string }[];
  new: Record<string, string | number | null>[];
  checked: string[];
};
const apply = process.argv.includes("--apply");
const COLS = new Set(["email", "extra_emails", "extra_phones", "phone", "website", "street"]);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const sql = db();
const now = new Date().toISOString();

await sql.begin(async (tx) => {
  await tx`select set_config('app.change_source', 'dealer-review-2026-12', true)`;
  for (const u of spec.updates) {
    const p: Patch = {};
    for (const [k, v] of Object.entries(u.patch)) {
      if (!COLS.has(k)) throw new Error(`column not allowed: ${k}`);
      if (k === "email" && !EMAIL.test(String(v))) throw new Error(`${u.label}: bad e-mail ${v}`);
      p[k] = Array.isArray(v) ? jsonb(v) : v;
    }
    const [old] = await tx<{ email: string | null }[]>`select email from dealers where id = ${u.id} and is_active`;
    if (!old) throw new Error(`no active dealer ${u.id} (${u.label})`);
    await tx`update dealers set ${tx(p)} where id = ${u.id}`;
    if (u.patch.email) console.log(`* ${u.label}: ${old.email || "—"} → ${u.patch.email}`);
  }
  for (const a of spec.archive) {
    const [d] = await tx<{ name: string }[]>`
      update dealers set is_active = false, archived_at = now(), missing_from_source = true,
        notes = concat_ws(E'\n', nullif(notes, ''), ${`Archiválva 2026-12-26: ${a.reason}`}::text)
      where id = ${a.id} and is_active returning name`;
    if (!d) throw new Error(`cannot archive ${a.id}`);
    console.log(`- archív: ${d.name}`);
  }
  for (const n of spec.new) {
    if (!EMAIL.test(String(n.email))) throw new Error(`${n.name}: bad e-mail`);
    const [b] = await tx<{ id: string }[]>`select id from brands where slug = ${n.brand}`;
    const dup = await tx`select 1 from dealers where brand_id = ${b.id} and is_active and zip_code = ${n.zip} and street = ${n.street}`;
    if (dup.length) throw new Error(`duplicate: ${n.brand} ${n.name}`);
    await tx`insert into dealers ${tx({
      brand_id: b.id, name: n.name, zip_code: n.zip, city: n.city, street: n.street, email: n.email,
      phone: n.phone || null, website: n.website || null, lat: n.lat || null, lng: n.lng || null,
      source_url: n.source_url || null, data_source: "official_source", last_checked_at: now, is_active: true,
    })}`;
    console.log(`+ ${n.brand}: ${n.name} (${n.city}) ${n.email}`);
  }
  await tx`update dealers set last_checked_at = ${now} where id = any(${spec.checked})`;
  if (!apply) throw new Error("__DRY_RUN__");
}).catch((e) => {
  if ((e as Error).message !== "__DRY_RUN__") throw e;
  console.log("\n(próba — semmi nem változott; élesítés: --apply)");
});
await sql.end();
