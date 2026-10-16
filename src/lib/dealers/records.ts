// Raw parser output (LLM JSON / API item / regex hit) → normalized ParsedDealer. Pure.
import { expandStreetTerms, formatAddress, parseHuAddress } from "./address";
import { extractEmails, extractPhones, normalizePhone, normalizeWebsite } from "./contacts";
import { normKey, normalizeSpace, uniqueBy } from "./text";
import type { ParsedDealer } from "./types";

export type RawDealer = {
  name?: unknown;
  address?: unknown;
  zip?: unknown;
  city?: unknown;
  street?: unknown;
  phones?: unknown;
  emails?: unknown;
  phone?: unknown;
  email?: unknown;
  website?: unknown;
  lat?: unknown;
  lng?: unknown;
  kind?: unknown;
  notes?: unknown;
};

const asList = (v: unknown): string[] =>
  v == null ? [] : Array.isArray(v) ? v.map((x) => normalizeSpace(x)).filter(Boolean) : [normalizeSpace(v)].filter(Boolean);

const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : parseFloat(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : null;
};

export function toParsedDealer(raw: RawDealer, sourceUrl: string): ParsedDealer | null {
  // "BYD_Nyíregyháza_JP Autó" (locator codes) → "BYD Nyíregyháza JP Autó"
  const name = normalizeSpace(String(raw.name ?? "").replace(/_/g, " "));
  if (!name) return null;
  const addrText = normalizeSpace(raw.address);
  const parsed = addrText ? parseHuAddress(addrText) : null;
  let zip = normalizeSpace(raw.zip).match(/\d{4}/)?.[0] ?? parsed?.zip ?? "";
  const cityRaw = normalizeSpace(raw.city).replace(/^(Hungary|Magyarország)\s+/i, "");
  // District / county instead of the settlement ("Debreceni Járás", "Bekes County") → take it from the address.
  const cityIsDistrict = /(járás|county|megye)$/i.test(cityRaw);
  let city = (cityIsDistrict ? "" : cityRaw.replace(/\s*\(?[IVXL]+\.?\s*ker(ület|\.)?\)?\s*$/i, "").replace(/\s+[IVXL]+\.$/, "")) || parsed?.city || "";
  let street = normalizeSpace(raw.street);
  if (street) {
    if (/\b\d{4}\b\s*,?\s*[A-ZÁÉÍÓÖŐÚÜŰ]/u.test(street) || /,\s*\d{4}\s*$/.test(street)) {
      // the "street" is really a full address ("1044 Budapest, Váci str. 119/C, Hungary")
      const p2 = parseHuAddress(street);
      zip = p2.zip || zip;
      city = p2.city || city;
      street = p2.street;
    } else {
      const p2 = parseHuAddress(street); // segment clean-up ("Levendula utca 1., M59 Üzleti Park, …")
      street = p2.street || expandStreetTerms(street);
    }
    // "Veszprém, Mártírok útja 7." → drop the leading city
    if (city && normKey(street).startsWith(normKey(city)) && /^[^,]+,/.test(street)) street = street.replace(/^[^,]+,\s*/, "");
    if (!/\d/.test(street) && parsed?.street && /\d/.test(parsed.street)) street = parsed.street;
  } else street = parsed?.street ?? "";
  if (cityIsDistrict && !city) city = parsed?.city ?? "";
  // Not an address at all ("Hamarosan", "Hamarosan nyílik") → skip.
  if (!zip && !/\d/.test(street)) return null;
  if (!street && !city) return null;
  city = normalizeSpace(city);
  if (city.length > 3 && city === city.toUpperCase()) city = city.charAt(0) + city.slice(1).toLowerCase(); // "KAPOSVÁR"

  const phoneRaw = [...asList(raw.phones), ...asList(raw.phone)];
  const phones = uniqueBy(
    phoneRaw.flatMap((p) => {
      const found = extractPhones(p);
      if (found.length) return found;
      const one = normalizePhone(p, { assumeNational: true });
      return one ? [one] : [];
    }),
    (p) => p.replace(/\D/g, ""),
  );
  const emails = uniqueBy([...asList(raw.emails), ...asList(raw.email)].flatMap((e) => extractEmails(e)), (e) => e);
  const kindRaw = normalizeSpace(raw.kind).toLowerCase();
  const kind = kindRaw === "service" ? "service" : kindRaw === "sales" ? "sales" : kindRaw ? "sales_service" : undefined;
  const lat = num(raw.lat);
  const lng = num(raw.lng);
  return {
    name,
    zip,
    city,
    street,
    fullAddress: formatAddress(zip, city, street),
    emails,
    phones,
    website: normalizeWebsite(normalizeSpace(raw.website)),
    lat: lat != null && lng != null ? lat : null,
    lng: lat != null && lng != null ? lng : null,
    kind,
    sourceUrl,
    notes: normalizeSpace(raw.notes) || undefined,
  };
}

/** Deduplicate records of one source (same address or same name+city). */
export function dedupeRecords(records: ParsedDealer[]): ParsedDealer[] {
  const out: ParsedDealer[] = [];
  for (const r of records) {
    const key = `${r.zip}|${normKey(r.street)}`;
    // Same address, or same name + city when one side has no street (never merge two real addresses).
    const dup = out.find(
      (o) =>
        (r.street && o.street && `${o.zip}|${normKey(o.street)}` === key) ||
        ((!r.street || !o.street) && normKey(o.name) === normKey(r.name) && normKey(o.city) === normKey(r.city)),
    );
    if (dup) {
      for (const e of r.emails) if (!dup.emails.includes(e)) dup.emails.push(e);
      for (const p of r.phones) if (!dup.phones.includes(p)) dup.phones.push(p);
      dup.website = dup.website ?? r.website;
      continue;
    }
    out.push({ ...r, emails: [...r.emails], phones: [...r.phones] });
  }
  return out;
}

/** Hallucination guard: the zip or the street name must literally occur in the source text. */
export function groundedIn(r: ParsedDealer, text: string): boolean {
  const t = normKey(text);
  if (r.zip && text.includes(r.zip)) return true;
  const streetName = normKey(r.street.replace(/\d.*$/, ""));
  return streetName.length >= 5 && t.includes(streetName.slice(0, Math.min(12, streetName.length)));
}

/** Total count stated by the page ("Jelenleg 14 Chery márkakereskedés", "24 találat"). */
export function statedCount(text: string, pattern?: string): number | null {
  const pats = pattern
    ? [new RegExp(pattern, "i")]
    : [
        /jelenleg\s+(\d{1,3})\s+[\p{L} ]{0,30}?(?:márkakereskedés|kereskedés|márkakereskedő|szalon)/iu,
        /(\d{1,3})\s+(?:hivatalos\s+)?(?:márkakereskedés|márkakereskedő|márkakereskedőnk|kereskedésünk)/iu,
        /(\d{1,3})\s+találat/i,
      ];
  for (const re of pats) {
    const m = text.match(re);
    if (m) {
      const n = Number(m[1]);
      if (n > 0 && n < 500) return n;
    }
  }
  return null;
}
