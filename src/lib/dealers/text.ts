// Pure text helpers for the dealer updater (no server-only imports → unit-testable).
import { createHash } from "node:crypto";

export function normalizeSpace(value: unknown): string {
  if (value == null) return "";
  return String(value)
    .normalize("NFC")
    .replace(/[\u0300-\u036f\u200b-\u200d\ufeff]/g, "") // stray combining marks ("Ba\u0301\u0301rdos") / zero-width chars
    .replace(/[\u00a0\u2007\u202f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function stripAccents(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/** Accent-, case- and punctuation-insensitive key ("Bécsi út 254." → "becsiut254"). */
export function normKey(value: unknown): string {
  return stripAccents(normalizeSpace(value).toLowerCase()).replace(/[^a-z0-9]+/g, "");
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

/**
 * HTML → plain text for LLM grounding and regex extraction.
 * Differences from lib/url-text: keeps JSON-LD blocks (schema.org AutoDealer
 * data is gold), and inlines mailto:/tel: targets next to their link text so
 * obfuscated / icon-only contact links are not lost.
 */
export function htmlToText(html: string): string {
  const jsonLd: string[] = [];
  html.replace(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi, (_, body: string) => {
    const t = body.trim();
    if (t && /Dealer|LocalBusiness|PostalAddress|AutomotiveBusiness|Store/i.test(t)) jsonLd.push(t.slice(0, 20_000));
    return "";
  });
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<a\b[^>]*href=["'](mailto|tel):([^"'?]+)[^"']*["'][^>]*>/gi, (_, kind: string, target: string) =>
      ` [${kind.toLowerCase() === "tel" ? "tel" : "email"}: ${decodeURIComponent(target).trim()}] `,
    )
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|address|td|th|dd|dt|ul|ol|table)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const out = decodeEntities(text)
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return jsonLd.length ? `${out}\n\n[JSON-LD]\n${jsonLd.join("\n")}` : out;
}

/** Split long text into overlapping chunks on line boundaries. */
export function chunkText(text: string, size = 24_000, overlap = 1_500): string[] {
  if (text.length <= size) return [text];
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const nl = text.lastIndexOf("\n", end);
      if (nl > start + size / 2) end = nl;
    }
    chunks.push(text.slice(start, end));
    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

/** Dice coefficient on character bigrams of the normalized strings (0..1). */
export function similarity(a: string, b: string): number {
  const x = normKey(a);
  const y = normKey(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const grams = new Map<string, number>();
  for (let i = 0; i < x.length - 1; i++) {
    const g = x.slice(i, i + 2);
    grams.set(g, (grams.get(g) ?? 0) + 1);
  }
  let hits = 0;
  for (let i = 0; i < y.length - 1; i++) {
    const g = y.slice(i, i + 2);
    const n = grams.get(g) ?? 0;
    if (n > 0) {
      hits++;
      grams.set(g, n - 1);
    }
  }
  return (2 * hits) / (x.length - 1 + (y.length - 1));
}

export function uniqueBy<T>(items: T[], key: (t: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const it of items) {
    const k = key(it);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(it);
  }
  return out;
}
