import { test } from "node:test";
import assert from "node:assert/strict";
import { speedAt, type Trace } from "../engine";

/** A pointer that moves `px` to the right every `ms`, after being pressed at 0. */
const move = (px: number, ms: number, steps: number, start = 0): Trace[] =>
  [{ x: 0, y: 0, t: 0 }, ...Array.from({ length: steps }, (_, i) => ({ x: px * (i + 1), y: 0, t: start + ms * (i + 1) }))];
const near = (got: number, want: number, off: number) => assert.ok(Math.abs(got - want) <= off, `${Math.round(got)} instead of ${want}`);

test("a short flick counts in full, even when it is only three moves long", () => {
  near(speedAt(move(25, 16, 3), 56).vx, 1340, 20);
  near(speedAt(move(-25, 16, 3), 56).vx, -1340, 20);
});

test("a long fast drag has the speed of its end", () => {
  const trail = [...move(2, 16, 40), ...Array.from({ length: 10 }, (_, i) => ({ x: 80 + 30 * (i + 1), y: 0, t: 640 + 16 * (i + 1) }))];
  near(speedAt(trail, 808).vx, 1900, 250);
});

test("holding the car for a while first does not slow the flick down", () => {
  near(speedAt(move(30, 16, 5, 600), 690).vx, 1500, 50);
});

test("a stop before letting go is not a flick", () => {
  const trail = move(30, 16, 8);
  assert.equal(speedAt(trail, 128 + 110).vx, 0);
  assert.ok(speedAt(trail, 128 + 90).vx < 500);
});

test("a click with a jerk is not a flick", () => {
  assert.ok(speedAt([{ x: 0, y: 0, t: 0 }, { x: 14, y: 3, t: 5 }], 8).vx < 300);
  assert.deepEqual(speedAt([{ x: 5, y: 5, t: 0 }], 90), { vx: 0, vy: 0 });
});

test("a slow device that reports one single move still gets its flick", () => {
  near(speedAt([{ x: 0, y: 0, t: 0 }, { x: 150, y: 0, t: 110 }], 125).vx, 1500, 10);
});
