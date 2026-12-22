// Draws web/brand/logo.svg from Wardy's own sprite: his head on a graphite
// square with rounded corners. Run it again if the sprite changes:
//   node scripts/logo.mjs
import fs from "node:fs";
import { PAL, WARDY } from "../web/js/sprites.js";

const SIDE = 32;
const PIXEL = 2; // at 16px (a browser tab) one sprite pixel is exactly one screen pixel
const RADIUS = 7; // 22% of the side

// Rows 2 to 11 are the head; the last row closes the chin where the body was cut off.
const head = [...WARDY.slice(2, 12), "..OOOOOOOOOOOO.."];
const top = (SIDE - head.length * PIXEL) / 2;

const rects = head.flatMap((row, y) =>
  [...row.matchAll(/([^.])\1*/g)].map((m) => `<rect x="${m.index * PIXEL}" y="${top + y * PIXEL}" width="${m[0].length * PIXEL}" height="${PIXEL}" fill="${PAL[m[1]]}"/>`),
);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIDE} ${SIDE}"><rect width="${SIDE}" height="${SIDE}" rx="${RADIUS}" fill="#30363D"/><g shape-rendering="crispEdges">${rects.join("")}</g></svg>\n`;
fs.writeFileSync(new URL("../web/brand/logo.svg", import.meta.url), svg);
console.log(`web/brand/logo.svg: ${rects.length} pixel runs, ${svg.length} bytes`);
