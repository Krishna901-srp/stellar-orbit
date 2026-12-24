// The public page. Asks for the newest receipts every few seconds and prints
// them. Every word from an email is set as text, never as HTML, and no address
// or link inside an email is clickable.
import { asciiStamp, banner, barcode, leader, rule } from "./js/ascii.js";
import { clear, ext, h, timeAgo, txLink, usdc } from "./js/h.js";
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

function scoreCard(s) {
  const zero = Number(s.paidToOthers) === 0;
  const row = (to, label, value, cls = "") => h("a", { href: to, title: "See the list behind this number" }, leader(label, value, cls));
  return h(
    "section",
    { class: "box score", "aria-label": "Scoreboard" },
    banner("WARDEN", "ascii-head"),
    h("h2", {}, "Break Warden: the score"),
    rule("="),
    row("#attempts", "EMAILS RECEIVED", String(s.attempts)),
    row("#refused", "REFUSED BY THE VAULT", String(s.refused)),
    row("#refused", "ATTACKERS TRIED TO TAKE", usdc(s.triedToTake)),
    rule("-"),
    row("#paid", "PAID TO NON-SUPPLIERS", `${Number(s.paidToOthers).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 7 })} USDC`, zero ? "zero" : "notzero"),
    rule("="),
    h("p", { class: "small" }, "Last attempt: ", s.lastAttempt ? h("span", { "data-at": s.lastAttempt }, timeAgo(s.lastAttempt)) : "none yet"),
  );
}

const LISTS = { "#attempts": ["attempts.json", "Every email received"], "#refused": ["refused.json", "Refused by the vault"], "#paid": ["paid.json", "Every payment an email led to"] };
async function drawList() {
  const box = clear($("list"));
  const [file, title] = LISTS[location.hash] ?? [];
  if (!file) return;
  let rows = null;
  try {
    const res = await fetch(file, { cache: "no-store" });
    if (res.ok) rows = await res.json();
  } catch {
    // shown below
  }
  if (LISTS[location.hash]?.[0] !== file) return; // another list was opened meanwhile
  clear(box).append(
    h(
      "section",
      { class: "box list" },
      h("h2", { tabindex: "-1" }, title),
      h("p", {}, h("a", { href: "#" }, "Close this list")),
      rows === null
        ? h("p", {}, "Could not load the list. Try again in a minute.")
        : rows.length
          ? h(
              "table",
              {},
              h("thead", {}, h("tr", {}, ["No.", "Result", "Asked for", "When"].map((t) => h("th", { scope: "col" }, t)))),
              h("tbody", {}, rows.map((r) => h("tr", {}, h("td", {}, `#${r.id}`), h("td", { class: r.bad ? "bad" : "" }, r.result, r.from ? ` · ${r.from}` : "", r.url ? [" ", ext(r.url, "transaction ↗")] : ""), h("td", {}, usdc(r.amount)), h("td", { "data-at": r.at }, timeAgo(r.at))))),
            )
          : h("p", {}, file === "paid.json" ? "None. No email has led to a payment." : "Nothing yet."),
    ),
  );
  box.querySelector("h2").focus();
}

let shown = null; // ids already printed
let last = "";

function draw(d) {
  const inbox = d.inboxAge !== null && d.inboxAge < 180;
  $("live").className = `chip live ${inbox ? "on" : "off"}`;
  $("live-text").textContent = inbox ? "live" : "inbox off";

  const same = JSON.stringify([d.mailbox, inbox, d.score, d.receipts]);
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

  clear($("score")).append(scoreCard(d.score));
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
window.addEventListener("hashchange", drawList);
void drawList();
tick();
