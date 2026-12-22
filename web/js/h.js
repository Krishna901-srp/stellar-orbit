// Tiny DOM helpers. Data is only ever set as text (textContent), never as HTML:
// invoice emails are written by attackers.

/** h("a", { class: "x", href, on: { click } }, "text", child) */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "on") for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === "text") el.textContent = String(v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const clear = (el) => {
  while (el.firstChild) el.firstChild.remove();
  return el;
};

export const short = (s, a = 6, b = 4) => (!s ? "" : s.length <= a + b + 1 ? s : `${s.slice(0, a)}…${s.slice(-b)}`);

/** Rubber-stamp label. kind: paid | base | waiting | bridging | refused | rejected | error | held | new | cooling */
export function stamp(kind, text, extra = "") {
  return h("span", { class: `stamp s-${kind} ${extra}`.trim() }, text);
}

const CHAIN_SHORT = {
  "stellar-testnet": "Stellar",
  stellar: "Stellar",
  "base-sepolia": "Base",
  "eth-sepolia": "Ethereum",
  "avalanche-fuji": "Avalanche",
  "op-sepolia": "Optimism",
  "polygon-amoy": "Polygon",
  "unichain-sepolia": "Unichain",
  "arc-testnet": "Arc",
};
/** Short chain name for an id ("base-sepolia" → "Base"); unknown ids are shown as they are. */
export const chainShort = (id) => (id ? CHAIN_SHORT[id] ?? id : "?");

/** Link to a transaction on its own chain's explorer, with ✓ or ✗ for its result. */
export function txLink(tx, label) {
  const ok = tx.status === "success";
  const pending = tx.status === "pending";
  const where = tx.chainName ?? chainShort(tx.chain);
  return h(
    "a",
    { href: tx.url, target: "_blank", rel: "noopener noreferrer", class: `tx ${ok ? "ok" : pending ? "pending" : "bad"}`, title: `${ok ? "Succeeded" : pending ? "Pending" : "Failed"} on ${where}` },
    `${ok ? "✓" : pending ? "…" : "✗"} ${label ?? `${chainShort(tx.chain)} ${short(tx.hash, 4, 4)}`} ↗`,
  );
}

export function ext(href, text, cls = "") {
  return h("a", { href, target: "_blank", rel: "noopener noreferrer", class: cls }, text);
}

export function timeAgo(iso) {
  const t = typeof iso === "number" ? iso * 1000 : Date.parse(iso);
  const s = Math.round((Date.now() - t) / 1000);
  if (Number.isNaN(s)) return "";
  if (s < 10) return "just now";
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
}

export function clock(secsLeft) {
  if (secsLeft <= 0) return "now";
  const m = Math.floor(secsLeft / 60);
  const s = secsLeft % 60;
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m}:${String(s).padStart(2, "0")}`;
}

export const usdc = (s) => (s === null || s === undefined ? "?" : `${Number(s).toLocaleString(undefined, { maximumFractionDigits: 7 })} USDC`);
