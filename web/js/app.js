// Router, polling and the little bits of life: toasts, announcements and
// Wardy reacting to what the vault really did.
import { ApiError, get, takeTokenFromUrl } from "./api.js";
import { clear, h } from "./h.js";
import * as pages from "./pages.js";
import { ICONS, sprite } from "./sprites.js";
import { createRoamer } from "./roam.js";
import { react as reactSvg, wardy } from "./wardy.js";

const main = document.getElementById("main");
const live = document.getElementById("live");
const liveText = document.getElementById("live-text");
for (const a of document.querySelectorAll(".keys a[data-icon]")) a.prepend(sprite(ICONS[a.dataset.icon], { scale: 3 }));
const badge = document.getElementById("badge-approvals");

// ---- sidebar: on a wide screen the menu button folds it to icons (remembered);
// on a phone it slides in over the page and closes after you pick a section.
const menuBtn = document.getElementById("menu-btn");
const scrim = document.getElementById("scrim");
const narrow = window.matchMedia("(max-width: 760px)");
const NAV_KEY = "warden-nav";
const stored = (() => {
  try {
    return localStorage.getItem(NAV_KEY);
  } catch {
    return null;
  }
})();
document.body.classList.toggle("nav-collapsed", stored === "collapsed");
function syncMenu() {
  const open = narrow.matches ? document.body.classList.contains("nav-open") : !document.body.classList.contains("nav-collapsed");
  menuBtn.setAttribute("aria-expanded", String(open));
  scrim.hidden = !(narrow.matches && open);
}
function setDrawer(open) {
  document.body.classList.toggle("nav-open", open);
  syncMenu();
  if (open) document.querySelector(".sidebar a[aria-current]")?.focus();
}
menuBtn.addEventListener("click", () => {
  if (narrow.matches) return setDrawer(!document.body.classList.contains("nav-open"));
  const collapsed = document.body.classList.toggle("nav-collapsed");
  try {
    localStorage.setItem(NAV_KEY, collapsed ? "collapsed" : "open");
  } catch {
    /* private mode: just don't remember */
  }
  syncMenu();
});
scrim.addEventListener("click", () => setDrawer(false));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && document.body.classList.contains("nav-open")) {
    setDrawer(false);
    menuBtn.focus();
  }
});
for (const a of document.querySelectorAll(".sidebar a")) a.addEventListener("click", () => narrow.matches && setDrawer(false));
narrow.addEventListener("change", () => {
  document.body.classList.remove("nav-open");
  syncMenu();
});
syncMenu();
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

const roamer = createRoamer(main);

/** Make Wardy react: the one in the header and the one walking about. */
function react(mood) {
  reactSvg(brand, mood);
  roamer.react(mood);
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
  for (const a of document.querySelectorAll(".keys a")) {
    if (a.dataset.route === (page === "inbox" ? "overview" : page)) a.setAttribute("aria-current", "page");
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
      clear(main).append(h("h1", {}, "Not found"), h("p", {}, h("a", { href: "#/" }, "Back to the printer")));
    } else {
      cleanup = (await fn(main, ctx)) ?? null;
    }
  } catch (e) {
    clear(main).append(
      h("div", { class: "callout bad", role: "alert" }, h("strong", {}, "Couldn't load this page"), e instanceof ApiError ? e.message : String(e?.message ?? e)),
    );
  } finally {
    rendering = false;
    roamer.arrive(location.hash || "#/");
  }
}

/** Poll the server: update the header, and when new things happened, react and refresh. */
async function poll() {
  try {
    const s = await get("/api/state");
    state = s;
    live.className = "chip live on";
    liveText.textContent = "live";
    badge.hidden = !s.waiting;
    badge.textContent = String(s.waiting);
    const seq = s.counts.auditSeq;
    if (lastSeq !== null && seq > lastSeq) {
      const { items } = await get("/api/audit");
      const fresh = items.filter((r) => r.seq > lastSeq && r.kind !== "demo_run_started").reverse();
      for (const r of fresh.slice(-3)) toast(r.text);
      if (fresh.some((r) => r.tone === "refused")) react("stern");
      else if (fresh.some((r) => r.tone === "waiting")) react("thinking");
      else if (fresh.some((r) => r.tone === "paid" || r.tone === "base")) react("happy");
      const { page } = parseRoute();
      // Don't redraw over a chat or a half-filled form; those pages refresh themselves after a change.
      if (!["trick", "assistant", "settings"].includes(page) && !main.querySelector("[data-dirty]")) render();
    }
    lastSeq = seq;
  } catch (e) {
    live.className = "chip live off";
    liveText.textContent = e instanceof ApiError && e.status === 401 ? "locked" : "reconnecting";
    if (e instanceof ApiError && e.status === 401) throw e;
  }
}

function locked() {
  clear(main).append(
    h(
      "section",
      { class: "locked" },
      h("h1", {}, "Open the link from your terminal"),
      h("div", { class: "box section" },
        h("div", { class: "row" }, wardy({ mood: "thinking", size: "big" }),
          h("div", { class: "stack" },
            h("p", {}, "For safety, the dashboard needs the private link printed when it started. It looks like ", h("code", {}, "http://127.0.0.1:4402/#t=…"), "."),
            h("p", {}, "Start it with ", h("code", {}, "npm start"), " or ", h("code", {}, "npm run dashboard"), "."),
          ),
        ),
      ),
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
