// npm run test:photo-worker
import { test } from "node:test";
import assert from "node:assert/strict";
import { colorDistance, dedupeImages, hamming, masterRank, type DedupeImage } from "@/lib/photo-collector/dedupe";
import { scoreImage, shouldHardDiscard, mentions, kindHintFrom } from "@/lib/photo-collector/scoring";
import { buildFileName, descriptiveNameFromUrls, uniqueFileName } from "@/lib/photo-collector/naming";
import { HARD_DISCARD_BYTES } from "@/lib/photo-collector/shared";

const GREY = "808080".repeat(36);
const BLUE = "2040c0".repeat(36);
const WHITE = "f0f0f0".repeat(36);

function img(p: Partial<DedupeImage> & { url: string; width: number; height: number }): DedupeImage {
  return {
    key: p.url,
    bytes: p.width * 120,
    sha256: `sha-${p.url}`,
    dhash: "f0f0f0f00f0f0f0f",
    colors: GREY,
    score: 80,
    ...p,
  };
}

test("size-variant family → exactly one master, the ~2560 px one", () => {
  const sizes: [number, number][] = [
    [768, 511],
    [1024, 682],
    [2048, 1364],
    [2560, 1705],
    [6000, 3996],
  ];
  const list = sizes.map(([w, h]) => img({ url: `https://x.hu/wp-content/uploads/2024/05/car-${w}x${h}.jpg`, width: w, height: h }));
  const groups = dedupeImages(list);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].master.width, 2560);
  assert.equal(groups[0].merged.length, 4);
});

test("same family without perceptual hashes still merges by name + aspect", () => {
  const list = [
    img({ url: "https://x.hu/u/car-1024x682.jpg", width: 1024, height: 682, dhash: null, colors: null }),
    img({ url: "https://x.hu/u/car-scaled.jpg", width: 2560, height: 1705, dhash: null, colors: null }),
  ];
  const g = dedupeImages(list);
  assert.equal(g.length, 1);
  assert.equal(g[0].master.width, 2560);
});

test("only a 6000 px original and a 1024 thumb → the big one wins (gets downscaled later)", () => {
  const g = dedupeImages([
    img({ url: "https://x.hu/u/car-1024x682.jpg", width: 1024, height: 682 }),
    img({ url: "https://x.hu/u/car.jpg", width: 6000, height: 3996 }),
  ]);
  assert.equal(g.length, 1);
  assert.equal(g[0].master.width, 6000);
  assert.ok(masterRank({ width: 2560, height: 1705, bytes: 1, score: 0 }) > masterRank({ width: 6000, height: 3996, bytes: 9e6, score: 100 }));
});

test("two different photos of the same size are NOT merged", () => {
  const g = dedupeImages([
    img({ url: "https://x.hu/u/mage-front.jpg", width: 2560, height: 1440, dhash: "f0f0f0f00f0f0f0f" }),
    img({ url: "https://x.hu/u/mage-side.jpg", width: 2560, height: 1440, dhash: "0f0f0f0ff0f0f0f0" }),
  ]);
  assert.equal(g.length, 2);
});

test("same shot in a different colour is NOT merged (even with equal dHash and size)", () => {
  const g = dedupeImages([
    img({ url: "https://x.hu/u/mage-blue.jpg", width: 2560, height: 1440, colors: BLUE }),
    img({ url: "https://x.hu/u/mage-white.jpg", width: 2560, height: 1440, colors: WHITE }),
  ]);
  assert.equal(g.length, 2);
  assert.ok(colorDistance(BLUE, WHITE) > 100);
});

test("same family name but different colour content → kept apart", () => {
  const g = dedupeImages([
    img({ url: "https://x.hu/u/car-1024x576.jpg", width: 1024, height: 576, colors: BLUE }),
    img({ url: "https://x.hu/u/car.jpg", width: 2560, height: 1440, colors: WHITE }),
  ]);
  assert.equal(g.length, 2);
});

test("identical bytes merge; visually identical copies on unrelated URLs merge; crops do not", () => {
  const a = img({ url: "https://cdn1.hu/9f8e7d.jpg", width: 1920, height: 1080, sha256: "same" });
  const b = img({ url: "https://cdn2.hu/abc.jpg", width: 1920, height: 1080, sha256: "same" });
  assert.equal(dedupeImages([a, b]).length, 1);
  const c = img({ url: "https://cdn1.hu/a1.jpg", width: 2560, height: 1440, dhash: "f0f0f0f00f0f0f0e" });
  const d = img({ url: "https://cdn2.hu/b2.jpg", width: 1280, height: 720, dhash: "f0f0f0f00f0f0f0f" });
  assert.equal(dedupeImages([c, d]).length, 1);
  const crop = img({ url: "https://cdn2.hu/b2-mobile.jpg", width: 800, height: 1000 });
  assert.equal(dedupeImages([c, crop]).length, 2);
});

test("near-miss look-alikes are flagged for review, not merged", () => {
  const g = dedupeImages([
    img({ url: "https://x.hu/a.jpg", width: 2560, height: 1440, dhash: "ffff0000ffff0000" }),
    img({ url: "https://x.hu/b.jpg", width: 2560, height: 1440, dhash: "ffff0000ffff00ff", score: 50 }), // 8 bits off
  ]);
  assert.equal(g.length, 2);
  assert.equal(g.filter((x) => x.possibleDuplicateOf).length, 1);
  assert.equal(hamming("ffff0000ffff0000", "ffff0000ffff00ff"), 8);
});

test("20 KB hard discard; a 50 KB 2560 px WebP is fine", () => {
  assert.equal(HARD_DISCARD_BYTES, 20480);
  assert.equal(shouldHardDiscard(20479), true);
  assert.equal(shouldHardDiscard(Math.round(19.9 * 1024)), true);
  assert.equal(shouldHardDiscard(20480), false);
  assert.equal(shouldHardDiscard(50 * 1024), false);
  const s = scoreImage(
    { url: "https://dongfengmotor.hu/wp-content/uploads/mage-front.webp", originalUrl: "https://dongfengmotor.hu/wp-content/uploads/mage-front.webp", sourcePageUrl: "https://dongfengmotor.hu/mage/", width: 2560, height: 1440, foundBy: ["dom"] },
    { brand: "Dongfeng", model: "MAGE", minWidth: 900, minHeight: 500 },
  );
  assert.equal(s.autoStatus, "selected");
  assert.equal(s.rejectionReason, null);
  assert.equal(s.kindHint, "exterior");
});

test("scoring: too small / logo rejected; model token match is whole-word ('mage' ≠ 'image')", () => {
  const ctx = { brand: "Dongfeng", model: "MAGE", minWidth: 900, minHeight: 500, siblingModels: ["Shine GS", "MHERO 917 BEV"] };
  const small = scoreImage({ url: "https://d.hu/u/mage.jpg", originalUrl: "https://d.hu/u/mage.jpg", sourcePageUrl: "https://d.hu/mage/", width: 640, height: 480, foundBy: ["dom"] }, ctx);
  assert.equal(small.autoStatus, "rejected");
  assert.match(small.rejectionReason ?? "", /túl kicsi/);
  const logo = scoreImage({ url: "https://d.hu/u/dongfeng-logo.png", originalUrl: "https://d.hu/u/dongfeng-logo.png", sourcePageUrl: "https://d.hu/mage/", width: 1200, height: 600, foundBy: ["dom"] }, ctx);
  assert.equal(logo.autoStatus, "rejected");
  assert.equal(mentions("/uploads/image-1.jpg", "MAGE"), false);
  assert.equal(mentions("/uploads/mage-1.jpg", "MAGE"), true);
  assert.equal(mentions("/uploads/jaecoo5-front.jpg", "Jaecoo 5"), true); // compact form of a long-enough name
  assert.equal(mentions("/uploads/jaecoo-5-front.jpg", "Jaecoo 5"), true);
  const sib = scoreImage({ url: "https://d.hu/u/shine-gs-front.jpg", originalUrl: "https://d.hu/u/shine-gs-front.jpg", sourcePageUrl: "https://d.hu/mage/", width: 2560, height: 1440, foundBy: ["dom"] }, ctx);
  assert.equal(sib.autoStatus, "needs_review");
  assert.match(sib.rejectionReason ?? "", /másik modell/);
  assert.equal(kindHintFrom("https://x.hu/mage-interior-seats.jpg"), "interior");
  assert.equal(kindHintFrom("https://x.hu/mage-dashboard.jpg"), "dashboard");
});

test("filenames: meaningful original part, sanitized, length-capped, collision-free", () => {
  const desc = descriptiveNameFromUrls(["https://d.hu/wp-content/uploads/2024/05/Dongfeng_MAGE_Kék-elöl-1024x682.jpg"], "Dongfeng", "MAGE");
  assert.equal(desc, "dongfeng-mage-kek-elol");
  assert.equal(descriptiveNameFromUrls(["https://cdn.x.hu/9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08.jpg"], "Dongfeng", "MAGE"), null);
  assert.equal(descriptiveNameFromUrls(["https://x.hu/IMG_1234.jpg"], "Dongfeng", "MAGE"), null);
  const name = buildFileName({ brand: "Dongfeng", model: "MAGE", index: 4, width: 2560, height: 1440, descriptive: desc, category: "exterior", ext: "jpg" });
  assert.equal(name, "dongfeng_mage_004_2560x1440_dongfeng-mage-kek-elol_exterior.jpg");
  const long = buildFileName({ brand: "Ünnepi Márka & Co", model: "Nagyon hosszú modellnév ".repeat(6), index: 1, width: 1, height: 1, descriptive: "x-".repeat(80) + "y", category: "car", ext: "webp" });
  assert.ok(long.length <= 120, long);
  assert.match(long, /^[a-z0-9_.-]+$/);
  const used = new Set<string>();
  assert.equal(uniqueFileName("a.jpg", used), "a.jpg");
  assert.equal(uniqueFileName("a.jpg", used), "a-2.jpg");
  assert.equal(uniqueFileName("a.jpg", used), "a-3.jpg");
  assert.equal(uniqueFileName("../../etc/passwd", used), "etc-passwd");
});
