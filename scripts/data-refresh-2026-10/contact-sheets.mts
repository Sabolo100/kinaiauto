// Numbered contact sheets of photo-collector candidates, for manual review
// when no AI is available. One PNG per job (non-rejected candidates, then the
// auto-rejected ones in a second sheet), plus an index JSON (number → candidate id).
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/data-refresh-2026-10/contact-sheets.mts <outDir> [jobName …]
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { db } from "@/lib/db";

const outDir = process.argv[2];
const only = process.argv.slice(3);
if (!outDir) throw new Error("usage: contact-sheets.mts <outDir> [jobName …]");
mkdirSync(outDir, { recursive: true });
const BASE = (process.env.NEXT_PUBLIC_S3_PUBLIC_BASE || "").replace(/\/$/, "");
const sql = db();

const jobs = await sql<{ id: string; model_name: string }[]>`
  select id, model_name from photo_crawl_jobs where status in ('done','partial') order by created_at`;
const TW = 300, TH = 200, COLS = 6, PAD = 4, LABEL = 22;

async function tile(url: string, n: number, sub: string): Promise<Buffer> {
  let img: Buffer;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    img = await sharp(Buffer.from(await res.arrayBuffer())).resize(TW, TH, { fit: "contain", background: "#222" }).png().toBuffer();
  } catch {
    img = await sharp({ create: { width: TW, height: TH, channels: 3, background: "#600" } }).png().toBuffer();
  }
  const label = Buffer.from(
    `<svg width="${TW}" height="${LABEL}"><rect width="100%" height="100%" fill="#000"/>` +
      `<text x="6" y="16" font-family="Helvetica" font-size="15" fill="#ff0" font-weight="bold">#${n}</text>` +
      `<text x="52" y="16" font-family="Helvetica" font-size="12" fill="#ddd">${sub.replace(/[<&]/g, "")}</text></svg>`,
  );
  return sharp({ create: { width: TW, height: TH + LABEL, channels: 3, background: "#000" } })
    .composite([{ input: img, top: 0, left: 0 }, { input: label, top: TH, left: 0 }])
    .png()
    .toBuffer();
}

for (const j of jobs) {
  if (only.length && !only.includes(j.model_name)) continue;
  const cands = await sql<{ id: string; staging_path: string; width: number; height: number; auto_status: string; score: number }[]>`
    select id, staging_path, width, height, auto_status, score from photo_candidates
    where job_id = ${j.id} order by (auto_status = 'rejected'), score desc, created_at`;
  const index: Record<number, string> = {};
  for (const [part, list] of [
    ["ok", cands.filter((c) => c.auto_status !== "rejected")],
    ["rej", cands.filter((c) => c.auto_status === "rejected")],
  ] as const) {
    if (!list.length) continue;
    const tiles: Buffer[] = [];
    for (const c of list) {
      const n = Object.keys(index).length + 1;
      index[n] = c.id;
      const key = c.staging_path.replace(/^car-photos\//, "");
      tiles.push(await tile(`${BASE}/car-photos/${key}`, n, `${c.width}×${c.height} ${c.auto_status[0]}${c.score}`));
    }
    const rows = Math.ceil(tiles.length / COLS);
    const W = COLS * (TW + PAD), H = rows * (TH + LABEL + PAD);
    const sheet = await sharp({ create: { width: W, height: H, channels: 3, background: "#111" } })
      .composite(tiles.map((t, i) => ({ input: t, left: (i % COLS) * (TW + PAD), top: Math.floor(i / COLS) * (TH + LABEL + PAD) })))
      .jpeg({ quality: 70 })
      .toBuffer();
    const safe = j.model_name.replace(/[^\w.-]+/g, "_");
    writeFileSync(path.join(outDir, `${safe}-${part}.jpg`), sheet);
  }
  writeFileSync(path.join(outDir, `${j.model_name.replace(/[^\w.-]+/g, "_")}.json`), JSON.stringify({ job: j.id, index }, null, 1));
  console.log(`${j.model_name}: ${cands.length}`);
}
await sql.end();
