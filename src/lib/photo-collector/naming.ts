// Photo collector — pure filename helpers: a meaningful, sanitized, collision-free
// staging filename built from brand/model/size and the descriptive part of the
// original image filename ("dongfeng_mage_004_2560x1440_mage-blue-front_exterior.jpg").

export function slugify(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

const DESCRIPTIVE_WORDS = new Set([
  "exterior", "interior", "front", "rear", "side", "back", "dashboard", "cockpit", "cabin", "boot", "trunk",
  "wheel", "wheels", "rim", "seat", "seats", "detail", "gallery", "galeria", "kulso", "belso", "elso", "hatso",
  "oldal", "muszerfal", "utaster", "csomagter", "headlight", "taillight", "light", "charging", "screen",
  "white", "black", "red", "blue", "green", "silver", "grey", "gray", "gold", "orange", "brown", "purple",
  "yellow", "beige", "feher", "fekete", "piros", "kek", "zold", "ezust", "szurke", "arany", "narancs", "barna",
]);

const GENERIC_WORDS = new Set([
  "image", "img", "photo", "picture", "pic", "car", "auto", "vehicle", "model", "desktop", "mobile", "tablet",
  "banner", "hero", "thumbnail", "thumb", "large", "small", "medium", "original", "scaled", "cropped", "resize",
  "content", "media", "upload", "uploads", "asset", "assets", "default", "placeholder", "copy", "final", "web",
  "jpg", "jpeg", "png", "webp", "avif", "full", "size", "new",
]);

function decodeSafe(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

function basenameStem(url: string): string {
  let p: string;
  try {
    p = new URL(url).pathname;
  } catch {
    p = url.split(/[?#]/)[0] ?? url;
  }
  const name = decodeSafe(p.split("/").pop() ?? "");
  return name.replace(/(\.[a-z0-9]{2,5})+$/i, "");
}

function cleanupStem(value: string): string {
  return value
    .replace(/\+/g, " ")
    .replace(/[_~]+/g, " ")
    .replace(/\b\d{2,5}x\d{2,5}\b/gi, " ")
    .replace(/\b\d{3,5}w\b/gi, " ")
    .replace(/@\d(\.\d)?x\b/gi, " ")
    .replace(/\b(scaled|cropped|crop|resize|resized|fit|format|quality|e\d{10,13})\b/gi, " ")
    .trim();
}

/** Model/brand words that make a filename "descriptive" (≥3 chars, or 2 chars mixing letters+digits like "s7"). */
export function nameTokens(value: string): string[] {
  return slugify(value)
    .split("-")
    .filter((w) => w.length >= 3 || (w.length === 2 && /[a-z]/.test(w) && /\d/.test(w)));
}

/** Descriptive part of the original filename, or null if it's a hash / generic name. */
export function descriptiveNameFromUrls(urls: (string | null | undefined)[], brand: string, model: string): string | null {
  const modelTerms = new Set([...nameTokens(brand), ...nameTokens(model)]);
  for (const url of urls) {
    if (!url) continue;
    const slug = slugify(cleanupStem(basenameStem(url)));
    if (!slug || slug.length < 4) continue;
    const compact = slug.replace(/-/g, "");
    if (/^[a-f0-9]{12,}$/i.test(compact) || /^\d+$/.test(compact)) continue; // hashes / numeric ids
    if (/^(img|dsc|image|photo|pxl)\d+$/.test(compact)) continue; // camera names
    const words = slug.split("-").filter(Boolean);
    const meaningful = words.filter((w) => /[a-z]/.test(w) && w.length >= 4 && !GENERIC_WORDS.has(w));
    if (words.some((w) => modelTerms.has(w)) || words.some((w) => DESCRIPTIVE_WORDS.has(w)) || meaningful.length >= 2) {
      return clampSlug(slug, 48);
    }
  }
  return null;
}

export function clampSlug(slug: string, maxLength: number): string {
  if (slug.length <= maxLength) return slug;
  const kept: string[] = [];
  for (const word of slug.split("-")) {
    if ([...kept, word].join("-").length > maxLength) break;
    kept.push(word);
  }
  return kept.join("-") || slug.slice(0, maxLength).replace(/-+$/g, "");
}

export function extForFormat(format: string): string {
  const f = format.toLowerCase();
  if (f === "jpeg" || f === "jpg") return "jpg";
  if (f === "heif" || f === "avif") return "avif";
  if (f === "png" || f === "webp" || f === "tiff" || f === "gif") return f;
  return "img";
}

export function contentTypeForExt(ext: string): string {
  switch (ext) {
    case "jpg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "webp":
      return "image/webp";
    case "avif":
      return "image/avif";
    case "gif":
      return "image/gif";
    case "tiff":
      return "image/tiff";
    default:
      return "application/octet-stream";
  }
}

const MAX_FILENAME = 120;

/** `<brand>_<model>_<NNN>_<WxH>[_<descriptive>]_<category>.<ext>` — only [a-z0-9_.-]. */
export function buildFileName(p: {
  brand: string;
  model: string;
  index: number;
  width: number;
  height: number;
  descriptive: string | null;
  category: string;
  ext: string;
}): string {
  const brand = clampSlug(slugify(p.brand), 24).replace(/-/g, "_") || "brand";
  const model = clampSlug(slugify(p.model), 32).replace(/-/g, "_") || "model";
  const cat = slugify(p.category).replace(/-/g, "_") || "car";
  const ext = (p.ext || "img").toLowerCase().replace(/[^a-z0-9]/g, "") || "img";
  const head = `${brand}_${model}_${String(p.index).padStart(3, "0")}_${p.width}x${p.height}`;
  const tail = `_${cat}.${ext}`;
  let desc = p.descriptive ? slugify(p.descriptive) : "";
  const room = MAX_FILENAME - head.length - tail.length - 1;
  desc = room > 3 ? clampSlug(desc, room) : "";
  return `${head}${desc ? `_${desc}` : ""}${tail}`;
}

/** Make `name` unique within `used` ("x.jpg" → "x-2.jpg" → "x-3.jpg"); records the result in `used`. */
export function uniqueFileName(name: string, used: Set<string>): string {
  const safe = name.toLowerCase().replace(/[^a-z0-9_.-]/g, "-").replace(/^[.-]+/, "") || "image";
  let out = safe;
  const dot = safe.lastIndexOf(".");
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : "";
  for (let i = 2; used.has(out); i++) out = `${stem}-${i}${ext}`;
  used.add(out);
  return out;
}
