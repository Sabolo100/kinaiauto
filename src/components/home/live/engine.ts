// Moves the discs. Springs pull every disc to the place the layout gave it, soft
// collisions make the crowd give way, and the loop sleeps as soon as all is calm.
// Runs outside React and only ever writes `transform`, except when a disc gets a
// new size: then it is drawn again once and the spring plays the difference as scale.
// Drawing is the slow part, so a crowd does it in a wave, a few discs per frame.
import type { Area, Circle } from "./layout";

/** Where a pointer was, and when (ms). */
export type Trace = { x: number; y: number; t: number };

/**
 * How fast a pointer was when it let go, in px/s, over its last tenth of a second. Measured
 * from the last trace before that time, so a short flick counts in full, a flick after a rest
 * is not slowed down by the rest, and a stop before letting go makes it slow.
 */
export function speedAt(trail: Trace[], now: number): { vx: number; vy: number } {
  let k = trail.length - 1;
  const to = trail[k];
  while (k > 0 && now - trail[k].t < 100) k--;
  const from = trail[k];
  const s = Math.min(Math.max(now - from.t, 50), 100) / 1000;
  return { vx: (to.x - from.x) / s, vy: (to.y - from.y) / s };
}

/** A place on the stage, with the diameter and the words the disc is drawn with. */
export type Spot = Circle & { box: number; says: string };

type Body = {
  el: HTMLElement;
  on: boolean;
  x: number; y: number; r: number;
  vx: number; vy: number; vr: number;
  tx: number; ty: number; tr: number;
  /** how it is drawn now, and how it should be */
  box: number; says: string;
  nextBox: number; nextSays: string;
  /** back on stage, but not shown yet */
  waits: boolean;
  /** the slow floating; null until it floats for the first time */
  drift: Animation | null;
  drifting: boolean;
};

type Options = {
  /** true for visitors who asked for no motion */
  instant: () => boolean;
  /** draws a disc at a new size, with these words; in a crowd nothing glides inside the disc */
  draw: (el: HTMLElement, diameter: number, says: string, crowd: boolean) => void;
  drift: (el: HTMLElement) => Animation;
};

const STEP = 1 / 120;
const PULL = 150, DRAG = 21; // position spring: a touch of overshoot
const GROW = 190, GROW_DRAG = 23; // size spring
const AT_ONCE = 12; // so few discs are drawn together…
const PER_FRAME = 6; // …more of them only this many per frame

export class StageEngine {
  private bodies = new Map<string, Body>();
  private raf = 0;
  private last = 0;
  private rest = 0;
  /** seconds since the layout last changed; collisions fade out so nothing can jam */
  private since = 9;
  private held: { key: string; x: number; y: number } | null = null;
  private area: Area = { w: 1, h: 1, zones: [] };
  /** discs waiting to be drawn */
  private due: Body[] = [];
  private instant = false;
  private quiet = false;
  /** the disc under the pointer: it does not float */
  private still: string | null = null;
  /** z-index for whoever is drawn now; one more each time cars leave */
  private front = 1;

  constructor(private opts: Options) {}

  /** Takes over an element where the server-rendered page has put it. */
  adopt(key: string, el: HTMLElement, at: Circle) {
    const box = at.r * 2;
    this.bodies.set(key, {
      el, on: true, x: at.x, y: at.y, r: at.r, vx: 0, vy: 0, vr: 0, tx: at.x, ty: at.y, tr: at.r,
      box, says: "", nextBox: box, nextSays: "", waits: false, drift: null, drifting: false,
    });
  }

  /** Stops or restarts all floating. */
  hush(quiet: boolean) {
    this.quiet = quiet;
    for (const [key, b] of this.bodies) this.sway(key, b);
  }

  /** Where a disc is now, or null while it is off the stage. */
  at(key: string): Circle | null {
    const b = this.bodies.get(key);
    return b && b.on ? { x: b.x, y: b.y, r: b.r } : null;
  }

  /** New places for the discs on stage. Everything not listed leaves. */
  place(next: Map<string, Spot>, area: Area, still: string | null) {
    this.area = area;
    this.still = still;
    this.instant = this.opts.instant();
    const back: Body[] = [], due: Body[] = [];
    for (const [key, b] of this.bodies) if (b.on && !next.has(key)) { this.front++; break; }
    // on a dense screen nobody sees that a disc was drawn a few percent smaller or bigger
    const slack = window.devicePixelRatio >= 1.5 ? 0.05 : 0;
    for (const [key, b] of this.bodies) {
      const to = next.get(key);
      const returns = !!to && !b.on;
      b.on = !!to;
      this.sway(key, b);
      if (!to) {
        b.vx = b.vy = b.vr = 0;
        if (b.waits) this.show(b);
        continue;
      }
      if (returns || this.instant) {
        // comes (back) on stage: start small, right at its place
        b.x = to.x; b.y = to.y; b.r = this.instant ? to.r : to.r * 0.45;
        b.vx = b.vy = b.vr = 0;
      }
      b.tx = to.x; b.ty = to.y; b.tr = to.r;
      b.nextBox = Math.round(to.box * 2) / 2;
      b.nextSays = to.says;
      if (returns || b.waits) {
        b.waits = true;
        b.el.style.visibility = "hidden";
        back.push(b);
      } else if (key === still) this.draw(b, false);
      else if (b.nextSays !== b.says || Math.abs(b.nextBox / b.box - 1) > slack) due.push(b);
      this.paint(b);
    }
    this.due = back.concat(due);
    if (this.instant || this.due.length <= AT_ONCE) this.drawNext(this.due.length, false);
    this.since = 0;
    this.wake();
  }

  /** Draws the next few waiting discs. */
  private drawNext(count: number, crowd = true) {
    for (const b of this.due.splice(0, count)) {
      this.draw(b, crowd);
      if (b.waits) this.show(b);
      this.paint(b);
    }
  }
  private draw(b: Body, crowd: boolean) {
    if (b.nextBox === b.box && b.nextSays === b.says) return;
    b.box = b.nextBox;
    b.says = b.nextSays;
    b.el.style.setProperty("--z", String(this.front));
    this.opts.draw(b.el, b.box, b.says, crowd);
  }
  private show(b: Body) {
    b.waits = false;
    b.el.style.visibility = "";
  }

  /** A disc floats unless it is off the stage, in use, or everything stands still. */
  private sway(key: string, b: Body) {
    const go = b.on && !this.quiet && !this.instant && key !== this.still && key !== this.held?.key;
    if (go === b.drifting) return;
    b.drifting = go;
    if (!go) b.drift?.pause();
    else if (b.drift) b.drift.play();
    else b.drift = this.opts.drift(b.el);
  }

  /** The disc under a point. A disc that is already `current` keeps the pointer a little longer. */
  hit(x: number, y: number, current: string | null): string | null {
    const inside = (b: Body | undefined, slack: number) => !!b && b.on && Math.hypot(b.x - x, b.y - y) <= b.r + slack;
    if (current && inside(this.bodies.get(current), 4)) return current;
    for (const [key, b] of this.bodies) if (inside(b, 0)) return key;
    return null;
  }

  // ── dragging ───────────────────────────────────────────────────────────────
  hold(key: string, x: number, y: number) {
    this.held = { key, x, y };
    const b = this.bodies.get(key);
    if (b) this.sway(key, b);
    this.wake();
  }
  drag(x: number, y: number) {
    if (!this.held) return;
    this.held.x = x; this.held.y = y;
    this.wake();
  }
  /**
   * Lets go of the disc at this speed (px/s). One flicked away, or pulled over the edge, is out
   * of the picture: the answer is the side it leaves on, -1 left, 1 right, or 0 when it stays.
   */
  release(vx: number, vy: number): -1 | 0 | 1 {
    const b = this.held ? this.bodies.get(this.held.key) : undefined;
    const key = this.held?.key;
    this.held = null;
    this.since = 0;
    if (!b || !key) return 0;
    const { w, h } = this.area;
    const over = b.x < b.r * 0.1 || b.y < b.r * 0.1 || b.x > w - b.r * 0.1 || b.y > h - b.r * 0.1;
    const flicked = Math.hypot(vx, vy) > Math.min(1000, w * 1.8); // on a phone the way is shorter, and so is the flick
    b.vx = vx * 0.4; b.vy = vy * 0.4;
    this.sway(key, b);
    this.wake();
    if (flicked) return vx < 0 ? -1 : 1;
    return over ? (b.x < w / 2 ? -1 : 1) : 0;
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.due = [];
    for (const b of this.bodies.values()) {
      b.drift?.cancel();
      if (b.waits) this.show(b);
    }
    this.bodies.clear();
  }

  // ── loop ───────────────────────────────────────────────────────────────────
  private wake() {
    if (this.raf || typeof requestAnimationFrame === "undefined") return;
    this.last = performance.now();
    this.rest = 0;
    this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.since += dt;
    const all = [...this.bodies.values()].filter((b) => b.on);
    for (let t = dt + this.rest; ; t -= STEP) {
      if (t < STEP) { this.rest = t; break; }
      this.step(all);
    }
    if (this.due.length) this.drawNext(dt > 0.022 ? PER_FRAME / 2 : PER_FRAME);
    let calm = !this.held && !this.due.length;
    for (const b of all) {
      if (calm && (Math.abs(b.tx - b.x) + Math.abs(b.ty - b.y) + Math.abs(b.tr - b.r) > 0.15 || Math.abs(b.vx) + Math.abs(b.vy) + Math.abs(b.vr) > 2)) calm = false;
    }
    if (calm) for (const b of all) { b.x = b.tx; b.y = b.ty; b.r = b.tr; b.vx = b.vy = b.vr = 0; }
    for (const b of all) this.paint(b);
    this.raf = calm ? 0 : requestAnimationFrame(this.tick);
  };

  private step(all: Body[]) {
    const held = this.held ? this.bodies.get(this.held.key) : undefined;
    for (const b of all) {
      if (b.waits) continue;
      b.vr += ((b.tr - b.r) * GROW - b.vr * GROW_DRAG) * STEP;
      b.r = Math.max(1, b.r + b.vr * STEP);
      if (b === held && this.held) {
        b.x += (this.held.x - b.x) * 0.35;
        b.y += (this.held.y - b.y) * 0.35;
        b.vx = b.vy = 0;
        continue;
      }
      b.vx += ((b.tx - b.x) * PULL - b.vx * DRAG) * STEP;
      b.vy += ((b.ty - b.y) * PULL - b.vy * DRAG) * STEP;
      b.x += b.vx * STEP;
      b.y += b.vy * STEP;
    }
    const push = held ? 0.5 : 0.4 * Math.max(0, Math.min(1, 1.15 - this.since * 1.4));
    if (push <= 0) return;
    for (let i = 0; i < all.length; i++) {
      const a = all[i];
      for (let j = i + 1; j < all.length; j++) {
        const b = all[j];
        const dx = b.x - a.x, dy = b.y - a.y, min = a.r + b.r + 2;
        if (dx > min || dx < -min || dy > min || dy < -min) continue;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d >= min || d < 0.01) continue;
        const over = ((min - d) / d) * push;
        const wa = a === held ? 0 : b === held ? 1 : (b.r * b.r) / (a.r * a.r + b.r * b.r);
        a.x -= dx * over * wa; a.y -= dy * over * wa;
        b.x += dx * over * (1 - wa); b.y += dy * over * (1 - wa);
      }
    }
  }

  private paint(b: Body) {
    const s = b.box ? (2 * b.r) / b.box : 1;
    b.el.style.transform = `translate3d(${(b.x - b.box / 2).toFixed(2)}px,${(b.y - b.box / 2).toFixed(2)}px,0) scale(${s.toFixed(4)})`;
  }
}
