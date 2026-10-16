// Dealer updater CLI (same engine as the CMS page /c4m5s6/kereskedo-frissites).
// Useful locally where a headless Chrome is available for "browser" sources.
//
//   cd site && set -a && source .env.local && set +a && \
//   DATABASE_URL=postgresql://localhost/kinai_test DATABASE_SSL=disable \
//   npx tsx --tsconfig tsconfig.scripts.json scripts/dealer-sync.mts <command>
//
// Commands:
//   seed [--overwrite]              load the built-in source registry
//   run [slug …]                    full sync (all brands, or the given brand slugs); prints the run id
//   validate                        recompute verification_status / validation_issues
//   geocode [--limit N] [--retry]   geocode dealers without GPS (≤ 1 req/s)
//   export <file.xlsx> [--archived] Excel export with split contact columns
//   report <run_id|latest> [--out file.md]  Markdown dry-run report of a run
import { writeFileSync } from "node:fs";
import { db } from "@/lib/db";
import { seedSources } from "@/lib/dealers/sources";
import { createRun, finalizeRun, runUnit } from "@/lib/dealers/sync";
import { exportRows, geocodeMissing, runValidation } from "@/lib/dealers/service";
import { exportXlsx } from "@/lib/dealers/export";
import { buildRunReport } from "@/lib/dealers/report";

const [cmd, ...args] = process.argv.slice(2);
const flag = (f: string) => args.includes(f);
const opt = (f: string) => {
  const i = args.indexOf(f);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
  const sql = db();
  switch (cmd) {
    case "seed":
      console.log(await seedSources({ overwrite: flag("--overwrite") }));
      break;
    case "run": {
      const slugs = args.filter((a) => !a.startsWith("--"));
      const brands = slugs.length ? await sql<{ id: string }[]>`select id from brands where slug in ${sql(slugs)}` : [];
      const { runId, units } = await createRun(brands.map((b) => b.id));
      console.log(`run ${runId}: ${units.length} unit(s)`);
      for (const u of units) {
        const t0 = Date.now();
        const res = await runUnit(runId, u.source_ids, { force: flag("--force") });
        for (const r of res) {
          console.log(
            `  [${r.brand}] ${u.parser} ${u.url} → ${r.status} ${r.records} rec${r.expected ? ` / ${r.expected} jelzett` : ""}` +
              ` ${JSON.stringify(r.candidates)} auto=${r.autoChecked} (${((Date.now() - t0) / 1000).toFixed(1)} s)${r.error ? ` ERR: ${r.error}` : ""}`,
          );
        }
      }
      const stats = await finalizeRun(runId);
      console.log("finalize:", JSON.stringify({ candidates: stats.candidates, autoChecked: stats.autoChecked, notes: stats.brandNotes }));
      console.log("validation:", await runValidation());
      console.log(`RUN_ID=${runId}`);
      break;
    }
    case "validate":
      console.log(await runValidation());
      break;
    case "geocode": {
      const limit = Number(opt("--limit") ?? 5);
      let total = 0;
      for (;;) {
        const r = await geocodeMissing({ limit, retryFailed: flag("--retry") });
        total += r.updated.length;
        for (const u of r.updated) console.log(`  ✓ ${u.name}: ${u.lat}, ${u.lng} (${u.provider})`);
        for (const f of r.failed) console.log(`  ✗ ${f.name}: ${f.reason}`);
        if (!r.processed || !r.remaining || flag("--once")) break;
      }
      console.log(`geocoded: ${total}`);
      break;
    }
    case "export": {
      const file = args.find((a) => !a.startsWith("--")) ?? "kereskedok.xlsx";
      const rows = await exportRows({ includeArchived: flag("--archived") });
      writeFileSync(file, exportXlsx(rows));
      console.log(`${rows.length} rows → ${file}`);
      break;
    }
    case "report": {
      let runId = args.find((a) => !a.startsWith("--") && a !== opt("--out"));
      if (!runId || runId === "latest") {
        const [r] = await sql<{ id: string }[]>`select id from dealer_sync_runs order by started_at desc limit 1`;
        runId = r?.id;
      }
      if (!runId) throw new Error("Nincs futás");
      const md = await buildRunReport(runId);
      const out = opt("--out");
      if (out) {
        writeFileSync(out, md);
        console.log(`report → ${out}`);
      } else console.log(md);
      break;
    }
    default:
      console.log("usage: dealer-sync.mts seed|run|validate|geocode|export|report …");
  }
  await sql.end({ timeout: 5 });
}

main().catch(async (e) => {
  console.error(e);
  await db().end({ timeout: 5 }).catch(() => {});
  process.exit(1);
});
