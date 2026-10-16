// 2026-10 data refresh — apply the reviewed dealer decisions (run 2026-10-16).
//   accept: every NEW dealer from the official sources (BYD/Chery JSON API, MG map JSON, …)
//   accept: every UPDATE except Firefly (suspicious britishmotors.hu e-mail → deferred)
//   archive: MISSING dealers (verified: MG Petrányi + Schneider Kaposvár are now
//            "Service Store" only, sales moved to BYD; Nyitrai, C-Mobil, Qualité,
//            Duna Óbuda no longer listed) — except Dongfeng Birdiecar (= importer) → deferred
// Dealers are archived (is_active=false, archived_at), never deleted.
//
//   cd site && set -a && source .env.local && set +a && \
//   npx tsx --tsconfig tsconfig.scripts.json scripts/data-refresh-2026-10/decide-dealers.mts
import { db } from "@/lib/db";
import { decideCandidate } from "@/lib/dealers/decisions";

const sql = db();
const rows = await sql<{ id: string; kind: string; brand: string; name: string }[]>`
  select c.id, c.kind, b.name as brand,
         coalesce(c.payload->>'name', c.payload->'record'->>'name', '') as name
  from dealer_candidates c join brands b on b.id = c.brand_id
  where c.status = 'pending' order by b.name, c.kind`;
const counts: Record<string, number> = {};
for (const r of rows) {
  const [cur] = await sql<{ status: string }[]>`select status from dealer_candidates where id = ${r.id}`;
  if (cur.status !== "pending") continue; // already handled via its Omoda/Jaecoo sibling
  let action: "accept" | "archive" | "defer";
  let note: string | undefined;
  if (r.kind === "new") action = "accept";
  else if (r.kind === "update") {
    action = r.brand === "Firefly" ? "defer" : "accept";
    if (action === "defer") note = "Gyanús e-mail (britishmotors.hu) — kézi ellenőrzés";
  } else if (r.kind === "missing") {
    if (r.brand === "Dongfeng") {
      action = "defer";
      note = "Birdiecar = importőr; kézi döntés";
    } else {
      action = "archive";
      note = "Nem szerepel a hivatalos márkakereskedő-listán (2026-10-16 ellenőrzés)";
    }
  } else {
    action = "defer";
    note = `kind=${r.kind}`;
  }
  try {
    await decideCandidate(r.id, action, { note });
    counts[`${r.kind}:${action}`] = (counts[`${r.kind}:${action}`] ?? 0) + 1;
    process.stdout.write(".");
  } catch (e) {
    console.log(`\nHIBA ${r.brand} ${r.name} ${r.kind}: ${(e as Error).message}`);
  }
}
console.log("\n", counts);
await sql.end();
