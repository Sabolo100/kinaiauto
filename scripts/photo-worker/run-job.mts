// One crawl job end-to-end: crawl every source URL (a failing URL never loses the
// others) → larger-variant guesses → download (SSRF-safe) → 20 KB hard discard →
// sharp probe / hash / signature → filters + score → de-dupe (one master per photo,
// ~2560 px preferred) → "already on the model" check → downscale >2560 → upload to
// car-photos/_staging/<jobId>/ → photo_candidates rows + progress + final report.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser } from "playwright";
import { db, jsonb } from "@/lib/db";
import { downloadObject, listAllKeys, removeObjects, uploadObject } from "@/lib/storage";
import { assertPublicHost, safeFetch } from "@/lib/photo-collector/net-safety";
import { colorDistance, dedupeImages, hamming, type DedupeImage } from "@/lib/photo-collector/dedupe";
import { scoreImage, shouldHardDiscard } from "@/lib/photo-collector/scoring";
import { buildFileName, contentTypeForExt, descriptiveNameFromUrls, extForFormat, uniqueFileName } from "@/lib/photo-collector/naming";
import { isRasterImageUrl, largerVariantUrls, widthFromUrl } from "@/lib/photo-collector/url-utils";
import {
  clampOptions,
  HARD_DISCARD_BYTES,
  type AutoStatus,
  type JobProgress,
  type JobRow,
  type PhotoKind,
  type SourceProgress,
} from "@/lib/photo-collector/shared";
import { crawlSource, type RawCandidate } from "./crawl-page.mts";
import { makeMaster, probeImage, sha256, visualSignature } from "./image-ops.mts";

export const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";

export class AbortedError extends Error {}

export type RunContext = {
  workerId: string;
  log: (msg: string) => void;
  shouldAbort: () => boolean;
};

type Downloaded = DedupeImage & {
  tmpFile: string;
  requestedUrl: string;
  originalUrl: string;
  sourcePageUrl: string;
  foundBy: string[];
  altText?: string;
  context?: string;
  format: string;
  autoStatus: AutoStatus;
  rejectionReason: string | null;
  kindHint: PhotoKind | null;
};

const DOWNLOAD_CONCURRENCY = 6;

function mergeCandidates(list: RawCandidate[]): RawCandidate[] {
  const map = new Map<string, RawCandidate>();
  for (const c of list) {
    const cur = map.get(c.url);
    if (!cur) {
      map.set(c.url, { ...c, foundBy: [...new Set(c.foundBy)] });
      continue;
    }
    cur.foundBy = [...new Set([...cur.foundBy, ...c.foundBy])];
    cur.altText = cur.altText ?? c.altText;
    cur.context = cur.context ?? c.context;
    cur.widthHint = Math.max(cur.widthHint ?? 0, c.widthHint ?? 0) || null;
    cur.contentLength = cur.contentLength ?? c.contentLength;
    cur.contentType = cur.contentType ?? c.contentType;
    // prefer the "observed" original over a variant's
    if (!c.foundBy.includes("variant") && cur.foundBy.includes("variant")) cur.originalUrl = c.originalUrl;
  }
  return [...map.values()];
}

async function pool<T>(items: T[], n: number, fn: (it: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i], i);
      }
    }),
  );
}

/** Merge observed candidates, add larger-variant guesses, drop non-raster / known-tiny ones, biggest first. */
export function planDownloads(all: RawCandidate[]) {
  const observed = mergeCandidates(all);
  const withVariants: RawCandidate[] = [...observed];
  for (const c of observed) {
    for (const v of largerVariantUrls(c.url)) {
      withVariants.push({ ...c, url: v, originalUrl: c.originalUrl, foundBy: [...c.foundBy, "variant"], contentLength: null, contentType: null, widthHint: widthFromUrl(v) });
    }
  }
  const dropped: { url: string; why: string }[] = [];
  let queue = mergeCandidates(withVariants).filter((c) => {
    let why: string | null = null;
    if (/\.(svg|gif|ico)(\?|$)/i.test(c.url)) why = "svg/gif/ico";
    else if (c.contentType && !/^image\/(jpe?g|png|webp|avif|tiff)/i.test(c.contentType)) why = `content-type ${c.contentType}`;
    else if (!isRasterImageUrl(c.url) && !c.contentType && !/[?&](w|width|format|fm)=|\/_next\/image/i.test(c.url)) why = "nem képfájl URL";
    if (why) dropped.push({ url: c.url, why });
    return !why;
  });
  // Known-tiny network responses are hard discards — no need to download them.
  const tiny = queue.filter((c) => c.contentLength != null && c.contentLength < HARD_DISCARD_BYTES && !c.foundBy.includes("variant"));
  queue = queue.filter((c) => !tiny.includes(c));
  queue.sort((a, b) => (b.widthHint ?? widthFromUrl(b.url) ?? 1000) - (a.widthHint ?? widthFromUrl(a.url) ?? 1000));
  return { observed, withVariants, queue, tiny, dropped };
}

export async function runJob(job: JobRow, ctx: RunContext): Promise<{ status: JobRow["status"]; report: Record<string, unknown> }> {
  const sql = db();
  const { log } = ctx;
  const startedAt = new Date().toISOString();
  const options = clampOptions(job.options);
  const errors: { source?: string; url?: string; message: string }[] = [];
  const sources: Record<string, SourceProgress> = Object.fromEntries(job.source_urls.map((u) => [u, { status: "pending" } as SourceProgress]));
  const progress: JobProgress = { phase: "crawl", sources, found: 0, downloaded: 0, discarded: 0, stored: 0, failed: 0 };
  const tmpDir = path.join(os.tmpdir(), "kinai-photo-worker", job.id);

  let lastSave = 0;
  const saveProgress = async (force = false) => {
    if (!force && Date.now() - lastSave < 3000) return;
    lastSave = Date.now();
    await sql`update photo_crawl_jobs set progress = ${jsonb(progress)}, updated_at = now() where id = ${job.id}`;
    await sql`
      insert into photo_worker_heartbeats (worker, last_seen, current_job) values (${ctx.workerId}, now(), ${job.id})
      on conflict (worker) do update set last_seen = now(), current_job = excluded.current_job`.catch(() => undefined);
  };
  const checkAbort = () => {
    if (ctx.shouldAbort()) throw new AbortedError("a worker leállítva (Ctrl+C) — a futás újra sorba állítható");
  };

  log(`▶ ${job.brand_name} ${job.model_name} — ${job.source_urls.length} forrás, min ${options.minWidth}×${options.minHeight}`);

  // ── 0. leftovers of an interrupted earlier attempt ──
  const [prev] = await sql<{ n: number; imported: number }[]>`
    select count(*)::int as n, count(*) filter (where imported_photo_id is not null)::int as imported
    from photo_candidates where job_id = ${job.id}`;
  const keepShas = new Set<string>();
  if (prev.n > 0) {
    if (prev.imported === 0) {
      log(`  korábbi, félbemaradt futás ${prev.n} jelöltje törlődik (staging + sorok)`);
      const keys = (await listAllKeys("car-photos", `_staging/${job.id}/`)).map((k) => k.key);
      for (let i = 0; i < keys.length; i += 900) await removeObjects("car-photos", keys.slice(i, i + 900));
      await sql`delete from photo_candidates where job_id = ${job.id}`;
    } else {
      const rows = await sql<{ sha256: string }[]>`select sha256 from photo_candidates where job_id = ${job.id}`;
      rows.forEach((r) => keepShas.add(r.sha256));
      log(`  ${prev.n} korábbi jelölt megmarad (${prev.imported} már importálva)`);
    }
  }

  // ── context for scoring: brand's other models; existing photos of the linked model ──
  const siblingModels = job.brand_id
    ? (await sql<{ name: string }[]>`select name from models where brand_id = ${job.brand_id} and archived_at is null and (${job.model_id}::uuid is null or id <> ${job.model_id})`).map((r) => r.name)
    : [];
  const existing: { path: string; sig: { dhash: string; colors: string }; ratio: number }[] = [];
  if (job.model_id) {
    const photos = await sql<{ storage_path: string }[]>`
      select storage_path from model_photos where model_id = ${job.model_id} order by sort_order, created_at limit 80`;
    for (const p of photos) {
      try {
        const buf = await downloadObject("car-photos", p.storage_path);
        const pr = await probeImage(buf);
        existing.push({ path: p.storage_path, sig: await visualSignature(buf), ratio: pr.width / pr.height });
      } catch {
        /* missing/unsupported object — ignore */
      }
    }
    if (photos.length) log(`  a modell meglévő ${existing.length}/${photos.length} fotója betöltve az összevetéshez`);
  }

  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(tmpDir, { recursive: true });
  let browser: Browser | null = null;

  try {
    // ── 1. crawl every source ──
    const all: RawCandidate[] = [];
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1200 },
      userAgent: USER_AGENT,
      locale: "hu-HU",
      ignoreHTTPSErrors: true,
    });
    // SSRF guard for EVERY request the page makes (incl. redirects / sub-resources);
    // also skip video/audio to save bandwidth.
    await context.route("**/*", async (route) => {
      const req = route.request();
      if (req.resourceType() === "media") return route.abort("blockedbyclient");
      try {
        const u = new URL(req.url());
        if (u.protocol === "http:" || u.protocol === "https:") await assertPublicHost(u.hostname);
        return route.continue();
      } catch {
        return route.abort("blockedbyclient");
      }
    });

    for (const url of job.source_urls) {
      checkAbort();
      sources[url] = { status: "running" };
      await saveProgress(true);
      log(`● ${url}`);
      try {
        const r = await crawlSource(context, url, { maxScrollSeconds: options.maxScrollSeconds, log });
        all.push(...r.candidates);
        sources[url] = {
          status: "processed",
          dom: r.dom,
          json: r.json,
          network: r.network,
          found: new Set(r.candidates.map((c) => c.url)).size,
          reachedBottom: r.reachedBottom,
          scrollSeconds: r.scrollSeconds,
          finalUrl: r.finalUrl !== url ? r.finalUrl : undefined,
          message: r.reachedBottom ? undefined : `az oldal alját nem érte el ${options.maxScrollSeconds} mp alatt`,
        };
      } catch (e) {
        const message = (e as Error).message.split("\n")[0].slice(0, 300);
        log(`  ✗ hiba: ${message}`);
        errors.push({ source: url, message });
        sources[url] = { status: "failed", message };
      }
      await saveProgress(true);
    }
    await context.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
    browser = null;

    const processedSources = Object.values(sources).filter((s) => s.status === "processed").length;
    if (processedSources === 0) {
      const report = { startedAt, finishedAt: new Date().toISOString(), options, sources, errors, stored: 0 };
      return { status: "error", report };
    }

    // ── 2. candidates + conservative larger variants ──
    const plan = planDownloads(all);
    const observed = plan.observed;
    const withVariants = plan.withVariants;
    let queue = plan.queue;
    progress.discarded = plan.tiny.length;
    if (queue.length > options.maxDownloads) {
      errors.push({ message: `${queue.length} kép-URL, ebből az első ${options.maxDownloads} letöltve (maxDownloads)` });
      queue = queue.slice(0, options.maxDownloads);
    }
    progress.found = observed.length;
    progress.phase = "download";
    log(`  ${observed.length} egyedi kép-URL (+${withVariants.length - observed.length} nagyobb-variáns tipp) → ${queue.length} letöltés`);
    await saveProgress(true);

    // ── 3. download + probe + score ──
    const ctxScore = { brand: job.brand_name, model: job.model_name, minWidth: options.minWidth, minHeight: options.minHeight, siblingModels };
    const downloaded: Downloaded[] = [];
    await pool(queue, DOWNLOAD_CONCURRENCY, async (c, i) => {
      if (ctx.shouldAbort()) return;
      try {
        const res = await safeFetch(c.url, {
          headers: {
            "user-agent": USER_AGENT,
            accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            referer: c.sourcePageUrl,
          },
          timeoutMs: 30_000,
        });
        if (res.contentType && /^text\/html/i.test(res.contentType)) throw new Error("nem kép (HTML válasz)");
        if (shouldHardDiscard(res.body.length)) {
          progress.discarded = (progress.discarded ?? 0) + 1;
          return; // never stored, never shown
        }
        const probe = await probeImage(res.body);
        const hash = sha256(res.body);
        const sig = await visualSignature(res.body);
        const s = scoreImage(
          { url: res.finalUrl, originalUrl: c.originalUrl, sourcePageUrl: c.sourcePageUrl, width: probe.width, height: probe.height, foundBy: c.foundBy, altText: c.altText, context: c.context },
          ctxScore,
        );
        const tmpFile = path.join(tmpDir, `${i}.bin`);
        await writeFile(tmpFile, res.body);
        downloaded.push({
          key: String(i),
          url: res.finalUrl,
          requestedUrl: c.url,
          originalUrl: c.originalUrl,
          sourcePageUrl: c.sourcePageUrl,
          foundBy: c.foundBy,
          altText: c.altText,
          context: c.context,
          width: probe.width,
          height: probe.height,
          format: probe.format,
          bytes: res.body.length,
          sha256: hash,
          dhash: sig.dhash,
          colors: sig.colors,
          score: s.score,
          rejected: s.autoStatus === "rejected",
          autoStatus: s.autoStatus,
          rejectionReason: s.rejectionReason,
          kindHint: s.kindHint,
          tmpFile,
        });
        progress.downloaded = downloaded.length;
      } catch (e) {
        progress.failed = (progress.failed ?? 0) + 1;
        // guessed variants failing (404/403) is expected → don't flood the report
        if (!c.foundBy.includes("variant")) errors.push({ source: c.sourcePageUrl, url: c.url, message: (e as Error).message.slice(0, 200) });
      }
      await saveProgress().catch(() => undefined);
    });
    checkAbort();
    log(`  letöltve ${downloaded.length}, 20 KB alatt eldobva ${progress.discarded}, hibás/nem elérhető ${progress.failed}`);

    // ── 4. de-dupe ──
    progress.phase = "dedupe";
    await saveProgress(true);
    const groups = dedupeImages(downloaded);
    const byKey = new Map(downloaded.map((d) => [d.key, d]));
    const masters = groups
      .filter((g) => !keepShas.has(g.master.sha256))
      .sort((a, b) => b.master.score - a.master.score || b.master.width - a.master.width);
    log(`  ${downloaded.length} kép → ${groups.length} egyedi fotó (${downloaded.length - groups.length} méretvariáns/duplikátum összevonva)`);

    // ── 5. names, "already on the model", upload, rows ──
    progress.phase = "upload";
    await saveProgress(true);
    const used = new Set<string>();
    const names = new Map<string, string>();
    masters.forEach((g, idx) => {
      const m = g.master;
      const desc = descriptiveNameFromUrls([m.originalUrl, m.requestedUrl, m.url], job.brand_name, job.model_name);
      // final format/size are only known after the downscale; the name uses the stored size
      const scale = m.width > 2560 ? 2560 / m.width : 1;
      const w = Math.round(m.width * scale);
      const h = Math.round(m.height * scale);
      const ext = extForFormat(m.format === "tiff" ? "jpeg" : m.format);
      names.set(m.key, uniqueFileName(buildFileName({ brand: job.brand_name, model: job.model_name, index: idx + 1, width: w, height: h, descriptive: desc, category: m.kindHint ?? "car", ext }), used));
    });

    let stored = 0;
    const counts = { selected: 0, needs_review: 0, rejected: 0 };
    for (const g of masters) {
      checkAbort();
      const m = g.master;
      let autoStatus = m.autoStatus;
      const reasons: string[] = m.rejectionReason ? [m.rejectionReason] : [];

      const ratio = m.width / m.height;
      const dup = existing.find(
        (e) => Math.abs(e.ratio - ratio) / ratio < 0.05 && hamming(e.sig.dhash, m.dhash!) <= 6 && colorDistance(e.sig.colors, m.colors!) <= 30,
      );
      if (dup) {
        autoStatus = "rejected";
        reasons.unshift(`már szerepel a modell fotói között (${dup.path})`);
      } else if (g.possibleDuplicateOf) {
        const other = byKey.get(g.possibleDuplicateOf);
        if (autoStatus === "selected") autoStatus = "needs_review";
        reasons.push(`lehetséges duplikátum: ${other ? names.get(other.key) ?? other.url : "?"}`);
      }

      try {
        const buf = await readFile(m.tmpFile);
        const master = await makeMaster(buf, { width: m.width, height: m.height, format: m.format });
        const ext = extForFormat(master.format);
        let fileName = names.get(m.key)!;
        if (!fileName.endsWith(`.${ext}`)) fileName = fileName.replace(/\.[a-z0-9]+$/, `.${ext}`);
        const key = `_staging/${job.id}/${fileName}`;
        await uploadObject("car-photos", key, master.buf, contentTypeForExt(ext), { cacheControl: "public, max-age=86400" });
        const variants = [
          ...(master.resized ? [{ url: m.url, width: m.width, height: m.height, kb: Math.round(m.bytes / 1024), reason: "eredeti (2560 px-re kicsinyítve)" }] : []),
          ...g.merged.map(({ image, reason }) => ({ url: image.url, width: image.width, height: image.height, kb: Math.round(image.bytes / 1024), reason })),
        ];
        const inserted = await sql`
          insert into photo_candidates (job_id, staging_path, file_name, sha256, phash, width, height, format, file_size_kb,
                                        score, auto_status, rejection_reason, source_page_url, original_url, final_url, found_by, variants)
          values (${job.id}, ${key}, ${fileName}, ${m.sha256}, ${`${m.dhash}:${m.colors}`}, ${master.width}, ${master.height},
                  ${master.format}, ${Math.round(master.buf.length / 1024)}, ${m.score}, ${autoStatus},
                  ${reasons.length ? reasons.join("; ").slice(0, 500) : null}, ${m.sourcePageUrl}, ${m.originalUrl}, ${m.url},
                  ${jsonb([...new Set([...m.foundBy, ...g.merged.flatMap((x) => x.image.foundBy)])])}, ${jsonb(variants)})
          on conflict (job_id, sha256) do nothing`;
        if (inserted.count === 0) {
          await removeObjects("car-photos", [key]).catch(() => undefined);
          continue;
        }
        stored++;
        counts[autoStatus]++;
        progress.stored = stored;
        await saveProgress();
      } catch (e) {
        errors.push({ url: m.url, message: `feltöltés/mentés hiba: ${(e as Error).message.slice(0, 200)}` });
      }
    }

    const failedSources = Object.values(sources).filter((s) => s.status === "failed").length;
    const report = {
      startedAt,
      finishedAt: new Date().toISOString(),
      options,
      sources,
      sourcesProcessed: processedSources,
      sourcesFailed: failedSources,
      imageUrlsFound: observed.length,
      variantGuesses: withVariants.length - observed.length,
      downloadAttempts: queue.length,
      imagesDownloaded: downloaded.length,
      hardDiscarded: progress.discarded,
      downloadFailures: progress.failed,
      duplicatesMerged: downloaded.length - groups.length,
      imagesStored: stored,
      imagesSelected: counts.selected,
      imagesNeedsReview: counts.needs_review,
      imagesRejected: counts.rejected,
      existingModelPhotosCompared: existing.length,
      errors: errors.slice(0, 200),
      errorsTotal: errors.length,
    };
    progress.phase = "done";
    await saveProgress(true);
    log(`✔ tárolva ${stored} (javasolt ${counts.selected}, ellenőrizendő ${counts.needs_review}, elutasított ${counts.rejected})`);
    return { status: failedSources > 0 ? "partial" : "done", report };
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
