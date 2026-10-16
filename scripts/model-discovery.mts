// CLI for the model-discovery engine (same logic as CMS → "Új modellek keresése").
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/model-discovery.mts [--brand byd,mg] [--days 183] [--new-brands] [--write] [--json out.json]
//
// Default is a DRY RUN (prints findings). --write inserts the findings into the
// discovered_models work table exactly like the CMS job does — the editor still
// approves every item in the CMS. Never changes models/brands directly.
import { writeFileSync } from "node:fs";
import { db, jsonb } from "@/lib/db";
import { discoverNewBrands, discoverNewModelsForBrand, modelKey } from "@/lib/model-discovery";

const args = process.argv.slice(2);
const arg = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const only = arg("--brand")?.split(",").map((s) => s.trim().toLowerCase());
const days = Number(arg("--days") ?? 183);
const write = args.includes("--write");
const jsonOut = arg("--json");

const sql = db();
const brands = await sql<{ id: string; name: string; slug: string; importer_site: string | null }[]>`
  select id, name, slug, importer_site from brands where is_active order by sort_order`;
const report: Record<string, unknown>[] = [];
const allModels = await sql<{ id: string; name: string; brand: string; archived: boolean }[]>`
  select m.id, m.name, b.name as brand, m.archived_at is not null as archived from models m join brands b on b.id = m.brand_id`;

let jobId: string | null = null;
if (write) {
  const [job] = await sql<{ id: string }[]>`
    insert into model_discovery_jobs (status, brand_ids, progress, total_found, options)
    values ('running', ${jsonb(brands.map((b) => b.id))}, '{}'::jsonb, 0, ${jsonb({ maxAgeDays: days, source: "cli" })})
    returning id`;
  jobId = job.id;
}

type Found = { b: (typeof brands)[number]; r: Awaited<ReturnType<typeof discoverNewModelsForBrand>> };
const found: Found[] = [];
for (const b of brands) {
  if (only && !only.includes(b.slug) && !only.includes(b.name.toLowerCase())) continue;
  const models = await sql<{ id: string; name: string; archived: boolean }[]>`
    select id, name, archived_at is not null as archived from models where brand_id = ${b.id}`;
  const t0 = Date.now();
  const r = await discoverNewModelsForBrand({ name: b.name, importer_site: b.importer_site }, models, { maxAgeDays: days, allModels });
  found.push({ b, r });
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  console.log(`\n■ ${b.name} (${secs}s) — hivatalos kínálat: ${r.lineup.method}, ${r.lineup.models.length} modell${r.error ? ` · HIBA: ${r.error}` : ""}`);
  console.log(`  oldal: ${r.lineup.models.map((m) => m.name + (m.price_text ? ` [${m.price_text}]` : "")).join(" | ")}`);
}

// Models confirmed on ANY official site of this run are not discontinued.
const seenAll = new Set(found.flatMap((f) => f.r.seenModelIds));
for (const { b, r } of found) {
  r.discontinued = r.discontinued.filter((d) => !seenAll.has(d.model_id));
  console.log(`\n■ ${b.name}`);
  for (const c of r.candidates) console.log(`  + ÚJ: ${c.name} (${c.confidence}) — ${c.reason ?? ""} ${c.sources[0]?.url ?? ""}`);
  for (const d of r.discontinued) console.log(`  − MEGSZŰNT?: ${d.name}`);
  report.push({ brand: b.name, lineup: r.lineup, candidates: r.candidates, discontinued: r.discontinued, error: r.error });

  if (write && jobId) {
    const pending = await sql<{ name: string; kind: string; model_id: string | null }[]>`
      select name, kind, model_id from discovered_models where brand_id = ${b.id} and status = 'pending'`;
    const pk = new Set(pending.filter((p) => p.kind === "new_model").map((p) => modelKey(p.name, b.name)));
    const pd = new Set(pending.filter((p) => p.kind === "discontinued").map((p) => p.model_id));
    for (const c of r.candidates.filter((c) => !pk.has(modelKey(c.name, b.name)))) {
      await sql`insert into discovered_models
        (brand_id, name, category_guess, drive_guess, reason, sources, confidence, status, found_by_job, kind, provider, official_url)
        values (${b.id}, ${c.name}, ${c.category_guess}, ${c.drive_guess}, ${c.reason}, ${jsonb(c.sources)}, ${c.confidence},
                'pending', ${jobId}, 'new_model', ${r.provider}, ${c.sources.find((s) => s.kind === "official")?.url ?? null})`;
    }
    for (const d of r.discontinued.filter((d) => !pd.has(d.model_id))) {
      await sql`insert into discovered_models
        (brand_id, name, reason, sources, confidence, status, found_by_job, kind, model_id, provider, official_url)
        values (${b.id}, ${d.name}, ${d.reason},
                ${jsonb(d.official_url ? [{ url: d.official_url, title: "Hivatalos magyar oldal", date: null, kind: "official" }] : [])},
                'medium', 'pending', ${jobId}, 'discontinued', ${d.model_id}, 'official-site', ${d.official_url})`;
    }
  }
}

if (args.includes("--new-brands")) {
  const all = await sql<{ name: string }[]>`select name from brands`;
  const nb = await discoverNewBrands(all.map((x) => x.name), Math.max(days, 92));
  console.log(`\n■ Új márkák${nb.error ? ` · HIBA: ${nb.error}` : ""}`);
  for (const x of nb.brands) console.log(`  + ${x.name} (${x.confidence}) — ${x.reason ?? ""} ${x.site ?? ""} ${x.sources[0]?.url ?? ""}`);
  report.push({ newBrands: nb });
  if (write && jobId) {
    for (const x of nb.brands) {
      await sql`insert into discovered_models (brand_id, name, reason, sources, confidence, status, found_by_job, kind, provider, official_url)
        values (null, ${x.name}, ${[x.reason, x.importer ? `Importőr: ${x.importer}` : null].filter(Boolean).join(" · ") || null},
                ${jsonb(x.sources)}, ${x.confidence}, 'pending', ${jobId}, 'new_brand', 'openai', ${x.site})`;
    }
  }
}

if (write && jobId) await sql`update model_discovery_jobs set status = 'completed', updated_at = now() where id = ${jobId}`;
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2));
await sql.end();
