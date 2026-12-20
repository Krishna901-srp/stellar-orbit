// Design preview only: mounts Wardy, builds colour swatches, fills meters.
import { mountAll, react } from "./wardy.js";

mountAll();

const SWATCHES = [
  ["Violet", "primary", "Brand, links, main buttons"],
  ["Teal", "paid", "Paid"],
  ["Blue", "bridge", "Cross-chain (Base via Circle)"],
  ["Amber", "waiting", "Waiting for you, cooling off"],
  ["Red", "refused", "Refused by the vault"],
  ["Pink", "attack", "Attacks, the trick box"],
];
const box = document.getElementById("swatches");
for (const [name, token, use] of SWATCHES) {
  const card = document.createElement("div");
  card.className = "card";
  const chip = document.createElement("div");
  chip.className = "swatch";
  chip.style.height = "4rem";
  chip.style.borderRadius = "1rem";
  chip.style.background = `linear-gradient(135deg, hsl(var(--${token})), hsl(var(--${token}-soft)))`;
  const h = document.createElement("h3");
  h.textContent = name;
  const p = document.createElement("p");
  p.className = "muted small";
  p.textContent = `--${token} · ${use}`;
  card.append(chip, h, p);
  box?.appendChild(card);
}

for (const m of document.querySelectorAll("[data-meter]")) m.style.width = `${Number(m.getAttribute("data-meter"))}%`;

for (const c of document.querySelectorAll(".card.lift")) {
  const w = c.querySelector(".wardy");
  const mood = w?.getAttribute("data-mood");
  if (w && mood !== "calm") c.addEventListener("mouseenter", () => react(w, mood, 4000, mood));
}
