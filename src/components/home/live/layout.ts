// Where every disc goes. Pure geometry, no DOM: give it the stage size and the
// cars, get back circles that never overlap and always fill the space, so fewer
// cars means bigger cars.
//
// Position carries meaning: without a ranking the cars run from cheap to
// expensive (left to right on a wide stage, top to bottom on a tall one). With a
// ranking the best one is the biggest, in the middle.

export type Rect = { x: number; y: number; w: number; h: number };
/** Zones are areas the discs keep clear of (counter, floating buttons). */
export type Area = { w: number; h: number; zones: Rect[] };
export type Circle = { x: number; y: number; r: number };
export type Point = { x: number; y: number };

const HEX = Math.sqrt(3) / 2;

function gapToZone(x: number, y: number, z: Rect): number {
  const dx = Math.max(z.x - x, 0, x - (z.x + z.w));
  const dy = Math.max(z.y - y, 0, y - (z.y + z.h));
  return Math.sqrt(dx * dx + dy * dy);
}
function free(x: number, y: number, r: number, area: Area, gap: number): boolean {
  const e = 0.01;
  if (x < r - e || x > area.w - r + e || y < r - e || y > area.h - r + e) return false;
  return area.zones.every((z) => gapToZone(x, y, z) >= r + gap - e);
}

// ── many cars: a honeycomb stretched to the edges of the stage ───────────────
function honeycomb(n: number, area: Area, gap: number, rMax: number): { r: number; slots: Point[] } {
  let r = Math.min(rMax, Math.sqrt((area.w * area.h) / (n * 2 * HEX * 2)) * 1.2);
  for (; r > 4; r *= 0.985) {
    const s = 2 * r + gap;
    const W = area.w - 2 * r, H = area.h - 2 * r;
    if (W < 0 || H < 0) continue;
    const rows = Math.floor(H / (s * HEX) + 1e-6) + 1;
    const sy = rows > 1 ? H / (rows - 1) : 0;
    const cols = Math.floor(W / s + 1e-6) + 1;
    // three ways to shift every second row; keep the one that holds enough cars
    const variants: [number, number, number][] = []; // spacing, cars in even rows, cars in odd rows
    if (cols > 1) variants.push([W / (cols - 1), cols, cols - 1], [W / (cols - 1), cols - 1, cols]);
    const shifted = Math.floor(W / s + 0.5 + 1e-6);
    if (shifted >= 1) variants.push([W / (shifted - 0.5), shifted, shifted]);
    let bestPts: Point[] | null = null;
    for (const [sx, even, odd] of variants) {
      const pts: Point[] = [];
      for (let j = 0; j < rows; j++) {
        const count = j % 2 ? odd : even;
        const first = even === odd ? (j % 2 ? sx / 2 : 0) : count === Math.max(even, odd) ? 0 : sx / 2;
        const y = rows > 1 ? r + j * sy : area.h / 2;
        for (let i = 0; i < count; i++) {
          const x = r + first + i * sx;
          if (free(x, y, r, area, gap)) pts.push({ x, y });
        }
      }
      if (pts.length >= n && (!bestPts || pts.length < bestPts.length)) bestPts = pts;
    }
    if (bestPts) {
      // spare places: give up the corners first
      const far = (p: Point) => Math.abs(p.x / area.w - 0.5) ** 3 + Math.abs(p.y / area.h - 0.5) ** 3;
      return { r, slots: bestPts.sort((a, b) => far(a) - far(b)).slice(0, n) };
    }
  }
  return { r: 4, slots: Array.from({ length: n }, () => ({ x: area.w / 2, y: area.h / 2 })) };
}

// ── a handful of cars: the row arrangement that makes them biggest ───────────
function rowsOf(n: number, k: number): number[][] {
  const low = Math.floor(n / k), extra = n - low * k;
  if (!low) return [];
  if (!extra) return [Array(k).fill(low)];
  const a = Array.from({ length: k }, (_, i) => (i < extra ? low + 1 : low));
  const spread = Array.from({ length: k }, (_, i) => (Math.floor(((i + 1) * extra) / k) > Math.floor((i * extra) / k) ? low + 1 : low));
  return [a, [...a].reverse(), spread];
}
function handful(n: number, area: Area, gap: number, rMax: number): { r: number; slots: Point[] } {
  const boxes: Rect[] = [{ x: 0, y: 0, w: area.w, h: area.h }];
  for (const z of area.zones) {
    const below = z.y + z.h + gap, right = z.x + z.w + gap;
    if (z.y < area.h / 2) boxes.push({ x: 0, y: below, w: area.w, h: area.h - below });
    else boxes.push({ x: 0, y: 0, w: area.w, h: z.y - gap });
    if (z.x < area.w / 2) boxes.push({ x: right, y: 0, w: area.w - right, h: area.h });
    else boxes.push({ x: 0, y: 0, w: z.x - gap, h: area.h });
  }
  let best: { r: number; slots: Point[] } = { r: 0, slots: [] };
  for (const b of boxes) {
    if (b.w <= 0 || b.h <= 0) continue;
    for (let k = 1; k <= Math.min(4, n); k++) {
      for (const rows of rowsOf(n, k)) {
        let r = Math.min(rMax, b.w / 2, b.h / 2);
        for (; r > best.r + 0.25; r *= 0.985) {
          const s = 2 * r + gap;
          const widest = Math.max(...rows);
          const zig = k > 1 && rows.every((c) => c === widest); // equal rows: shift them against each other
          const spanX = (widest - 1 + (zig ? 0.5 : 0)) * s;
          if (spanX > b.w - 2 * r + 0.01) continue;
          const sx = widest > 1 || zig ? Math.min(s * 1.28, (b.w - 2 * r) / (widest - 1 + (zig ? 0.5 : 0))) : s;
          // neighbouring rows sit half a step apart when their counts differ by one
          const dyMin = (i: number) => {
            const half = zig || Math.abs(rows[i] - rows[i - 1]) % 2 === 1;
            return half ? Math.sqrt(Math.max(0, s * s - (sx / 2) * (sx / 2))) : s;
          };
          let need = 0;
          for (let i = 1; i < k; i++) need += dyMin(i);
          const room = b.h - 2 * r;
          if (need > room + 0.01) continue;
          const stretch = k > 1 && need > 0 ? Math.min(1.22, room / need) : 1;
          let y = b.y + b.h / 2 - (need * stretch) / 2;
          const slots: Point[] = [];
          rows.forEach((c, i) => {
            if (i) y += dyMin(i) * stretch;
            const shift = zig ? (i % 2 ? sx / 4 : -sx / 4) : 0;
            for (let j = 0; j < c; j++) slots.push({ x: b.x + b.w / 2 + shift + (j - (c - 1) / 2) * sx, y });
          });
          if (slots.every((p) => free(p.x, p.y, r, area, gap * 0.5))) { best = { r, slots }; break; }
        }
      }
    }
  }
  return best.slots.length ? best : honeycomb(n, area, gap, rMax);
}

/** Largest disc we ever show for this many cars. */
export function maxRadius(n: number, area: Area): number {
  const short = Math.min(area.w, area.h);
  const big = Math.max(1, Math.min(1.35, short / 780)); // a large screen deserves large cars
  if (n <= 1) return Math.min(short * 0.47, 250 * big);
  if (n === 2) return Math.min(short * 0.46, 205 * big);
  if (n <= 4) return Math.min(short * 0.45, 180 * big);
  if (n <= 8) return Math.min(short * 0.42, 160 * big);
  return Math.min(short * 0.3, 130 * big);
}

export function slotsFor(n: number, area: Area, gap: number): { r: number; slots: Point[] } {
  if (n <= 0) return { r: 0, slots: [] };
  const rMax = maxRadius(n, area);
  if (n > 12) return honeycomb(n, area, gap, rMax);
  // Neat centred rows first. On a cramped stage the honeycomb can flow around
  // the counter and win clearly; only then give up the symmetry.
  const rows = handful(n, area, gap, rMax);
  if (n <= 5) return rows;
  const comb = honeycomb(n, area, gap, rMax);
  return comb.r > rows.r * 1.06 ? comb : rows;
}

// ── who sits where ───────────────────────────────────────────────────────────
/**
 * Cars come in price order. They fill the stage along its long side, and inside
 * a column (or row) each car takes the place nearest to where it already is, so
 * a small change in the filters only moves things a little.
 */
export function seatInOrder(slots: Point[], r: number, now: (Point | null)[], wide: boolean): Point[] {
  const main = (p: Point) => (wide ? p.x : p.y);
  const cross = (p: Point) => (wide ? p.y : p.x);
  const order = slots.map((_, i) => i).sort((a, b) => main(slots[a]) - main(slots[b]) || cross(slots[a]) - cross(slots[b]));
  const out: Point[] = new Array(slots.length);
  let car = 0;
  for (let i = 0; i < order.length; ) {
    let j = i + 1;
    while (j < order.length && main(slots[order[j]]) - main(slots[order[i]]) < r * 0.35) j++;
    const seats = order.slice(i, j).sort((a, b) => cross(slots[a]) - cross(slots[b]));
    const cars = seats.map((_, k) => car + k);
    const pos = (c: number) => { const p = now[c]; return p ? cross(p) : ((c * 0.618034) % 1) * 1e3; };
    cars.sort((a, b) => pos(a) - pos(b));
    cars.forEach((c, k) => (out[c] = slots[seats[k]]));
    car += seats.length;
    i = j;
  }
  return out;
}

/** Cars come best first. The best take the middle, the rest circle around it. */
export function seatFromCentre(slots: Point[], area: Area): Point[] {
  const cx = slots.reduce((s, p) => s + p.x, 0) / (slots.length || 1);
  const cy = slots.reduce((s, p) => s + p.y, 0) / (slots.length || 1);
  const d = (p: Point) => Math.hypot((p.x - cx) / area.w, (p.y - cy) / area.h);
  return [...slots].sort((a, b) => d(a) - d(b));
}

// ── push overlapping discs apart ─────────────────────────────────────────────
/** Moves the circles in place until nothing overlaps; returns the worst overlap left (px). */
export function settle(c: Circle[], area: Area, gap: number, rounds: number, pinned = -1, pull = 0.03): number {
  const n = c.length;
  // This runs at every step of the price handle and takes most of that time, hence the
  // flat arrays, the list of discs near each other and no Math.hypot (slow in Safari).
  const x = Float64Array.from(c, (p) => p.x), y = Float64Array.from(c, (p) => p.y), r = Float64Array.from(c, (p) => p.r);
  const homeX = x.slice(), homeY = y.slice();
  const pairs = new Uint16Array(n * (n - 1));
  let used = 0, worst = 0;
  for (let it = 0; it < rounds; it++) {
    worst = 0;
    const k = pull * (1 - it / rounds);
    for (let i = 0; i < n; i++) {
      if (i === pinned) continue;
      x[i] += (homeX[i] - x[i]) * k;
      y[i] += (homeY[i] - y[i]) * k;
    }
    // who is near whom changes slowly; in the last round every pair is checked
    if (it % 6 === 0 || it === rounds - 1) {
      used = 0;
      const more = it === rounds - 1 ? Infinity : 1.6;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        const reach = (r[i] + r[j] + gap) * more, dx = x[j] - x[i], dy = y[j] - y[i];
        if (dx < reach && dx > -reach && dy < reach && dy > -reach) { pairs[used++] = i; pairs[used++] = j; }
      }
    }
    for (let p = 0; p < used; p += 2) {
      const i = pairs[p], j = pairs[p + 1];
      let dx = x[j] - x[i], dy = y[j] - y[i];
      const min = r[i] + r[j] + gap;
      if (dx > min || dx < -min || dy > min || dy < -min) continue;
      let d = Math.sqrt(dx * dx + dy * dy);
      if (d >= min) continue;
      if (d < 0.01) { dx = Math.cos(i + j); dy = Math.sin(i + j); d = 1; }
      const over = min - d;
      if (over > worst) worst = over;
      // the smaller disc gives way more
      const wa = i === pinned ? 0 : j === pinned ? 1 : (r[j] * r[j]) / (r[i] * r[i] + r[j] * r[j]);
      const ux = (dx / d) * over, uy = (dy / d) * over;
      x[i] -= ux * wa; y[i] -= uy * wa;
      x[j] += ux * (1 - wa); y[j] += uy * (1 - wa);
    }
    for (let i = 0; i < n; i++) {
      if (i !== pinned) {
        for (const z of area.zones) {
          const nx = Math.max(z.x, Math.min(x[i], z.x + z.w)), ny = Math.max(z.y, Math.min(y[i], z.y + z.h));
          const dx = x[i] - nx, dy = y[i] - ny, d = Math.sqrt(dx * dx + dy * dy), min = r[i] + gap;
          if (d >= min) continue;
          if (d > 0.01) { x[i] = nx + (dx / d) * min; y[i] = ny + (dy / d) * min; }
          else y[i] = z.y + z.h / 2 < area.h / 2 ? z.y + z.h + min : z.y - min;
        }
      }
      x[i] = Math.max(r[i], Math.min(area.w - r[i], x[i]));
      y[i] = Math.max(r[i], Math.min(area.h - r[i], y[i]));
    }
  }
  c.forEach((p, i) => { p.x = x[i]; p.y = y[i]; });
  return worst;
}

// ── the whole stage ──────────────────────────────────────────────────────────
export type Plan = {
  area: Area;
  gap: number;
  /** where each car is now, in the same order as the plan; null = not on stage yet */
  now: (Point | null)[];
  /** relative sizes; omit for equal discs */
  weights?: number[];
  /** true: the cars come best first and the best takes the middle. Otherwise they come in price order. */
  ranked?: boolean;
};

export function plan({ area, gap, now, weights, ranked }: Plan): Circle[] {
  const n = now.length;
  if (!n) return [];
  const { r, slots } = slotsFor(n, area, gap);
  const seats = ranked ? seatFromCentre(slots, area) : seatInOrder(slots, r, now, area.w >= area.h);
  if (!weights && n <= 12) return seats.map((p) => ({ x: p.x, y: p.y, r }));
  // Start too big and let the discs push each other into the empty corners and
  // around the counter, then look for the largest size at which nothing touches.
  const share = weights ?? Array<number>(n).fill(1);
  const rms = Math.sqrt(share.reduce((s, w) => s + w * w, 0) / n);
  const cap = maxRadius(Math.min(n, 3), area);
  const attempt = (scale: number) => {
    const c = seats.map((p, i) => ({ x: p.x, y: p.y, r: Math.min(cap, (r * scale * share[i]) / rms) }));
    return settle(c, area, gap, 90) < gap * 0.6 ? c : null;
  };
  let best: Circle[] | null = null;
  let lo = 0.8, hi = 1.3;
  for (let i = 0; i < 6; i++) {
    const mid = (lo + hi) / 2;
    const c = attempt(mid);
    if (c) { best = c; lo = mid; } else hi = mid;
  }
  for (let scale = 0.8; !best && scale > 0.3; scale *= 0.94) best = attempt(scale);
  return best ?? seats.map((p) => ({ x: p.x, y: p.y, r: r * 0.5 }));
}

/** Arrow keys: the nearest disc in that direction, or -1 at the edge. `dx`, `dy` is one of the four unit steps. */
export function neighbour(c: Point[], from: number, dx: number, dy: number): number {
  let best = -1, least = Infinity;
  c.forEach((p, i) => {
    const x = p.x - c[from].x, y = p.y - c[from].y;
    const along = x * dx + y * dy, aside = Math.abs(x * dy - y * dx);
    if (i === from || along < 1 || aside > along * 2) return;
    const cost = along + aside * 1.6;
    if (cost < least) { least = cost; best = i; }
  });
  return best;
}

/** One disc grows under the pointer (or by keyboard focus); the others make room. */
export function magnify(base: Circle[], index: number, r: number, area: Area, gap: number): Circle[] {
  const out = base.map((c) => ({ ...c }));
  const me = out[index];
  me.r = Math.min(r, area.w / 2, area.h / 2);
  me.x = Math.max(me.r, Math.min(area.w - me.r, me.x));
  me.y = Math.max(me.r, Math.min(area.h - me.r, me.y));
  // neighbours may also shrink a little so the push does not run through the whole crowd
  for (let i = 0; i < out.length; i++) {
    if (i === index) continue;
    const d = Math.hypot(out[i].x - me.x, out[i].y - me.y);
    const reach = me.r * 1.9;
    if (d < reach) out[i].r *= 0.8 + 0.2 * (d / reach);
  }
  settle(out, area, gap * 0.6, 36, index, 0.06);
  return out;
}
