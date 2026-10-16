// Small HTTP + HTML helpers for the price-list finder / fetcher (server-only).
import "server-only";

// Several importer sites (Cloudflare / WAF) answer bot UAs with 403 — use a
// regular browser UA. We only read public pages, politely (few requests,
// sequential per brand, short timeouts).
export const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36";

export type HttpResult = {
  ok: boolean;
  status: number;
  url: string; // final URL after redirects
  contentType: string;
  lastModified: string | null;
  buf: Buffer;
  error?: string;
};

export async function httpGet(
  url: string,
  opts: { timeoutMs?: number; maxBytes?: number; method?: "GET" | "HEAD"; accept?: string } = {},
): Promise<HttpResult> {
  const { timeoutMs = 15_000, maxBytes = 8_000_000, method = "GET" } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) throw new Error("csak http(s) URL");
    const res = await fetch(u.toString(), {
      method,
      redirect: "follow",
      signal: ctrl.signal,
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: opts.accept ?? "text/html,application/xhtml+xml,application/pdf,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "hu-HU,hu;q=0.9,en;q=0.6",
      },
    });
    const contentType = res.headers.get("content-type") || "";
    const lastModified = res.headers.get("last-modified");
    let buf = Buffer.alloc(0);
    if (method === "GET" && res.body) {
      const len = Number(res.headers.get("content-length") || 0);
      if (len && len > maxBytes) throw new Error(`túl nagy fájl (${Math.round(len / 1e6)} MB)`);
      const chunks: Uint8Array[] = [];
      let total = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error(`túl nagy fájl (> ${Math.round(maxBytes / 1e6)} MB)`);
        }
        chunks.push(value);
      }
      buf = Buffer.concat(chunks);
    }
    return { ok: res.ok, status: res.status, url: res.url || u.toString(), contentType, lastModified, buf };
  } catch (e) {
    const msg = (e as Error).name === "AbortError" ? "időtúllépés" : (e as Error).message;
    return { ok: false, status: 0, url, contentType: "", lastModified: null, buf: Buffer.alloc(0), error: msg };
  } finally {
    clearTimeout(timer);
  }
}

export function isPdfBuffer(buf: Buffer): boolean {
  return buf.length > 4 && buf.subarray(0, 1024).includes(Buffer.from("%PDF"));
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z])acute;/gi, (_, c) => ({ a: "á", e: "é", i: "í", o: "ó", u: "ú", A: "Á", E: "É", I: "Í", O: "Ó", U: "Ú" } as Record<string, string>)[c] ?? c)
    .replace(/&([a-z])uml;/gi, (_, c) => ({ o: "ö", u: "ü", O: "Ö", U: "Ü" } as Record<string, string>)[c] ?? c)
    .replace(/&([a-z])dblac;/gi, (_, c) => ({ o: "ő", u: "ű", O: "Ő", U: "Ű" } as Record<string, string>)[c] ?? c);
}

/** HTML → text that keeps table rows on one line ("cell | cell | cell"). */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<\/t[dh]>/gi, " | ")
      .replace(/<\/(p|div|li|tr|h[1-6]|section|article|table)>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function htmlTitle(html: string): string | null {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1]).replace(/\s+/g, " ").trim().slice(0, 200) || null : null;
}

export type PageLink = { url: string; text: string };

/** All <a href> links + bare PDF URLs mentioned anywhere in the HTML (scripts, JSON). */
export function extractLinks(html: string, pageUrl: string): PageLink[] {
  const base = html.match(/<base\s[^>]*href=["']([^"']+)["']/i)?.[1];
  let baseUrl = pageUrl;
  try { if (base) baseUrl = new URL(base, pageUrl).toString(); } catch {}
  const out = new Map<string, PageLink>();
  const add = (href: string, text: string) => {
    const h = decodeEntities(href.trim());
    if (!h || /^(#|javascript:|mailto:|tel:|data:)/i.test(h)) return;
    try {
      const u = new URL(h, baseUrl);
      if (!/^https?:$/.test(u.protocol)) return;
      u.hash = "";
      const key = u.toString();
      const prev = out.get(key);
      const t = text.slice(0, 160);
      if (!prev || (!prev.text && t)) out.set(key, { url: key, text: t || prev?.text || "" });
    } catch {}
  };
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = aRe.exec(html))) {
    const attrs = m[1];
    const href = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    const title = attrs.match(/\b(?:title|aria-label)\s*=\s*["']([^"']+)["']/i)?.[1] ?? "";
    const text = decodeEntities(m[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    add(href, text || decodeEntities(title));
  }
  // bare .pdf URLs (JS data, entity-encoded JSON props like Vue/Craft
  // `"linkUrl":"https:\/\/cdn…\/arlista.pdf"`, onclick=…), absolute or root-relative
  const flat = decodeEntities(html)
    .replace(/\\\//g, "/")
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  const pdfRe = /["'(=\s]((?:https?:)?\/\/[^"'()\s<>]+?\.pdf(?:\?[^"'()\s<>]*)?|\/[^"'()\s<>]+?\.pdf(?:\?[^"'()\s<>]*)?)["')\s]/gi;
  while ((m = pdfRe.exec(flat))) {
    const raw = m[1];
    // label from a neighbouring JSON prop ("titleAttribute":"Árlista letöltése (MY26)")
    const before = flat.slice(Math.max(0, m.index - 220), m.index);
    const label = before.match(/"(?:title|titleAttribute|label|text|name|buttonText)"\s*:\s*"([^"]{3,120})"(?![\s\S]*"(?:title|titleAttribute|label|text|name|buttonText)"\s*:)/i)?.[1] ?? "";
    add(raw.startsWith("//") ? `https:${raw}` : raw, label);
  }
  return Array.from(out.values());
}

/** "www.byd.com" → "byd.com" */
export function bareHost(u: string): string {
  try {
    return new URL(u.includes("://") ? u : `https://${u}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

export function looksLikePdfUrl(u: string): boolean {
  try {
    return /\.pdf$/i.test(new URL(u).pathname);
  } catch {
    return /\.pdf(\?|$)/i.test(u);
  }
}

/** Run async jobs with a small concurrency limit. */
export async function pool<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}
