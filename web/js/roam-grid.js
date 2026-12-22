// Where Wardy may walk: a grid of 16px cells over the page, and paths through
// the free ones. Pure functions, no DOM, tested in app/test/roam.test.ts.
export const CELL = 16;
/** Wardy is 64x64px: 4x4 cells. A "spot" is the cell of his top-left corner. */
export const BODY = 4;
export const MARGIN = 12;

/** Build the grid from content rectangles ({ x, y, w, h } in document pixels). */
export function buildGrid(width, height, rects, { cell = CELL, margin = MARGIN, body = BODY } = {}) {
  const cols = Math.max(0, Math.floor(width / cell));
  const rows = Math.max(0, Math.floor(height / cell));
  const blocked = new Uint8Array(cols * rows);
  for (const b of rects) {
    if (!(b.w > 0 && b.h > 0)) continue;
    const c0 = Math.max(0, Math.floor((b.x - margin) / cell));
    const c1 = Math.min(cols, Math.ceil((b.x + b.w + margin) / cell));
    const r0 = Math.max(0, Math.floor((b.y - margin) / cell));
    const r1 = Math.min(rows, Math.ceil((b.y + b.h + margin) / cell));
    for (let r = r0; r < r1; r++) if (c1 > c0) blocked.fill(1, r * cols + c0, r * cols + c1);
  }
  const grid = { cols, rows, cell, body, blocked, spots: new Uint8Array(cols * rows), room: new Uint32Array(cols * rows) };
  for (let r = 0; r + body <= rows; r++) for (let c = 0; c + body <= cols; c++) grid.spots[r * cols + c] = blockFree(grid, c, r, c + body, r + body) ? 1 : 0;
  measureRooms(grid);
  return grid;
}

function blockFree(g, c0, r0, c1, r1) {
  if (c0 < 0 || r0 < 0 || c1 > g.cols || r1 > g.rows) return false;
  for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) if (g.blocked[r * g.cols + c]) return false;
  return true;
}

function neighbours(g, i) {
  const c = i % g.cols;
  const out = [];
  if (c > 0) out.push(i - 1);
  if (c < g.cols - 1) out.push(i + 1);
  if (i >= g.cols) out.push(i - g.cols);
  if (i + g.cols < g.spots.length) out.push(i + g.cols);
  return out.filter((n) => g.spots[n]);
}

/** Every spot within `max` steps of `start`, breadth first: Map(spot → the spot before it). */
function flood(g, start, max = Infinity) {
  const from = new Map([[start, -1]]);
  let edge = [start];
  for (let d = 0; edge.length && d < max; d++) {
    const next = [];
    for (const i of edge) {
      for (const n of neighbours(g, i)) {
        if (from.has(n)) continue;
        from.set(n, i);
        next.push(n);
      }
    }
    edge = next;
  }
  return from;
}

/** room[i] = how many spots are connected to spot i, so he doesn't start in a nook. */
function measureRooms(g) {
  for (let i = 0; i < g.spots.length; i++) {
    if (!g.spots[i] || g.room[i]) continue;
    const all = flood(g, i);
    for (const k of all.keys()) g.room[k] = all.size;
  }
}

const spotAt = (g, i) => ({ c: i % g.cols, r: Math.floor(i / g.cols) });
const isSpot = (g, s) => s.c >= 0 && s.r >= 0 && s.c < g.cols && s.r < g.rows && g.spots[s.r * g.cols + s.c] === 1;

/** Is Wardy's whole body on free cells at this pixel position (also between two cells)? */
export function freeAt(g, x, y) {
  const size = g.body * g.cell;
  return blockFree(g, Math.floor(x / g.cell), Math.floor(y / g.cell), Math.ceil((x + size) / g.cell), Math.ceil((y + size) / g.cell));
}

/** The free spot nearest to a pixel position, or null when there is none. */
export function nearestSpot(g, x, y, minRoom = 1) {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < g.spots.length; i++) {
    if (!g.spots[i] || g.room[i] < minRoom) continue;
    const s = spotAt(g, i);
    const d = (s.c * g.cell - x) ** 2 + (s.r * g.cell - y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best < 0 ? null : spotAt(g, best);
}

/** Shortest path between two spots, both ends included, one cell per step. Null if there is none. */
export function findPath(g, from, to) {
  if (!isSpot(g, from) || !isSpot(g, to)) return null;
  const end = to.r * g.cols + to.c;
  const came = flood(g, from.r * g.cols + from.c);
  if (!came.has(end)) return null;
  const path = [];
  for (let i = end; i !== -1; i = came.get(i)) path.push(spotAt(g, i));
  return path.reverse();
}

/** A random spot he can walk to in at most `max` steps, or null if he is boxed in. */
export function randomSpot(g, from, max = 45, random = Math.random) {
  if (!isSpot(g, from)) return null;
  const all = [...flood(g, from.r * g.cols + from.c, max).keys()].slice(1);
  return all.length ? spotAt(g, all[Math.min(all.length - 1, Math.floor(random() * all.length))]) : null;
}

/** Any free spot, reachable or not (he tunnels there underground). Spots whose whole body
 *  lies inside `within` ({ x0, y0, x1, y1 } in pixels, e.g. the visible part of the page)
 *  come first; with none there, any free spot. Null when the page has no room for him. */
export function anySpot(g, random = Math.random, within = null) {
  const all = [];
  const inside = [];
  const size = g.body * g.cell;
  for (let i = 0; i < g.spots.length; i++) {
    if (!g.spots[i]) continue;
    all.push(i);
    const s = spotAt(g, i);
    const x = s.c * g.cell;
    const y = s.r * g.cell;
    if (within && x >= within.x0 && y >= within.y0 && x + size <= within.x1 && y + size <= within.y1) inside.push(i);
  }
  const pool = inside.length ? inside : all;
  return pool.length ? spotAt(g, pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))]) : null;
}

/** Would a size×size body moving in a straight line from a to b touch any rectangle? */
export function sweepClear(rects, a, b, size = CELL * BODY) {
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x, b.x) + size;
  const y1 = Math.max(a.y, b.y) + size;
  return !rects.some((r) => r.w > 0 && r.h > 0 && r.x < x1 && r.x + r.w > x0 && r.y < y1 && r.y + r.h > y0);
}
