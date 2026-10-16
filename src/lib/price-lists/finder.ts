// Price-list FINDER: given a brand, locate candidate official Hungarian price
// list documents (PDF per model, one PDF for all models, or an HTML price page).
//
// Strategy (no brand-specific code — everything is driven by DB data):
//   1. Official hosts = brands.importer_site + hosts of the brand's models'
//      source_url + hosts of already-saved price_sources.
//   2. Crawl: homepage(s) + robots.txt/sitemaps + common paths (/arlista,
//      /arlistak, /arak, /letoltesek, /dokumentumok, /modellek …); follow
//      price-ish pages and model pages one level deep, collecting PDF links
//      (also bare .pdf URLs inside scripts/JSON).
//   3. Rank (scorePriceLink: "árlista" keyword, PDF, current year, model name,
//      recent Last-Modified; catalogues/privacy docs penalised). HTML pages with
//      ≥ 3 HUF amounts and a price keyword become 'page' candidates.
//   4. Fallback (or on demand): aiWebResearch, keeping only URLs on official
//      hosts (or hosts containing the brand slug) that actually respond.
//   5. saveSources() upserts the winners into price_sources (found_by crawl /
//      search / manual) — existing rows keep their is_active flag.
import "server-only";
import { renderHarvestPdfLinks } from "./render";
import { db } from "@/lib/db";
import { aiWebResearch, HAS_AI, parseJsonLoose } from "@/lib/ai";
import { countHufAmounts, scorePriceLink } from "./core";
import {
  bareHost,
  extractLinks,
  httpGet,
  htmlTitle,
  htmlToText,
  isPdfBuffer,
  looksLikePdfUrl,
  pool,
  type PageLink,
} from "./http";

export type BrandRef = { id: string; name: string; slug: string; importer_site: string | null };

export type FoundCandidate = {
  url: string;
  kind: "pdf" | "page";
  label: string | null;
  score: number;
  reasons: string[];
  found_by: "crawl" | "search";
  found_on: string | null;
  last_modified: string | null;
};

export type FindResult = {
  candidates: FoundCandidate[];
  officialHosts: string[];
  fetched: number;
  usedAi: boolean;
  aiNote?: string;
  log: string[];
};

const COMMON_PATHS = [
  "arlista", "arlistak", "arak", "arjegyzek", "arjegyzekek", "letoltesek", "letoltes",
  "letoltheto-dokumentumok", "dokumentumok", "modellek", "modelljeink", "ajanlatok", "akciok",
];
const PRICE_PAGE_RE = /(árlist|arlist|árjegyz|arjegyz|árak|\barak\b|arlista|pricelist|price-list|letölt|letolt|download|dokumentum)/i;
const MODEL_PAGE_RE = /\/[^/]*(model|auto|jarmu|car)[^/]*\/[^/]+/i;
// configurators, forms, finance, dealer locators … never hold the price-list link
const SKIP_PAGE_RE = /(konfigur|configur|tesztvezet|test-?drive|ajanlatker|ajánlatkér|compare|osszehasonl|finansz|lizing|leasing|kapcsolat|contact|dealer|kereskedo|markakereskedo|login|account|kosar|cart|hirek|news|blog|karrier|career|\.(jpe?g|png|webp|svg|zip|mp4)$)/i;
const PRICE_TEXT_RE = /(listaár|listaar|árlista|arlista|kezdőár|kezdoar|bruttó|brutto|vételár|veteliar|ár\s*:|ártól|-tól)/i;

const MAX_FETCHES = 70;
const KEEP = 25; // max candidates saved per run

function absBase(site: string): string {
  const s = site.trim().replace(/\/+$/, "");
  return s.includes("://") ? s : `https://${s}`;
}

function sameOfficial(u: string, hosts: string[]): boolean {
  const h = bareHost(u);
  return !!h && hosts.some((o) => h === o || h.endsWith(`.${o}`));
}

/** Locate candidate price-list documents for one brand (does not write to the DB). */
export async function findPriceListSources(
  brand: BrandRef,
  opts: { useAi?: "auto" | "always" | "never"; now?: Date } = {},
): Promise<FindResult> {
  const sql = db();
  const now = opts.now ?? new Date();
  const log: string[] = [];
  const useAi = opts.useAi ?? "auto";

  const models = await sql<{ name: string; slug: string; source_url: string | null }[]>`
    select name, slug, source_url from models where brand_id = ${brand.id} and archived_at is null`;
  const existing = await sql<{ url: string; kind: string }[]>`
    select url, kind from price_sources where brand_id = ${brand.id}`;
  const modelNames = models.map((m) => m.name.replace(new RegExp(`^${escapeRe(brand.name)}\\s+`, "i"), ""));

  // ── 1. official hosts + seeds ──
  const seeds: string[] = [];
  const hosts = new Set<string>();
  if (brand.importer_site) {
    seeds.push(absBase(brand.importer_site));
    hosts.add(bareHost(brand.importer_site));
  }
  for (const m of models) if (m.source_url) hosts.add(bareHost(m.source_url));
  for (const s of existing) hosts.add(bareHost(s.url));
  hosts.delete("");
  for (const h of hosts) seeds.push(`https://${h}`);
  for (const s of existing) if (s.kind === "page") seeds.push(s.url);

  const visited = new Set<string>();
  const pdfs = new Map<string, { url: string; text: string; foundOn: string; ctxBonus: number }>();
  const pages = new Map<string, FoundCandidate>();
  const priceLikePages = new Set<string>(); // official pages that call themselves price lists
  let fetched = 0;

  // Fetch one page, register PDF links + price pages; returns follow-up links.
  async function scan(url: string, level: number): Promise<PageLink[]> {
    const key = url.replace(/#.*$/, "");
    if (visited.has(key) || fetched >= MAX_FETCHES) return [];
    visited.add(key);
    fetched++;
    const r = await httpGet(url, { timeoutMs: 12_000, maxBytes: 6_000_000 });
    if (process.env.PL_DEBUG) console.log(`  [scan L${level}] ${r.status || r.error} ${url}`);
    if (!r.ok) {
      if (level === 0 && r.status !== 404) log.push(`${url}: ${r.status || r.error}`);
      return [];
    }
    if (r.url !== url) {
      // redirect to an official twin (nio.com/hu → www.nio-auto.hu) is fine; a parked
      // domain / unrelated host is not — never trust its content
      const h = bareHost(r.url);
      const fromLabel = bareHost(url).split(".")[0];
      if (h && !hosts.has(h)) {
        if (fromLabel && h.includes(fromLabel.replace(/-?(auto|motor|motors|hungary|hu)$/, ""))) hosts.add(h);
        else {
          log.push(`${url} → ${r.url} (idegen tartomány, kihagyva)`);
          return [];
        }
      }
    }
    if (isPdfBuffer(r.buf) || r.contentType.includes("pdf")) {
      pdfs.set(r.url, { url: r.url, text: "", foundOn: url, ctxBonus: 0 });
      return [];
    }
    if (!/html|xml|text/i.test(r.contentType)) return [];
    const html = r.buf.toString("utf8");
    const title = htmlTitle(html) ?? "";
    const text = htmlToText(html);
    const isPricePage = PRICE_PAGE_RE.test(`${decodeSafe(r.url)} ${title}`);
    if (isPricePage && sameOfficial(r.url, Array.from(hosts))) priceLikePages.add(r.url);

    // HTML price page?
    const amounts = countHufAmounts(text);
    if (amounts >= 3 && (isPricePage || PRICE_TEXT_RE.test(text)) && sameOfficial(r.url, Array.from(hosts))) {
      const s = scorePriceLink({ url: r.url, text: title, isPdf: false }, { now, modelNames });
      pages.set(r.url, {
        url: r.url, kind: "page", label: title || null,
        score: s.score + Math.min(amounts, 12) / 2,
        reasons: [...s.reasons, `${amounts} db Ft-összeg az oldalon`],
        found_by: "crawl", found_on: url === r.url ? null : url, last_modified: r.lastModified,
      });
    }

    const links = extractLinks(html, r.url);
    for (const l of links) {
      if (looksLikePdfUrl(l.url)) {
        const prev = pdfs.get(l.url);
        const ctxBonus = isPricePage ? 3 : 0;
        if (!prev || prev.ctxBonus < ctxBonus || (!prev.text && l.text)) {
          pdfs.set(l.url, { url: l.url, text: l.text || prev?.text || "", foundOn: r.url, ctxBonus: Math.max(ctxBonus, prev?.ctxBonus ?? 0) });
        }
      }
    }
    return links;
  }

  // ── 2a. sitemaps ──
  const sitemapUrls = new Set<string>();
  await pool(Array.from(hosts).slice(0, 4), 4, async (h) => {
    const r = await httpGet(`https://${h}/robots.txt`, { timeoutMs: 8_000, maxBytes: 300_000 });
    if (r.ok) {
      for (const m of r.buf.toString("utf8").matchAll(/^\s*sitemap:\s*(\S+)/gim)) {
        if (sameOfficial(m[1], Array.from(hosts))) sitemapUrls.add(m[1]);
      }
    }
    if (sitemapUrls.size === 0) {
      sitemapUrls.add(`https://${h}/sitemap.xml`);
      sitemapUrls.add(`https://${h}/sitemap_index.xml`);
    }
  });
  const sitemapLocs: string[] = [];
  const childMaps: string[] = [];
  await pool(Array.from(sitemapUrls).slice(0, 6), 3, async (u) => {
    const r = await httpGet(u, { timeoutMs: 10_000, maxBytes: 5_000_000 });
    if (!r.ok) return;
    const xml = r.buf.toString("utf8");
    const locs = Array.from(xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)).map((m) => m[1].replace(/&amp;/g, "&"));
    if (/<sitemapindex/i.test(xml)) childMaps.push(...locs);
    else sitemapLocs.push(...locs);
  });
  // prefer page/post/download child sitemaps, skip image/product/tag maps
  childMaps.sort((a, b) => Number(/page|post|download|media|attachment|arlist/i.test(b)) - Number(/page|post|download|media|attachment|arlist/i.test(a)));
  await pool(childMaps.filter((u) => !/image|tag|author|category|product_cat/i.test(u)).slice(0, 6), 3, async (u) => {
    const r = await httpGet(u, { timeoutMs: 10_000, maxBytes: 5_000_000 });
    if (!r.ok) return;
    for (const m of r.buf.toString("utf8").matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) sitemapLocs.push(m[1].replace(/&amp;/g, "&"));
  });
  const sitemapPricePages: string[] = [];
  for (const loc of sitemapLocs) {
    if (!sameOfficial(loc, Array.from(hosts))) continue;
    if (looksLikePdfUrl(loc)) {
      if (!pdfs.has(loc)) pdfs.set(loc, { url: loc, text: "", foundOn: "sitemap", ctxBonus: 0 });
    } else if (PRICE_PAGE_RE.test(decodeSafe(loc))) {
      sitemapPricePages.push(loc);
    }
  }
  if (sitemapLocs.length) log.push(`sitemap: ${sitemapLocs.length} URL, ${sitemapPricePages.length} ár-jellegű oldal`);

  // ── 2b. level 0: seeds + common paths + sitemap price pages ──
  const level0 = new Set<string>(seeds);
  // common paths only under the importer site (it may carry a path, e.g. byd.com/hu)
  const commonBase = (brand.importer_site ? absBase(brand.importer_site) : seeds[0] ?? "").replace(/\/+$/, "");
  if (commonBase) for (const p of COMMON_PATHS) level0.add(`${commonBase}/${p}`);
  for (const u of sitemapPricePages.slice(0, 10)) level0.add(u);
  const l0links = (await pool(Array.from(level0), 4, (u) => scan(u, 0))).flat();

  // ── 2c. level 1: price-ish pages + model pages (one level deep) ──
  // model pages: the compacted path contains a compacted model slug / name ("atto3", "sealion7")
  const compact = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const modelKeys = uniq([...models.map((m) => compact(m.slug)), ...modelNames.map(compact)]).filter((s) => s.length >= 3);
  const pricePages: string[] = [];
  const modelPages: string[] = [];
  for (const l of l0links) {
    if (looksLikePdfUrl(l.url) || !sameOfficial(l.url, Array.from(hosts)) || visited.has(l.url)) continue;
    const hay = `${decodeSafe(l.url)} ${l.text}`;
    const path = (() => { try { return new URL(l.url).pathname.toLowerCase(); } catch { return ""; } })();
    if (SKIP_PAGE_RE.test(path)) continue;
    if (PRICE_PAGE_RE.test(hay)) pricePages.push(l.url);
    else if (modelKeys.some((k) => compact(path).includes(k))) modelPages.unshift(l.url);
    else if (MODEL_PAGE_RE.test(path)) modelPages.push(l.url);
  }
  const level1 = uniq([...pricePages.slice(0, 12), ...uniq(modelPages).slice(0, 24)]);
  const l1links = (await pool(level1, 4, (u) => scan(u, 1))).flat();

  // ── 2d. level 2: only strong price pages discovered at level 1 ──
  const level2 = uniq(
    l1links
      .filter((l) => !looksLikePdfUrl(l.url) && sameOfficial(l.url, Array.from(hosts)) && !visited.has(l.url)
        && /(árlist|arlist|árjegyz|arjegyz|pricelist|price-list)/i.test(`${decodeSafe(l.url)} ${l.text}`))
      .map((l) => l.url),
  ).slice(0, 6);
  await pool(level2, 4, (u) => scan(u, 2));

  // ── 2e. JS-rendered price pages: render in a headless browser (local runs only) ──
  const strongBeforeRender = Array.from(pdfs.values()).filter(
    (p) => scorePriceLink({ url: p.url, text: p.text, isPdf: true }, { now, modelNames }).score + p.ctxBonus >= 6,
  ).length;
  if (strongBeforeRender === 0 && process.env.PL_NO_BROWSER !== "1") {
    const toRender = uniq([...priceLikePages].slice(0, 4));
    if (toRender.length === 0 && seeds[0]) toRender.push(seeds[0]);
    const rendered = await renderHarvestPdfLinks(toRender);
    let added = 0;
    for (const l of rendered) {
      // PDFs may live on a CDN host — accept them when found on an official page
      if (!pdfs.has(l.url)) added++;
      const prev = pdfs.get(l.url);
      pdfs.set(l.url, { url: l.url, text: l.text || prev?.text || "", foundOn: l.foundOn, ctxBonus: 3 });
    }
    log.push(rendered.length || toRender.length
      ? `böngészős renderelés: ${toRender.length} oldal, ${added} új PDF-link`
      : "böngészős renderelés nem elérhető");
  }

  // ── 3. rank PDFs (HEAD the best ones for Last-Modified) ──
  let pdfCands: FoundCandidate[] = Array.from(pdfs.values())
    .filter((p) => sameOfficial(p.foundOn === "sitemap" ? p.url : p.foundOn, Array.from(hosts)) || sameOfficial(p.url, Array.from(hosts)))
    .map((p) => {
      const s = scorePriceLink({ url: p.url, text: p.text, isPdf: true }, { now, modelNames });
      return {
        url: p.url, kind: "pdf" as const,
        label: p.text || fileLabel(p.url),
        score: s.score + p.ctxBonus,
        reasons: p.ctxBonus ? [...s.reasons, "árlista-oldalon található"] : s.reasons,
        found_by: "crawl" as const,
        found_on: p.foundOn === "sitemap" ? "sitemap" : p.foundOn,
        last_modified: null,
      };
    })
    .sort((a, b) => b.score - a.score);
  const top = pdfCands.filter((c) => c.score >= 3).slice(0, 14);
  await pool(top, 5, async (c) => {
    const h = await httpGet(c.url, { method: "HEAD", timeoutMs: 8_000 });
    if (h.status === 404 || h.status === 410) { c.score -= 100; c.reasons.push(`HTTP ${h.status}`); return; }
    if (h.lastModified) {
      c.last_modified = h.lastModified;
      const s2 = scorePriceLink({ url: c.url, text: c.label, isPdf: true, lastModified: h.lastModified }, { now, modelNames });
      const before = scorePriceLink({ url: c.url, text: c.label, isPdf: true }, { now, modelNames });
      c.score += s2.score - before.score;
      c.reasons = Array.from(new Set([...c.reasons, ...s2.reasons]));
    }
  });
  pdfCands = collapseVersions(pdfCands.sort((a, b) => b.score - a.score));

  // HTML model pages with a few prices are only a fallback: when real price-list
  // PDFs exist, keep just the pages that call themselves price lists.
  const hasStrongPdf = pdfCands.some((c) => c.score >= 8);
  const pageCands = Array.from(pages.values()).filter(
    (p) => p.score >= 4 && (!hasStrongPdf || p.reasons.includes("árlista kulcsszó")),
  );
  let candidates = [...pdfCands.filter((c) => c.score >= 4), ...pageCands].sort((a, b) => b.score - a.score);

  // ── 4. AI web research fallback ──
  let usedAi = false;
  let aiNote: string | undefined;
  const strong = candidates.filter((c) => c.score >= 6).length;
  if (HAS_AI && (useAi === "always" || (useAi === "auto" && strong === 0))) {
    usedAi = true;
    try {
      const ai = await aiFindSources(brand, Array.from(hosts), modelNames, now);
      aiNote = ai.note;
      for (const c of ai.candidates) {
        if (!candidates.some((x) => x.url === c.url)) candidates.push(c);
        hosts.add(bareHost(c.url));
      }
      candidates.sort((a, b) => b.score - a.score);
    } catch (e) {
      log.push(`AI-keresés hiba: ${(e as Error).message}`);
    }
  }

  candidates = candidates.slice(0, KEEP);
  log.push(`${fetched} oldal letöltve, ${pdfs.size} PDF-link, ${pages.size} árat tartalmazó oldal, ${candidates.length} jelölt`);
  return { candidates, officialHosts: Array.from(hosts), fetched, usedAi, aiNote, log };
}

/** AI web research: current official HU price list URLs for a brand. */
async function aiFindSources(
  brand: BrandRef,
  hosts: string[],
  modelNames: string[],
  now: Date,
): Promise<{ candidates: FoundCandidate[]; note?: string }> {
  const instructions = `You help a Hungarian car-comparison site keep official prices current.
Find the CURRENT official Hungarian price list(s) ("árlista", "árlisták", "árjegyzék", downloadable PDF or an HTML price table) of the given car brand.
Rules:
- Only URLs hosted on the brand's official Hungarian importer / manufacturer websites (known official hosts are listed). No dealer, news, leasing or comparison sites.
- Prefer direct PDF links. If the brand publishes one PDF per model, list each model's PDF. If only an HTML page shows the version prices, return that page.
- Prefer documents valid now (${now.toISOString().slice(0, 10)}); skip clearly outdated ones.
- Answer with JSON only: {"results":[{"url":"…","kind":"pdf"|"page","title":"…","date":"YYYY-MM-DD"|null,"official":true|false}],"note":"one short Hungarian sentence"}
- At most 15 results. If you find nothing, return {"results":[],"note":"…"}.`;
  const input = `Brand: ${brand.name}
Official hosts known so far: ${hosts.join(", ") || "(none)"}
Models sold in Hungary (for orientation): ${modelNames.join(", ")}
Find the current official Hungarian price list for ${brand.name}${brand.importer_site ? ` (${brand.importer_site})` : ""} — return URLs only from official domains.`;
  const res = await aiWebResearch({ instructions, input });
  const parsed = parseJsonLoose<{ results?: { url?: string; kind?: string; title?: string; date?: string | null; official?: boolean }[]; note?: string }>(res.text);
  const raw = (parsed?.results ?? []).filter((r) => r.url && r.official !== false);
  // also consider cited URLs that look like price lists
  for (const c of res.citations) {
    if (!raw.some((r) => r.url === c.url) && (/\.pdf/i.test(c.url) || PRICE_PAGE_RE.test(`${decodeSafe(c.url)} ${c.title ?? ""}`))) {
      raw.push({ url: c.url, title: c.title ?? undefined, kind: /\.pdf/i.test(c.url) ? "pdf" : "page" });
    }
  }
  const slug = brand.slug.toLowerCase().replace(/[^a-z0-9]/g, "");
  const ok = raw.filter((r) => {
    const h = bareHost(r.url!);
    try { if (SKIP_PAGE_RE.test(new URL(r.url!).pathname)) return false; } catch { return false; }
    return sameOfficial(r.url!, hosts) || (slug.length >= 2 && h.replace(/[^a-z0-9]/g, "").includes(slug));
  });
  const out: FoundCandidate[] = [];
  await pool(uniqBy(ok, (r) => cleanUrl(r.url!)).slice(0, 15), 5, async (r) => {
    const url = cleanUrl(r.url!);
    const h = await httpGet(url, { timeoutMs: 12_000, maxBytes: 40_000_000 });
    if (!h.ok) return;
    const isPdf = isPdfBuffer(h.buf);
    let amounts = 0;
    if (!isPdf) amounts = countHufAmounts(htmlToText(h.buf.toString("utf8")));
    const s = scorePriceLink({ url: h.url, text: r.title ?? null, isPdf, lastModified: h.lastModified }, { now, modelNames });
    out.push({
      url: h.url, kind: isPdf ? "pdf" : "page",
      label: r.title ?? fileLabel(h.url),
      score: s.score + 2 + (isPdf ? 0 : Math.min(amounts, 12) / 2),
      reasons: ["AI-keresés", ...s.reasons, ...(isPdf ? [] : [`${amounts} db Ft-összeg az oldalon`])],
      found_by: "search", found_on: null, last_modified: h.lastModified,
    });
  });
  return { candidates: out.filter((c) => c.kind === "pdf" || c.score >= 4), note: parsed?.note };
}

/** Upsert candidates into price_sources. Existing rows keep is_active; label/kind refreshed. */
export async function saveSources(brandId: string, cands: FoundCandidate[]): Promise<number> {
  const sql = db();
  let n = 0;
  for (const c of cands) {
    const rows = await sql`
      insert into price_sources (brand_id, url, kind, label, found_by)
      values (${brandId}, ${c.url}, ${c.kind}, ${c.label?.slice(0, 200) ?? null}, ${c.found_by})
      on conflict (brand_id, url) do update
        set kind = excluded.kind,
            label = coalesce(price_sources.label, excluded.label)
      returning (xmax = 0) as inserted`;
    if ((rows[0] as { inserted?: boolean } | undefined)?.inserted) n++;
  }
  return n;
}

/**
 * CDNs often keep every upload of the same document under a timestamped name
 * ("MGZS-HEV_MY26_arlista_202610_web_2026-10-15-074712_qqoi.pdf"). Keep one per
 * family: the newest (Last-Modified, then the timestamp in the name).
 */
export function familyKey(u: string): string {
  const name = fileLabel(u).toLowerCase();
  return name
    .replace(/\.pdf$/, "")
    .replace(/[_-]\d{4}-\d{2}-\d{2}(?:[-_]\d{4,6})?(?:[_-][a-z0-9]{3,6})?$/, "")
    .replace(/[_-]?\(\d+\)$/, "")
    .replace(/[_-]v\d+$/, "");
}
function collapseVersions(c: FoundCandidate[]): FoundCandidate[] {
  const best = new Map<string, FoundCandidate>();
  const stamp = (x: FoundCandidate) => {
    const lm = x.last_modified ? Date.parse(x.last_modified) : NaN;
    const inName = fileLabel(x.url).match(/(\d{4}-\d{2}-\d{2})(?:[-_](\d{4,6}))?/);
    return [Number.isNaN(lm) ? 0 : lm, inName ? Date.parse(inName[1]) + Number(inName[2] ?? 0) : 0] as const;
  };
  for (const x of c) {
    const k = familyKey(x.url);
    const prev = best.get(k);
    if (!prev) { best.set(k, x); continue; }
    const [a1, a2] = stamp(x);
    const [b1, b2] = stamp(prev);
    if (x.score > prev.score || (x.score === prev.score && (a1 > b1 || (a1 === b1 && a2 > b2)))) best.set(k, x);
  }
  return Array.from(best.values()).sort((a, b) => b.score - a.score);
}

// ─── small utils ──
function uniq(a: string[]): string[] { return Array.from(new Set(a)); }
function uniqBy<T>(a: T[], k: (t: T) => string): T[] {
  const seen = new Set<string>();
  return a.filter((x) => (seen.has(k(x)) ? false : (seen.add(k(x)), true)));
}
function escapeRe(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
function decodeSafe(u: string): string { try { return decodeURIComponent(u); } catch { return u; } }
function cleanUrl(u: string): string {
  try {
    const x = new URL(u);
    for (const k of Array.from(x.searchParams.keys())) if (/^utm_/i.test(k)) x.searchParams.delete(k);
    x.hash = "";
    return x.toString();
  } catch { return u; }
}
export function fileLabel(u: string): string {
  try {
    const p = decodeURIComponent(new URL(u).pathname);
    return p.split("/").filter(Boolean).pop()?.slice(0, 160) ?? u;
  } catch { return u.slice(0, 160); }
}
