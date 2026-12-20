// Wardy, Warden's shield mascot. Built with DOM calls (no innerHTML) so it
// works under the strict Content-Security-Policy. Moods: calm, happy, stern.
const NS = "http://www.w3.org/2000/svg";

function el(tag, attrs, parent) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (parent) parent.appendChild(n);
  return n;
}

/** Returns an <svg class="wardy">; set data-mood="happy" | "stern" to change its face. */
export function wardy({ mood = "calm", size = "", label = "Wardy, the Warden shield" } = {}) {
  const svg = el("svg", { viewBox: "0 0 120 140", class: `wardy ${size}`.trim(), role: "img", "aria-label": label, "data-mood": mood });
  el("path", { class: "body", d: "M60 6 L108 22 V64 C108 98 86 122 60 134 C34 122 12 98 12 64 V22 Z" }, svg);
  el("ellipse", { class: "shine", cx: 32, cy: 40, rx: 6, ry: 14, transform: "rotate(18 32 40)" }, svg);
  el("ellipse", { class: "face", cx: 60, cy: 68, rx: 33, ry: 29 }, svg);
  const eyes = el("g", { class: "blink" }, svg);
  el("circle", { class: "eye", cx: 48, cy: 63, r: 5 }, eyes);
  el("circle", { class: "eye", cx: 72, cy: 63, r: 5 }, eyes);
  el("ellipse", { class: "cheek", cx: 39, cy: 77, rx: 5, ry: 3 }, svg);
  el("ellipse", { class: "cheek", cx: 81, cy: 77, rx: 5, ry: 3 }, svg);
  el("path", { class: "brow", d: "M39 50 L54 56 M81 50 L66 56" }, svg);
  el("path", { class: "mouth m-calm", d: "M50 81 Q60 88 70 81" }, svg);
  el("path", { class: "mouth m-happy", d: "M45 77 Q60 96 75 77" }, svg);
  el("path", { class: "mouth m-stern", d: "M50 86 Q60 81 70 86" }, svg);
  return svg;
}

/** Swap mood briefly, then settle back to calm. */
export function react(svg, mood, ms = 2600, settle = "calm") {
  if (!svg) return;
  svg.setAttribute("data-mood", mood);
  // restart the shake animation on repeated attacks
  svg.style.animation = "none";
  void svg.getBoundingClientRect();
  svg.style.animation = "";
  clearTimeout(svg._t);
  svg._t = setTimeout(() => svg.setAttribute("data-mood", settle), ms);
}

/** Replace every <span data-wardy="mood"> placeholder on the page. */
export function mountAll(root = document) {
  for (const ph of root.querySelectorAll("[data-wardy]")) {
    ph.replaceWith(wardy({ mood: ph.getAttribute("data-wardy") || "calm", size: ph.getAttribute("data-size") || "" }));
  }
}
