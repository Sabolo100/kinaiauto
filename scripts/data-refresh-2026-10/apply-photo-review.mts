// Apply a manual photo review (made from contact-sheets.mts) and import the kept
// photos into model_photos. Everything not listed as kept is rejected, so the
// import takes exactly the reviewed set. Idempotent (import skips known sha256).
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/data-refresh-2026-10/apply-photo-review.mts <sheetsDir> <review.json> [--dry]
//
// review.json: { "<job model_name>": { "keep": { "<n>": "exterior|interior|dashboard|rear|trunk|gallery|hero" },
//                                      "primary": <n|null> } }
import { readFileSync } from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { updateCandidates } from "@/lib/photo-collector/jobs";
import { importBatch } from "@/lib/photo-collector/import";

const [dir, file] = process.argv.slice(2);
const dry = process.argv.includes("--dry");
const review = JSON.parse(readFileSync(file, "utf8")) as Record<string, { keep: Record<string, string>; primary?: number | null }>;
const KINDS = new Set(["exterior", "interior", "dashboard", "rear", "trunk", "gallery", "hero"]);
const sql = db();

for (const [name, r] of Object.entries(review)) {
  const sheet = JSON.parse(readFileSync(path.join(dir, `${name.replace(/[^\w.-]+/g, "_")}.json`), "utf8")) as { job: string; index: Record<string, string> };
  const all = Object.values(sheet.index);
  const keep = Object.entries(r.keep).map(([n, kind]) => {
    if (!KINDS.has(kind)) throw new Error(`${name} #${n}: bad kind ${kind}`);
    const id = sheet.index[n];
    if (!id) throw new Error(`${name}: no #${n}`);
    return { id, kind, n: Number(n) };
  });
  const keepIds = new Set(keep.map((k) => k.id));
  const reject = all.filter((id) => !keepIds.has(id));
  console.log(`${name}: ${keep.length} megtartva, ${reject.length} elvetve${r.primary ? `, borító #${r.primary}` : ""}`);
  if (dry) continue;
  if (reject.length) await updateCandidates(sheet.job, reject, { decision: "reject", is_primary: false });
  for (const kind of new Set(keep.map((k) => k.kind))) {
    await updateCandidates(sheet.job, keep.filter((k) => k.kind === kind).map((k) => k.id), { decision: "keep", kind, is_primary: false });
  }
  if (r.primary) await updateCandidates(sheet.job, [sheet.index[String(r.primary)]], { is_primary: true });
  let imported = 0, already = 0;
  for (;;) {
    const res = await importBatch(sheet.job, { limit: 6 });
    imported += res.imported;
    already += res.already;
    for (const e of res.errors) console.log(`  hiba: ${e}`);
    if (res.remaining === 0 || res.imported + res.already === 0) break;
  }
  console.log(`  → importálva ${imported} új, ${already} már megvolt`);
}
await sql.end();
