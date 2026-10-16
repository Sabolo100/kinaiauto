// Photo collector — pure de-duplication of downloaded images.
//
// One master per photograph:
//   • identical bytes (sha256)                                   → same photo
//   • same URL family (WordPress "-1024x682", "-scaled", "?w=", "@2x", …)
//     AND same aspect ratio AND (if hashes exist) visually similar → same photo
//   • any URLs, visually near-identical (dHash) AND same colours AND same aspect → same photo
// Different colours / views / crops are NEVER merged: the colour signature guards
// against "blue vs white car, same studio shot", the aspect check against crops.
// Near-misses are not merged but flagged as "possible duplicate" for review.
import { MASTER_WIDTH } from "./shared";
import { variantFamilyKey } from "./url-utils";

export type DedupeImage = {
  key: string;
  url: string;
  width: number;
  height: number;
  bytes: number;
  sha256: string;
  /** 64-bit difference hash as 16 hex chars (grayscale structure). */
  dhash: string | null;
  /** Coarse colour grid: N cells × RGB bytes as hex. */
  colors: string | null;
  score: number;
  rejected?: boolean;
};

export type DedupeGroup<T extends DedupeImage> = {
  master: T;
  /** Other members of the group (merged into the master), with the merge reason. */
  merged: { image: T; reason: string }[];
  /** Key of another master this one looks very similar to (not merged → review). */
  possibleDuplicateOf: string | null;
};

const PREFERRED_MIN = 1800;
const PREFERRED_MAX = 3000;

/** Higher = better master. ~2560 wide wins; huge originals beat small ones but lose to a good ~2560. */
export function masterRank(img: Pick<DedupeImage, "width" | "height" | "bytes" | "score" | "rejected">): number {
  let v: number;
  if (img.width >= PREFERRED_MIN && img.width <= PREFERRED_MAX) v = 3_000_000 - Math.abs(img.width - MASTER_WIDTH);
  else if (img.width > PREFERRED_MAX) v = 2_000_000 - Math.min(500_000, img.width - PREFERRED_MAX);
  else v = img.width * 100;
  // tie-breakers: not rejected, score, bytes (higher quality encode)
  return v * 1e6 + (img.rejected ? 0 : 5e5) + img.score * 1e3 + Math.min(999, Math.round(img.bytes / 10_000));
}

export function hamming(a: string, b: string): number {
  if (a.length !== b.length) return 64;
  let d = 0;
  for (let i = 0; i < a.length; i += 8) {
    let x = (Number.parseInt(a.slice(i, i + 8), 16) ^ Number.parseInt(b.slice(i, i + 8), 16)) >>> 0;
    while (x) {
      d += x & 1;
      x >>>= 1;
    }
  }
  return d;
}

/** Largest per-cell mean channel difference (0–255) between two colour grids. */
export function colorDistance(a: string, b: string): number {
  if (a.length !== b.length || a.length % 6 !== 0) return 255;
  let worst = 0;
  for (let i = 0; i < a.length; i += 6) {
    let sum = 0;
    for (let c = 0; c < 6; c += 2) {
      sum += Math.abs(Number.parseInt(a.slice(i + c, i + c + 2), 16) - Number.parseInt(b.slice(i + c, i + c + 2), 16));
    }
    worst = Math.max(worst, sum / 3);
  }
  return worst;
}

function sameAspect(a: DedupeImage, b: DedupeImage, tol = 0.02): boolean {
  const ra = a.width / a.height;
  const rb = b.width / b.height;
  return Math.abs(ra - rb) / Math.max(ra, rb) <= tol;
}

export const THRESHOLDS = {
  strictHash: 6, // visually identical (different URLs)
  familyHash: 12, // same URL family → allow more resampling noise
  reviewHash: 10, // near-miss → flag for review
  strictColor: 24,
  familyColor: 36,
};

type Visual = "same" | "near" | "different" | "unknown";

function visual(a: DedupeImage, b: DedupeImage, hashMax: number, colorMax: number): Visual {
  if (!a.dhash || !b.dhash || !a.colors || !b.colors) return "unknown";
  const h = hamming(a.dhash, b.dhash);
  const c = colorDistance(a.colors, b.colors);
  if (h <= hashMax && c <= colorMax) return "same";
  if (h <= THRESHOLDS.reviewHash && c <= THRESHOLDS.familyColor) return "near";
  return "different";
}

export function dedupeImages<T extends DedupeImage>(images: T[]): DedupeGroup<T>[] {
  const n = images.length;
  const parent = images.map((_, i) => i);
  const why: (string | null)[] = images.map(() => null);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (i: number, j: number, reason: string) => {
    const a = find(i);
    const b = find(j);
    if (a === b) return;
    parent[b] = a;
    why[j] = why[j] ?? reason;
  };

  const family = images.map((im) => variantFamilyKey(im.url));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = images[i];
      const b = images[j];
      if (a.sha256 === b.sha256) {
        union(i, j, "azonos fájl (sha256)");
        continue;
      }
      if (!sameAspect(a, b)) continue;
      if (family[i] === family[j]) {
        const v = visual(a, b, THRESHOLDS.familyHash, THRESHOLDS.familyColor);
        if (v === "same" || v === "unknown") union(i, j, "méretvariáns (azonos fájlnév-család)");
        continue;
      }
      if (visual(a, b, THRESHOLDS.strictHash, THRESHOLDS.strictColor) === "same") {
        union(i, j, "vizuálisan azonos (pHash + színek)");
      }
    }
  }

  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const g = groups.get(r);
    if (g) g.push(i);
    else groups.set(r, [i]);
  }

  const out: DedupeGroup<T>[] = [];
  for (const idxs of groups.values()) {
    const sorted = idxs.slice().sort((x, y) => masterRank(images[y]) - masterRank(images[x]));
    const master = images[sorted[0]];
    out.push({
      master,
      merged: sorted.slice(1).map((i) => ({ image: images[i], reason: why[i] ?? "duplikátum" })),
      possibleDuplicateOf: null,
    });
  }

  // Near-miss pass between masters: flag the weaker of two look-alikes for review.
  out.sort((a, b) => masterRank(b.master) - masterRank(a.master));
  for (let i = 0; i < out.length; i++) {
    for (let j = i + 1; j < out.length; j++) {
      if (out[j].possibleDuplicateOf) continue;
      const a = out[i].master;
      const b = out[j].master;
      if (!sameAspect(a, b, 0.05)) continue;
      const v = visual(a, b, THRESHOLDS.strictHash, THRESHOLDS.strictColor);
      // "same" here = look-alike with a slightly different crop (not merged above)
      if (v === "near" || v === "same") out[j].possibleDuplicateOf = a.key;
    }
  }
  return out;
}
