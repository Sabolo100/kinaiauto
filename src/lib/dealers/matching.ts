// Matching parsed source records to existing dealers of the same brand, and
// computing the field diff. Pure module — unit tested in __tests__/matching.test.ts.
//
// Rule order (IMPLEMENTATION_MAP):
//   1. brand + normalized address
//   2. brand + normalized name + city
//   3. brand + strong fuzzy name + same zip
//   4. otherwise → "new" candidate (with similar dealers as merge suggestions)
import { addressKey, addressesMatch, expandStreetTerms } from "./address";
import { dealerContacts, normalizeWebsite, phoneKey } from "./contacts";
import { normKey, normalizeSpace, similarity, stripAccents } from "./text";
import type { DealerRow, FieldDiff, ParsedDealer } from "./types";

export type MatchRule = "address" | "name_city" | "fuzzy_name_zip";
export type MatchResult = { dealer: DealerRow; rule: MatchRule; score: number } | null;

const GENERIC_NAME_TOKENS = [
  "kft", "zrt", "nyrt", "bt", "kkt", "ev", "markakereskedes", "markakereskedo", "markaszerviz", "markaszalon",
  "kereskedes", "szalon", "autohaz", "autoszalon", "auto", "autocentrum", "centrum", "es", "szerviz",
  "magyarorszag", "hungary", "kerulet", "ker", "budapest",
];

/** Name key without brand names, legal forms and generic words ("O&J HOVÁNY - Szeged" → "hovanyszeged"). */
export function nameKey(name: string, brandNames: string[] = []): string {
  let s = stripAccents(normalizeSpace(name).toLowerCase()).replace(/o\s*&\s*j\b/g, " ");
  const brandTokens = brandNames.flatMap((b) => stripAccents(b.toLowerCase()).split(/[^a-z0-9]+/)).filter((t) => t.length > 1);
  const drop = new Set([...GENERIC_NAME_TOKENS, ...brandTokens]);
  s = s
    .replace(/\([^)]*\)/g, " ")
    .split(/[^a-z0-9]+/)
    .filter((t) => t && !drop.has(t) && !/^[ivxl]+$/.test(t))
    .join("");
  return s || normKey(name);
}

function parsedKey(p: ParsedDealer) {
  return addressKey(p.zip, p.city, p.street);
}

export function matchDealer(p: ParsedDealer, dealers: DealerRow[], brandNames: string[] = []): MatchResult {
  const pk = parsedKey(p);
  const pName = nameKey(p.name, brandNames);
  const pCity = normKey(p.city);

  // 1. address
  const byAddr = dealers.filter((d) => addressesMatch(pk, addressKey(d.zip_code, d.city, d.street)));
  if (byAddr.length) {
    const best = byAddr
      .map((d) => ({ d, s: similarity(pName, nameKey(d.name, brandNames)) + (d.is_active ? 0.01 : 0) }))
      .sort((a, b) => b.s - a.s)[0];
    return { dealer: best.d, rule: "address", score: 1 };
  }
  // 2. name + city
  if (pCity) {
    const byName = dealers.find((d) => normKey(d.city) === pCity && nameKey(d.name, brandNames) === pName);
    if (byName) return { dealer: byName, rule: "name_city", score: 0.95 };
  }
  // 3. fuzzy name + zip
  if (p.zip) {
    const fuzzy = dealers
      .filter((d) => (d.zip_code ?? "").trim() === p.zip)
      .map((d) => ({ d, s: similarity(pName, nameKey(d.name, brandNames)) }))
      .filter((x) => x.s >= 0.7)
      .sort((a, b) => b.s - a.s)[0];
    if (fuzzy) return { dealer: fuzzy.d, rule: "fuzzy_name_zip", score: fuzzy.s };
  }
  return null;
}

/**
 * Match a whole source at once. Address matches are claimed first, so a dealer
 * found by its address cannot also be claimed by a same-named record at a
 * different address (e.g. two "Schiller" BYD showrooms in Budapest).
 */
export function matchAll(records: ParsedDealer[], dealers: DealerRow[], brandNames: string[] = []): MatchResult[] {
  const out: MatchResult[] = records.map(() => null);
  const claimed = new Set<string>();
  records.forEach((r, i) => {
    const m = matchDealer(r, dealers.filter((d) => !claimed.has(d.id)), brandNames);
    if (m?.rule === "address") {
      out[i] = m;
      claimed.add(m.dealer.id);
    }
  });
  records.forEach((r, i) => {
    if (out[i]) return;
    const m = matchDealer(r, dealers.filter((d) => !claimed.has(d.id)), brandNames);
    if (m) {
      out[i] = m;
      claimed.add(m.dealer.id);
    }
  });
  return out;
}

/** Similar existing dealers for a "new" candidate (merge suggestions in the review UI). */
export function suggestSimilar(p: ParsedDealer, dealers: DealerRow[], brandNames: string[] = [], max = 3) {
  const pName = nameKey(p.name, brandNames);
  const pCity = normKey(p.city);
  return dealers
    .map((d) => {
      let s = similarity(pName, nameKey(d.name, brandNames)) * 0.6;
      if (pCity && normKey(d.city) === pCity) s += 0.3;
      if (p.zip && d.zip_code === p.zip) s += 0.1;
      return { id: d.id, name: d.name, city: d.city, street: d.street, is_active: d.is_active, score: Math.round(s * 100) / 100 };
    })
    .filter((x) => x.score >= 0.35)
    .sort((a, b) => b.score - a.score)
    .slice(0, max);
}

/** Coordinates closer than this are "the same place" (pin placement differs between providers). */
export const GPS_DIFF_M = 1000;

/** Haversine distance in metres. */
export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * Field diff DB → source. Conservative: a field only differs when the source
 * HAS a value; contacts are only ever ADDED (union), never removed, because
 * official lists often show just one phone while we keep several. The dealer
 * name is not compared (editors curate display names); it is shown in the UI.
 */
export function diffDealer(d: DealerRow, p: ParsedDealer): Record<string, FieldDiff> {
  const diff: Record<string, FieldDiff> = {};
  if (p.zip && p.zip !== (d.zip_code ?? "").trim()) diff.zip_code = { old: d.zip_code, new: p.zip };
  // city: ignore one-letter typos of the source ("Kapossszekcső") when the zip is the same
  if (p.city && normKey(p.city) !== normKey(d.city) && !(similarity(p.city, d.city) >= 0.85 && (!p.zip || p.zip === d.zip_code)))
    diff.city = { old: d.city, new: p.city };
  if (p.street) {
    const a = addressKey(p.zip || d.zip_code, p.city || d.city, p.street);
    const b = addressKey(d.zip_code, d.city, d.street);
    const sameStreet = addressesMatch({ ...a, zip: b.zip, city: b.city }, b);
    if (!sameStreet) diff.street = { old: d.street, new: p.street };
  }
  const cur = dealerContacts(d);
  const newEmails = p.emails.filter((e) => !cur.emails.includes(e));
  if (newEmails.length) diff.emails = { old: cur.emails, new: [...cur.emails, ...newEmails] };
  const curPhoneKeys = cur.phones.map(phoneKey);
  const newPhones = p.phones.filter((x) => !curPhoneKeys.includes(phoneKey(x)));
  if (newPhones.length) diff.phones = { old: cur.phones, new: [...cur.phones, ...newPhones] };
  const w = normalizeWebsite(p.website);
  if (w) {
    const cw = normalizeWebsite(d.website);
    const host = (u: string | null) => (u ? new URL(u).host.replace(/^www\./, "") : "");
    if (!cw) diff.website = { old: d.website, new: w };
    else if (host(cw) !== host(w)) diff.website = { old: d.website, new: w };
  }
  if (p.lat != null && p.lng != null) {
    if (d.lat == null || d.lng == null) diff.gps = { old: null, new: { lat: p.lat, lng: p.lng } };
    else if (distanceM(d.lat, d.lng, p.lat, p.lng) > GPS_DIFF_M)
      diff.gps = { old: { lat: d.lat, lng: d.lng }, new: { lat: p.lat, lng: p.lng } };
  }
  return diff;
}

/** Stable identity of a parsed record for idempotent "new" candidates. */
export function parsedIdentity(p: ParsedDealer, brandNames: string[] = []): string {
  const k = addressKey(p.zip, p.city, expandStreetTerms(p.street));
  if (k.street) return `addr:${k.zip || k.city}|${k.street}|${k.nums[0] ?? ""}`;
  return `name:${normKey(p.city)}|${nameKey(p.name, brandNames)}`;
}
