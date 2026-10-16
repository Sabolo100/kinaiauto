// Photo collector — pure filters + relevance score (0–100) + kind heuristic.
// Score ≥ AUTO_SELECT_SCORE and no rejection reason → auto 'selected', else
// 'needs_review'; a rejection reason → 'rejected'. The editor's decision always wins.
import { AUTO_SELECT_SCORE, HARD_DISCARD_BYTES, type AutoStatus, type PhotoKind } from "./shared";
import { nameTokens, slugify } from "./naming";

export function shouldHardDiscard(bytes: number): boolean {
  return bytes < HARD_DISCARD_BYTES;
}

export type ScoreContext = {
  brand: string;
  model: string;
  minWidth: number;
  minHeight: number;
  /** Names of the brand's OTHER models (teaser images of siblings get a penalty). */
  siblingModels?: string[];
};

export type ScoreInput = {
  url: string; // downloaded URL
  originalUrl: string; // URL as observed on the page
  sourcePageUrl: string;
  width: number;
  height: number;
  foundBy: string[];
  altText?: string | null;
  context?: string | null;
};

export type ScoreResult = {
  score: number;
  autoStatus: AutoStatus;
  rejectionReason: string | null;
  kindHint: PhotoKind | null;
};

// UI / non-photo assets — matched as whole tokens of the image URL path only
// (never the page URL: a page under /menu/ must not reject every image).
const EXCLUDE_TOKENS = [
  "logo", "logos", "icon", "icons", "favicon", "sprite", "placeholder", "loader", "loading", "spinner",
  "arrow", "chevron", "facebook", "instagram", "youtube", "linkedin", "tiktok", "twitter", "pinterest",
  "badge", "flag", "avatar", "qr", "qrcode", "emoji", "cookie", "appstore", "googleplay", "pictogram",
];
const SOFT_UI_TOKENS = ["menu", "close", "share", "button", "btn", "bg", "pattern", "texture", "map", "dealer", "newsletter"];

function urlTokens(url: string): string[] {
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {}
  return slugify(path).split("-").filter(Boolean);
}

/** Does `text` mention `name` as whole tokens ("mage" must not match "image")? */
export function mentions(text: string, name: string): boolean {
  const hay = `-${slugify(text)}-`;
  const slug = slugify(name);
  if (!slug) return false;
  if (hay.includes(`-${slug}-`)) return true;
  const compact = slug.replace(/-/g, "");
  // "jaecoo5" / "jaecoo_5" / "jaecoo-5" — compact match only for long-enough names
  if (compact.length >= 6 && hay.replace(/-/g, "").includes(compact)) return true;
  const toks = nameTokens(name);
  return toks.length > 0 && toks.every((t) => hay.includes(`-${t}-`));
}

export function kindHintFrom(text: string): PhotoKind | null {
  const t = `-${slugify(text)}-`;
  const has = (words: string[]) => words.some((w) => t.includes(`-${w}`));
  if (has(["dashboard", "muszerfal", "cockpit", "steering", "kormany", "infotainment", "kijelzo", "display"])) return "dashboard";
  if (has(["interior", "belso", "belter", "cabin", "utaster", "seat", "ules", "inside"])) return "interior";
  if (has(["trunk", "boot", "csomagter", "cargo", "luggage"])) return "trunk";
  if (has(["rear", "hatso", "hatul", "back"])) return "rear";
  if (has(["exterior", "kulso", "front", "elso", "side", "oldal"])) return "exterior";
  return null;
}

export function scoreImage(img: ScoreInput, ctx: ScoreContext): ScoreResult {
  const urlText = `${img.originalUrl} ${img.url}`;
  const tokens = new Set([...urlTokens(img.originalUrl), ...urlTokens(img.url)]);
  const pageText = (() => {
    try {
      return new URL(img.sourcePageUrl).pathname + new URL(img.sourcePageUrl).search;
    } catch {
      return img.sourcePageUrl;
    }
  })();
  const ctxText = `${img.altText ?? ""} ${img.context ?? ""}`;
  const ratio = img.height > 0 ? img.width / img.height : 0;

  // ── hard filters (reason → rejected) ──
  const reasons: string[] = [];
  if (img.width < ctx.minWidth || img.height < ctx.minHeight) {
    reasons.push(`túl kicsi: ${img.width}×${img.height} (min ${ctx.minWidth}×${ctx.minHeight})`);
  }
  const excl = EXCLUDE_TOKENS.find((k) => tokens.has(k));
  if (excl) reasons.push(`logó/ikon gyanú: „${excl}”`);

  // ── score ──
  let score = 0;
  let host = "";
  try {
    host = new URL(img.url).host + " " + new URL(img.originalUrl).host;
  } catch {}
  const modelInUrl = mentions(urlText.replace(/^https?:\/\/[^/]+/i, ""), ctx.model);
  if (mentions(urlText, ctx.brand) || mentions(host, ctx.brand)) score += 25;
  if (modelInUrl) score += 25;
  if (mentions(pageText, ctx.model)) score += 15;
  if (mentions(ctxText, ctx.model) || mentions(img.altText ?? "", ctx.brand)) score += 10;
  if (img.width >= 1200) score += 10;
  if (img.width >= 1800) score += 10;
  if (ratio >= 1.2 && ratio <= 2.4) score += 5;
  if (img.foundBy.some((f) => f === "opengraph" || f === "json-ld")) score += 5;

  if (ratio > 4 || (ratio > 0 && ratio < 0.45)) score -= 20; // strips / skyscrapers
  if (SOFT_UI_TOKENS.some((k) => tokens.has(k))) score -= 20;
  if (excl) score -= 50;
  if (!modelInUrl && ctx.siblingModels?.length) {
    const own = new Set(nameTokens(ctx.model));
    const sibling = ctx.siblingModels.find((s) => {
      const distinct = nameTokens(s).filter((t) => !own.has(t) && !nameTokens(ctx.brand).includes(t));
      return distinct.length > 0 && distinct.every((t) => tokens.has(t));
    });
    if (sibling) {
      score -= 35;
      if (!reasons.length) reasons.push(`másik modell képe lehet: ${sibling}`);
    }
  }
  score = Math.max(0, Math.min(100, score));

  const rejectionReason = reasons.length ? reasons.join("; ") : null;
  // A sibling-model suspicion is a review case, not an automatic rejection.
  const onlySibling = rejectionReason?.startsWith("másik modell") ?? false;
  const autoStatus: AutoStatus =
    rejectionReason && !onlySibling ? "rejected" : !rejectionReason && score >= AUTO_SELECT_SCORE ? "selected" : "needs_review";

  return { score, autoStatus, rejectionReason, kindHint: kindHintFrom(`${img.originalUrl} ${img.altText ?? ""}`) };
}
