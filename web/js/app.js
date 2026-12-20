// Router, polling and the little bits of life: toasts, announcements and
// Wardy reacting to what the vault really did.
import { ApiError, get, takeTokenFromUrl } from "./api.js";
import { clear, h } from "./h.js";
import * as pages from "./pages.js";
import { react as reactSvg, wardy } from "./wardy.js";

const main = document.getElementById("main");
const live = document.getElementById("live");
const badge = document.getElementById("badge-approvals");
const brand = wardy({ size: "small", label: "Warden" });
document.getElementById("brand-wardy").replaceWith(brand);

let state = null;
let lastSeq = null;
let cleanup = null;
let rendering = false;

function toast(text) {
  const t = h("div", { class: "toast" }, text);
  document.getElementById("toasts").append(t);
  setTimeout(() => t.remove(), 4500);
  announce(text);
}

function announce(text) {
  const a = document.getElementById("announce");
  a.textContent = "";
  setTimeout(() => (a.textContent = text), 50);
}

/** Make Wardy react: the header one, the hero one if visible, or a given one. */
function react(mood, svg) {
  reactSvg(brand, mood);
  const hero = svg ?? document.getElementById("hero-wardy");
  if (hero) reactSvg(hero, mood);
}

function parseRoute() {
  const hash = location.hash || "#/";
  const [, page = "", ...rest] = hash.replace(/^#/, "").split("/");
  return { page: page || "overview", arg: rest.join("/") || null };
}

async function render() {
  if (rendering) return;
  rendering = true;
  const { page, arg } = parseRoute();
  for (const a of document.querySelectorAll(".nav a")) {
    if (a.dataset.route === page) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  if (cleanup) cleanup();
  cleanup = null;
  const ctx = { state, toast, react, refresh: () => render(), go: (href) => (location.hash = href) };
  try {
    if (!state) await poll();
    ctx.state = state;
    const fn = page === "inbox" && arg ? (m, c) => pages.invoice(m, c, decodeURIComponent(arg)) : pages[page];
    if (!fn) {
      clear(main).append(h("h2", {}, "Not found"), h("p", {}, h("a", { href: "#/" }, "Back to the overview")));
    } else {
      cleanup = (await fn(main, ctx)) ?? null;
    }
  } catch (e) {
    clear(main).append(
      h("div", { class: "callout rule", role: "alert" }, h("strong", {}, "Couldn't load this page"), e instanceof ApiError ? e.message : String(e?.message ?? e)),
    );
  } finally {
    rendering = false;
  }
}

/** Poll the server: update the header, and when new things happened, react and refresh. */
async function poll() {
  try {
    const s = await get("/api/state");
    state = s;
    live.className = "chip live";
    live.textContent = "live";
    badge.hidden = !s.waiting;
    badge.textContent = String(s.waiting);
    const seq = s.counts.auditSeq;
    if (lastSeq !== null && seq > lastSeq) {
      const { items } = await get("/api/audit");
      const fresh = items.filter((r) => r.seq > lastSeq && r.kind !== "demo_run_started").reverse();
      for (const r of fresh.slice(-3)) toast(r.text);
      if (fresh.some((r) => r.tone === "refused")) react("stern");
      else if (fresh.some((r) => r.tone === "paid" || r.tone === "base")) react("happy");
      const { page } = parseRoute();
      if (page !== "trick") render();
    }
    lastSeq = seq;
  } catch (e) {
    live.className = "chip offline";
    live.textContent = e instanceof ApiError && e.status === 401 ? "locked" : "reconnecting";
    if (e instanceof ApiError && e.status === 401) throw e;
  }
}

function locked() {
  clear(main).append(
    h(
      "section",
      { class: "hero" },
      h(
        "div",
        {},
        h("h1", {}, "Open the link from your terminal"),
        h("p", { class: "lead" }, "For safety, the dashboard needs the private link that was printed when it started. It looks like ", h("code", {}, "http://127.0.0.1:4402/#t=…"), "."),
        h("p", {}, "Start it with ", h("code", {}, "npm start"), " or ", h("code", {}, "npm run dashboard"), "."),
      ),
      wardy({ mood: "calm" }),
    ),
  );
}

if (!takeTokenFromUrl()) {
  locked();
} else {
  window.addEventListener("hashchange", render);
  poll()
    .then(render)
    .catch(() => locked());
  setInterval(() => poll().catch(() => {}), 5000);
}
