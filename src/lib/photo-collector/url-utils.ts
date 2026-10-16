// Photo collector — pure URL helpers (no I/O): normalisation of image URLs found
// in HTML/CSS/JSON, srcset parsing, size-variant detection and conservative
// "larger variant" guesses. Shared by the Playwright worker and the unit tests.

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|avif|gif|bmp|tiff?|svg)$/i;
const RASTER_EXT_RE = /\.(jpe?g|png|webp|avif|bmp|tiff?)$/i;

export function cleanRawUrl(rawValue: string): string {
  return rawValue
    .trim()
    .replace(/^url\((.*)\)$/i, "$1")
    .replace(/^['"]|['"]$/g, "")
    .replace(/&amp;/g, "&")
    .replace(/\\\//g, "/")
    .trim();
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url.split(/[?#]/)[0] ?? url;
  }
}

export function isLikelyImageUrl(url: string): boolean {
  return IMAGE_EXT_RE.test(pathOf(url));
}

export function isRasterImageUrl(url: string): boolean {
  return RASTER_EXT_RE.test(pathOf(url));
}

export function isResolvableUrlLike(value: string): boolean {
  const cleaned = cleanRawUrl(value);
  if (!cleaned || /\s/.test(cleaned)) return false;
  if (/^(none|null|undefined|initial|inherit|unset)$/i.test(cleaned)) return false;
  if (/^\.(jpe?g|png|webp|avif|gif|bmp|tiff?|svg)$/i.test(cleaned)) return false;
  if (/^(linear|radial|conic)-gradient\(/i.test(cleaned) || cleaned.startsWith("--")) return false;
  return (
    /^(https?:)?\/\//i.test(cleaned) ||
    cleaned.startsWith("/") ||
    cleaned.startsWith("./") ||
    cleaned.startsWith("../") ||
    isLikelyImageUrl(cleaned)
  );
}

/** Resolve a raw attribute/CSS/JSON value against the page URL → absolute http(s) URL or null. */
export function normalizeImageUrl(rawValue: string, baseUrl: string): string | null {
  const cleaned = cleanRawUrl(rawValue);
  if (!cleaned || !isResolvableUrlLike(cleaned)) return null;
  if (/^(data|blob|javascript|mailto|tel):/i.test(cleaned)) return null;
  try {
    const url = new URL(cleaned, baseUrl);
    if (!/^https?:$/i.test(url.protocol)) return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

export type SrcsetEntry = { url: string; widthHint: number | null; density: number | null };

/** Parse `srcset` ("a.jpg 768w, b.jpg 1024w" or "a.jpg 1x, b.jpg 2x"). Commas inside URLs are tolerated. */
export function parseSrcset(srcset: string, baseUrl: string): SrcsetEntry[] {
  const out: SrcsetEntry[] = [];
  // Split on commas that end a descriptor ("768w," / "2x,") or are followed by
  // whitespace — a plain split(",") breaks CDN URLs like ".../w_800,h_600/x.jpg".
  const parts = srcset.split(/(?<=\s\d+(?:\.\d+)?[wxWX])\s*,|,(?=\s)/);
  for (const part of parts) {
    const entry = part.trim();
    if (!entry) continue;
    const tokens = entry.split(/\s+/);
    const url = normalizeImageUrl(tokens[0], baseUrl);
    if (!url) continue;
    const wDesc = tokens.slice(1).find((t) => /^\d+w$/i.test(t));
    const xDesc = tokens.slice(1).find((t) => /^\d+(\.\d+)?x$/i.test(t));
    out.push({
      url,
      widthHint: wDesc ? Number.parseInt(wDesc, 10) : null,
      density: xDesc ? Number.parseFloat(xDesc) : null,
    });
  }
  return out;
}

/** The single best entry of a srcset: the largest w-descriptor, else the highest density, else the last. */
export function bestSrcsetEntry(entries: SrcsetEntry[]): SrcsetEntry | null {
  if (entries.length === 0) return null;
  const withW = entries.filter((e) => e.widthHint);
  if (withW.length) return withW.reduce((a, b) => ((b.widthHint ?? 0) > (a.widthHint ?? 0) ? b : a));
  const withX = entries.filter((e) => e.density);
  if (withX.length) return withX.reduce((a, b) => ((b.density ?? 0) > (a.density ?? 0) ? b : a));
  return entries[entries.length - 1];
}

export function extractCssUrls(value: string, baseUrl: string): string[] {
  const results: string[] = [];
  const re = /url\(([^)]+)\)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value)) !== null) {
    const n = normalizeImageUrl(m[1], baseUrl);
    if (n) results.push(n);
  }
  return results;
}

/** Absolute image URLs embedded in arbitrary text (JSON blobs, inline scripts). */
export function extractImageUrlsFromText(text: string, baseUrl: string): string[] {
  const urls = new Set<string>();
  const re = /(https?:\\?\/\\?\/[^"'<>\s]+?\.(?:jpe?g|png|webp|avif)(?:\?[^"'<>\\\s]*)?)(?=["'<>\s\\,)]|$)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const n = normalizeImageUrl(m[1].replace(/\\\//g, "/"), baseUrl);
    if (n) urls.add(n);
  }
  return [...urls];
}

const SIZE_PARAMS = ["w", "width", "h", "height", "q", "quality", "resize", "fit", "format", "fm", "auto", "dpr", "crop", "ver", "v", "itok"];

/** URL without size/quality/cache-buster query params (two sizes of one CDN image → same key). */
export function canonicalImageUrl(url: string): string {
  try {
    const u = new URL(url);
    for (const k of SIZE_PARAMS) u.searchParams.delete(k);
    u.hash = "";
    return u.toString();
  } catch {
    return url;
  }
}

/** Next.js `/_next/image?url=<inner>&w=…` → the inner (original) URL. */
export function unwrapImageProxy(url: string): string | null {
  try {
    const u = new URL(url);
    if (/\/_next\/image\/?$/.test(u.pathname) || /\/_ipx\//.test(u.pathname)) {
      const inner = u.searchParams.get("url");
      if (inner) return new URL(inner, u.origin).toString();
    }
  } catch {}
  return null;
}

// "car-1024x682.jpg", "car_1024x682.jpg", "car-768w.webp", "car@2x.png", "car-scaled.jpg", "car-e1712345678901.jpg"
const DIM_SUFFIX_RE = /[-_]\d{2,5}x\d{2,5}$/i;
const W_SUFFIX_RE = /[-_]\d{2,5}w$/i;
const RETINA_RE = /@\d(\.\d)?x$/i;
const SCALED_RE = /-scaled$/i;
const WP_EDIT_RE = /-e\d{10,13}$/i;

/** Filename stem with every known size-variant marker removed (lower-case). */
export function variantStem(stem: string): string {
  let s = stem.toLowerCase();
  for (let i = 0; i < 3; i++) {
    const before = s;
    s = s.replace(DIM_SUFFIX_RE, "").replace(W_SUFFIX_RE, "").replace(RETINA_RE, "").replace(SCALED_RE, "").replace(WP_EDIT_RE, "");
    if (s === before) break;
  }
  return s;
}

/**
 * "Same photo, different size" family key: origin + directory + variant stem.
 * The extension is NOT part of the key (car.jpg vs car.jpg.webp vs car.webp from an optimiser plugin).
 */
export function variantFamilyKey(url: string): string {
  const inner = unwrapImageProxy(url) ?? url;
  try {
    const u = new URL(canonicalImageUrl(inner));
    const path = decodeSafe(u.pathname).toLowerCase();
    const slash = path.lastIndexOf("/");
    const dir = path.slice(0, slash + 1);
    let file = path.slice(slash + 1);
    // strip up to two extensions ("x.jpg.webp")
    file = file.replace(/(\.(jpe?g|png|webp|avif|gif|bmp|tiff?))+$/i, "");
    // WordPress /uploads/2024/05/ vs optimiser mirrors (/wp-content/uploads-webpc/…) → same family
    const normDir = dir.replace(/\/wp-content\/uploads-webpc\//, "/wp-content/uploads/");
    return `${u.host}${normDir}${variantStem(file)}`;
  } catch {
    return variantStem(inner.toLowerCase());
  }
}

function decodeSafe(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

/** Width encoded in the URL (filename "-1024x682", "-768w", or ?w=/width=), if any. */
export function widthFromUrl(url: string): number | null {
  try {
    const u = new URL(url);
    for (const k of ["w", "width"]) {
      const v = Number.parseInt(u.searchParams.get(k) ?? "", 10);
      if (Number.isFinite(v) && v > 0) return v;
    }
    const stem = (u.pathname.split("/").pop() ?? "").replace(/\.[a-z0-9]{2,5}$/i, "");
    const m = stem.match(/[-_](\d{2,5})x\d{2,5}$/i) ?? stem.match(/[-_](\d{2,5})w$/i);
    if (m) return Number.parseInt(m[1], 10);
  } catch {}
  return null;
}

const PARAM_PROBE_WIDTHS = [1920, 2560];

/**
 * Conservative larger-variant guesses for an ALREADY OBSERVED public image URL:
 *  - WordPress "-1024x682" thumbnail → original name and "-scaled" (WP's 2560 px master)
 *  - "-768w" suffix → without it
 *  - ?w= / ?width= CDN params → 1920 / 2560 (height scaled by the same ratio)
 *  - Next.js /_next/image wrapper → the inner original URL
 * Nothing else (no brute force). Unreachable guesses simply fail at download.
 */
export function largerVariantUrls(url: string): string[] {
  const out = new Set<string>();
  const inner = unwrapImageProxy(url);
  if (inner) out.add(inner);
  try {
    const u = new URL(url);
    // filename markers
    const m = u.pathname.match(/^(.*\/)([^/]+?)(\.(?:jpe?g|png|webp|avif))$/i);
    if (m) {
      const [, dir, stem, ext] = m;
      const dim = stem.match(/^(.*?)[-_]\d{2,5}x\d{2,5}$/i);
      const w = stem.match(/^(.*?)[-_]\d{2,5}w$/i);
      const base = dim?.[1] ?? w?.[1];
      if (base) {
        const v1 = new URL(u.toString());
        v1.pathname = `${dir}${base}${ext}`;
        out.add(v1.toString());
        if (dim && !SCALED_RE.test(base)) {
          const v2 = new URL(u.toString());
          v2.pathname = `${dir}${base}-scaled${ext}`;
          out.add(v2.toString());
        }
      }
    }
    // width query params
    const wKey = ["w", "width"].find((k) => u.searchParams.has(k));
    if (wKey) {
      const cur = Number.parseInt(u.searchParams.get(wKey) ?? "", 10);
      if (Number.isFinite(cur) && cur > 0) {
        const hKey = ["h", "height"].find((k) => u.searchParams.has(k));
        const curH = hKey ? Number.parseInt(u.searchParams.get(hKey) ?? "", 10) : NaN;
        const ratio = Number.isFinite(curH) && curH > 0 ? curH / cur : null;
        for (const width of PARAM_PROBE_WIDTHS) {
          if (width <= cur) continue;
          const v = new URL(u.toString());
          v.searchParams.set(wKey, String(width));
          if (hKey && ratio) v.searchParams.set(hKey, String(Math.round(width * ratio)));
          out.add(v.toString());
        }
      }
    }
  } catch {}
  out.delete(url);
  return [...out];
}

export function hostOf(url: string | null | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}
