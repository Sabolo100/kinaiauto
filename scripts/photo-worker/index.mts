// Kinaiauto photo collector — LOCAL WORKER + CLI (Playwright can't run on Vercel).
//
//   cd site && npm run photo-worker                 # poll the queue every 5 s (Ctrl+C = stop after current job)
//   npm run photo-worker -- --once                  # process everything queued, then exit
//   npm run photo-worker -- --job <uuid>            # run one specific job (queued / error / cancelled)
//   npm run photo-worker -- enqueue --brand "Dongfeng" --model "MAGE" --url https://dongfengmotor.hu/mage/ [--url …]
//                         [--model-id <uuid>] [--min-width 900] [--min-height 500] [--max-scroll 90]
//   npm run photo-worker -- inspect --url <page> [--verbose]   # dry crawl, prints what would be downloaded
//   npm run photo-worker -- list                    # recent jobs
//   npm run photo-worker -- requeue-stale           # 'running' > 30 min without heartbeat → queued
//   npm run photo-worker -- categorize --job <uuid> # AI kind classification (same as the CMS button)
//   npm run photo-worker -- import --job <uuid> [--model-id <uuid>]   # import selected images to the model
//
// Env: read from the process, falling back to .env.local (DATABASE_URL, S3_*, OPENAI_API_KEY,
// NEXT_PUBLIC_S3_PUBLIC_BASE). Variables already set in the shell WIN, so a test run can do
//   DATABASE_URL=postgresql://localhost/kinai_test DATABASE_SSL=disable npm run photo-worker -- --once
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// ── env first: src/lib/* read process.env at import time, so everything else is imported dynamically ──
for (const f of [".env.local", ".env"]) {
  const p = path.resolve(process.cwd(), f);
  if (!existsSync(p)) continue;
  for (const line of readFileSync(p, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

type Args = { _: string[]; [k: string]: string | string[] | boolean };
function parseArgs(argv: string[]): Args {
  const out: Args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      out._.push(a);
      continue;
    }
    const key = a.slice(2);
    const next = argv[i + 1];
    const val: string | boolean = next !== undefined && !next.startsWith("--") ? (i++, next) : true;
    const prev = out[key];
    if (prev === undefined) out[key] = val;
    else out[key] = [...(Array.isArray(prev) ? prev : [String(prev)]), String(val)];
  }
  return out;
}
const str = (v: Args[string] | undefined): string | undefined => (Array.isArray(v) ? v[v.length - 1] : typeof v === "string" ? v : undefined);
const list = (v: Args[string] | undefined): string[] => (Array.isArray(v) ? v : typeof v === "string" ? [v] : []);

const ts = () => new Date().toLocaleTimeString("hu-HU", { hour12: false });
const log = (msg: string) => console.log(`[${ts()}] ${msg}`);

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0] ?? "work";
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL nincs beállítva (site/.env.local vagy környezeti változó).");
    process.exit(2);
  }
  const dbHost = (() => {
    try {
      return new URL(process.env.DATABASE_URL!).host || "localhost";
    } catch {
      return "?";
    }
  })();

  const { db, jsonb } = await import("@/lib/db");
  const jobs = await import("@/lib/photo-collector/jobs");
  const sql = db();

  if (cmd === "enqueue") {
    const urls = [...list(args.url), ...args._.slice(1)];
    const job = await jobs.enqueueJob({
      brandName: str(args.brand),
      modelName: str(args.model),
      modelId: str(args["model-id"]) ?? null,
      urls,
      options: { minWidth: str(args["min-width"]), minHeight: str(args["min-height"]), maxScrollSeconds: str(args["max-scroll"]), maxDownloads: str(args["max-downloads"]) },
    });
    log(`sorba állítva: ${job.id} — ${job.brand_name} ${job.model_name}${job.model_id ? ` (modell: ${job.model_id})` : " (nincs CMS modellhez kötve)"}`);
    log(`források: ${job.source_urls.join(", ")}`);
    console.log(job.id);
    await sql.end();
    return;
  }

  if (cmd === "list") {
    const rows = await jobs.listJobs(25);
    for (const j of rows) {
      console.log(
        `${j.id}  ${j.status.padEnd(9)} ${j.created_at.slice(0, 16)}  ${j.brand_name} ${j.model_name}  ` +
          `[${j.n_selected} javasolt / ${j.n_review} ellenőrizendő / ${j.n_rejected} elutasított / ${j.n_imported} importált]`,
      );
    }
    await sql.end();
    return;
  }

  if (cmd === "requeue-stale") {
    const rows = await sql<{ id: string }[]>`
      update photo_crawl_jobs set status = 'queued', worker = null, error = null, updated_at = now()
      where status = 'running' and updated_at < now() - interval '30 minutes' returning id`;
    log(`${rows.length} elakadt futás újra sorba állítva`);
    await sql.end();
    return;
  }

  if (cmd === "categorize") {
    const jobId = str(args.job);
    if (!jobId) throw new Error("--job <uuid> kötelező");
    const { aiCategorizeBatch } = await import("@/lib/photo-collector/ai-categorize");
    let total = 0;
    let after: string | null = null;
    for (;;) {
      const r = await aiCategorizeBatch(jobId, { force: Boolean(args.force), after });
      total += r.processed;
      for (const e of r.errors) log(`  ${e}`);
      log(`AI kategorizálás: +${r.processed} (${r.flagged} gyanús), hátravan ${r.remaining}`);
      if (r.remaining === 0 || !r.after) break;
      after = r.after;
    }
    log(`kész: ${total} kép kategorizálva`);
    await sql.end();
    return;
  }

  if (cmd === "import") {
    const jobId = str(args.job);
    if (!jobId) throw new Error("--job <uuid> kötelező");
    const modelId = str(args["model-id"]);
    if (modelId) await jobs.assignModel(jobId, modelId);
    const { importBatch } = await import("@/lib/photo-collector/import");
    const sum = { imported: 0, already: 0, failed: 0 };
    for (;;) {
      const r = await importBatch(jobId, { limit: 6 });
      sum.imported += r.imported;
      sum.already += r.already;
      sum.failed += r.failed;
      for (const e of r.errors) log(`  hiba: ${e}`);
      log(`import: +${r.imported} új, ${r.already} már importált, hátravan ${r.remaining}`);
      if (r.remaining === 0 || r.imported + r.already === 0) break;
    }
    log(`kész: ${sum.imported} új fotó, ${sum.already} már importált, ${sum.failed} hiba`);
    await sql.end();
    return;
  }

  if (cmd === "inspect") {
    // dry crawl: no DB writes, no uploads — prints what the worker would download
    const { chromium } = await import("playwright");
    const { crawlSource } = await import("./crawl-page.mts");
    const { planDownloads, USER_AGENT } = await import("./run-job.mts");
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1200 }, userAgent: USER_AGENT, locale: "hu-HU" });
      for (const url of [...list(args.url), ...args._.slice(1)]) {
        log(`● ${url}`);
        const r = await crawlSource(context, url, { maxScrollSeconds: Number(str(args["max-scroll"]) ?? 90), log });
        const plan = planDownloads(r.candidates);
        for (const c of plan.queue) console.log(`  ↓ ${c.url}  [${c.foundBy.join(",")}]${c.widthHint ? ` ~${c.widthHint}w` : ""}`);
        if (args.verbose) {
          for (const d of plan.dropped) console.log(`  ✗ ${d.url}  (${d.why})`);
          for (const t of plan.tiny) console.log(`  ✗ ${t.url}  (<20 KB: ${t.contentLength} B)`);
        }
        log(`  ${plan.observed.length} megfigyelt URL, ${plan.queue.length} letöltendő, ${plan.dropped.length} kihagyva, ${plan.tiny.length} túl kicsi`);
      }
    } finally {
      await browser.close();
    }
    await sql.end();
    return;
  }

  if (cmd !== "work") {
    console.error(`ismeretlen parancs: ${cmd}`);
    process.exit(2);
  }

  // ── worker loop ──
  const { runJob, AbortedError } = await import("./run-job.mts");
  const workerId = `${os.hostname()}:${process.pid}`;
  const once = Boolean(args.once);
  const onlyJob = str(args.job);
  let stopping = false;
  let hardStop = false;
  let current: string | null = null;
  const onSignal = () => {
    if (!current) {
      log("leállítás…");
      stopping = true;
      void shutdown(0);
    } else if (!stopping) {
      stopping = true;
      log("leállítás a futó job után (még egy Ctrl+C = azonnali megszakítás)");
    } else {
      hardStop = true;
      log("második Ctrl+C — a futó job megszakítása…");
    }
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", () => {
    stopping = true;
    hardStop = true;
    if (!current) void shutdown(0);
  });

  async function heartbeat(jobId: string | null) {
    await sql`
      insert into photo_worker_heartbeats (worker, last_seen, current_job, info)
      values (${workerId}, now(), ${jobId}, ${jsonb({ db: dbHost, node: process.version })})
      on conflict (worker) do update set last_seen = now(), current_job = excluded.current_job`.catch(() => undefined);
  }
  async function shutdown(code: number) {
    await sql`delete from photo_worker_heartbeats where worker = ${workerId}`.catch(() => undefined);
    await sql.end({ timeout: 5 }).catch(() => undefined);
    process.exit(code);
  }

  async function claim(): Promise<import("@/lib/photo-collector/shared").JobRow | null> {
    if (onlyJob) {
      const [j] = await sql<import("@/lib/photo-collector/shared").JobRow[]>`
        update photo_crawl_jobs
        set status = 'running', started_at = now(), finished_at = null, worker = ${workerId}, error = null,
            progress = ${jsonb({ phase: "crawl" })}, updated_at = now()
        where id = ${onlyJob} and status in ('queued', 'error', 'cancelled')
        returning *`;
      return j ?? null;
    }
    const [j] = await sql<import("@/lib/photo-collector/shared").JobRow[]>`
      update photo_crawl_jobs
      set status = 'running', started_at = now(), finished_at = null, worker = ${workerId}, error = null,
          progress = ${jsonb({ phase: "crawl" })}, updated_at = now()
      where id = (select id from photo_crawl_jobs where status = 'queued' order by created_at
                  for update skip locked limit 1)
      returning *`;
    return j ?? null;
  }

  log(`photo-worker ${workerId} — adatbázis: ${dbHost}${once ? " (--once)" : onlyJob ? ` (--job ${onlyJob})` : " (Ctrl+C = leállítás)"}`);
  let idleLogged = false;
  while (!stopping) {
    await heartbeat(null);
    const job = await claim();
    if (!job) {
      if (onlyJob) {
        log(`a(z) ${onlyJob} job nem futtatható (nem létezik, vagy már fut / kész)`);
        break;
      }
      if (once) break;
      if (!idleLogged) log("várakozás új jobra (5 mp-enként)…");
      idleLogged = true;
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    idleLogged = false;
    current = job.id;
    await heartbeat(job.id);
    // keep-alive while a long page load / scroll runs (the CMS treats 30 min of silence as stuck)
    const beat = setInterval(() => {
      void heartbeat(job.id);
      void sql`update photo_crawl_jobs set updated_at = now() where id = ${job.id} and status = 'running'`.catch(() => undefined);
    }, 15_000);
    try {
      const { status, report } = await runJob(job, { workerId, log, shouldAbort: () => hardStop });
      await sql`
        update photo_crawl_jobs
        set status = ${status}, report = ${jsonb(report)}, finished_at = now(), updated_at = now(),
            error = ${status === "error" ? "Egyik forrásoldal sem dolgozható fel — lásd a riportot." : null}
        where id = ${job.id}`;
      log(`job ${job.id} → ${status}`);
    } catch (e) {
      const aborted = e instanceof AbortedError;
      const msg = (e as Error).message ?? String(e);
      log(`✗ job ${job.id} ${aborted ? "megszakítva" : "hiba"}: ${msg}`);
      if (!aborted) console.error(e);
      await sql`
        update photo_crawl_jobs set status = 'error', error = ${msg.slice(0, 1000)}, finished_at = now(), updated_at = now()
        where id = ${job.id}`.catch(() => undefined);
    } finally {
      clearInterval(beat);
    }
    current = null;
    if (onlyJob) break;
  }
  await shutdown(0);
}

main().catch((e) => {
  if (e instanceof Error && e.name === "InputError") console.error(`Hiba: ${e.message}`);
  else console.error(e instanceof Error ? e.stack ?? e.message : e);
  process.exit(1);
});
