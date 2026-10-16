// npm run test:photo-worker
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bestSrcsetEntry,
  canonicalImageUrl,
  extractCssUrls,
  extractImageUrlsFromText,
  largerVariantUrls,
  normalizeImageUrl,
  parseSrcset,
  unwrapImageProxy,
  variantFamilyKey,
  widthFromUrl,
} from "@/lib/photo-collector/url-utils";
import { checkSourceUrl, checkSourceUrlList } from "@/lib/photo-collector/shared";

const PAGE = "https://dongfengmotor.hu/mage/";

test("normalizeImageUrl resolves relative, strips hash, rejects data/js", () => {
  assert.equal(normalizeImageUrl("/wp-content/uploads/a.jpg#x", PAGE), "https://dongfengmotor.hu/wp-content/uploads/a.jpg");
  assert.equal(normalizeImageUrl("url('../img/b.webp')", PAGE), "https://dongfengmotor.hu/img/b.webp");
  assert.equal(normalizeImageUrl("//cdn.example.com/c.png", PAGE), "https://cdn.example.com/c.png");
  assert.equal(normalizeImageUrl("data:image/png;base64,AAAA", PAGE), null);
  assert.equal(normalizeImageUrl("javascript:alert(1)", PAGE), null);
  assert.equal(normalizeImageUrl("none", PAGE), null);
  assert.equal(normalizeImageUrl("https:\\/\\/x.hu\\/a.jpg", PAGE), "https://x.hu/a.jpg");
});

test("srcset: w descriptors → largest; x descriptors → highest density; CDN commas kept", () => {
  const s = "/u/car-768x511.jpg 768w, /u/car-1024x682.jpg 1024w, /u/car-2048x1364.jpg 2048w,/u/car-300x200.jpg 300w";
  const entries = parseSrcset(s, PAGE);
  assert.equal(entries.length, 4);
  assert.equal(bestSrcsetEntry(entries)?.url, "https://dongfengmotor.hu/u/car-2048x1364.jpg");
  assert.equal(bestSrcsetEntry(entries)?.widthHint, 2048);

  const x = parseSrcset("a.jpg 1x, a@2x.jpg 2x", PAGE);
  assert.equal(bestSrcsetEntry(x)?.url, "https://dongfengmotor.hu/mage/a@2x.jpg");

  const cdn = parseSrcset("https://res.example.com/image/upload/w_800,h_600/car.jpg 800w, https://res.example.com/image/upload/w_1600,h_1200/car.jpg 1600w", PAGE);
  assert.equal(cdn.length, 2);
  assert.equal(cdn[1].url, "https://res.example.com/image/upload/w_1600,h_1200/car.jpg");
});

test("CSS url() and text blobs", () => {
  assert.deepEqual(extractCssUrls('background-image: url("/a.jpg"), url(b.png)', PAGE), [
    "https://dongfengmotor.hu/a.jpg",
    "https://dongfengmotor.hu/mage/b.png",
  ]);
  const blob = '{"gallery":["https:\\/\\/x.hu\\/g\\/1.jpg","https://x.hu/g/2.webp?v=3"],"x":"https://x.hu/page"}';
  assert.deepEqual(extractImageUrlsFromText(blob, PAGE).sort(), ["https://x.hu/g/1.jpg", "https://x.hu/g/2.webp?v=3"]);
});

test("WordPress size names: family key ignores -WxH, -scaled, @2x, -768w and extension swaps", () => {
  const fam = (u: string) => variantFamilyKey(u);
  const base = fam("https://x.hu/wp-content/uploads/2024/05/car.jpg");
  for (const u of [
    "https://x.hu/wp-content/uploads/2024/05/car-768x511.jpg",
    "https://x.hu/wp-content/uploads/2024/05/car-1024x682.jpg",
    "https://x.hu/wp-content/uploads/2024/05/car-scaled.jpg",
    "https://x.hu/wp-content/uploads/2024/05/car-2048x1364.webp",
    "https://x.hu/wp-content/uploads/2024/05/car@2x.jpg",
    "https://x.hu/wp-content/uploads/2024/05/car-768w.jpg",
    "https://x.hu/wp-content/uploads-webpc/2024/05/car.jpg.webp",
    "https://x.hu/wp-content/uploads/2024/05/car.jpg?w=800&q=70",
  ]) {
    assert.equal(fam(u), base, u);
  }
  assert.notEqual(fam("https://x.hu/wp-content/uploads/2024/05/car-blue.jpg"), base);
  assert.notEqual(fam("https://x.hu/wp-content/uploads/2024/06/car.jpg"), base);
});

test("width hints from names and w= params", () => {
  assert.equal(widthFromUrl("https://x.hu/u/car-1024x682.jpg"), 1024);
  assert.equal(widthFromUrl("https://x.hu/u/car-768w.webp"), 768);
  assert.equal(widthFromUrl("https://cdn.x.hu/i/car.jpg?w=1200&h=800"), 1200);
  assert.equal(widthFromUrl("https://x.hu/u/car.jpg"), null);
});

test("larger variants are conservative", () => {
  const wp = largerVariantUrls("https://x.hu/wp-content/uploads/2024/05/car-1024x682.jpg");
  assert.deepEqual(wp.sort(), [
    "https://x.hu/wp-content/uploads/2024/05/car-scaled.jpg",
    "https://x.hu/wp-content/uploads/2024/05/car.jpg",
  ]);
  const cdn = largerVariantUrls("https://cdn.x.hu/i/car.jpg?w=800&h=450&q=80");
  assert.deepEqual(cdn, ["https://cdn.x.hu/i/car.jpg?w=1920&h=1080&q=80", "https://cdn.x.hu/i/car.jpg?w=2560&h=1440&q=80"]);
  assert.deepEqual(largerVariantUrls("https://cdn.x.hu/i/car.jpg?w=3000"), []);
  assert.deepEqual(largerVariantUrls("https://x.hu/u/plain.jpg"), []);
  const next = "https://x.hu/_next/image?url=%2Fimg%2Fhero.jpg&w=1080&q=75";
  assert.equal(unwrapImageProxy(next), "https://x.hu/img/hero.jpg");
  assert.ok(largerVariantUrls(next).includes("https://x.hu/img/hero.jpg"));
  assert.equal(canonicalImageUrl("https://c.hu/a.jpg?w=1&width=2&q=3&id=7"), "https://c.hu/a.jpg?id=7");
});

test("source URL validation: full public URLs only, bare domain rejected with a hint", () => {
  assert.equal(checkSourceUrl("https://dongfengmotor.hu/mage/").ok, true);
  const bare = checkSourceUrl("https://dongfengmotor.hu/");
  assert.equal(bare.ok, false);
  assert.match((bare as { error: string }).error, /csak egy domain/);
  assert.equal(checkSourceUrl("dongfengmotor.hu/mage").ok, false);
  assert.equal(checkSourceUrl("http://localhost:3000/x").ok, false);
  assert.equal(checkSourceUrl("http://192.168.1.10/x").ok, false);
  assert.equal(checkSourceUrl("http://[::1]/x").ok, false);
  assert.equal(checkSourceUrl("https://user:pw@x.hu/a").ok, false);
  assert.equal(checkSourceUrl("ftp://x.hu/a").ok, false);
  const l = checkSourceUrlList("https://a.hu/x/\nhttps://a.hu/x/  https://b.hu/y\nb.hu");
  assert.deepEqual(l.urls, ["https://a.hu/x/", "https://b.hu/y"]);
  assert.equal(l.errors.length, 1);
});
