// ASCII art for everything the printer prints (receipts, the screen, the book).
// Pixel art is for objects (printer, Wardy, rubber stamps); ASCII is for paper.
// Every ASCII drawing is aria-hidden: screen readers get the plain words beside it.
import { h } from "./h.js";

// 5x5 dot-matrix letters, like a receipt printer's big type. "#" = dot.
const FONT = {
  W: ["#...#", "#...#", "#.#.#", "##.##", "#...#"],
  A: [".###.", "#...#", "#####", "#...#", "#...#"],
  R: ["####.", "#...#", "####.", "#..#.", "#...#"],
  D: ["####.", "#...#", "#...#", "#...#", "####."],
  E: ["#####", "#....", "####.", "#....", "#####"],
  N: ["#...#", "##..#", "#.#.#", "#..##", "#...#"],
  P: ["####.", "#...#", "####.", "#....", "#...."],
  I: ["#####", "..#..", "..#..", "..#..", "#####"],
  V: ["#...#", "#...#", "#...#", ".#.#.", "..#.."],
  O: [".###.", "#...#", "#...#", "#...#", ".###."],
  H: ["#...#", "#...#", "#####", "#...#", "#...#"],
  L: ["#....", "#....", "#....", "#....", "#####"],
  T: ["#####", "..#..", "..#..", "..#..", "..#.."],
};
function render(word) {
  const rows = ["", "", "", "", ""];
  for (const ch of word) {
    const g = FONT[ch] ?? FONT.O;
    for (let r = 0; r < 5; r++) rows[r] += `${g[r].replace(/\./g, " ")} `;
  }
  return rows.map((r) => r.trimEnd()).join("\n");
}

const WORD_OF = { paid: "PAID", base: "PAID", waiting: "WAIT", bridging: "WAIT", cooling: "WAIT", refused: "VOID", rejected: "VOID", error: "VOID", held: "HELD", new: "HELD" };

/** A big ASCII word, hidden from screen readers. */
export function banner(word, cls = "") {
  return h("pre", { class: `ascii ${cls}`.trim(), "aria-hidden": "true" }, render(word));
}

/** The receipt's printed stamp: a big ASCII word plus the exact label as real text, e.g. "[ PAID ON ARC ]". */
export function asciiStamp(kind, text, extra = "") {
  const word = WORD_OF[kind] ?? "HELD";
  return h(
    "div",
    { class: `astamp s-${kind} ${extra}`.trim() },
    banner(word, "astamp-word"),
    h("span", { class: "astamp-label" }, `[ ${String(text).toUpperCase()} ]`),
  );
}

/** A printed divider line: "=" or "-" repeated, cut to the paper's width by CSS. */
export function rule(ch = "=") {
  return h("div", { class: `arule ${ch === "-" ? "thin" : ""}`.trim(), "aria-hidden": "true" }, ch.repeat(120));
}

/** "TOTAL ........ 80 USDC": label, a dotted leader that fills the gap, value. */
export function leader(label, value, cls = "") {
  return h("div", { class: `aleader ${cls}`.trim() }, h("span", {}, label), h("span", { class: "dots", "aria-hidden": "true" }, ".".repeat(120)), h("span", {}, value));
}

/** A decorative barcode drawn from a hash (same hash → same bars). */
export function barcode(seed) {
  const s = String(seed || "warden").replace(/[^0-9a-f]/gi, "").slice(0, 28) || "0f1e2d3c4b5a";
  const bars = [...s].map((c) => ["|", "||", "| ", "|||", " |", "|| "][parseInt(c, 16) % 6]).join("");
  return h("div", { class: "abarcode", "aria-hidden": "true" }, bars);
}

/** "[#####.....]" for the printer screen. */
export function textBar(pct, width = 10) {
  const on = Math.max(0, Math.min(width, Math.round((pct / 100) * width)));
  return h("span", { class: "abar", "aria-hidden": "true" }, `[${"#".repeat(on)}${".".repeat(width - on)}]`);
}

/** Spinner frames for "working…" labels. */
export const SPIN = ["|", "/", "-", "\\"];
