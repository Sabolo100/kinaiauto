// Hungarian address normalizer: abbreviation expansion (u. → utca, krt. → körút,
// sgt. → sugárút …), zip / city / street / house-number split, comparison keys.
// Pure module — unit tested in __tests__/address.test.ts.
import { normalizeSpace, normKey, similarity, stripAccents } from "./text";

// Known abbreviated proper names seen in dealer data (data, extend as needed).
const NAME_EXPANSIONS: [RegExp, string][] = [[/\bNagysándor\s+J\.\s*(?=út|utca)/gi, "Nagysándor József "]];

const STREET_ABBREV: [RegExp, string][] = [
  [/\bu\.(?=\s|,|$|\d)/gi, "utca"],
  [/\butc\.(?=\s|,|$)/gi, "utca"],
  [/\bu(?=\s+\d)/g, "utca"],
  [/\bkrt\.?(?=\s|,|$|\d)/gi, "körút"],
  [/\bsgt\.?(?=\s|,|$|\d)/gi, "sugárút"],
  [/\brkp\.?(?=\s|,|$|\d)/gi, "rakpart"],
  [/\bltp\.?(?=\s|,|$|\d)/gi, "lakótelep"],
  [/\bstny\.?(?=\s|,|$|\d)/gi, "sétány"],
  [/\bstr\.(?=\s|,|$|\d)/gi, "utca"],
];

// Lower-case public-space types when title-casing an ALL-CAPS address.
const SPACE_TYPES = new Set([
  "utca", "út", "útja", "tér", "tere", "körút", "sugárút", "köz", "sor", "fasor", "park", "rakpart",
  "lakótelep", "dűlő", "sétány", "útgyűrű", "ipari", "hrsz", "hrsz.", "krt.", "u.",
]);

function titleCaseHu(s: string): string {
  if (/[a-záéíóöőúüű]/.test(s) || s.length < 4) return s; // only fix ALL-CAPS strings
  return s
    .toLowerCase()
    .split(" ")
    .map((w) => (SPACE_TYPES.has(w) || !/^\p{L}/u.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

/** Expand street abbreviations and tidy spacing ("Szent László krt 20." → "Szent László körút 20."). */
export function expandStreetTerms(value: string | null | undefined): string {
  let t = normalizeSpace(value);
  for (const [re, rep] of NAME_EXPANSIONS) t = t.replace(re, rep);
  for (const [re, rep] of STREET_ABBREV) t = t.replace(re, rep);
  t = t.replace(/(\d)\s*\.?\s*hrsz\.?/gi, "$1 hrsz.");
  t = t.replace(/\s+,/g, ",").replace(/\s{2,}/g, " ");
  return titleCaseHu(normalizeSpace(t));
}

export type ParsedAddress = {
  zip: string;
  city: string;
  street: string; // street name + house number (as stored in dealers.street)
  streetName: string;
  houseNumber: string;
  full: string;
};

const CITY_RE = /\b(\d{4})\b\s*,?\s*((?:[A-ZÁÉÍÓÖŐÚÜŰ][\p{L}]+)(?:-[\p{L}]+)*)/gu;
const HOUSE_RE =
  /^(.*?\D)[\s,]*((?:\d+(?:\s*[-–/]\s*\d+)*(?:\s*\/?\s*[a-zA-Z])?\.?(?:\s*\/\s*[A-Za-z0-9]+)?)(?:\s*hrsz\.?)?|\d+\s*hrsz\.?)\s*\.?$/i;

export function splitHouseNumber(street: string): { streetName: string; houseNumber: string } {
  const s = normalizeSpace(street).replace(/[.,]+$/, (m) => (m.includes(".") ? "." : ""));
  const m = s.match(HOUSE_RE);
  if (!m || !/\d/.test(m[2])) return { streetName: s.replace(/[.,]$/, ""), houseNumber: "" };
  let streetName = m[1].trim().replace(/[,]$/, "").trim();
  let house = m[2].trim();
  if (!streetName) return { streetName: s, houseNumber: "" };
  if (!/hrsz/i.test(house) && !house.endsWith(".") && /^\d+$/.test(house)) house += ".";
  streetName = streetName.replace(/\s+/g, " ");
  return { streetName, houseNumber: house };
}

export function formatAddress(zip: string, city: string, street: string): string {
  const left = normalizeSpace(`${zip} ${city}`);
  const right = normalizeSpace(street);
  return left && right ? `${left}, ${right}` : normalizeSpace(`${left} ${right}`);
}

/**
 * Parse a free-form Hungarian address. Handles "1037 Budapest, Bécsi út 254.",
 * "Csaba vezér út 70., 3508 Miskolc", "5600 Békéscsaba Almáskerti Ipari Park 2.",
 * "H-1037 Budapest III. ker., …", "Erkel Ferenc utca 1925.hrsz, 7570 Barcs".
 */
export function parseHuAddress(raw: string | null | undefined): ParsedAddress {
  let s = normalizeSpace(raw)
    .replace(/^(c[íi]m|address|telephely|székhely)\s*:\s*/i, "")
    .replace(/\bH\s*-\s*(\d{4})\b/g, "$1")
    .replace(/,?\s*(Magyarország|Hungary)\.?$/i, "")
    .replace(/,\s*[\p{L}-]+(\s[\p{L}-]+)?\s+(County|megye)$/iu, "") // "…, Tolna County"
    .replace(/,(?=\S)/g, ", ");
  // "Miskolc, 26-os főút …, 3527" / "Budapest, Hungária krt. 95, 1143" → zip moved to the front
  const zipEnd = s.match(/^(.+),\s*(\d{4})\.?$/);
  if (zipEnd && !/\b\d{4}\b\s*,?\s*[A-ZÁÉÍÓÖŐÚÜŰ]/.test(zipEnd[1])) {
    const cm = zipEnd[1].match(/^([A-ZÁÉÍÓÖŐÚÜŰ][\p{L}-]+)\s*,\s*(.+)$/u);
    s = cm ? `${zipEnd[2]} ${cm[1]}, ${cm[2]}` : `${zipEnd[2]} ${zipEnd[1]}`;
  }
  let zip = "";
  let city = "";
  let before = s;
  let after = "";
  for (const m of s.matchAll(CITY_RE)) {
    const next = s.slice((m.index ?? 0) + m[0].length);
    if (/^\s*\.?\s*hrsz/i.test(next)) continue;
    zip = m[1];
    city = m[2];
    before = s.slice(0, m.index).trim().replace(/[,;]\s*$/, "");
    after = next;
    break;
  }
  if (!zip) {
    // "Budapest, Váci út 45" – no zip code
    const m = s.match(/^([A-ZÁÉÍÓÖŐÚÜŰ][\p{L}-]+)\s*,\s*(.+)$/u);
    const tail = s.match(/^(.*\d.*?)\s*,\s*([A-ZÁÉÍÓÖŐÚÜŰ][\p{L}-]+)$/u); // "Pécsváradi út 2/2, Pécs"
    if (m && /\d/.test(m[2])) {
      city = m[1];
      before = "";
      after = m[2];
    } else if (tail) {
      city = tail[2];
      before = tail[1];
      after = "";
    } else {
      // street only; keep the first segment carrying a house number ("Levendula utca 1., M59 Üzleti Park, …")
      const segs = s.split(/\s*,\s*/).filter(Boolean);
      const idx = segs.findIndex((x) => /\d/.test(x));
      const one = idx < 0 ? s : /^\d/.test(segs[idx]) && idx > 0 ? `${segs[idx - 1]} ${segs[idx]}` : segs[idx];
      const sp = splitHouseNumber(expandStreetTerms(one));
      const street = normalizeSpace(`${sp.streetName} ${sp.houseNumber}`);
      return { zip: "", city: "", street, streetName: sp.streetName, houseNumber: sp.houseNumber, full: street };
    }
  }
  // "4030 Debreceni Járás, Debrecen, Mikepércsi út 38." → the settlement follows the district
  if (/^\s*(járás|county|megye)\b/i.test(after)) {
    after = after.replace(/^\s*(járás|county|megye)\b\s*,?\s*/i, "");
    const next = after.match(/^([A-ZÁÉÍÓÖŐÚÜŰ][\p{L}-]+)\s*,\s*/u);
    if (next) {
      city = next[1];
      after = after.slice(next[0].length);
    }
  }
  // District noise right after the city: "Budapest III. ker.," / "(IX.ker)" / "XI. kerület"
  after = after
    .replace(/^\s*\(?\s*[IVXL]+\s*\.?\s*(ker(ület|\.)?)?\s*\)?\s*\.?/i, (m) => (/[IVXL]/.test(m) && /ker|\.|\)/i.test(m) ? "" : m))
    .replace(/^\s*[,;:\-–]\s*/, "")
    .trim();
  let street = before || after;
  // Keep only the first comma-separated segment that carries the house number.
  const segs = street.split(/\s*,\s*/).filter(Boolean);
  if (segs.length > 1) {
    const idx = segs.findIndex((x) => /\d/.test(x));
    // "Budapest, Váci út 119" → the segment with the number; a bare number joins its predecessor
    street = idx < 0 ? segs[0] : /^\d/.test(segs[idx]) && idx > 0 ? `${segs[idx - 1]} ${segs[idx]}` : segs[idx];
  }
  street = expandStreetTerms(street.replace(/[,;]\s*$/, ""));
  city = titleCaseHu(city);
  const sp = splitHouseNumber(street);
  const streetFull = normalizeSpace(`${sp.streetName} ${sp.houseNumber}`);
  return {
    zip,
    city,
    street: streetFull,
    streetName: sp.streetName,
    houseNumber: sp.houseNumber,
    full: formatAddress(zip, city, streetFull),
  };
}

// ─── Comparison ──────────────────────────────────────────────────────────────
export type AddressKey = { zip: string; city: string; street: string; tokens: string[]; nums: number[] };

const TYPE_TOKENS = new Set(["utca", "ut", "utja", "ter", "tere", "korut", "sugarut", "sgrt", "koz", "sor", "fasor", "rakpart", "setany", "u", "krt", "sgt"]);

/** Significant street-name tokens: accent-free, without the public-space type ("Dózsa Gy. utca" → ["dozsa","gy"]). */
export function streetTokens(streetName: string): string[] {
  return stripAccents(streetName.toLowerCase())
    .split(/[^a-z0-9]+/)
    .filter((t) => t && !TYPE_TOKENS.has(t));
}

function tokenEq(a: string, b: string): boolean {
  if (a === b) return true;
  if (/^\d+$/.test(a) || /^\d+$/.test(b)) return false;
  // abbreviated given name: "v" ~ "vilmos", "gy" ~ "gyorgy"
  if ((a.length <= 3 && b.startsWith(a)) || (b.length <= 3 && a.startsWith(b))) return true;
  return a.length >= 5 && b.length >= 5 && similarity(a, b) >= 0.75; // Báthory ~ Báthori
}

/**
 * Same street name? Tolerates abbreviated given names ("Zsolnay V." = "Zsolnay Vilmos"),
 * a missing given name ("Báthory" = "Báthori István"), spelling variants and út/utca mix-ups.
 */
export function streetsEquivalent(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return false;
  if (a.join("") === b.join("")) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  let j = 0;
  for (const t of short) {
    while (j < long.length && !tokenEq(t, long[j])) j++;
    if (j >= long.length) return false;
    j++;
  }
  // the first (main) token must match the first token of the other side
  return tokenEq(short[0], long[0]);
}

export function houseNumbers(house: string): number[] {
  const nums = (house.match(/\d+/g) ?? []).map(Number);
  if (/hrsz/i.test(house)) return nums;
  // "250-254" → 250..254 (bounded), "14/a" → 14, "1-3 / 6" → 1,2,3,6
  const out = new Set<number>();
  const range = house.match(/(\d+)\s*[-–]\s*(\d+)/);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    if (b > a && b - a <= 30) for (let i = a; i <= b; i++) out.add(i);
  }
  if (out.size === 0 && nums.length) out.add(nums[0]);
  else for (const n of nums) out.add(n);
  return [...out];
}

export function addressKey(zip: string | null | undefined, city: string | null | undefined, street: string | null | undefined): AddressKey {
  const sp = splitHouseNumber(expandStreetTerms(street));
  return {
    zip: normalizeSpace(zip),
    city: normKey(city),
    street: normKey(sp.streetName),
    tokens: streetTokens(sp.streetName),
    nums: houseNumbers(sp.houseNumber),
  };
}

/** Same physical address? zip (or city when a zip is missing) + similar street + overlapping house number. */
export function addressesMatch(a: AddressKey, b: AddressKey): boolean {
  if (!a.street || !b.street) return false;
  if (a.zip && b.zip) {
    if (a.zip !== b.zip) return false;
  } else if (!a.city || a.city !== b.city) return false;
  if (a.street !== b.street && similarity(a.street, b.street) < 0.85 && !streetsEquivalent(a.tokens, b.tokens)) return false;
  if (a.nums.length && b.nums.length) return a.nums.some((n) => b.nums.includes(n));
  return a.nums.length === 0 && b.nums.length === 0;
}

export function addressKeyString(k: AddressKey): string {
  return `${k.zip || k.city}|${k.street}|${k.nums[0] ?? ""}`;
}
