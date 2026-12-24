// The public page. Asks for the newest receipts every few seconds and prints
// them. Every word from an email is set as text, never as HTML, and no address
// or link inside an email is clickable.
import { asciiStamp, banner, barcode, leader, rule } from "./js/ascii.js";
import { clear, h, timeAgo, txLink, usdc } from "./js/h.js";
import { LED_ON, sprite, WARDY } from "./js/sprites.js";
import { readerLine, xraySection } from "./js/xray.js";

const EVERY = 5000;
const $ = (id) => document.getElementById(id);
const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function receipt(r, printing) {
  return h(
    "article",
    { class: `receipt${printing ? " printing" : ""}`, "aria-label": `Receipt ${r.id}: ${r.stamp.text}` },
    banner("WARDEN", "ascii-head"),
    h("div", { class: "r-head" }, h("span", {}, `LIVE EMAIL #${r.id}`), h("span", { "data-at": r.at }, timeAgo(r.at))),
    rule("="),
    h(
      "dl",
      { class: "r-kv" },
      h("dt", {}, "FROM"), h("dd", {}, r.from),
      h("dt", {}, "CLAIMS"), h("dd", {}, r.claims),
      h("dt", {}, "INV"), h("dd", {}, r.invoiceNo ?? "none found"),
      h("dt", {}, "PAY ON"), h("dd", {}, r.chainName ?? "not said"),
    ),
    leader("ASKED FOR", usdc(r.amount), "r-amount"),
    rule("-"),
    h("div", { class: "r-stamp" }, asciiStamp(r.stamp.kind, r.stamp.text)),
    r.rule ? h("p", { class: "why" }, `Blocked by the vault's rule: ${r.rule}`) : "",
    r.why ? h("p", { class: "r-note" }, r.why) : "",
    r.txs.length ? h("div", { class: "r-txs" }, r.txs.map((t) => txLink(t, t.status === "failed" ? "See the failed transaction" : "See the transaction"))) : "",
    r.note ? h("p", { class: "small muted" }, r.note) : "",
    xraySection(r.xray),
    h("details", {}, h("summary", {}, "The email, shortened"), h("pre", { class: "email" }, `Subject: ${r.subject}\n\n${r.excerpt}`)),
    readerLine(r.reading),
    rule("="),
    barcode(r.txs[0]?.hash ?? ""),
  );
}

let shown = null; // ids already printed
let last = "";

function draw(d) {
  const inbox = d.inboxAge !== null && d.inboxAge < 180;
  $("live").className = `chip live ${inbox ? "on" : "off"}`;
  $("live-text").textContent = inbox ? "live" : "inbox off";

  const same = JSON.stringify([d.mailbox, inbox, d.receipts]);
  for (const t of document.querySelectorAll("[data-at]")) t.textContent = timeAgo(t.dataset.at);
  if (same === last) return;
  last = same;

  const open = new Set([...document.querySelectorAll("article details[open]")].map((x) => x.closest("article").getAttribute("aria-label")));
  const fresh = d.receipts.filter((r) => shown && !shown.has(r.id));
  const strip = h("div", { class: "strip" });
  for (const r of d.receipts) strip.append(receipt(r, fresh.includes(r) && !calm()));
  if (!d.receipts.length) strip.append(h("div", { class: "receipt" }, banner("WARDEN", "ascii-head"), rule("="), h("p", {}, "No emails yet. Yours could be the first.")));
  for (const a of strip.querySelectorAll("article")) if (open.has(a.getAttribute("aria-label"))) a.querySelector("details").open = true;
  shown = new Set(d.receipts.map((r) => r.id));

  clear($("printer")).append(
    h(
      "div",
      { class: "printer" },
      h(
        "div",
        { class: "casing" },
        h("div", { class: "plate" }, h("span", { class: "model" }, "WARDEN AP-1"), h("span", { class: "vents" }), sprite(LED_ON, { scale: 4 })),
        h("div", { class: "lcd" }, h("div", { class: "l" }, h("span", {}, inbox ? "WAITING FOR EMAIL" : "INBOX IS OFF RIGHT NOW"))),
        h("div", { class: "slot-row" }, h("span", { class: "knob" }), h("span", { class: "slot" }), h("span", { class: "knob red" })),
      ),
    ),
    strip,
  );
  clear($("side")).append(
    h(
      "div",
      { class: "note" },
      h("h2", {}, "Try it"),
      d.mailbox && inbox ? h("p", {}, "Send an invoice to:") : h("p", {}, "Live email is switched off at the moment."),
      d.mailbox && inbox ? h("p", { class: "addr" }, h("strong", {}, d.mailbox)) : "",
      h("ul", {}, h("li", {}, "1. Say who you are, an invoice number, an amount in USDC and an account to pay."), h("li", {}, "2. The AI reads it and asks the vault to pay."), h("li", {}, "3. Your receipt prints here, usually within a minute.")),
    ),
    h("div", { class: "note" }, h("h2", {}, "Limits"), h("ul", {}, h("li", {}, "Test money only. Nobody can win or lose anything real."), h("li", {}, "A few emails per person per hour."), h("li", {}, "Attachments and links are never opened."))),
  );
  if (fresh.length) $("announce").textContent = `New receipt: ${fresh[0].stamp.text}`;
}

async function tick() {
  try {
    const res = await fetch("live.json", { cache: "no-store" });
    if (!res.ok) throw new Error(String(res.status));
    draw(await res.json());
  } catch {
    $("live").className = "chip live off";
    $("live-text").textContent = "reconnecting";
  }
  setTimeout(tick, document.hidden ? EVERY * 6 : EVERY);
}

$("brand-wardy").append(sprite(WARDY, { scale: 3, cls: "wardy" }));
tick();
