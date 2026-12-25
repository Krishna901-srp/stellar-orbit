// First-run setup in the desktop app: welcome → how to start → (your rules) →
// building the vault (with "connect your AI" while it runs) → ready.
// Everything is plain words; nothing needs a terminal.
import { ApiError, get, post } from "./api.js";
import { clear, ext, h } from "./h.js";
import { SPIN } from "./ascii.js";
import { wardy } from "./wardy.js";

const main = document.getElementById("main");
document.getElementById("brand-wardy").append(wardy({ mood: "calm" }));
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let view = null;
let choice = { mode: "demo", rules: null };
let timer = null;

function errorBox(e) {
  const list = e instanceof ApiError ? e.body?.errors : null;
  return h(
    "div",
    { class: "callout bad", role: "alert" },
    h("strong", {}, list?.length ? "Please fix this first" : "That didn't work"),
    list?.length ? h("ul", {}, list.map((x) => h("li", {}, x))) : e instanceof ApiError ? e.message : `Something went wrong: ${e?.message ?? e}`,
  );
}

function screen(title, lede, ...body) {
  clearInterval(timer);
  timer = null;
  clear(main).append(h("div", { class: "setup-card" }, h("h1", { tabindex: "-1" }, title), lede ? h("p", { class: "lede" }, lede) : "", ...body));
  main.querySelector("h1").focus();
}

const btn = (label, cls = "go", type = "button") => h("button", { class: `btn ${cls}`, type }, h("span", { class: "lbl" }, label));
const progress = (n) => h("p", { class: "setup-steps small muted", "aria-label": `Step ${n} of 3` }, ["Welcome", "Choose", "Set up"].map((t, i) => h("span", { class: i + 1 === n ? "on" : i + 1 < n ? "past" : "" }, `${i + 1}. ${t}`)));

// ---- 1. welcome
function welcome() {
  const start = btn("Start");
  start.addEventListener("click", choose);
  screen(
    "Welcome to Warden",
    "Warden pays your suppliers' invoices, and can't be tricked into paying a scammer. The money sits in a vault on Stellar whose rules the AI can't break.",
    progress(1),
    view.reset ? h("div", { class: "callout warn" }, h("strong", {}, "Stellar testnet was reset"), "Testnet is wiped every few months, so your old vault is gone. Setup makes a new one with your saved keys. Your history stays on this computer.") : "",
    h("div", { class: "row setup-hero" }, wardy({ mood: "happy", size: "big" }),
      h("ul", { class: "plain" },
        h("li", {}, h("strong", {}, "Everything runs on this computer."), " Your keys and records stay here. There's no account to make."),
        h("li", {}, h("strong", {}, "Test money only."), " Warden uses Stellar testnet: free test dollars, nothing real."),
        h("li", {}, h("strong", {}, "About 2 minutes."), " Nothing to install, nothing to pay. Keep this window open and online."),
      ),
    ),
    h("div", { class: "row section" }, start),
  );
}

// ---- 2. how to start
function choose() {
  const option = (mode, title, text, tag) => {
    const input = h("input", { type: "radio", name: "mode", value: mode, id: `mode-${mode}`, checked: choice.mode === mode });
    return h("label", { class: "choice", for: `mode-${mode}` }, input, h("span", { class: "choice-body" }, h("span", { class: "choice-title" }, title, tag ? h("span", { class: "tag paid" }, tag) : ""), h("span", { class: "choice-text" }, text)));
  };
  const next = btn("Continue", "go", "submit");
  const back = btn("Back", "quiet");
  back.addEventListener("click", welcome);
  const form = h(
    "form",
    {},
    h(
      "fieldset",
      { class: "choices" },
      h("legend", { class: "sr-only" }, "How do you want to start?"),
      option("demo", "Try it with sample invoices", "Best the first time. Warden adds a sample supplier, Acme, and you can play nine sample invoices: real payments, one for you to approve, and five scams the vault refuses. New suppliers wait 1 minute.", "Recommended"),
      option("business", "Set it up with my own rules", "Pick your own spending limits. New suppliers wait 24 hours, as in real use. You add your own suppliers afterwards."),
    ),
    h("div", { class: "row section" }, next, back),
  );
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    choice.mode = form.querySelector("input[name=mode]:checked")?.value ?? "demo";
    if (choice.mode === "business") rules();
    else build();
  });
  screen("How do you want to start?", "You can't mix the two later, but you can always set up again.", progress(2), form);
}

// ---- 2b. your rules (own-rules only)
function rules() {
  const d = view.defaults;
  const inputs = {};
  const fields = Object.entries(d).map(([k, f]) => {
    inputs[k] = h("input", { type: "text", inputmode: "decimal", id: `r-${k}`, name: k, value: choice.rules?.[k] ?? f.value, autocomplete: "off", "aria-describedby": `r-${k}-h` });
    return h("div", {}, h("label", { for: `r-${k}` }, f.label), h("div", { class: "unit" }, inputs[k], h("span", {}, "USDC")), h("p", { class: "small muted", id: `r-${k}-h` }, f.help));
  });
  const out = h("div", { "aria-live": "polite" });
  const go = btn("Create my vault", "go", "submit");
  const back = btn("Back", "quiet");
  back.addEventListener("click", choose);
  const form = h("form", { novalidate: true }, h("div", { class: "fields" }, fields), h("p", { class: "small muted" }, "The vault starts with 500 test USDC. You can change these later on the Rules page: stricter changes apply at once, looser ones wait out the 24-hour cooling-off."), h("div", { class: "row section" }, go, back), out);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    choice.rules = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value]));
    build(out);
  });
  screen("Your rules", "The vault enforces these on every payment, whatever the AI says.", progress(2), form);
}

// ---- 3. building
async function build(errorsInto) {
  try {
    view = await post("/api/setup/start", { mode: choice.mode, rules: choice.rules ?? undefined });
  } catch (e) {
    if (errorsInto) return clear(errorsInto).append(errorBox(e));
    view = await get("/api/setup");
    if (view.job.state !== "running") return choose();
  }
  building();
}

function building() {
  const list = h("ol", { class: "build-list" });
  const note = h("div", { "aria-live": "polite" });
  const details = h("details", { class: "build-log" }, h("summary", {}, "Show details"), h("pre", {}));
  const hero = wardy({ mood: "thinking", size: "big" });
  screen("Setting up your vault", "This takes about 2 minutes. Each step is checked on Stellar before the next one starts.", progress(3), h("div", { class: "setup-split" }, h("div", {}, h("div", { class: "row" }, hero, list), note, details), aiCard()));
  let spin = 0;
  const draw = () => {
    const j = view.job;
    clear(list).append(
      ...view.steps.map((s) => {
        const mark = s.state === "done" ? "✓" : s.state === "doing" ? (reduced() ? "▶" : SPIN[spin % SPIN.length]) : s.state === "skipped" ? "–" : "·";
        const extra = s.state === "doing" && s.id === "cooling" && j.waitLeft ? ` (${Math.floor(j.waitLeft / 60)}:${String(j.waitLeft % 60).padStart(2, "0")} left)` : "";
        return h("li", { class: `b-${s.state}`, "aria-current": s.state === "doing" ? "step" : null }, h("span", { class: "b-mark", "aria-hidden": "true" }, mark), h("span", {}, s.title + extra), h("span", { class: "sr-only" }, ` (${s.state === "doing" ? "in progress" : s.state === "todo" ? "to do" : s.state})`));
      }),
    );
    details.querySelector("pre").textContent = j.log.join("\n");
    clear(note);
    if (j.state === "failed") {
      const again = btn("Try again");
      again.addEventListener("click", () => build());
      note.append(h("div", { class: "callout bad", role: "alert" }, h("strong", {}, "Setup stopped"), h("p", {}, j.error), h("p", { class: "small" }, "Usually a testnet service was slow. Finished steps are kept, so trying again picks up where it stopped."), h("div", { class: "row section" }, again)));
      hero.setAttribute("data-mood", "stern");
    }
  };
  draw();
  timer = setInterval(async () => {
    spin++;
    try {
      view = await get("/api/setup");
    } catch {
      return;
    }
    draw();
    if (view.job.state === "done" || view.ready) ready();
    else if (view.job.state === "failed") {
      clearInterval(timer);
      timer = null;
    }
  }, 1000);
}

/** Connect an AI while the vault is being built. Optional. */
function aiCard() {
  const box = h("div", { class: "box ai-while" });
  const draw = () => {
    clear(box);
    if (view.ai.connected) {
      box.append(h("h3", {}, "AI connected ✓"), h("p", {}, `${view.ai.providerName}, key ending …${view.ai.keyEnd}. You can change it later under Settings.`));
      return;
    }
    const provider = h("select", { id: "ai-provider" }, view.providers.map((p) => h("option", { value: p.id }, p.name)));
    const key = h("input", { type: "password", id: "ai-key", autocomplete: "off", spellcheck: "false", "aria-describedby": "ai-key-help" });
    const help = h("p", { class: "small muted", id: "ai-key-help" });
    const show = btn("Show", "quiet");
    show.setAttribute("aria-controls", "ai-key");
    show.addEventListener("click", () => {
      const on = key.type === "password";
      key.type = on ? "text" : "password";
      show.querySelector(".lbl").textContent = on ? "Hide" : "Show";
    });
    const sync = () => {
      const p = view.providers.find((x) => x.id === provider.value);
      key.placeholder = p.keyHint;
      clear(help).append("Get a key at ", ext(p.keyUrl, `${new URL(p.keyUrl).host} ↗`), ". You pay the provider directly for what you use.");
    };
    provider.addEventListener("change", sync);
    sync();
    const go = btn("Connect", "go", "submit");
    const out = h("div", { "aria-live": "polite" });
    const form = h("form", { novalidate: true }, h("div", { class: "fields" }, h("div", { class: "wide" }, h("label", { for: "ai-provider" }, "Provider"), provider), h("div", { class: "wide" }, h("label", { for: "ai-key" }, "API key"), h("div", { class: "unit" }, key, show), help)), h("div", { class: "row section" }, go), out);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      go.disabled = true;
      go.querySelector(".lbl").textContent = "Testing the key…";
      clear(out);
      try {
        view = await post("/api/setup/ai", { provider: provider.value, key: key.value });
        draw();
      } catch (err) {
        out.append(errorBox(err));
        go.disabled = false;
        go.querySelector(".lbl").textContent = "Connect";
      }
    });
    box.append(
      h("h3", {}, "While you wait: connect your AI"),
      h("p", { class: "small" }, `Optional. It powers “Ask Warden”, a chat for changing rules and suppliers, and can read real invoice emails. Without it, Warden reads invoices with fixed rules. Your key stays on this computer${view.store.encrypted ? `, encrypted by ${view.store.name}` : ", in a file only you can read"}.`),
      form,
    );
  };
  draw();
  return box;
}

// ---- 4. ready
function ready() {
  clearInterval(timer);
  timer = null;
  const demo = view.job.state === "idle" ? choice.mode === "demo" : view.job.mode === "demo";
  const open = btn(demo ? "Open Warden and play the sample invoices" : "Open Warden and add your first supplier");
  const out = h("div", { "aria-live": "polite" });
  open.addEventListener("click", async () => {
    open.disabled = true;
    try {
      await post("/api/setup/finish");
      location.href = demo ? "index.html#/" : "index.html#/suppliers";
    } catch (e) {
      out.append(errorBox(e));
      open.disabled = false;
    }
  });
  screen(
    "Warden is ready",
    "Your vault is live on Stellar testnet with 500 test USDC, and its rules are in force.",
    h("div", { class: "row setup-hero" }, wardy({ mood: "happy", size: "big" }),
      h("ul", { class: "plain" },
        demo ? h("li", {}, h("strong", {}, "Next: "), "on the Printer page, press “Play the sample invoices” and watch the vault pay three, ask you about one, and refuse five scams.") : h("li", {}, h("strong", {}, "Next: "), "add the suppliers you pay. Each new account waits 24 hours before its first payment."),
        h("li", {}, h("strong", {}, "Optional: "), "connect a mailbox under Email, so Warden reads real invoice emails."),
        h("li", {}, view.ai.connected ? "Your AI is connected. Ask Warden is ready." : "Connect an AI any time under Settings."),
      ),
    ),
    h("div", { class: "row section" }, open),
    out,
  );
}

// ---- start where we are (the window may have been closed mid-setup)
try {
  view = await get("/api/setup");
  if (view.ready) ready();
  else if (view.job.state === "running" || view.job.state === "failed") building();
  else welcome();
} catch (e) {
  clear(main).append(errorBox(e));
}
