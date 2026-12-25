# Warden dashboard: pixel-art design

Built 22 Dec 2026. Screenshots of every page (1280 px and 375 px) are in `docs/screens/`. Palette as data: `docs/design-tokens.json`.

## The idea in one line

Warden is a small pixel-art **receipt printer** sitting on a desk. Every invoice the AI clerk handles comes out of it as a printed receipt with a rubber stamp: **PAID**, **WAITING FOR YOU** or **REFUSED**. A refused receipt carries the real FAILED transaction that proves the vault said no.

Think of a 1990s point-of-sale terminal drawn as a 16-bit game sprite. It should look calm and well made, not neon, not "crypto". Absolutely no purple, no gradients, no glow, no rounded cards, no glassmorphism, and no generic icon sets.

## Pixel rules (these make or break the look)

- One pixel unit = **4 CSS px** (`--px: 4px`). Every sprite, border, shadow and gap is a whole number of units.
- Sprites are inline SVG drawn on an integer grid (`<rect x y width=1 height=1>` style, or `<path>` with only horizontal and vertical moves), `shape-rendering="crispEdges"`, scaled by whole numbers only. Any bitmap uses `image-rendering: pixelated`.
- No `border-radius` anywhere (one exception: the logo, see below). Corners are "notched": cut 1 unit off each corner with `clip-path` or by drawing the border as steps.
- Borders are 2 units thick in ink. Drop shadows are hard: offset 2 units down and right, no blur.
- Animation moves in whole units using `steps()`, never smooth easing. Under `prefers-reduced-motion: reduce`, all motion stops and receipts appear already printed.
- All text is real HTML text (never baked into images), so it stays readable, selectable and translatable.

## Palette: dark desk, paper documents, one accent (updated 22 Dec)

Two earlier palettes were dropped: the beige desk read as an office, and the bright "burrow" version read as a toy. This one is meant to be taken seriously by finance people: a near-black desk, documents on off-white paper, status colours that mean something, and a single green accent shared with the printer's screen.

| Token | Hex | Use |
|---|---|---|
| `--desk` | `#0D1117` | page background; shadows `#010409`; panels `#161B22`, lines `#30363D` |
| `--on-desk` | `#E6EDF3` | text on the desk; secondary `#9DA7B3` |
| `--accent` | `#5FE3A1` | the one accent: current nav key, focus ring, LCD text, "record intact" |
| `--paper` | `#F3F1EA` | receipts, cards, notices, file cards (text in ink) |
| `--ink` | `#14171C` | text on paper; secondary `#57606A` |
| `--body` | `#30363D` | printer casing (graphite) |
| `--lcd` | `#0B1F17` | printer screen, green text `#5FE3A1` |
| `--paid` | `#1A7F37` | PAID text; buttons `#238636` with white text |
| `--wait` | `#D29922` | amber; text form `#9A6700` |
| `--void` | `#CF222E` | REFUSED / VOID |

`main` sets `--soft` and `--lnk` for text on the desk; every paper surface resets them to ink, so contrast holds on both. No decorative pins, no per-section colours, no gradients.

## Type (bundle the files and commit them, with no CDN at runtime)

- **Pixelify Sans** (OFL) for headings, stamps, buttons and big numbers.
- **VT323** (OFL) for receipt bodies, tables and the LCD. Minimum size is 20px, because it reads small.
- The files live in `web/fonts/` with their OFL licence texts and load with `@font-face`. No npm dependency, nothing fetched at runtime.
- Hashes and addresses are VT323, shortened in the middle (`2ab76c0e8c…a38116`), with the full value in `title` and a copy button.

## Wardy, the mascot

Wardy is a **16×16 pixel mole** with slate-grey fur, light metal reading glasses, a pink snout and digging hands (`WARDY` in `sprites.js`; moods swap row 5 for brows and row 7 for eyes). He blinks, and reacts only to what the vault really did: happy on PAID, stern on REFUSED, thinking while a payment waits.

### Wardy roams

There is one Wardy per page (plus his face in the top bar). He starts on top of the printer; on other pages, in the free spot nearest the top right. Every 3 to 8 seconds he walks to a random free spot, at most 45 cells away, so a walk stays short and near where he was.

- **Blank space only.** The page is a grid of 16px cells. A cell is blocked if a line of text, a painted box (card, receipt, button, input, printer) or the menu's column is within 12px of it. He is 4×4 cells, and moves along a shortest path of free cells.
- **Pixel walk.** 4px steps, about 11 a second, on a timer. Two walking frames (`WARDY_FEET` in `sprites.js`), always facing front.
- **Out of the way.** The page is measured again when it changes or resizes; if something covers him, he jumps to the nearest free spot. No free spot: he isn't shown (usual on a phone). He is hidden from screen readers, and only his own pixels take clicks. Toasts, the top bar and the phone menu are drawn above him.
- **He stops** to react to a real vault event, while the tab is hidden, and always under `prefers-reduced-motion`.
- **Click him** and he stops and, at random, looks left, looks right, blinks two or three times, or digs a hole, goes down it and comes up out of another blank spot a few seconds later.
- Code: `web/js/roam-grid.js` (grid and paths, pure functions, tests in `app/test/roam.test.ts`) and `web/js/roam.js` (measuring, moving and the click reactions).
- **Everything about his walk, clicks and the hole, in depth: [WARDY.md](WARDY.md).**

## Logo

`web/brand/logo.svg`: Wardy's head from the sprite, no word, on a graphite `#30363D` square. Its corners are rounded (22% of the side), the only rounded corners in the project. One sprite pixel is one screen pixel at 16px, so the browser-tab icon stays sharp. It is used as the tab icon and, small, in the downloaded pages. After changing the sprite, run `node scripts/logo.mjs`.

## Layout

- Desktop: a sidebar down the left edge (see "Sidebar, tagline and background" below) and the page beside it, up to 1220px wide. Mobile (375px): the sidebar becomes a drawer opened from the menu button.
- Every page has one clear heading in Pixelify Sans and one line of plain-English explanation under it.

## Pages (map onto the existing routes in `web/js/pages.js`; keep every API call as it is)

1. **Printer** (`#/`, from `overview` + `inbox`)
   - The big printer sprite, at roughly 96×56 units. Its LCD shows: vault balance, today's spend against the daily limit (for example `180 / 500`), the per-invoice cap and the reserve, all read from the API.
   - Paper comes out of the slot as one continuous strip, with the newest receipt at the top. Each receipt shows: `WARDEN` in big dot-matrix letters, `AP CLERK · TESTNET`, date and time, supplier, invoice number, amount in USDC, destination chain, the stamp, a one-sentence reason, and transaction links (Stellar, plus the destination chain when it's cross-chain).
   - When a new invoice arrives (polling), the printer prints it: paper feeds out in steps (about 0.8s), then the stamp lands with a 2-frame thump. Each receipt prints only once, and nothing replays on page load.
   - A perforated tear line (dotted, with notches) separates the receipts. Clicking a receipt opens its detail view.
   - Empty state: the printer is idle, the LCD says `READY`, and one line points to the next step: "Play the sample invoices" (desktop app, sample setup) or connecting a mailbox on the Email page, or "try to trick it".
2. **Receipt detail** (`#/invoice/:id`, from `invoice`): one long receipt with everything — the extracted invoice fields, which rule decided it, the on-chain error number and sentence when refused, the attestation status for CCTP, and every tx link. Retry, Approve and Reject stay where they are today.
3. **Approvals** (`#/approvals`): waiting receipts lie on the desk. There are two pixel rubber stamps: **SIGN** (green) and **VOID** (red). Pressing one stamps the receipt, then calls the existing endpoint (keep the existing confirm-twice pattern). The decided history appears below as a small stack.
4. **Suppliers** (`#/suppliers`): an index-card box. Each supplier is a card showing their name, chain, address (shortened) and status. A new or changed payee shows a pixel hourglass, the cooling-off countdown, and **Activate** when it's allowed. **Cancel** plays a 3-frame tear-up animation, then calls the API. The chain is shown as a small text tag (`BASE`, `ARC`, `AVALANCHE`, …) with no chain logos.
5. **Rules** (`#/rules`): a paper notice pinned to the wall with 2 pixel pins, read from the chain: the daily limit, the per-invoice cap, the reserve, the approval threshold and the cooling-off period. Below it, the form to change them and the Emergency stop (see "Changing things from the dashboard" below).
6. **Book** (`#/audit`): a receipt book (a ledger). Each audit row is a stub with its hash. The **Check the book** button calls `/api/audit/verify`, then ticks each row in turn with a pixel check (or a red cross at the first broken link) and prints the head hash.
7. **Try to trick it** (`#/trick`): a paper-feed slot labelled `FEED A FAKE INVOICE`. The presets and the dry run stay as they are today. The result prints a VOID receipt with the contract error number and the real FAILED transaction link when it's recorded. The page never pays.

## Chain labels (W2.6, in the same pass)

Every receipt, card and detail view shows the supplier's chain, and links each transaction to that chain's own explorer, using `app/src/cctp/chains.ts` (served through the existing API; add a read-only field if it's missing, with a test).

## Accessibility and quality bar

- Keyboard: every action is reachable, with a 2-unit ink focus ring (no blue browser glow).
- `aria-live` announcements stay (the existing `#announce`).
- Phone at 375px: nothing scrolls sideways; receipts fill the width.
- No layout jump when polling refreshes.
- Nothing is loaded from the internet at runtime. Tested in Chromium (headless Chrome, and the desktop app's own Chromium); not yet tested in Firefox or Safari.

## Where things are

- `web/js/sprites.js`: every sprite as rows of palette letters, drawn to SVG rects (`sprite(rows)`).
- `web/js/wardy.js`: Wardy (16×16), moods `calm` (blinks), `happy`, `stern`, `thinking`, plus the click faces `blink`, `left`, `right` ([WARDY.md](WARDY.md)).
- `web/js/pages.js`: one function per page; `receipt()` draws the receipt used everywhere.
- `web/js/checks.js`: the vault's checks in the contract's order (`check_rules`), worked out from the vault's error number. Shown on receipts and on "Try to trick it", where the rows appear one by one. A test fails if the order stops matching the contract.
- `web/style.css`: tokens at the top. Pixel borders are box-shadows (`--b2`, `--b1`) so corners come out notched; `--sh2`/`--sh1` are the hard shadows.
- API additions for chain labels (W2.6): `chainName` on invoices, approvals and every transaction; `note` (the rule or reason) and `txs` on each invoice in `/api/invoices`. See `chainLabel()` in `app/src/web/views.ts` and `app/test/views.test.ts`.

## ASCII layer (paper only)

Pixel art is for objects (the printer, Wardy, icons, buttons). ASCII is for anything printed on paper: receipts, the printer slip and the Book.

- `web/js/ascii.js` holds everything. The big words (WARDEN, PAID, VOID, WAIT, HELD) are 5×5 dot-matrix letters built from `#`, like a receipt printer's big type.
- Every big word is `aria-hidden`. The real meaning always sits next to it as plain text, for example `[ REFUSED ]`, so screen readers and copy-paste get the words.
- Rules: `=` lines open and close a receipt, `-` lines split sections. TOTAL uses a dotted leader. The barcode is drawn from the payment hash.
- The LCD budget bar is text: `[####......]`.
- The waiting spinner cycles `| / - \`, and stops when reduced motion is on.
- Colours come from the stamp kind (`.s-paid`, `.s-refused` …), the same as the pixel stamps.

## Movement

Apart from Wardy's walk, only movement that tells you something: a new receipt feeds out of the printer and its stamp lands, Wardy reacts to a real outcome, a busy button shows a `| / - \` spinner, and the supplier cooling-off countdown ticks. All of it stops under `prefers-reduced-motion`.

## Files page (`#/files`)

Real files only, built from `data/warden.db` and the vault (`app/src/web/exports.ts`, tests in `app/test/exports.test.ts`):

| File | Route | What's in it |
|---|---|---|
| Payment report (.html, print to PDF) | `/api/files/report.html?days=7|30|90|365` or `?day=YYYY-MM-DD&tz=330` | totals, paid by supplier and chain, every refusal with its rule and proof link, rules in force, whether the log is intact and how to check it |
| Payments spreadsheet (.csv) | `/api/files/payments.csv?days=…` or `?day=…&tz=…` | one row per invoice |
| Supplier list (.csv) | `/api/files/suppliers.csv` | read live from the vault: active and cooling-off accounts |
| Audit log (.jsonl) | `/api/files/audit.jsonl` | raw hash-chained rows plus the hash rule |
| Proof for one receipt, printable (.html) | `/api/files/proof/:id.html` | "Download proof" on each receipt: the email as received, decisions, transaction links, log hashes |
| The same proof as data (.json) | `/api/files/proof/:id` | the same content, for scripts and auditors |

The two HTML files use **JetBrains Mono** (OFL, Regular and Bold, v2.304, in `web/fonts/`), not the pixel fonts: they are documents for accountants. Each is one self-contained file with the fonts and logo embedded, and nothing loaded from the internet. Ligatures are off, so hashes and emails show exactly the characters they contain. In print, table headers repeat and rows don't split across pages. CSV, JSONL and JSON stay plain data, with no font or logo.

**Period picker** (applies to the report and the spreadsheet): Today, One date (a date box, up to today), 7, 30 or 90 days, or Everything. A single day runs midnight to midnight in the reader's own time zone: the page sends `day` and `tz` (minutes ahead of UTC, India = 330), `oneDay()` in `exports.ts` turns them into a UTC window, and the report names the day and that window. One-day files are named after the day (`warden-report-day-2026-12-21.html`, `warden-payments-day-2026-12-21.csv`). A date that doesn't exist gets a 400. The report's "Blocked on-chain" count follows the period too.

Downloads go through `download()` in `api.js` (the session token is a header, so a plain link can't be used). CSV cells that start with `= + - @` are prefixed with `'`, because supplier names come from untrusted emails.

## Sidebar, tagline and background (22 Dec, evening)

- **Tagline** under WARDEN in the top bar: "The AI can be fooled. The vault can't." The printer page headline is now "Pays your suppliers. Refuses the fraudsters." so the two don't repeat.
- **Sidebar** (`nav.keys.sidebar` in `web/index.html`): every section, grouped as Daily work (Printer, Approvals, Suppliers, Ask Warden, Email), Records (Book, Files, Rules), Test it (Trick it) and Setup (Settings), each with a one-line hint. Ask Warden and Settings were added on 22 Dec at night, Email on 25 Dec. It sticks to the left edge under the top bar; the current page has a green bar and green label.
- **Menu button** (top left): on wide screens it folds the sidebar to a 76px icon strip and back, remembered in `localStorage` (`warden-nav`); on phones (≤760px) the sidebar is a drawer that slides in over the page, closes on Escape, on the dimmed backdrop, or when you pick a section. The old bottom tab bar is gone.
- **Background**: a faint ledger grid, 32px lines with a stronger line every 160px. No other decoration.
- `roam.js` blocks the sidebar's whole column on wide screens, and the drawer only while it's open.

## Changing things from the dashboard, and Ask Warden (22 Dec, night)

**One review step for every change.** The Rules form, the Add-a-supplier form and the chat all produce the same thing: a *draft* that the server checks (`app/src/human/changes.ts`) and keeps for 15 minutes under a random id. The page shows it as a review card: a table of what changes (now → after, tagged Stricter / Looser / New / Remove), when it takes effect, warnings, and the full rules afterwards. **Confirm and sign** is the only button that signs. Before it does, the server re-reads the vault and refuses if the rules or the supplier list changed since the review ("Review the change again"). Each draft can be used once. The vault takes the four rules as one change, so a change with anything looser in it waits as a whole, and the card says so; it also warns when confirming would cancel a change already cooling off. Loosening changes and new accounts need two clicks ("Sure? Sign it").

- **Rules** (`#/rules`): four boxes prefilled with today's values (Daily limit, Largest single payment, Ask me above, Always keep), each with a one-line explanation. Only edited boxes are sent. Checks: real amounts, under a billion, Ask me above ≤ Largest single payment ≤ Daily limit. A looser change cooling off shows an **Apply now** button once its timer reaches zero (replaces `npm run rules -- --apply`).
- **Suppliers** (`#/suppliers`): Name, Chain (Stellar plus the CCTP chains), Account address. The address must fit the chain (G… or C… on Stellar, a non-zero 0x… elsewhere) and not already be on the list. A second account for a supplier you already pay carries the "bank details changed" scam warning. Added names are remembered in `data/suppliers.json` (names only, never addresses) so the AI recognises their invoices.

**Settings** (`#/settings`): provider select (Anthropic, OpenAI, Gemini, DeepSeek, Mistral, xAI, Groq, OpenRouter), a password-type key box with Show/Hide, a link to where that provider issues keys, and **Connect**, which tests the key by listing the provider's models before saving it. When connected: provider, the key's last four characters, a model picker and Disconnect (deletes the key). Provider addresses are fixed in `app/src/ai/providers.ts`; the browser never talks to a provider (the page's CSP still only allows `connect-src 'self'`). Errors never repeat the key.

**Ask Warden** (`#/assistant`): a chat. Enter sends, Shift+Enter makes a new line; four starter prompts; New chat clears it. The AI answers in a fixed JSON shape, and `app/src/ai/assistant.ts` checks it before showing anything:

- every amount it proposes must appear in something the owner typed, otherwise it asks "What exact amount…?";
- "week", "month", "year" or "hour" in the owner's last message gets a "the vault counts per day" question;
- a supplier's name and address must be the owner's own text, and an 0x address needs its chain named;
- removal must match a supplier on the list (and asks which account if there are several);
- if the AI has any open question, no draft is offered;
- drafts then go through the same `changes.ts` checks as the forms.

Held drafts are written to the audit log (`assistant_held`). AI requests are capped at 12 a minute, chats at 20 messages of up to 2,000 characters.

With Anthropic, Warden uses the official SDK, defaults to `claude-opus-5-6` with structured output, and turns on server-side refusal fallbacks (`fallbacks: "default"`). Opus 5.6 needs an organisation with 30-day data retention; under zero data retention, pick another model in Settings.

## Email page and first-run setup (25 Dec)

- **Email** (`#/email`, optional): a notice saying whether live email is on, then "Connect a mailbox": provider select (Gmail, Yahoo, iCloud, Fastmail, Zoho, another provider), address, app password with Show/Hide, steps for making an app password at the chosen provider, and server settings for "another provider". **Test and turn on** signs in before saving anything; **Turn off** and **Disconnect and delete** appear once it is set up. Below, "Emails Warden received": each email and what became of it. Outlook and Microsoft 365 are not offered, because they allow only Microsoft's own sign-in.
- **First-run setup** (`web/setup.html`, `web/js/setup.js`, desktop app only): the same paper cards on the desk. Welcome, then two choices ("Try it with sample invoices", "Set it up with my own rules"), the rules form for the second, a checklist that ticks off each setup step as the chain confirms it (with "Try again" if a testnet service is slow), a card for connecting the AI while it runs, and "Warden is ready".
- **Settings** in the desktop app adds a "This computer" box: the data folder, where keys are kept, and "Open Warden's folder".

