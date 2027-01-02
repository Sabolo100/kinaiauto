import { test } from "node:test";
import assert from "node:assert/strict";
import { magnify, maxRadius, neighbour, plan, slotsFor, type Area, type Circle } from "../layout";

const STAGES: Record<string, Area> = {
  laptop: { w: 1016, h: 560, zones: [{ x: 0, y: 0, w: 300, h: 92 }] },
  desktop: { w: 1180, h: 760, zones: [{ x: 0, y: 0, w: 320, h: 104 }, { x: 1020, y: 700, w: 160, h: 60 }] },
  phone: { w: 359, h: 430, zones: [{ x: 0, y: 0, w: 150, h: 52 }] },
  phoneWithSheet: { w: 359, h: 210, zones: [{ x: 0, y: 0, w: 120, h: 40 }] },
  withCard: { w: 640, h: 600, zones: [{ x: 0, y: 0, w: 300, h: 92 }] },
};

function worstOverlap(c: Circle[]): number {
  let worst = -Infinity;
  for (let i = 0; i < c.length; i++)
    for (let j = i + 1; j < c.length; j++)
      worst = Math.max(worst, c[i].r + c[j].r - Math.hypot(c[i].x - c[j].x, c[i].y - c[j].y));
  return worst;
}
const outside = (c: Circle[], a: Area) => c.filter((p) => p.x < p.r - 0.5 || p.y < p.r - 0.5 || p.x > a.w - p.r + 0.5 || p.y > a.h - p.r + 0.5).length;

for (const [name, area] of Object.entries(STAGES)) {
  test(`${name}: 1–89 cars fit without touching, inside the stage, clear of the counter`, () => {
    for (let n = 1; n <= 89; n++) {
      const c = plan({ area, gap: 8, now: Array(n).fill(null) });
      assert.equal(c.length, n);
      assert.ok(worstOverlap(c) <= 0.01, `n=${n} overlap ${worstOverlap(c)}`);
      assert.equal(outside(c, area), 0, `n=${n} outside`);
      for (const p of c) for (const z of area.zones) {
        const d = Math.hypot(Math.max(z.x - p.x, 0, p.x - z.x - z.w), Math.max(z.y - p.y, 0, p.y - z.y - z.h));
        assert.ok(d >= p.r - 0.01, `n=${n} disc over a zone`);
      }
    }
  });
}

test("fewer cars never means noticeably smaller discs", () => {
  for (const area of Object.values(STAGES)) {
    let prev = 0;
    for (let n = 89; n >= 1; n--) {
      const r = slotsFor(n, area, 8).r;
      assert.ok(r >= prev * 0.93, `n=${n}: ${r.toFixed(1)} after ${prev.toFixed(1)}`);
      prev = Math.max(prev, r);
    }
  }
});

test("price order runs along the long side", () => {
  const area = STAGES.laptop;
  const c = plan({ area, gap: 8, now: Array(60).fill(null) });
  const left = c.slice(0, 15).reduce((s, p) => s + p.x, 0) / 15;
  const right = c.slice(45).reduce((s, p) => s + p.x, 0) / 15;
  assert.ok(right - left > area.w * 0.5);
});

test("a ranking puts the best car in the middle and makes it the biggest", () => {
  for (const area of Object.values(STAGES)) {
    for (const n of [3, 7, 12, 25, 60, 89]) {
      const weights = Array.from({ length: n }, (_, i) => 1.6 - 0.9 * (i / (n - 1)) ** 0.5);
      const c = plan({ area, gap: 8, now: Array(n).fill(null), weights, ranked: true });
      assert.ok(worstOverlap(c) <= 0.5, `n=${n} overlap ${worstOverlap(c)}`);
      assert.equal(outside(c, area), 0);
      assert.equal(c[0].r, Math.max(...c.map((p) => p.r)));
    }
  }
});

test("discs sized by car length stay apart and lose little size to it", () => {
  for (const area of Object.values(STAGES)) {
    for (const n of [7, 13, 30, 60, 89]) {
      const weights = Array.from({ length: n }, (_, i) => 0.84 + 0.3 * ((i * 0.618) % 1));
      const c = plan({ area, gap: 8, now: Array(n).fill(null), weights });
      assert.ok(worstOverlap(c) <= 0.5, `n=${n} overlap ${worstOverlap(c)}`);
      assert.equal(outside(c, area), 0);
      const mean = c.reduce((s, p) => s + p.r, 0) / n;
      assert.ok(mean > slotsFor(n, area, 8).r * 0.8, `n=${n}: ${mean.toFixed(1)} of ${slotsFor(n, area, 8).r.toFixed(1)}`);
    }
  }
});

test("hover: the disc grows in place and the others step aside", () => {
  const area = STAGES.desktop;
  const base = plan({ area, gap: 8, now: Array(89).fill(null) });
  for (const i of [0, 17, 44, 88]) {
    const m = magnify(base, i, 92, area, 8);
    assert.equal(m[i].r, 92);
    assert.ok(worstOverlap(m) < 6, `i=${i} overlap ${worstOverlap(m)}`);
    assert.equal(outside(m, area), 0);
  }
});

test("a full re-plan is fast enough to follow a slider", () => {
  // the quickest of five rounds: what a plan costs, not how busy the computer is
  const rounds = Array.from({ length: 5 }, () => {
    const t0 = performance.now();
    for (let k = 0; k < 8; k++) plan({ area: STAGES.desktop, gap: 8, now: Array(89 - k * 5).fill({ x: 300, y: 300 }) });
    return (performance.now() - t0) / 8;
  });
  const each = Math.min(...rounds);
  assert.ok(each < 12, `${each.toFixed(1)} ms per plan`);
});

test("arrow keys reach every car and never skip past the edge", () => {
  for (const area of Object.values(STAGES)) for (const n of [2, 5, 14, 34, 89]) {
    const c = plan({ area, gap: 8, now: Array(n).fill(null) });
    const seen = new Set([0]), queue = [0];
    while (queue.length) {
      const at = queue.pop()!;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const to = neighbour(c, at, dx, dy);
        if (to < 0) continue;
        assert.ok((c[to].x - c[at].x) * dx + (c[to].y - c[at].y) * dy > 0, "moved the wrong way");
        if (!seen.has(to)) { seen.add(to); queue.push(to); }
      }
    }
    assert.equal(seen.size, n, `${area.w}×${area.h}, n=${n}: only ${seen.size} reachable`);
  }
});

test("a bigger screen gets bigger cars, a laptop keeps its size", () => {
  const laptop: Area = { w: 1040, h: 752, zones: [] }, wall: Area = { w: 1640, h: 1150, zones: [] };
  for (const n of [1, 2, 4, 8, 20]) assert.ok(maxRadius(n, wall) > maxRadius(n, laptop) * 1.3, `n=${n}`);
  assert.equal(maxRadius(4, laptop), 180);
});
