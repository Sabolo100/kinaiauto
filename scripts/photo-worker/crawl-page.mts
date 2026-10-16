// Playwright part of the photo worker: open one official model page, scroll to the
// real bottom (lazy-load), then collect image candidates from the DOM (img / srcset /
// picture / data-* / CSS backgrounds / image links / og+twitter meta), embedded
// JSON (JSON-LD, __NEXT_DATA__, Nuxt, inline blobs) and the network log.
import type { BrowserContext, Page } from "playwright";
import {
  bestSrcsetEntry,
  extractCssUrls,
  extractImageUrlsFromText,
  isLikelyImageUrl,
  isResolvableUrlLike,
  normalizeImageUrl,
  parseSrcset,
} from "@/lib/photo-collector/url-utils";
import { assertPublicUrl } from "@/lib/photo-collector/net-safety";

export type RawCandidate = {
  url: string;
  /** URL as observed on the page (for variants: the observed URL they were derived from). */
  originalUrl: string;
  sourcePageUrl: string;
  foundBy: string[];
  altText?: string;
  context?: string;
  widthHint?: number | null;
  contentLength?: number | null;
  contentType?: string | null;
};

export type SourceResult = {
  candidates: RawCandidate[];
  dom: number;
  json: number;
  network: number;
  reachedBottom: boolean;
  scrollSeconds: number;
  finalUrl: string;
};

type Log = (msg: string) => void;

// ─── scrolling ────────────────────────────────────────────────────────────────

const STEP_PX = 750;
const STEP_WAIT_MS = 700;

async function docHeight(page: Page): Promise<number> {
  return page.evaluate(() => Math.max(document.body?.scrollHeight ?? 0, document.documentElement.scrollHeight));
}

async function scrollToBottom(page: Page, maxSeconds: number): Promise<{ reachedBottom: boolean; seconds: number }> {
  const started = Date.now();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(400);
  let y = 0;
  let stable = 0;
  let height = await docHeight(page);
  let reachedBottom = false;
  while (Date.now() - started < maxSeconds * 1000) {
    y += STEP_PX;
    await page.evaluate((top) => window.scrollTo(0, top), y);
    await page.waitForTimeout(STEP_WAIT_MS);
    const h = await docHeight(page);
    const viewport = await page.evaluate(() => window.innerHeight);
    if (h > height + 20) {
      height = h;
      stable = 0;
    } else stable++;
    if (y + viewport >= height) {
      reachedBottom = true;
      if (stable >= 3) break;
    }
  }
  // middle once, then the bottom a few times (late lazy loaders / infinite footers)
  await page.evaluate((h) => window.scrollTo(0, Math.floor(h / 2)), height);
  await page.waitForTimeout(800);
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.scrollTo(0, Math.max(document.body?.scrollHeight ?? 0, document.documentElement.scrollHeight)));
    await page.waitForTimeout(1200);
  }
  return { reachedBottom, seconds: Math.round((Date.now() - started) / 1000) };
}

// ─── DOM extraction ───────────────────────────────────────────────────────────

type RawDom = { value: string; foundBy: string; altText?: string; context?: string };

async function extractDom(page: Page, pageUrl: string): Promise<RawCandidate[]> {
  const raw = await page.evaluate<RawDom[]>(() => {
    const out: RawDom[] = [];
    const compact = (v: string | null | undefined, max = 160) => {
      const t = v?.replace(/\s+/g, " ").trim();
      return t ? t.slice(0, max) : undefined;
    };
    // short, local context: figure caption / aria-label / title / nearest heading
    const contextOf = (el: Element): string | undefined => {
      const fig = el.closest("figure");
      const cap = fig?.querySelector("figcaption")?.textContent;
      if (cap) return compact(cap);
      const labelled = el.closest("[aria-label],[title]");
      const lab = labelled?.getAttribute("aria-label") || labelled?.getAttribute("title");
      if (lab) return compact(lab);
      const sec = el.closest("section, article, [class*='slide'], [class*='gallery']");
      const h = sec?.querySelector("h1, h2, h3, h4");
      return compact(h?.textContent);
    };
    const push = (value: unknown, foundBy: string, el?: Element, alt?: string | null) => {
      if (typeof value !== "string" || !value.trim()) return;
      out.push({ value, foundBy, altText: compact(alt ?? undefined), context: el ? contextOf(el) : undefined });
    };

    document.querySelectorAll("img").forEach((img) => {
      const alt = img.getAttribute("alt") || img.getAttribute("title");
      push(img.currentSrc, "dom", img, alt);
      push(img.getAttribute("src"), "dom", img, alt);
      push(img.getAttribute("srcset"), "srcset", img, alt);
      for (const a of ["data-src", "data-lazy-src", "data-original", "data-full", "data-large", "data-zoom-image", "data-hires", "data-srcset", "data-lazy-srcset"]) {
        push(img.getAttribute(a), a.endsWith("srcset") ? "srcset" : "dom", img, alt);
      }
    });
    document.querySelectorAll("picture source, source[srcset], source[data-srcset]").forEach((s) => {
      push(s.getAttribute("srcset"), "srcset", s);
      push(s.getAttribute("data-srcset"), "srcset", s);
      push(s.getAttribute("src"), "dom", s);
    });
    document.querySelectorAll("a[href]").forEach((a) => push(a.getAttribute("href"), "link", a, a.getAttribute("title") || a.textContent));
    document
      .querySelectorAll('meta[property="og:image"], meta[property="og:image:url"], meta[property="og:image:secure_url"], meta[name="twitter:image"], meta[name="twitter:image:src"]')
      .forEach((m) => push(m.getAttribute("content"), (m.getAttribute("property") ?? "").startsWith("og:") ? "opengraph" : "twitter"));
    document.querySelectorAll("link[rel='preload'][as='image'], link[rel='image_src']").forEach((l) => {
      push(l.getAttribute("href"), "dom", l);
      push(l.getAttribute("imagesrcset"), "srcset", l);
    });
    document.querySelectorAll<HTMLElement>("[style*='url(']").forEach((el) => push(el.getAttribute("style"), "background", el));
    // computed backgrounds (class-based CSS) — only for reasonably large boxes
    document.querySelectorAll<HTMLElement>("section, div, header, figure, a, span, li").forEach((el) => {
      const bg = getComputedStyle(el).backgroundImage;
      if (!bg || bg === "none" || !bg.includes("url(")) return;
      const r = el.getBoundingClientRect();
      if (r.width < 200 || r.height < 120) return;
      push(bg, "background", el);
    });
    // any other attribute that looks like an image reference (data-bg, data-image, lazy plugins…)
    document.querySelectorAll("*").forEach((el) => {
      for (const at of Array.from(el.attributes)) {
        const n = at.name.toLowerCase();
        if (n === "src" || n === "srcset" || n === "href" || n === "style" || n === "content") continue;
        const imageishName = /background|image|img|lazy|src|bg|poster|photo|thumb|zoom|full/.test(n);
        const imageishValue = /url\(/i.test(at.value) || /\.(jpe?g|png|webp|avif)(\?|#|\s|$)/i.test(at.value);
        if (imageishName && imageishValue) push(at.value, n.includes("srcset") ? "srcset" : n.includes("bg") || n.includes("background") ? "background" : "dom", el);
      }
    });
    return out;
  });

  const out: RawCandidate[] = [];
  for (const r of raw) {
    if (r.foundBy === "srcset") {
      const best = bestSrcsetEntry(parseSrcset(r.value, pageUrl));
      if (best) {
        out.push({ url: best.url, originalUrl: best.url, sourcePageUrl: pageUrl, foundBy: ["srcset"], widthHint: best.widthHint, altText: r.altText, context: r.context });
      }
      continue;
    }
    const css = extractCssUrls(r.value, pageUrl);
    let urls = css;
    if (!urls.length && isResolvableUrlLike(r.value)) {
      const n = normalizeImageUrl(r.value, pageUrl);
      urls = n ? [n] : extractImageUrlsFromText(r.value, pageUrl);
    }
    for (const url of urls) {
      if ((r.foundBy === "link" || r.foundBy === "dom") && !isLikelyImageUrl(url) && !/[?&](w|width|format|fm)=/i.test(url) && !/\/_next\/image/.test(url)) {
        // links / attributes must point at an image file (not a sub-page)
        continue;
      }
      out.push({ url, originalUrl: url, sourcePageUrl: pageUrl, foundBy: [r.foundBy], altText: r.altText, context: r.context });
    }
  }
  return out;
}

// ─── embedded JSON ────────────────────────────────────────────────────────────

async function extractJson(page: Page, pageUrl: string): Promise<RawCandidate[]> {
  const payloads = await page.evaluate(() => {
    const res: { kind: string; text: string }[] = [];
    document.querySelectorAll("script").forEach((s) => {
      const type = (s.getAttribute("type") ?? "").toLowerCase();
      const id = s.getAttribute("id") ?? "";
      const text = s.textContent ?? "";
      if (!text.trim()) return;
      const jsonish =
        type.includes("ld+json") || type.includes("json") || id === "__NEXT_DATA__" || id.toLowerCase().includes("nuxt") || /\.(jpe?g|png|webp|avif)/i.test(text);
      if (jsonish) res.push({ kind: type.includes("ld+json") ? "json-ld" : "json", text: text.slice(0, 3_000_000) });
    });
    try {
      const nuxt = (window as unknown as { __NUXT__?: unknown }).__NUXT__;
      if (nuxt) res.push({ kind: "json", text: JSON.stringify(nuxt).slice(0, 3_000_000) });
    } catch {}
    return res;
  });

  const out: RawCandidate[] = [];
  for (const p of payloads) {
    const urls = new Set<string>();
    try {
      walkJson(JSON.parse(p.text), pageUrl, urls, "");
    } catch {
      /* not pure JSON — regex fallback below */
    }
    for (const u of extractImageUrlsFromText(p.text, pageUrl)) urls.add(u);
    for (const url of urls) out.push({ url, originalUrl: url, sourcePageUrl: pageUrl, foundBy: [p.kind] });
  }
  return out;
}

function walkJson(v: unknown, base: string, urls: Set<string>, key: string): void {
  if (typeof v === "string") {
    const imageKey = /image|img|photo|thumbnail|contenturl|picture|src/i.test(key);
    if (isLikelyImageUrl(v) || (imageKey && /^(https?:)?\/\/|^\//.test(v) && isLikelyImageUrl(v.split("?")[0] ?? v))) {
      const n = normalizeImageUrl(v, base);
      if (n) urls.add(n);
    }
    return;
  }
  if (Array.isArray(v)) {
    for (const it of v) walkJson(it, base, urls, key);
    return;
  }
  if (v && typeof v === "object") {
    for (const [k, c] of Object.entries(v as Record<string, unknown>)) walkJson(c, base, urls, k);
  }
}

// ─── network log ──────────────────────────────────────────────────────────────

function attachNetworkCollector(page: Page) {
  const seen = new Map<string, { contentType: string | null; contentLength: number | null }>();
  page.on("response", (res) => {
    try {
      const req = res.request();
      const url = res.url();
      if (!/^https?:/i.test(url)) return;
      const ct = res.headers()["content-type"] ?? null;
      const isImage = req.resourceType() === "image" || Boolean(ct?.toLowerCase().startsWith("image/"));
      if (!isImage || res.status() !== 200) return;
      const len = Number.parseInt(res.headers()["content-length"] ?? "", 10);
      seen.set(url, { contentType: ct, contentLength: Number.isFinite(len) ? len : null });
    } catch {}
  });
  return (pageUrl: string): RawCandidate[] =>
    [...seen.entries()].map(([url, info]) => ({
      url,
      originalUrl: url,
      sourcePageUrl: pageUrl,
      foundBy: ["network"],
      contentType: info.contentType,
      contentLength: info.contentLength,
    }));
}

// ─── one source page ──────────────────────────────────────────────────────────

export async function crawlSource(
  context: BrowserContext,
  url: string,
  opts: { maxScrollSeconds: number; log: Log },
): Promise<SourceResult> {
  await assertPublicUrl(url);
  const page = await context.newPage();
  // tsx/esbuild wraps named inner functions in __name(); define it in the page so
  // the functions we pass to page.evaluate() run there unchanged.
  await page.addInitScript("globalThis.__name = globalThis.__name || ((f) => f);");
  const network = attachNetworkCollector(page);
  try {
    const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    const finalUrl = page.url();
    await assertPublicUrl(finalUrl); // redirect target must be public too
    if (resp && resp.status() >= 400) throw new Error(`HTTP ${resp.status()}`);
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
    await page.waitForTimeout(2000);
    opts.log(`  görgetés (max ${opts.maxScrollSeconds} mp)…`);
    const scroll = await scrollToBottom(page, opts.maxScrollSeconds);
    await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
    const [dom, json] = await Promise.all([extractDom(page, finalUrl), extractJson(page, finalUrl)]);
    const net = network(finalUrl);
    opts.log(`  ${dom.length} DOM, ${json.length} JSON, ${net.length} hálózati képjelölt; alja elérve: ${scroll.reachedBottom ? "igen" : "NEM"} (${scroll.seconds} mp)`);
    return {
      candidates: [...dom, ...json, ...net],
      dom: dom.length,
      json: json.length,
      network: net.length,
      reachedBottom: scroll.reachedBottom,
      scrollSeconds: scroll.seconds,
      finalUrl,
    };
  } finally {
    await page.close().catch(() => undefined);
  }
}
