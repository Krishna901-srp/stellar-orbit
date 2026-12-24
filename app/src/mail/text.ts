// Turns whatever arrived into plain text. HTML is never rendered, links are
// never followed, attachments are never opened.

/** The longest email Warden reads. */
export const MAX_BODY = 6000;
/** HTML is cut to this before it is stripped. */
const MAX_HTML = 200_000;

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const SKIP = new Set(["script", "style", "head", "title", "template", "svg"]);
const BREAK = new Set(["br", "p", "div", "tr", "li", "h1", "h2", "h3", "h4", "table", "blockquote"]);

/** One pass, left to right: hostile HTML cannot make this slow. */
export function htmlToText(html: string): string {
  const s = html.slice(0, MAX_HTML);
  const lower = s.toLowerCase();
  let out = "";
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt < 0) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, lt);
    if (s.startsWith("<!--", lt)) {
      const end = s.indexOf("-->", lt);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    const gt = s.indexOf(">", lt);
    if (gt < 0) break;
    const tag = /^\/?([a-z0-9]+)/.exec(lower.slice(lt + 1, Math.min(gt, lt + 20)))?.[1] ?? "";
    i = gt + 1;
    if (SKIP.has(tag) && s[lt + 1] !== "/") {
      const end = lower.indexOf(`</${tag}`, i);
      if (end < 0) break;
      const close = s.indexOf(">", end);
      if (close < 0) break;
      i = close + 1;
    } else if (BREAK.has(tag)) out += "\n";
  }
  return out.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,6}));/gi, (all, dec?: string, hex?: string, name?: string) => {
    if (name) return ENTITY[name.toLowerCase()] ?? all;
    const n = dec ? Number(dec) : parseInt(hex as string, 16);
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "";
  });
}

/** Drops control characters and the invisible ones that hide or reorder text, tidies blank lines, and cuts. */
export function cleanText(raw: string, max = MAX_BODY): string {
  const s = raw
    .slice(0, MAX_HTML)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return s.length > max ? `${[...s.slice(0, max)].slice(0, -1).join("")}…` : s;
}

export const oneLine = (s: string, max: number) => cleanText(s, max).replace(/\s+/g, " ");
