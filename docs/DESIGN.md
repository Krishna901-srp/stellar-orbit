# Warden design system

Lively and friendly, so a judge enjoys poking at it, but every fun touch also
says something true about what the vault did. The reference is **ethereum.org**:
its real palette and shapes (pulled from its live stylesheet, Dec 2026), made
Warden's own with a shield mascot and rubber-stamp results. We copy no logos,
illustrations or text from ethereum.org.

This replaces the "ledger paper" look in `docs/architecture/interface-architect.md` §6.2
(changed on request: lively, fun, ethereum.org as reference). Everything else
in that section still applies: no web fonts, strict CSP, text-only email.

- Stylesheet (single source of truth): [`web/style.css`](../web/style.css)
- Tokens as JSON (generated from the CSS): [`docs/design-tokens.json`](design-tokens.json)
- Living preview: `web/design-preview.html` (served by the dashboard at `/design-preview.html`)

## What we took from ethereum.org, and why

| ethereum.org | Warden | Why |
|---|---|---|
| Violet primary `hsl(263 75% 51%)` | Brand, links, main buttons | Friendly, recognisably "web3", 7.1:1 on white |
| Blue / pink / teal accents | Blue = cross-chain, pink = attack, teal = paid | Accents get a meaning instead of being decoration |
| Softly tinted section gradients (5–40% colour mixes) | Faint violet/teal/pink blobs behind the page; tinted stat cards | Lively without busy backgrounds |
| Big rounded cards (`radius-4xl` = 2rem) | Hero 2rem, cards 1.5rem, pills for buttons | Soft, approachable |
| Hard offset shadow in `primary-low-contrast` | `--shadow-pop`: 4 px offset, doubles on hover; buttons press in on click | The playful "sticker" feel; also a clear hover state |
| Inter + IBM Plex Mono | Same names in the font stack, but **no web fonts** | The dashboard runs offline on a Pi under a strict CSP; system fonts take over when Inter is not installed |
| Light and dark themes | Both, from `prefers-color-scheme` | Judges use both |

## Warden's own pieces

- **Wardy, the shield mascot** (`web/js/wardy.js`). Calm while working,
  **happy** (turns teal) when a supplier is paid, **stern** (turns pink, frowns,
  shakes once) when the vault refuses a scam. It reacts to real outcomes only.
- **Rubber stamps** for results: PAID, PAID ON BASE, WAITING FOR YOU, COOLING
  OFF, REFUSED, HELD. Each is icon + word + colour, tilted like an inked stamp.
  A refusal "thunks" in with a bounce.
- **"Blocked by your rule"** callouts quote the user's own rule first, then the
  contract error code in small print.
- **Untrusted email** is always shown in a dashed, monospaced box labelled
  "untrusted, shown as plain text".

## Colour meanings (never colour alone)

| Role | Light | Dark | Used for |
|---|---|---|---|
| `--primary` | violet-600 | violet-400 | brand, links, buttons |
| `--paid` | teal-700 (24% L) | teal-400 | PAID, success |
| `--bridge` | blue-700 | blue-400 | cross-chain via Circle |
| `--waiting` | amber-800 on amber-100 | amber-400 | needs you, cooling off |
| `--refused` | red-700 | red-400 | refused by the vault |
| `--attack` | pink-700 (35% L) | pink-400 | scam flags, the trick box |

Teal-700 and pink-700 were darkened from ethereum.org's values (28% → 24%,
39% → 35% lightness) so small stamp text passes 4.5:1. In dark mode, text on
solid buttons switches to near-black (`--on-color`) because the light accents
are too bright for white text.

**Checked contrast (WCAG AA, 4.5:1):** every text pair passes in both themes;
the lowest is attack on attack-soft at 5.3:1.

## Type, space, shape, motion

- Type scale: 12 / 14 / 16 / 20 / 28 / 40 / fluid 36–60 px. Headings 800 with
  tight tracking; money in tabular numbers; hashes and addresses in mono.
- Space: 4 px scale (`--s1`…`--s8`).
- Radius: 8 / 16 / 24 / 32 px and pills.
- Motion: stamp bounce 420 ms, slide-in 300–500 ms, mascot bob 4 s. All of it
  stops under `prefers-reduced-motion`.

## Rules for building pages

1. No `innerHTML` with data and no inline `style=""` or `<script>` (the CSP
   forbids them). Build DOM nodes; set sizes through `element.style`.
2. Every on-chain claim gets a link to stellar.expert or Basescan.
3. Say "supplier", "invoice", "approve", "refused by the vault"; not
   "allowlist" or "destination".
4. Avoid generic AI-dashboard looks: no glassmorphism, no neon glows, no
   gradient text, no particles. Gradients stay faint tints with a meaning.
