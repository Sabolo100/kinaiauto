// Geocoding (Nominatim / OpenStreetMap, Photon fallback). Respects the Nominatim
// usage policy: max 1 request / second, identifying User-Agent with contact URL.
// Failures never delete data — callers keep existing coordinates.
import { expandStreetTerms, splitHouseNumber } from "./address";
import { inHungary } from "./validation";
import { normalizeSpace } from "./text";

export const GEOCODER_UA = "kinaiauto-cms/1.0 dealer geocoder (+https://www.kinaiauto.com)";
const MIN_INTERVAL_MS = 1_100;

let lastCallAt = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Wait until the next request is allowed. A fresh process (serverless cold
 * start, next request of the client-driven loop) cannot know when the previous
 * call happened, so it waits a full interval first.
 */
async function throttle() {
  const wait = lastCallAt === 0 ? MIN_INTERVAL_MS : MIN_INTERVAL_MS - (Date.now() - lastCallAt);
  if (wait > 0) await sleep(wait);
  lastCallAt = Date.now();
}

export type GeoResult = { lat: number; lng: number; provider: "nominatim" | "photon"; display: string; query: string };

async function getJson(url: string): Promise<unknown> {
  await throttle();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20_000);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": GEOCODER_UA, Accept: "application/json", "Accept-Language": "hu" },
      signal: ctrl.signal,
    });
    if (res.status === 429) throw new Error("Geokódoló: túl sok kérés (429) — próbáld később.");
    if (!res.ok) throw new Error(`Geokódoló HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

async function nominatim(params: Record<string, string>): Promise<GeoResult | null> {
  const q = new URLSearchParams({ format: "jsonv2", limit: "1", countrycodes: "hu", addressdetails: "0", ...params });
  const data = (await getJson(`https://nominatim.openstreetmap.org/search?${q}`)) as { lat: string; lon: string; display_name?: string }[];
  const hit = Array.isArray(data) ? data[0] : null;
  if (!hit) return null;
  const lat = parseFloat(hit.lat);
  const lng = parseFloat(hit.lon);
  if (!inHungary(lat, lng)) return null;
  return { lat, lng, provider: "nominatim", display: hit.display_name ?? "", query: params.q ?? JSON.stringify(params) };
}

async function photon(query: string): Promise<GeoResult | null> {
  const q = new URLSearchParams({ q: query, limit: "1", lat: "47.16", lon: "19.50" });
  const data = (await getJson(`https://photon.komoot.io/api/?${q}`)) as {
    features?: { geometry: { coordinates: [number, number] }; properties?: Record<string, string> }[];
  };
  const f = data.features?.[0];
  if (!f) return null;
  const [lng, lat] = f.geometry.coordinates;
  if (!inHungary(lat, lng)) return null;
  const p = f.properties ?? {};
  return { lat, lng, provider: "photon", display: [p.name, p.street, p.housenumber, p.postcode, p.city].filter(Boolean).join(", "), query };
}

/**
 * Geocode a Hungarian address. Tries a structured Nominatim query, then
 * free-form variants, then Photon. Max ~5 HTTP calls (≈ 6 s with throttling).
 */
export async function geocodeAddress(a: { zip?: string | null; city?: string | null; street?: string | null }): Promise<GeoResult | null> {
  const zip = normalizeSpace(a.zip);
  const city = normalizeSpace(a.city);
  const street = expandStreetTerms(a.street);
  if (!city && !zip) return null;
  const sp = splitHouseNumber(street);
  const house = sp.houseNumber.replace(/\.$/, "").replace(/\s*hrsz\.?/i, "");
  const streetLine = normalizeSpace(`${house && !/hrsz/i.test(sp.houseNumber) ? `${house} ` : ""}${sp.streetName}`);

  const attempts: (() => Promise<GeoResult | null>)[] = [];
  if (sp.streetName) attempts.push(() => nominatim({ street: streetLine, city, postalcode: zip, country: "Hungary" }));
  attempts.push(() => nominatim({ q: normalizeSpace(`${sp.streetName} ${house}, ${zip} ${city}, Magyarország`) }));
  if (zip) attempts.push(() => nominatim({ q: normalizeSpace(`${sp.streetName} ${house}, ${city}`) }));
  attempts.push(() => photon(normalizeSpace(`${sp.streetName} ${house}, ${zip} ${city}, Hungary`)));
  for (const run of attempts) {
    const r = await run();
    if (r) return r;
  }
  return null;
}
