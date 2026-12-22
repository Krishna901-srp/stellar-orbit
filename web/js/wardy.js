// Wardy, Warden's mascot: a 16x16 pixel mole in reading glasses.
// Moods: calm (blinks every few seconds), happy, stern, thinking.
import { WARDY, WARDY_EYES, WARDY_FEET, drawRows } from "./sprites.js";

const NS = "http://www.w3.org/2000/svg";
const MOODS = ["calm", "happy", "stern", "thinking"];

function face(mood) {
  const rows = WARDY.slice(0, 13);
  const eyes = WARDY_EYES[mood] ?? WARDY_EYES.calm;
  rows[5] = eyes[0];
  rows[7] = eyes[1];
  return rows;
}

/** Returns an <svg class="wardy">; set data-mood to change its face, data-step (a, b) for walking feet. */
export function wardy({ mood = "calm", size = "", label = "Wardy, the Warden clerk" } = {}) {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("class", `wardy ${size}`.trim());
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", label);
  svg.setAttribute("data-mood", MOODS.includes(mood) ? mood : "calm");
  for (const m of [...MOODS, "blink", "left", "right"]) { // the last three: blinking and glancing (roam.js)
    const g = document.createElementNS(NS, "g");
    g.setAttribute("class", `f f-${m}`);
    drawRows(g, face(m));
    svg.appendChild(g);
  }
  for (const [step, rows] of Object.entries(WARDY_FEET)) {
    const g = document.createElementNS(NS, "g");
    g.setAttribute("class", `ft ft-${step}`);
    drawRows(g, [...Array(13).fill(""), ...rows]);
    svg.appendChild(g);
  }
  return svg;
}

/** Swap mood briefly, then settle back to calm. */
export function react(svg, mood, ms = 2600, settle = "calm") {
  if (!svg) return;
  svg.setAttribute("data-mood", mood === "alarmed" ? "stern" : mood);
  svg.classList.remove("hop");
  void svg.getBoundingClientRect();
  svg.classList.add("hop");
  clearTimeout(svg._t);
  svg._t = setTimeout(() => svg.setAttribute("data-mood", settle), ms);
}
