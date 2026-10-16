// npm run test:photo-worker — real sharp round-trips on synthetic "car" pictures.
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { makeMaster, probeImage, visualSignature } from "../image-ops.mts";
import { colorDistance, dedupeImages, hamming } from "@/lib/photo-collector/dedupe";

/** A crude studio shot: grey floor, sky gradient, a coloured "car body" with two wheels. */
async function scene(body: string, w: number, h: number, shift = 0): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675">
    <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9ab"/><stop offset="1" stop-color="#eee"/></linearGradient></defs>
    <rect width="1200" height="675" fill="url(#g)"/><rect y="470" width="1200" height="205" fill="#555"/>
    <rect x="${250 + shift}" y="300" width="700" height="180" rx="60" fill="${body}"/>
    <rect x="${380 + shift}" y="220" width="400" height="110" rx="40" fill="${body}"/>
    <circle cx="${400 + shift}" cy="480" r="60" fill="#111"/><circle cx="${800 + shift}" cy="480" r="60" fill="#111"/></svg>`;
  return sharp(Buffer.from(svg)).resize(w, h, { fit: "fill" }).jpeg({ quality: 92 }).toBuffer();
}

test("resized copies share the signature; a different colour or view does not", async () => {
  const sizes: [number, number][] = [
    [768, 432],
    [1024, 576],
    [2048, 1152],
    [2560, 1440],
    [3840, 2160],
  ];
  const blue = await Promise.all(sizes.map(([w, h]) => scene("#1f4fd1", w, h)));
  const sigs = await Promise.all(blue.map(visualSignature));
  for (const s of sigs.slice(1)) {
    assert.ok(hamming(sigs[0].dhash, s.dhash) <= 6, `dhash ${sigs[0].dhash} vs ${s.dhash}`);
    assert.ok(colorDistance(sigs[0].colors, s.colors) <= 12);
  }
  const white = await visualSignature(await scene("#f4f4f4", 2560, 1440));
  assert.ok(colorDistance(sigs[3].colors, white.colors) > 60, "blue vs white must differ in colour");
  const moved = await visualSignature(await scene("#1f4fd1", 2560, 1440, 220));
  assert.ok(hamming(sigs[3].dhash, moved.dhash) > 6, "a different composition must differ in dHash");

  // full pipeline on unrelated URLs: 5 sizes of the blue car + white + moved → 3 photos, master 2560
  const items = await Promise.all(
    [...blue, await scene("#f4f4f4", 2560, 1440), await scene("#1f4fd1", 2560, 1440, 220)].map(async (buf, i) => {
      const p = await probeImage(buf);
      const s = await visualSignature(buf);
      return { key: String(i), url: `https://cdn.x.hu/${i}.jpg`, width: p.width, height: p.height, bytes: buf.length, sha256: String(i), dhash: s.dhash, colors: s.colors, score: 60 };
    }),
  );
  const groups = dedupeImages(items);
  assert.equal(groups.length, 3);
  const blueGroup = groups.find((g) => g.merged.length === 4);
  assert.ok(blueGroup);
  assert.equal(blueGroup!.master.width, 2560);
});

test("makeMaster downscales >2560 to exactly 2560 wide, keeps the format", async () => {
  const big = await scene("#c22", 6000, 3375);
  const p = await probeImage(big);
  assert.deepEqual([p.width, p.height, p.format], [6000, 3375, "jpeg"]);
  const m = await makeMaster(big, p);
  assert.equal(m.resized, true);
  assert.equal(m.width, 2560);
  assert.equal(m.height, 1440);
  assert.equal(m.format, "jpeg");
  const webp = await sharp(big).webp({ quality: 85 }).toBuffer();
  const mw = await makeMaster(webp, await probeImage(webp));
  assert.equal(mw.format, "webp");
  assert.equal((await sharp(mw.buf).metadata()).format, "webp");
  const small = await scene("#c22", 1920, 1080);
  const ms = await makeMaster(small, await probeImage(small));
  assert.equal(ms.resized, false);
  assert.equal(ms.buf, small);
});
