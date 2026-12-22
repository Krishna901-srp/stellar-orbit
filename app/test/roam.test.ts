// Wardy's walking rules (web/js/roam-grid.js): blank space only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Grid, type Spot, anySpot, buildGrid, findPath, freeAt, nearestSpot, randomSpot, sweepClear } from "../../web/js/roam-grid.js";

const cellBlocked = (g: Grid, c: number, r: number) => g.blocked[r * g.cols + c] === 1;
/** All 4x4 cells under Wardy at this spot are free. */
const bodyFree = (g: Grid, s: Spot) => {
  for (let r = s.r; r < s.r + 4; r++) for (let c = s.c; c < s.c + 4; c++) if (c >= g.cols || r >= g.rows || cellBlocked(g, c, r)) return false;
  return true;
};

test("the grid blocks the cells under a box and its 12px margin, and no others", () => {
  const g = buildGrid(320, 320, [{ x: 108, y: 108, w: 40, h: 40 }]); // with margin: 96 to 160
  assert.equal(g.cols, 20);
  assert.equal(g.rows, 20);
  for (let r = 0; r < 20; r++) for (let c = 0; c < 20; c++) assert.equal(cellBlocked(g, c, r), c >= 6 && c < 10 && r >= 6 && r < 10, `cell ${c},${r}`);
});

test("empty boxes and boxes off the page block nothing", () => {
  const g = buildGrid(160, 160, [{ x: 50, y: 50, w: 0, h: 20 }, { x: -500, y: -500, w: 100, h: 100 }, { x: 900, y: 900, w: 50, h: 50 }]);
  assert.ok(!g.blocked.includes(1));
});

test("a path goes around content and never enters a blocked cell", () => {
  // a wall with one gap at the bottom
  const g = buildGrid(640, 480, [{ x: 300, y: 0, w: 40, h: 360 }]);
  const path = findPath(g, { c: 2, r: 2 }, { c: 30, r: 2 });
  assert.ok(path);
  assert.deepEqual(path[0], { c: 2, r: 2 });
  assert.deepEqual(path.at(-1), { c: 30, r: 2 });
  assert.ok(path.length > 29, "it had to go round");
  path.forEach((s, i) => {
    assert.ok(bodyFree(g, s), `step ${i} is on content`);
    const p = path[i - 1];
    if (p) assert.equal(Math.abs(p.c - s.c) + Math.abs(p.r - s.r), 1, "one cell at a time, no diagonals");
  });
});

test("a gap narrower than Wardy is not a way through", () => {
  const g = buildGrid(640, 160, [{ x: 300, y: 0, w: 40, h: 90 }]); // 58px left under it, less the margin
  assert.equal(findPath(g, { c: 2, r: 2 }, { c: 30, r: 2 }), null);
});

test("no free space gives null everywhere", () => {
  const g = buildGrid(375, 600, [{ x: 0, y: 0, w: 375, h: 600 }]);
  assert.equal(nearestSpot(g, 100, 100), null);
  assert.equal(findPath(g, { c: 0, r: 0 }, { c: 5, r: 5 }), null);
  assert.equal(randomSpot(g, { c: 0, r: 0 }), null);
  assert.equal(nearestSpot(buildGrid(40, 40, []), 0, 0), null, "a page smaller than Wardy");
});

test("when content covers his spot, he gets the nearest free one", () => {
  const at = { x: 160, y: 160 };
  assert.ok(freeAt(buildGrid(640, 640, []), at.x, at.y));
  const g = buildGrid(640, 640, [{ x: 140, y: 100, w: 300, h: 300 }]); // blocked from cell 8 on
  assert.ok(!freeAt(g, at.x, at.y));
  const s = nearestSpot(g, at.x, at.y);
  assert.deepEqual(s, { c: 4, r: 10 });
  let best = Infinity;
  for (let r = 0; r <= 36; r++) for (let c = 0; c <= 36; c++) if (bodyFree(g, { c, r })) best = Math.min(best, Math.hypot(c * 16 - at.x, r * 16 - at.y));
  assert.equal(Math.hypot(s.c * 16 - at.x, s.r * 16 - at.y), best);
});

test("a start in a cramped nook is skipped when there is a roomier space", () => {
  // a 4-cell pocket at the left, open space at the right
  const g = buildGrid(640, 64, [{ x: 76, y: 0, w: 100, h: 64 }]);
  assert.deepEqual(nearestSpot(g, 0, 0), { c: 0, r: 0 });
  assert.equal(nearestSpot(g, 0, 0, 5)?.c, 12);
});

test("random spots are reachable, never his own, and within the step limit", () => {
  const g = buildGrid(640, 480, [{ x: 300, y: 0, w: 40, h: 480 }]);
  const from = { c: 2, r: 2 };
  for (const x of [0, 0.25, 0.5, 0.75, 0.999999]) {
    const to = randomSpot(g, from, 6, () => x);
    assert.ok(to);
    const path = findPath(g, from, to);
    assert.ok(path && path.length >= 2 && path.length <= 7);
  }
});

test("freeAt checks both cells while he is between them; sweepClear checks a straight walk", () => {
  const g = buildGrid(320, 64, [{ x: 156, y: 0, w: 40, h: 64 }]); // blocked from x=144
  assert.ok(freeAt(g, 80, 0));
  assert.ok(!freeAt(g, 84, 0));
  const box = [{ x: 100, y: 100, w: 50, h: 50 }];
  assert.ok(!sweepClear(box, { x: 0, y: 90 }, { x: 200, y: 90 }));
  assert.ok(sweepClear(box, { x: 0, y: 36 }, { x: 200, y: 36 }), "touching edges is not overlapping");
});

test("after digging he comes up on blank space, in view when there is any, even where he could not walk", () => {
  // a wall splits the page; the right side cannot be walked to from the left
  const g = buildGrid(640, 640, [{ x: 300, y: 0, w: 40, h: 640 }]);
  const view = { x0: 400, y0: 0, x1: 640, y1: 320 };
  for (let i = 0; i < 200; i++) {
    const s = anySpot(g, Math.random, view);
    assert.ok(s && bodyFree(g, s), "free");
    assert.ok(s.c * 16 >= 400 && s.r * 16 + 64 <= 320, "inside the view");
  }
  const anywhere = anySpot(g, () => 0.999, { x0: 300, y0: 0, x1: 340, y1: 640 }); // no room in this view
  assert.ok(anywhere && bodyFree(g, anywhere), "falls back to any free spot");
  assert.equal(anySpot(buildGrid(640, 640, [{ x: 0, y: 0, w: 640, h: 640 }])), null, "no room at all");
});
