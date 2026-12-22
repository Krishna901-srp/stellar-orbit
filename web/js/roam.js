// Wardy walks around the page, but only over blank space. This file measures the
// page and moves him; the grid and the paths are in roam-grid.js.
import { BODY, CELL, buildGrid, findPath, freeAt, nearestSpot, randomSpot, sweepClear } from "./roam-grid.js";
import { react as reactSvg, wardy } from "./wardy.js";

const SIZE = CELL * BODY;
const STEP = 4; // one pixel unit
const TICK_MS = 90; // about 11 steps a second
const ROOMY = 12; // when picking a start, prefer a space with at least this many spots
const REACT_MS = 2600;

const SOLID = "a, button, input, textarea, code, pre, svg, img, .tab, .badge";

/** Everything Wardy must not touch, in document pixels: painted boxes, controls and each line of text. */
function measure(main) {
  const rects = [];
  const sx = window.scrollX;
  const sy = window.scrollY;
  const add = (r) => {
    if (r.width > 0 && r.height > 0) rects.push({ x: r.left + sx, y: r.top + sy, w: r.width, h: r.height });
  };
  const range = document.createRange();
  const visit = (el) => {
    for (const n of el.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) {
        if (!n.data.trim()) continue;
        range.selectNodeContents(n);
        for (const r of range.getClientRects()) add(r);
      } else if (n.nodeType === Node.ELEMENT_NODE && !n.hasAttribute("data-wardy-seat")) {
        const s = getComputedStyle(n);
        if (s.display === "none") continue;
        if (n.matches(SOLID) || s.backgroundColor !== "rgba(0, 0, 0, 0)" || s.boxShadow !== "none") {
          add(n.getBoundingClientRect());
          for (const t of n.querySelectorAll(".tab")) add(t.getBoundingClientRect()); // sticks out of its card
        } else visit(n);
      }
    }
  };
  visit(main);

  // The top bar and the menu stick while the page scrolls. The bar is drawn over
  // him; the menu can be anywhere in its column, so the whole column is off limits.
  const shell = main.parentElement.getBoundingClientRect();
  const height = Math.max(shell.bottom + sy, document.documentElement.clientHeight);
  const bar = document.querySelector(".topbar").getBoundingClientRect();
  rects.push({ x: 0, y: 0, w: bar.width, h: bar.height });
  const keys = document.querySelector(".keys");
  const k = keys.getBoundingClientRect();
  if (getComputedStyle(keys).position === "fixed") rects.push({ x: 0, y: height - k.height, w: k.width, h: k.height });
  else rects.push({ x: k.left + sx, y: 0, w: k.width, h: height });
  return { rects, width: document.documentElement.clientWidth, height };
}

/** One Wardy for the whole page. Call arrive(route) after each render. */
export function createRoamer(main) {
  const svg = wardy();
  const el = document.createElement("div");
  el.className = "roamer";
  el.setAttribute("aria-hidden", "true");
  el.hidden = true;
  el.append(svg);
  document.body.append(el);

  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  let grid = null;
  let rects = [];
  let pos = null; // document pixels, or null when there is no room for him
  let seated = false; // on the printer, not on the grid
  let way = []; // corners still to walk to
  let timer = null;
  let pending = null;
  let signature = "";
  let route = null;
  let busyUntil = 0;

  function put(p) {
    pos = p;
    el.hidden = !p;
    if (!p) return;
    el.style.left = `${p.x}px`;
    el.style.top = `${p.y}px`;
  }
  function stand() {
    way = [];
    svg.removeAttribute("data-step");
  }
  const px = (s) => ({ x: s.c * CELL, y: s.r * CELL });

  function seat() {
    const s = main.querySelector("[data-wardy-seat]")?.getBoundingClientRect();
    return s && s.width ? { x: Math.round(s.left + window.scrollX), y: Math.floor(s.top + window.scrollY) } : null;
  }

  function start() {
    stand();
    const s = seat();
    seated = Boolean(s);
    if (s) return put(s);
    // No printer here: the free spot nearest the top right of the page.
    const m = main.getBoundingClientRect();
    const at = [m.right + window.scrollX - SIZE, m.top + window.scrollY];
    const spot = nearestSpot(grid, ...at, ROOMY) ?? nearestSpot(grid, ...at);
    put(spot && px(spot));
  }

  /** From the printer to the grid: up and across (or across and up), only if nothing is in the way. */
  function climbDown() {
    const spot = nearestSpot(grid, pos.x, pos.y, 2);
    if (!spot) return null;
    const to = px(spot);
    for (const mid of [{ x: pos.x, y: to.y }, { x: to.x, y: pos.y }]) {
      if (sweepClear(rects, pos, mid) && sweepClear(rects, mid, to)) return { spot, corners: [mid, to] };
    }
    return null;
  }

  function plan() {
    if (!grid || !pos) return;
    let from = { c: pos.x / CELL, r: pos.y / CELL };
    let first = [];
    if (seated) {
      const down = climbDown();
      if (!down) return;
      from = down.spot;
      first = down.corners;
    }
    const to = randomSpot(grid, from);
    const path = to && findPath(grid, from, to);
    if (path) way = [...first, ...path.slice(1).map(px)];
  }

  function next(ms) {
    clearTimeout(timer);
    timer = null;
    if (still.matches || document.hidden || !pos) return;
    timer = setTimeout(tick, Math.max(ms, busyUntil - Date.now()));
  }
  const rest = () => next(3000 + Math.random() * 5000);

  function tick() {
    if (!way.length) {
      plan();
      if (!way.length) return rest();
    }
    while (way.length && way[0].x === pos.x && way[0].y === pos.y) way.shift();
    if (!way.length) {
      stand();
      return rest();
    }
    const to = way[0];
    const go = (a, b) => a + Math.sign(b - a) * Math.min(STEP, Math.abs(b - a));
    seated = false;
    put(pos.x !== to.x ? { x: go(pos.x, to.x), y: pos.y } : { x: pos.x, y: go(pos.y, to.y) });
    svg.setAttribute("data-step", svg.getAttribute("data-step") === "a" ? "b" : "a");
    next(TICK_MS);
  }

  /** Measure the page again. If something now covers him or his path, get out of the way. */
  function remeasure() {
    clearTimeout(pending);
    pending = null;
    if (route === null) return;
    const m = measure(main);
    const sig = JSON.stringify([m.width, m.height, m.rects.map((r) => [r.x, r.y, r.w, r.h].map(Math.round))]);
    if (sig === signature) return;
    signature = sig;
    rects = m.rects;
    grid = buildGrid(m.width, m.height, rects);
    if (!pos || seated || (still.matches && seat())) {
      start();
      return rest();
    }
    // Leaving the printer he crosses its margin, so check that part against the real boxes.
    const ok = (p) => freeAt(grid, p.x, p.y) || sweepClear(rects, p, p);
    if (!(way.length ? ok(pos) : freeAt(grid, pos.x, pos.y))) {
      stand();
      const spot = nearestSpot(grid, pos.x, pos.y);
      if (spot) put(px(spot));
      else start();
      rest();
    } else if (way.some((p, i) => !ok(p) || !sweepClear(rects, i ? way[i - 1] : pos, p))) {
      stand();
      const spot = nearestSpot(grid, pos.x, pos.y);
      if (spot) put(px(spot));
      rest();
    }
  }
  // At most one measurement every 200 ms, however busy the page is.
  const soon = () => {
    pending ??= setTimeout(remeasure, 200);
  };

  new MutationObserver(soon).observe(main, { childList: true, subtree: true, characterData: true });
  new ResizeObserver(soon).observe(main);
  window.addEventListener("resize", soon);
  main.addEventListener("animationend", soon);
  document.addEventListener("visibilitychange", () => (document.hidden ? next(0) : way.length ? next(TICK_MS) : rest()));
  still.addEventListener("change", () => {
    if (still.matches && grid) start();
    rest();
  });

  return {
    /** After a render. A new page puts him at its start; a refresh leaves him where he is. */
    arrive(name) {
      if (name !== route) {
        route = name;
        signature = "";
        pos = null;
      }
      remeasure();
    },
    /** Something really happened in the vault: stop, show it, then carry on. */
    react(mood) {
      busyUntil = Date.now() + REACT_MS;
      svg.removeAttribute("data-step");
      reactSvg(svg, mood, REACT_MS);
      if (timer) next(way.length ? TICK_MS : 3000);
    },
  };
}
