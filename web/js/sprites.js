// Pixel-art sprites, drawn as inline SVG on an integer grid (one cell = one
// pixel unit). Built with DOM calls, no innerHTML, so they work under the
// strict Content-Security-Policy. Each sprite is a list of rows; each letter
// is a palette colour, "." is transparent.
const NS = "http://www.w3.org/2000/svg";

export const PAL = {
  O: "#14171C", // ink outline
  B: "#8A6A48", // loose earth (the rim of his hole)
  D: "#6B5137", // earth
  L: "#AEB5BE", // snout, belly, glasses frames
  V: "#238636", // green / PAID
  v: "#1A7F37", // green shade
  E: "#F3F1EA", // paper / lens
  P: "#14171C", // pupil
  K: "#D29922", // amber
  R: "#CF222E", // red / VOID
  r: "#A40E26", // red shade
  G: "#30363D", // printer casing
  g: "#21262D", // casing dark
  S: "#5FE3A1", // LCD green
  W: "#57606A", // soft ink
  Y: "#D29922", // amber
  T: "#0D1117", // desk
  M: "#5B626C", // mole fur
  F: "#454B54", // fur shade
  N: "#D99AAE", // nose and hands
  n: "#B97A90", // hand shade
  H: "#5B626C",
  h: "#454B54",
  X: "#F3F1EA",
  C: "#79B8FF",
  Q: "#D99AAE",
};

/** Turn rows into an <svg> made of horizontal runs (few rects, crisp edges). */
export function sprite(rows, { scale = 4, label = "", cls = "", pal = PAL } = {}) {
  const w = Math.max(...rows.map((r) => r.length));
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${rows.length}`);
  svg.setAttribute("width", String(w * scale));
  svg.setAttribute("height", String(rows.length * scale));
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("class", `sprite ${cls}`.trim());
  if (label) {
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", label);
  } else svg.setAttribute("aria-hidden", "true");
  drawRows(svg, rows, pal);
  return svg;
}

export function drawRows(parent, rows, pal = PAL) {
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const c = row[x];
      let n = 1;
      while (x + n < row.length && row[x + n] === c) n++;
      if (c !== "." && c !== " " && pal[c]) {
        const r = document.createElementNS(NS, "rect");
        r.setAttribute("x", String(x));
        r.setAttribute("y", String(y));
        r.setAttribute("width", String(n));
        r.setAttribute("height", "1");
        r.setAttribute("fill", pal[c]);
        parent.appendChild(r);
      }
      x += n;
    }
  });
}

// ---------------------------------------------------------------- Wardy, 16x16
// Wardy the mole, Warden's clerk: slate fur, round reading glasses, a pink
// snout and digging hands. Moods swap row 5 (brows) and row 7 (eyes).
export const WARDY = [
  "................",
  "................",
  ".....OOOOOO.....",
  "...OOMMMMMMOO...",
  "..OMMMMMMMMMMO..",
  ".OMMMMMMMMMMMMO.",
  ".OMLLLMMMMLLLMO.",
  "OMLEPELLLLEPELMO",
  "OMMLLLMMMMLLLMMO",
  "OMMMMMLLLLMMMMMO",
  "OFMMMLLNNLLMMMFO",
  ".OFMMMONNOMMMFO.",
  "ONNOMMMOOMMMONNO",
  "ONNNOMLLLLMONNNO",
  "OENEOMLLLLMOENEO",
  ".OOO.OOOOOO.OOO.",
];
/** Rows 13 to 15: standing, and the two walking frames (one paw lifted, then the other). */
export const WARDY_FEET = {
  rest: WARDY.slice(13),
  a: ["OENEOMLLLLMONNNO", ".OOOOMLLLLMOENEO", ".....OOOOOO.OOO."],
  b: ["ONNNOMLLLLMOENEO", "OENEOMLLLLMOOOO.", ".OOO.OOOOOO....."],
};
export const WARDY_EYES = {
  calm: [".OMMMMMMMMMMMMO.", "OMLEPELLLLEPELMO"],
  blink: [".OMMMMMMMMMMMMO.", "OMLEEELLLLEEELMO"],
  happy: [".OMMMMMMMMMMMMO.", "OMLPEPLLLLPEPLMO"],
  stern: [".OMPPMMMMMMPPMO.", "OMLEPELLLLEPELMO"],
  thinking: [".OMMMMMMMMMMMMO.", "OMLEEPLLLLEEPLMO"],
  left: [".OMMMMMMMMMMMMO.", "OMLPEELLLLPEELMO"],
  right: [".OMMMMMMMMMMMMO.", "OMLEEPLLLLEEPLMO"],
};
/** The hole Wardy digs (14x5): dark inside, a rim of dug-up earth. */
export const HOLE = [
  "...BDDDDDDB...",
  ".BDOOOOOOOODB.",
  "BDOOOOOOOOOODB",
  ".BDOOOOOOOODB.",
  "...BDDDDDDB...",
];

// ---------------------------------------------------------------- small icons
export const ICONS = {
  printer: [
    "..OOOOO..",
    "..OEEEO..",
    "OOOOOOOOO",
    "OGGGGGGVO",
    "OGGGGGGGO",
    "OgOOOOOgO",
    "OOOEEEOOO",
    "..OEEEO..",
    "..OOOOO..",
  ],
  stamp: [
    "...OOO...",
    "..OWWWO..",
    "...OWO...",
    "...OWO...",
    ".OOOOOOO.",
    "OVVVVVVVO",
    "OvvvvvvvO",
    "OOOOOOOOO",
    ".........",
  ],
  cards: [
    "..OOOOOOO",
    "..OEEEEEO",
    "OOOOOOOEO",
    "OEEEEEOEO",
    "OEWWWEOEO",
    "OEEEEEOOO",
    "OEWWEEO..",
    "OEEEEEO..",
    "OOOOOOO..",
  ],
  book: [
    "OOOOOOOO.",
    "ORrEEEEO.",
    "ORrEWWEO.",
    "ORrEEEEO.",
    "ORrEWWEO.",
    "ORrEEEEO.",
    "ORrEEEEO.",
    "OOOOOOOO.",
    ".........",
  ],
  trick: [
    "...OOO...",
    "..ORRRO..",
    "..ORERO..",
    "..ORERO..",
    "..ORERO..",
    "..ORRRO..",
    "..ORERO..",
    "..ORRRO..",
    "...OOO...",
  ],
  files: [
    "OOOO.....",
    "OKKKOOOOO",
    "OKKKKKKKO",
    "OKKKVKKKO",
    "OKKKVKKKO",
    "OKVVVVVKO",
    "OKKVVVKKO",
    "OKKKVKKKO",
    "OOOOOOOOO",
  ],
  sheet: [
    "OOOOOOOO.",
    "OEOEEOEO.",
    "OOOOOOOO.",
    "OEOVVOEO.",
    "OOOOOOOO.",
    "OEOEEOEO.",
    "OOOOOOOO.",
    "OEOEEOEO.",
    "OOOOOOOO.",
  ],
  chat: [
    ".OOOOOOO.",
    "OEEEEEEEO",
    "OEWWWWWEO",
    "OEEEEEEEO",
    "OEWWWEEEO",
    "OEEEEEEEO",
    ".OOEOOOO.",
    "..OEO....",
    "..OO.....",
  ],
  mail: [
    ".........",
    "OOOOOOOOO",
    "OWOEEEOWO",
    "OEWOEOWEO",
    "OEEWOWEEO",
    "OEEEWEEEO",
    "OEEEEEEEO",
    "OOOOOOOOO",
    ".........",
  ],
  gear: [
    "....O....",
    ".O.OEO.O.",
    "..OEEEO..",
    ".OEEOEEO.",
    "OEEOOOEEO",
    ".OEEOEEO.",
    "..OEEEO..",
    ".O.OEO.O.",
    "....O....",
  ],
  rules: [
    "....O....",
    "...ORO...",
    ".OOOOOOO.",
    ".OEEEEEO.",
    ".OEWWWEO.",
    ".OEEEEEO.",
    ".OEWWEEO.",
    ".OEEEEEO.",
    ".OOOOOOO.",
  ],
};

export const HOURGLASS = [
  "OOOOOOOO",
  ".OYYYYO.",
  ".OYYYYO.",
  "..OYYO..",
  "...OO...",
  "..OEEO..",
  ".OEYYEO.",
  ".OYYYYO.",
  "OOOOOOOO",
];
export const HOURGLASS_LOW = [
  "OOOOOOOO",
  ".OEEEEO.",
  ".OEEYEO.",
  "..OYYO..",
  "...OO...",
  "..OYYO..",
  ".OYYYYO.",
  ".OYYYYO.",
  "OOOOOOOO",
];
export const PIN = [".OO.", "ORRO", "OrRO", ".OO."];
export const CHECK = [".......O", "......OV", "O....OV.", "VO..OV..", ".VOOV...", "..VV...."];
export const CROSS = ["RR...RR", ".RR.RR.", "..RRR..", ".RR.RR.", "RR...RR"];
export const LED_ON = ["OOOO", "OVVO", "OVVO", "OOOO"];
export const LED_OFF = ["OOOO", "OggO", "OggO", "OOOO"];
export const LED_RED = ["OOOO", "ORRO", "ORRO", "OOOO"];

/** A big rubber stamp (handle + pad), for SIGN / VOID buttons. */
export function rubberStamp(kind) {
  const c = kind === "void" ? "R" : "V";
  const s = kind === "void" ? "r" : "v";
  return [
    "....OOOO....",
    "...OKKKKO...",
    "...OKKKKO...",
    "....OOOO....",
    ".....OO.....",
    ".....OO.....",
    "..OOOOOOOO..",
    ".OWWWWWWWWO.",
    "OOOOOOOOOOOO",
    `O${c.repeat(10)}O`,
    `O${s.repeat(10)}O`,
    "OOOOOOOOOOOO",
  ];
}
