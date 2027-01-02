// The mask from macOS Vision is soft and low resolution: its edge runs a few
// pixels beside the real one, which shows on large discs. This pulls the edge
// onto the photo's own edges (colour guided filter, He et al. 2013) and removes
// what the old background left in the edge pixels.

type Plane = Float32Array;

/** Mean over a (2r+1)² window, clipped at the borders. */
function box(src: Plane, w: number, h: number, r: number): Plane {
  const mid = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let sum = 0, n = 0;
    for (let x = 0; x < Math.min(r, w); x++) { sum += src[o + x]; n++; }
    for (let x = 0; x < w; x++) {
      if (x + r < w) { sum += src[o + x + r]; n++; }
      if (x - r - 1 >= 0) { sum -= src[o + x - r - 1]; n--; }
      mid[o + x] = sum / n;
    }
  }
  const col = new Float64Array(w);
  let n = 0;
  for (let y = 0; y < Math.min(r, h); y++) { for (let x = 0; x < w; x++) col[x] += mid[y * w + x]; n++; }
  for (let y = 0; y < h; y++) {
    if (y + r < h) { const o = (y + r) * w; for (let x = 0; x < w; x++) col[x] += mid[o + x]; n++; }
    if (y - r - 1 >= 0) { const o = (y - r - 1) * w; for (let x = 0; x < w; x++) col[x] -= mid[o + x]; n--; }
    const o = y * w;
    for (let x = 0; x < w; x++) out[o + x] = col[x] / n;
  }
  return out;
}
const mul = (a: Plane, b: Plane) => { const o = new Float32Array(a.length); for (let i = 0; i < o.length; i++) o[i] = a[i] * b[i]; return o; };

function guided(R: Plane, G: Plane, B: Plane, p: Plane, w: number, h: number, r: number, eps: number): Plane {
  const m = (x: Plane) => box(x, w, h, r);
  const mR = m(R), mG = m(G), mB = m(B), mp = m(p);
  const rr = m(mul(R, R)), rg = m(mul(R, G)), rb = m(mul(R, B)), gg = m(mul(G, G)), gb = m(mul(G, B)), bb = m(mul(B, B));
  const Rp = m(mul(R, p)), Gp = m(mul(G, p)), Bp = m(mul(B, p));
  const n = p.length;
  const aR = new Float32Array(n), aG = new Float32Array(n), aB = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a11 = rr[i] - mR[i] * mR[i] + eps, a12 = rg[i] - mR[i] * mG[i], a13 = rb[i] - mR[i] * mB[i];
    const a22 = gg[i] - mG[i] * mG[i] + eps, a23 = gb[i] - mG[i] * mB[i], a33 = bb[i] - mB[i] * mB[i] + eps;
    const c1 = Rp[i] - mR[i] * mp[i], c2 = Gp[i] - mG[i] * mp[i], c3 = Bp[i] - mB[i] * mp[i];
    const i11 = a22 * a33 - a23 * a23, i12 = a13 * a23 - a12 * a33, i13 = a12 * a23 - a13 * a22;
    const i22 = a11 * a33 - a13 * a13, i23 = a12 * a13 - a11 * a23, i33 = a11 * a22 - a12 * a12;
    const det = a11 * i11 + a12 * i12 + a13 * i13;
    const x = (i11 * c1 + i12 * c2 + i13 * c3) / det, y = (i12 * c1 + i22 * c2 + i23 * c3) / det, z = (i13 * c1 + i23 * c2 + i33 * c3) / det;
    aR[i] = x; aG[i] = y; aB[i] = z;
    b[i] = mp[i] - x * mR[i] - y * mG[i] - z * mB[i];
  }
  const qR = m(aR), qG = m(aG), qB = m(aB), qb = m(b);
  const q = new Float32Array(n);
  for (let i = 0; i < n; i++) q[i] = qR[i] * R[i] + qG[i] * G[i] + qB[i] * B[i] + qb[i];
  return q;
}

/** rgb: w×h×3, mask: w×h. Returns straight-alpha RGBA. */
export function refine(rgb: Uint8Array, mask: Uint8Array, w: number, h: number): Buffer {
  const n = w * h;
  const R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n), p = new Float32Array(n);
  for (let i = 0; i < n; i++) { R[i] = rgb[i * 3] / 255; G[i] = rgb[i * 3 + 1] / 255; B[i] = rgb[i * 3 + 2] / 255; p[i] = mask[i] / 255; }

  const reach = Math.max(4, Math.round(w / 150)); // how far the mask may be off
  const levels = (v: Plane, lo: number, hi: number) => v.map((x) => { const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo))); return t * t * (3 - 2 * t); }) as Plane;
  const blur = (v: Plane, r: number) => box(box(v, w, h, r), w, h, r);

  // the mask's own staircase goes first, then the edge moves onto the photo's
  const step = Math.max(2, Math.round(w / 320));
  let a = levels(blur(p, step), 0.25, 0.75);
  a = levels(guided(R, G, B, a, w, h, reach, 8e-4), 0.2, 0.8);
  a = levels(guided(R, G, B, a, w, h, Math.max(2, Math.round(reach / 2)), 8e-4), 0.2, 0.8);
  a = levels(blur(a, Math.max(1, Math.round(w / 700))), 0.26, 0.8);

  // only the band along the edge may change: solid inside, nothing outside
  const near = box(p, w, h, reach);
  const solid = (v: number) => Math.max(0, Math.min(1, (v - 0.94) / 0.05));
  for (let i = 0; i < n; i++) a[i] = Math.max(solid(near[i]), a[i] * (1 - solid(1 - near[i])));
  a = box(a, w, h, 1);

  // edge pixels take their colour from the car just inside them
  const core = a.map((v) => (v > 0.96 ? 1 : 0)) as Plane;
  const spread = (r: number) => ({ k: box(core, w, h, r), r: box(mul(R, core), w, h, r), g: box(mul(G, core), w, h, r), b: box(mul(B, core), w, h, r) });
  const tight = spread(2), loose = spread(reach);
  const out = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const alpha = a[i];
    let cr = R[i], cg = G[i], cb = B[i];
    if (alpha < 0.96 && alpha > 0.003) {
      const s = tight.k[i] > 0.02 ? tight : loose;
      if (s.k[i] > 0.001) { cr = s.r[i] / s.k[i]; cg = s.g[i] / s.k[i]; cb = s.b[i] / s.k[i]; }
    }
    out[i * 4] = Math.round(cr * 255); out[i * 4 + 1] = Math.round(cg * 255); out[i * 4 + 2] = Math.round(cb * 255);
    out[i * 4 + 3] = alpha < 0.02 ? 0 : Math.round(Math.min(1, alpha) * 255);
  }
  return out;
}
