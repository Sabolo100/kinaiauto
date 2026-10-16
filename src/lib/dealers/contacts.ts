// Contact normalizer: e-mail / phone extraction, Hungarian phone formatting and
// junk filtering (HTML/JS fragments, image file names, opening hours, prices…).
// Pure module — unit tested in __tests__/contacts.test.ts.
import { normalizeSpace } from "./text";

// ─── E-mail ───────────────────────────────────────────────────────────────────
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const FILE_TLD = /\.(png|jpe?g|gif|svg|webp|avif|ico|js|mjs|css|map|json|php|html?)$/i;
const PLACEHOLDER_DOMAIN = /(^|\.)(example\.(com|org|hu)|domain\.(com|hu)|email\.(com|hu)|yourdomain\.\w+|sentry(-next)?\.\w+|wixpress\.com|sentry\.io)$/i;

/** Normalize one e-mail candidate; null when it is not a plausible address. */
export function cleanEmail(raw: string): string | null {
  let e = normalizeSpace(raw).replace(/^mailto:/i, "").replace(/\?.*$/, "");
  e = e.replace(/^[.\-_]+|[.\-_]+$/g, "");
  const m = e.match(/^([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})$/);
  if (!m) return null;
  const local = m[1];
  const domain = m[2].toLowerCase().replace(/\.+$/, "");
  if (FILE_TLD.test(domain)) return null; // logo@2x.png
  if (PLACEHOLDER_DOMAIN.test(domain)) return null;
  if (/^[0-9a-f]{24,}$/i.test(local)) return null; // tracking ids (sentry etc.)
  if (local.length > 64 || domain.length > 190) return null;
  if (/\.\./.test(local + domain)) return null;
  return `${local}@${domain}`.toLowerCase();
}

/** Find every plausible e-mail in free text (handles "info @ x.hu", "[kukac]", "(at)"). */
export function extractEmails(text: string | null | undefined): string[] {
  if (!text) return [];
  const prepared = String(text)
    .replace(/\s*(?:\[|\()\s*(?:at|kukac)\s*(?:\]|\))\s*/gi, "@")
    .replace(/([A-Za-z0-9._%+-])\s+@\s*([A-Za-z0-9-])/g, "$1@$2")
    .replace(/([A-Za-z0-9._%+-])@\s+([A-Za-z0-9-])/g, "$1@$2");
  const out: string[] = [];
  for (const m of prepared.match(EMAIL_RE) ?? []) {
    const c = cleanEmail(m);
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

// ─── Phone ────────────────────────────────────────────────────────────────────
const MOBILE = new Set(["20", "30", "31", "50", "70"]);

/** Expected national significant number length for a Hungarian number prefix. */
function nsnLength(nsn: string): number | null {
  if (!nsn || nsn[0] === "0") return null;
  if (nsn[0] === "1") return 8; // Budapest: 1 + 7
  const p = nsn.slice(0, 2);
  if (MOBILE.has(p)) return 9; // mobile: 2 + 7
  return 8; // other geographic / 40 / 80 / 90: 2 + 6
}

/** Format a valid Hungarian NSN as "+36 1 234 5678" / "+36 30 123 4567" / "+36 72 123 456". */
export function formatHuNsn(nsn: string): string {
  if (nsn[0] === "1") return `+36 1 ${nsn.slice(1, 4)} ${nsn.slice(4)}`;
  const rest = nsn.slice(2); // 7 digits (mobile) → "123 4567", 6 digits → "123 456"
  return `+36 ${nsn.slice(0, 2)} ${rest.slice(0, 3)} ${rest.slice(3)}`;
}

/**
 * Parse a digit run that may contain several glued numbers
 * ("06465255250646626626", "+36 74 566 228 / +36 74 566 225").
 * Returns the valid formatted numbers; leftovers are ignored (extensions) or
 * make the whole run invalid.
 */
function consumeDigits(digits: string, assumeNational: boolean): string[] | null {
  const out: string[] = [];
  let d = digits;
  let first = true;
  while (d.length > 0) {
    let nsn: string;
    if (d.startsWith("0036")) nsn = d.slice(4);
    else if (!first && d.startsWith("36") && d.length >= 10) nsn = d.slice(2); // glued "+36 …" follower
    else if (d.startsWith("06")) nsn = d.slice(2);
    else if (first && assumeNational) nsn = d;
    else if (out.length > 0 && d.length <= 4) break; // trailing extension ("/123")
    else return out.length ? out : null;
    const len = nsnLength(nsn);
    if (!len || nsn.length < len) return out.length ? out : null;
    out.push(formatHuNsn(nsn.slice(0, len)));
    d = nsn.slice(len);
    first = false;
  }
  return out;
}

/**
 * Normalize a single phone value. Hungarian numbers become "+36 …" formatted;
 * foreign "+XX" numbers are kept (spacing normalized) when 8–15 digits.
 * Returns null for junk ("06-30 16", "+36 46 560 60", opening hours…).
 */
export function normalizePhone(raw: string | null | undefined, opts: { assumeNational?: boolean } = {}): string | null {
  const list = normalizePhoneMulti(raw, opts);
  return list[0] ?? null;
}

function normalizePhoneMulti(raw: string | null | undefined, opts: { assumeNational?: boolean } = {}): string[] {
  const s = normalizeSpace(raw).replace(/^tel:/i, "");
  if (!s) return [];
  const digits = s.replace(/\D/g, "");
  if (/^\+(?!36)/.test(s) || /^00(?!36)/.test(s)) {
    const intl = s.startsWith("+") ? digits : digits.slice(2);
    return intl.length >= 8 && intl.length <= 15 ? [`+${intl}`] : [];
  }
  // Explicit country code → rewrite to the national "06…" form first.
  const intlHu = s.match(/^(?:\+\s*|00)36/);
  const national = intlHu ? `06${digits.slice(intlHu[0].startsWith("00") ? 4 : 2)}` : digits;
  return consumeDigits(national, opts.assumeNational ?? false) ?? [];
}

// A phone-looking run: +36 / 0036 / 06 prefix followed by digits and separators.
const PHONE_RUN = /(?:\+\s?36|\b0036|\b06)[\s\-/().]*\d[\d\s\-/().]{5,}\d/g;

/** Find every valid Hungarian phone number in free text (deduplicated, formatted). */
export function extractPhones(text: string | null | undefined): string[] {
  if (!text) return [];
  // Separators that never occur inside one number: " / ", ";", ",", "|", newline, "vagy".
  const pieces = String(text).split(/\s\/\s|[;,|\n]|\bvagy\b|\s{3,}/i);
  const out: string[] = [];
  for (const piece of pieces) {
    for (const m of piece.match(PHONE_RUN) ?? []) {
      for (const p of normalizePhoneMulti(m)) if (!out.includes(p)) out.push(p);
    }
  }
  return out;
}

/** Split a stored phone field ("+36 74 566 228 / ", "06 46 525 525 / 06 46 626 626"). */
export function splitPhoneField(value: string | null | undefined): { valid: string[]; rejected: string[] } {
  const s = normalizeSpace(value);
  if (!s) return { valid: [], rejected: [] };
  const valid: string[] = [];
  const rejected: string[] = [];
  for (const part of s.split(/\s*\/\s+|\s+\/\s*|[;,|]|\bvagy\b/i).map((x) => x.trim()).filter(Boolean)) {
    const got = normalizePhoneMulti(part, { assumeNational: true });
    if (got.length === 0) {
      if (/\d/.test(part)) rejected.push(part);
      continue;
    }
    for (const g of got) if (!valid.includes(g)) valid.push(g);
  }
  return { valid, rejected };
}

/** Split a stored e-mail field (may hold several addresses or junk like "www.x.hu"). */
export function splitEmailField(value: string | null | undefined): { valid: string[]; rejected: string[] } {
  const s = normalizeSpace(value);
  if (!s) return { valid: [], rejected: [] };
  const valid = extractEmails(s);
  const rest = s
    .replace(/\s*@\s*/g, "@")
    .split(/[;,\s]+/)
    .filter((p) => p && !valid.some((v) => v === p.toLowerCase()) && !/^(és|and|\/)$/i.test(p));
  return { valid, rejected: valid.length ? [] : rest.length ? [s] : [] };
}

export type ContactLists = { emails: string[]; phones: string[]; rejected: string[] };

/** All contacts of a dealer row (primary + extra_* jsonb), cleaned and deduplicated. */
export function dealerContacts(row: {
  email?: string | null;
  phone?: string | null;
  extra_emails?: unknown;
  extra_phones?: unknown;
}): ContactLists {
  const emails: string[] = [];
  const phones: string[] = [];
  const rejected: string[] = [];
  const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x ?? "")) : []);
  for (const e of [row.email ?? "", ...asList(row.extra_emails)]) {
    const r = splitEmailField(e);
    for (const x of r.valid) if (!emails.includes(x)) emails.push(x);
    rejected.push(...r.rejected);
  }
  for (const p of [row.phone ?? "", ...asList(row.extra_phones)]) {
    const r = splitPhoneField(p);
    for (const x of r.valid) if (!phones.includes(x)) phones.push(x);
    rejected.push(...r.rejected);
  }
  return { emails, phones, rejected };
}

/** Digits-only key for phone comparison (national form). */
export function phoneKey(p: string): string {
  const d = p.replace(/\D/g, "");
  if (d.startsWith("36")) return d.slice(2);
  if (d.startsWith("06")) return d.slice(2);
  return d;
}

/** Normalize a website value to an absolute http(s) URL (or null). */
export function normalizeWebsite(raw: string | null | undefined): string | null {
  let s = normalizeSpace(raw);
  if (!s) return null;
  if (/^(mailto|tel|javascript):/i.test(s)) return null;
  if (/^www\./i.test(s)) s = `https://${s}`;
  if (!/^https?:\/\//i.test(s)) {
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(s)) s = `https://${s}`;
    else return null;
  }
  try {
    const u = new URL(s);
    return u.toString();
  } catch {
    return null;
  }
}
