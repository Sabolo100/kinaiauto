// Background-free car images for the home page "Élő nézet" (live view).
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/cutouts/build.mts            # new / changed models only
//   npx tsx --tsconfig tsconfig.scripts.json scripts/cutouts/build.mts --force    # everything
//   npx tsx --tsconfig tsconfig.scripts.json scripts/cutouts/build.mts --only byd/seal
//
// Reads the models from the database (read-only), downloads one exterior photo per
// model, lifts the car off its background with macOS Vision (lift.swift, runs
// locally), cleans the edges (refine.ts), and writes
//   public/cutouts/<name>.<hash>.<width>.webp   four sizes, transparent
//   src/data/car-cutouts.json                   manifest used by the live view
//   src/data/panel-images.json                  small versions of the brand logos and body-type drawings
//   scripts/cutouts/sources.json                which photo each cutout came from
// A model without a cutout still works: the live view falls back to its round photo.
// Look at the results before committing; fix a bad one in picks.json.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { refine } from "./refine";

for (const f of [".env.local", ".env"]) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
if (process.platform !== "darwin") throw new Error("A kivágás a macOS Vision keretrendszert használja, csak Macen fut.");

const WIDTHS = [144, 256, 560, 1120]; // 144 = phones, where a disc is about 40 px
const OUT_DIR = "public/cutouts";
const MANIFEST = "src/data/car-cutouts.json";
const PANEL = "src/data/panel-images.json";
const SOURCES = "scripts/cutouts/sources.json";
const PICKS = "scripts/cutouts/picks.json";

type Entry = { f: string; w: number; h: number; s: number[]; face: 1 | -1; tint: string };
type Pick = { photo?: string; face?: 1 | -1; /** degrees clockwise, for a shot taken at a slant */ turn?: number };

const args = process.argv.slice(2);
const force = args.includes("--force");
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null;
const readJson = <T,>(f: string, fallback: T): T => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : fallback);
const picks = readJson<Record<string, Pick>>(PICKS, {});
const manifest = readJson<Record<string, Entry>>(MANIFEST, {});
const sources = readJson<Record<string, string>>(SOURCES, {});

const { dbRo } = await import("@/lib/db");
const { brandLogoUrl, photoUrl } = await import("@/lib/media-urls");
const models = await dbRo()<{ slug: string; brand_slug: string; primary_photo_path: string | null }[]>`
  select slug, brand_slug, primary_photo_path from v_models where is_available = true`;
if (!models.length) throw new Error("Nem jött modell az adatbázisból.");

const tmp = mkdtempSync(path.join(os.tmpdir(), "cutouts-"));
mkdirSync(OUT_DIR, { recursive: true });

// ── which models need work ───────────────────────────────────────────────────
type Job = { key: string; photo: string; input: string; output: string };
const jobs: Job[] = [];
for (const m of models) {
  const key = `${m.brand_slug}/${m.slug}`;
  const pick = picks[key] ?? {};
  const photo = pick.photo ?? m.primary_photo_path;
  if (manifest[key]) manifest[key].face = pick.face ?? -1;
  if (!photo || (only && key !== only)) continue;
  if (!force && manifest[key] && sources[key] === photo) continue;
  const safe = key.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  jobs.push({ key, photo, input: path.join(tmp, `${safe}.src`), output: path.join(tmp, safe) });
}
console.log(`${models.length} modell, ${jobs.length} kivágás készül`);

// ── download (8 at a time) ───────────────────────────────────────────────────
const queue = [...jobs];
const failed = new Set<string>();
await Promise.all(
  Array.from({ length: 8 }, async () => {
    for (let j = queue.shift(); j; j = queue.shift()) {
      try {
        const url = photoUrl(j.photo)!.split("/").map((s, i) => (i < 3 ? s : encodeURIComponent(decodeURIComponent(s)))).join("/");
        const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
        if (!res.ok) throw new Error(String(res.status));
        writeFileSync(j.input, Buffer.from(await res.arrayBuffer()));
      } catch (e) {
        failed.add(j.key);
        console.log(`  letöltési hiba: ${j.key} (${(e as Error).message})`);
      }
    }
  }),
);

// ── lift ─────────────────────────────────────────────────────────────────────
const todo = jobs.filter((j) => !failed.has(j.key));
if (todo.length) {
  const bin = path.join(tmp, "lift");
  execFileSync("swiftc", ["-O", "-o", bin, "scripts/cutouts/lift.swift"], { stdio: "inherit" });
  const r = spawnSync(bin, { input: todo.map((j) => `${j.input}\t${j.output}`).join("\n") + "\n", encoding: "utf8", maxBuffer: 1 << 26 });
  for (const line of r.stdout.trim().split("\n").filter(Boolean)) {
    const o = JSON.parse(line) as { out: string; err?: string };
    if (o.err) console.log(`  nincs kivágás: ${path.basename(o.out)} (${o.err})`);
  }
}

// ── resize, tint, write (6 at a time) ────────────────────────────────────────
const ready = todo.filter((j) => existsSync(`${j.output}.mask.png`));
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let j = ready.shift(); j; j = ready.shift()) await writeCutout(j);
  }),
);

// ── small versions for the filter panel ──────────────────────────────────────
// The logos and drawings are 50–200 kB each but are shown 50 px wide. Keyed by the
// original path, so a logo replaced in the CMS simply falls back to the original.
const panel: Record<string, string> = {};
const { CAT_ICON } = await import("@/components/home/cat-meta");
const logos = await dbRo()<{ logo_path: string }[]>`select storage_path as logo_path from brand_logos where variant = 'primary'`;
if (!logos.length) throw new Error("Nem jött márkalogó az adatbázisból.");
const drawings: { from: string; name: string; load: () => Promise<Buffer> }[] = [
  ...logos.filter((l) => !/\.svg$/i.test(l.logo_path)).map((l) => ({
    from: l.logo_path,
    name: `logo-${l.logo_path.split("/")[0].toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    load: async () => {
      const res = await fetch(brandLogoUrl(l.logo_path)!, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(String(res.status));
      return Buffer.from(await res.arrayBuffer());
    },
  })),
  ...Object.entries(CAT_ICON).map(([slug, from]) => ({ from, name: `tipus-${slug}`, load: async () => readFileSync(path.join("public", from)) })),
];
await Promise.all(drawings.map(async (d) => {
  try {
    const small = await sharp(await d.load()).resize({ width: 160, height: 92, fit: "inside", withoutEnlargement: true }).webp({ quality: 86, alphaQuality: 90, effort: 6 }).toBuffer();
    const file = `${d.name}.${createHash("sha1").update(small).digest("hex").slice(0, 6)}.webp`;
    writeFileSync(path.join(OUT_DIR, file), small);
    panel[d.from] = `/cutouts/${file}`;
  } catch (e) {
    console.log(`  kimaradt: ${d.from} (${(e as Error).message})`);
  }
}));

// ── drop what no model uses any more ─────────────────────────────────────────
const live = new Set(models.map((m) => `${m.brand_slug}/${m.slug}`));
for (const k of Object.keys(manifest)) if (!live.has(k)) { delete manifest[k]; delete sources[k]; }
const used = new Set([...Object.values(manifest).flatMap((e) => e.s.map((w) => `${e.f}.${w}.webp`)), ...Object.values(panel).map((u) => path.basename(u))]);
for (const f of readdirSync(OUT_DIR)) if (f.endsWith(".webp") && !used.has(f)) rmSync(path.join(OUT_DIR, f));

const sorted = <T,>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(MANIFEST, "{\n" + Object.entries(sorted(manifest)).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n") + "\n}\n");
writeFileSync(SOURCES, JSON.stringify(sorted(sources), null, 2) + "\n");
writeFileSync(PANEL, JSON.stringify(sorted(panel), null, 2) + "\n");
rmSync(tmp, { recursive: true, force: true });
const missing = [...live].filter((k) => !manifest[k]);
console.log(`kész: ${Object.keys(manifest).length} kivágás${missing.length ? `, hiányzik: ${missing.join(", ")}` : ""}`);
process.exit(0);

async function writeCutout(j: Job) {
  // a little larger than the largest size we write, so the edges stay crisp
  const size = { width: Math.round(Math.max(...WIDTHS) * 1.25), withoutEnlargement: true };
  const photo = await sharp(`${j.output}.photo.png`).resize(size).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  const mask = await sharp(`${j.output}.mask.png`).resize(photo.info.width, photo.info.height, { fit: "fill" }).extractChannel(0).raw().toBuffer();
  const cut = refine(photo.data, mask, photo.info.width, photo.info.height);
  const level = await sharp(cut, { raw: { width: photo.info.width, height: photo.info.height, channels: 4 } })
    .rotate(picks[j.key]?.turn ?? 0, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  const trimmed = await sharp(level).trim({ threshold: 8 }).png().toBuffer({ resolveWithObject: true });
  const { width, height } = trimmed.info;
  const name = `${j.key.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.${createHash("sha1").update(trimmed.data).digest("hex").slice(0, 6)}`;
  const sizes = [...new Set(WIDTHS.map((w) => Math.min(w, width)))];
  for (const w of sizes) {
    await sharp(trimmed.data)
      .resize({ width: w, kernel: "lanczos3" })
      .webp({ quality: 80, alphaQuality: 88, effort: 6, smartSubsample: true })
      .toFile(path.join(OUT_DIR, `${name}.${w}.webp`));
  }
  manifest[j.key] = { f: name, w: width, h: height, s: sizes, face: picks[j.key]?.face ?? -1, tint: await discTint(trimmed.data) };
  sources[j.key] = j.photo;
}

// ── colour of the disc behind the car ────────────────────────────────────────
// The disc picks up a breath of the car's paint. White and silver cars get a
// slightly deeper warm grey so they still stand out from the page background.
async function discTint(png: Buffer): Promise<string> {
  const { data, info } = await sharp(png).resize({ width: 120 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const buckets = Array.from({ length: 24 }, () => ({ w: 0, x: 0, y: 0, c: 0 }));
  let body = 0, light = 0;
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const i = (y * info.width + x) * 4;
      if (data[i + 3] < 220) continue;
      const [L, a, b] = rgbToOklab(data[i], data[i + 1], data[i + 2]);
      if (L < 0.3) continue; // tyres, glass, grille
      body++;
      light += L;
      const c = Math.hypot(a, b);
      if (c < 0.035) continue;
      const h = (Math.atan2(b, a) + Math.PI * 2) % (Math.PI * 2);
      const k = buckets[Math.min(23, Math.floor((h / (Math.PI * 2)) * 24))];
      k.w++; k.x += a; k.y += b; k.c += c;
    }
  }
  const meanL = body ? light / body : 0.6;
  // strongest hue = best run of three neighbouring buckets
  let best = { w: 0, x: 0, y: 0, c: 0 };
  for (let i = 0; i < 24; i++) {
    const s = { w: 0, x: 0, y: 0, c: 0 };
    for (const d of [-1, 0, 1]) { const k = buckets[(i + d + 24) % 24]; s.w += k.w; s.x += k.x; s.y += k.y; s.c += k.c; }
    if (s.w > best.w) best = s;
  }
  const coloured = body > 0 && best.w / body > 0.22;
  if (coloured) {
    const c = Math.min(0.045, (best.c / best.w) * 0.42);
    return oklchToHex(0.895, c, Math.atan2(best.y, best.x));
  }
  return meanL > 0.66 ? oklchToHex(0.872, 0.012, (92 * Math.PI) / 180) : oklchToHex(0.902, 0.01, (88 * Math.PI) / 180);
}
function rgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const f = (v: number) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  const R = f(r), G = f(g), B = f(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function oklchToHex(L: number, C: number, h: number): string {
  const a = C * Math.cos(h), b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const out = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  return "#" + out.map((v) => { const c = Math.max(0, Math.min(1, v)); const g = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055; return Math.round(g * 255).toString(16).padStart(2, "0"); }).join("");
}
