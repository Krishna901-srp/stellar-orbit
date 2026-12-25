# Warden: architecture

How Warden is built today (25 Dec 2026). The original design of 20 Dec, its five architect files and the critic's review are in [`docs/architecture/`](architecture/); this file replaced that plan, and git history has the old version. Where the two differ, the code and this file are right.

Warden pays supplier invoices in USDC from a Stellar smart contract, the **vault**, that checks every payment against the owner's rules. The app reads invoices and *attempts* payments; the vault decides. A refused attempt can be landed on-chain as a FAILED transaction carrying the rule's error number.

---

## 1. Diagram

```
 demo inbox (fixtures/)   "Try to trick it" (dashboard)   live email (optional, IMAP)
          │                         │ dry run, or a FAILED tx      │ AI or fixed rules read it
          ▼                         ▼                               ▼
 ┌────────────────────────── app (Node 22, TypeScript, no build step) ──────────────────────────┐
 │ agent/   extract ─▶ payees (labels from the chain) ─▶ planner ─▶ vault.check (free dry run)    │
 │          orders.ts: purchase-order check before any pay/propose                                │
 │ xray/    what's unusual about this invoice (account, amount, sender, number, pressure words)  │
 │ stellar/ vault.ts (agent key) · tx.ts · refused.ts (FAILED-tx proof) · errors.ts               │
 │ cctp/    chains.ts (7 destinations) · iris.ts (attestation + forward, 5-min timeout) · evm.ts  │
 │ human/   owner.ts (the only code with the owner key) · changes.ts (review drafts) ·            │
 │          anchor.ts (audit hash on Stellar) · rotate.ts (replace the AI's key)                  │
 │ ai/      providers.ts (8 providers, bring your own key) · assistant.ts (Ask Warden) ·          │
 │          settings.ts (data/ai.json)                                                            │
 │ mail/    runner.ts (every 20 s) · reader.ts (AI reader) · confirm.ts (ask the supplier) · ...  │
 │ audit/   db.ts: node:sqlite, hash-chained audit_log                                            │
 │ web/     server.ts (dashboard API) · exports.ts (files) · firstrun.ts (setup screen) · trick.ts│
 │ public/  read-only public page (separate program)        ops/  setup, demo, proof, renew       │
 └───────────────┬──────────────────────────────────────────────────────────┬────────────────────┘
                 │ agent key: check, pay, propose                            │ owner key: approve, reject,
                 ▼                                                           ▼ rules, suppliers, pause...
   ┌──────────────────── Warden vault (Soroban contract, Stellar testnet) ───────────────────┐
   │ rules · allow-list + cooling-off · paid-invoice book (max 400) · proposals · daily spend  │
   └───────────┬──────────────────────────────────────────────┬──────────────────────────────┘
               │ USDC transfer                                │ deposit_for_burn (Circle CCTP V2)
               ▼                                              ▼
       supplier on Stellar                 Circle attests and forwards ──▶ USDC minted to the supplier on
                                           Base, Ethereum, Avalanche, OP, Polygon, Unichain or Arc (testnets)
```

The same app runs four ways: the command line (`npm start` and friends), the browser dashboard (`npm run dashboard`), the desktop app (§10), and the inbox reader (`npm run inbox`). They share the code above.

## 2. Components

| Component | Where | Job |
|---|---|---|
| Vault contract | `contracts/vault/` | Holds the USDC, enforces every rule, the only place money moves. 45 tests. The prebuilt `warden_vault.wasm` and its sha256 are committed. |
| Agent | `app/src/agent/` | Reads an invoice, matches the payee against the chain's allow-list, plans pay / propose / refuse, checks the purchase order. Never decides what is allowed, and never imports `human/` (a test enforces it). |
| X-ray | `app/src/xray/` | Compares the invoice with what Warden already knows about the supplier. Explains; never decides. |
| Chain clients | `app/src/stellar/`, `app/src/cctp/` | Typed vault calls, sending and polling transactions, the FAILED-tx proof, Circle attestation and destination-chain mint checks. |
| Owner | `app/src/human/` | The only code that loads the owner key. Every dashboard change goes through `changes.ts` (a reviewed draft) before `owner.ts` signs it. |
| Rules text | `app/src/rules/` | English → rules (`npm run rules`) and rules → English sentences. |
| AI | `app/src/ai/` | The owner's own AI key; the Ask Warden chat and its guardrails. |
| Mail | `app/src/mail/` | Live email: IMAP reading, the AI reader, limits, confirm-by-email over SMTP. |
| Audit | `app/src/audit/db.ts` | SQLite (`node:sqlite`), append-only, hash-chained. |
| Dashboard | `app/src/web/`, `web/` | Plain HTML, CSS and ES modules; no framework, no build. Look and feel: [DESIGN.md](DESIGN.md). |
| Public page | `app/src/public/` | Read-only receipts for live email; no keys, read-only database. |
| Operations | `app/src/ops/`, `scripts/` | Setup, the demo, proof, storage renewal, key rotation; shared by the command line and the desktop app. |
| Desktop | `desktop/` | Electron wrapper around the same code (§10). |

## 3. Contract interface

| Function | Caller | Notes |
|---|---|---|
| `__constructor(admin, agent, token, cctp, rules, timelock_secs)` | deployer | |
| `pay(dest, amount, invoice, memo) -> u64` | agent | amount at or under the approval threshold |
| `propose(dest, amount, invoice, memo) -> u64` | agent | amount over the threshold; waits for the owner |
| `check(dest, amount, invoice) -> Result<(), Error>` | anyone | dry run of every rule |
| `approve(id)`, `reject(id)` | owner | approve re-checks every rule, including the duplicate check |
| `queue_allow(dest, label) -> eta`, `apply_allow(dest)`, `remove_allow(dest)` | owner | cooling-off between queue and apply; remove also cancels a pending payee |
| `set_rules(rules) -> eta`, `apply_rules()` | owner | stricter applies at once (eta 0); anything looser waits out the cooling-off as a whole |
| `set_cctp`, `set_paused`, `set_agent`, `withdraw` | owner | `set_cctp` changes at once; it cannot change where money goes |
| `get_rules`, `get_pending_rules`, `get_allowlist`, `get_pending_allow`, `get_proposal`, `spent_in_period`, `invoice_paid`, `invoice_count`, `is_paused`, `get_admin`, `get_agent`, `get_timelock`, `get_cctp` | anyone | views |

`Destination = Stellar(Address) | Cctp(u32 domain, BytesN<32> recipient)`. Amounts are i128 with 7 decimals; the minimum payment is 1 USDC; Circle's fee cap (`max_fee`) is 0.06 USDC.

Check order (`check_rules` in `lib.rs`): paused 2 → amount 3 → invoice number 20 → already paid 18 → invoice book full 21 → [cross-chain: domain 16, whole steps 15] → allow-list (19 while cooling off, else 4) → per-payment cap 5 → daily limit 6 → minimum balance 7 → approval threshold 8 (`pay`, `check`) or 17 (`propose`). The dashboard's list of checks (`web/js/checks.js`) follows this order, and a test fails if they drift apart. The full list of codes is in the README.

## 4. How an invoice is handled

```
for each message (demo inbox, live email, or "Try to trick it"):
  inv    = extract(message)                    # demo: fixed rules; live email: the owner's AI, or fixed rules
  payee  = match inv.payTo against the ON-CHAIN allow-list and pending list
  slug   = the payee's label slug ("ACME:Acme Supplies" → ACME); unknown account → "?"
  key    = slug + "/" + normalised invoice number      # e.g. ACME/1003R8; the as-written number is shown
  xray   = findings: bank details changed, account of another supplier, unknown supplier, lookalike
           sender domain, unusual amount, instructions or pressure in the email
  amount = invoice amount (+ Circle's max_fee on cross-chain, rounded up)   # supplier receives it in full
  verdict = vault.check(dest, amount, key)     # the vault decides
  attempt = allowed → pay | #8 → propose | account of another supplier → propose | other code → refused
  orders: before pay/propose, the invoice must match a received purchase order (fixtures/orders.json)
          within its amount; otherwise HELD, nothing sent
  refused (+ PROVE_REFUSALS=1, or "Record the refusal on-chain") → refused.ts lands a FAILED tx and reads
          the error back from the chain; verified = (chain code == simulated code)
  cross-chain → poll Circle until attested and forwarded (5-min timeout) → record the destination mint tx
  audit.append(everything above, with explorer links)
  new account for a known supplier → optionally ask the supplier at the owner's address on file (§7)
```

Repeat protection: an attempt-level idempotency key, so a resent invoice really reaches the vault and fails with #18, and a payee still cooling off fails with #19. One open proposal per invoice (a unique index).

## 5. Dashboard API

`createDashboard()` in `app/src/web/server.ts` is the whole API as a function (method, URL, body → reply), with no network in it. `npm run dashboard` wraps it in `node:http` on 127.0.0.1 (port 4402): every `/api` request needs the session token printed at startup (compared in constant time), every request must name this host (stops DNS rebinding), every POST must be JSON (stops cross-site form posts), and every page has a strict CSP. The desktop app calls the same function from its `warden://` scheme (§10).

| Area | Routes |
|---|---|
| State and receipts | `GET /api/state`, `/api/invoices`, `/api/invoices/:id` |
| Approvals | `GET /api/approvals`, `POST /api/approvals/:id/approve\|reject` |
| Vault | `POST /api/vault/pause\|resume` (Emergency stop) |
| Suppliers | `GET /api/payees`, `POST /api/payees/apply\|remove` |
| Rules | `GET /api/rules`, `POST /api/rules/apply` |
| Reviewed changes | `POST /api/changes/rules`, `/api/changes/supplier`, `/api/changes/supplier-email`, `/api/changes/remove-account`, `/api/changes/:id/confirm\|cancel` |
| Ask Warden and AI | `POST /api/assistant`; `GET /api/ai`, `/api/ai/models`; `POST /api/ai/connect`, `/api/ai/model`, `/api/ai/forget` |
| Email | `GET /api/email`; `POST /api/email/test\|save`, `/api/email/on`, `/api/email/off` |
| Book | `GET /api/audit`, `/api/audit/verify`, `/api/audit/anchor`; `POST /api/audit/anchor` |
| Files | `GET /api/files`, `/api/files/report.html`, `/api/files/payments.csv`, `/api/files/suppliers.csv`, `/api/files/audit.jsonl`, `/api/files/proof/:id(.html)` |
| Try to trick it | `GET /api/trick/presets`; `POST /api/trick` (dry run), `/api/trick/:id/record` (FAILED tx only, rate-limited) |
| First run (desktop) | `GET /api/setup`; `POST /api/setup/start`, `/api/setup/ai`, `/api/setup/finish` (`app/src/web/firstrun.ts`) |
| Desktop only | `GET /api/desktop`; `POST /api/desktop/demo`, `/api/desktop/open-folder` (`desktop/main.ts`) |

**Every owner change is a reviewed draft.** The Rules form, the Add-a-supplier form and Ask Warden all create a draft through `changes.ts`, kept for 15 minutes under a random id and usable once. Confirm re-reads the vault and refuses if anything changed since the review; only then does `owner.ts` sign. The page polls `GET /api/state` every 5 seconds.

## 6. Database (`data/warden.db`, gitignored, folder readable only by the owner)

Tables: `meta`, `messages` (source `fixture | pasted | trick | email`), `invoices` (status `new | paid | bridging | waiting_approval | refused | rejected | expired | held | error`), `actions` (attempt-level idempotency key; one open proposal per invoice), `chain_txs` (`verified` = code read back from the chain), `approvals` (channel `dashboard | cli | demo-script`), `order_uses`, `mail_log`, `confirmations`, `supplier_contacts`, `approved_seen`, `audit_log` (hash chain `prev_hash → hash`; UPDATE and DELETE are blocked by triggers).

## 7. AI and email

- **Ask Warden** (`ai/assistant.ts`) turns the owner's words into clarifying questions or one draft change. Enforced in code, not left to the model: every amount and address in a draft must appear in what the owner typed; "per week/month" is asked back (the vault counts per day); an 0x address needs its chain named; no draft while a question is open; drafts go through the same `changes.ts` checks as the forms. It cannot pay, approve, withdraw or skip the cooling-off. Limits: 12 AI requests a minute, 20 messages of up to 2,000 characters per chat.
- **Providers** (`ai/providers.ts`): Anthropic (through `@anthropic-ai/sdk`, default `claude-opus-5-6` with server-side refusal fallbacks), OpenAI, Google Gemini, DeepSeek, Mistral, xAI, Groq and OpenRouter. Provider addresses are fixed in code; the browser never talks to a provider. The key is in `data/ai.json` (mode 600; sealed in the desktop app) and only its last four characters are ever shown.
- **Live email** (optional, off by default): `mail/runner.ts` reads the inbox and Spam every 20 seconds, read-only, holding only the agent key. `mail/reader.ts` lets the owner's AI copy out invoice fields (no tools, no keys); without a key, fixed rules read the email. Limits: 5 emails an hour per sender, 120 an hour in all, 200 a day to the AI, 30 recorded refusals an hour. Setup: [LIVE-EMAIL.md](LIVE-EMAIL.md).
- **Confirm by email** (`mail/confirm.ts`): for a new account on a known supplier, Warden emails a 6-digit code to the address the owner put on file (never one from the email), at most once a day per supplier, valid 48 hours, locked after 5 wrong codes. The answer only informs the owner.
- **Public page** (`npm run public`, port 4403): a separate read-only program with a fixed list of paths, the database opened read-only, no keys, addresses masked and emails cut to 400 characters. It is put on the internet only by a tunnel started by hand; the dashboard never is.

## 8. Security model (plain English)

- **Two keys.** The AI's key can only ask the vault to pay or propose. The owner's key approves, adds and removes suppliers, changes rules, pauses, withdraws and replaces the AI's key. The agent code cannot load the owner key.
- **The vault is the referee.** Approved supplier, cooling-off over, not paid before, under the per-payment cap, under the daily limit, minimum balance kept, and owner approval above the threshold, all checked on-chain. A fooled AI still gets a public refusal.
- **New or changed bank details wait** (1 minute in the demo, 24 hours in real use) and the owner can cancel during the wait. Loosening any rule waits too, so a stolen owner session can't loosen and pay at the same moment.
- **The AI can't change the rules or the supplier list.** The leaked-key demo step proves the chain rejects it.
- **A stolen AI key** can at worst pay approved suppliers, within the limits, for invoice numbers not yet paid. The 400-entry invoice book and the 1 USDC minimum stop it from locking the vault, and `npm run rotate-key` replaces it.
- **Incident response:** Emergency stop on the Rules page (`set_paused`), `npm run rotate-key` (`set_agent`), and the audit log's latest hash stored on the owner's Stellar account (`human/anchor.ts`), which "Check the book" compares against.
- **Approvals show the vault's own label and the full account**, never the sender's name from the email.
- **Honest limits:** the demo's invoice reader is fixed rules standing in for a fooled AI; in the demo one machine holds both keys, so whoever controls it (or the dashboard token) can approve; the purchase-order check is app code that a stolen AI key could skip; a fraudster who invents a new invoice number isn't stopped by the duplicate rule (the supplier list and cooling-off are the real stops); the daily limit counts fixed UTC days, so up to twice the limit can be spent across midnight; the contract is unaudited; testnet only.

## 9. Repository, setup and CI

- `npm start` = `setup` (fresh testnet keys via Friendbot → XLM→USDC swap on the testnet DEX → deploy the committed WASM with the JS SDK → fund 500 USDC → queue the demo supplier on Stellar, Base Sepolia and Arc → wait out the 1-minute cooling-off → apply) → `demo` (9 steps) → dashboard. Re-runs skip finished steps; a reset testnet is noticed and a new vault deployed. Judges need no Rust and no Stellar CLI.
- Demo rules: 500 USDC a day, at most 400 per payment, owner approval above 100, keep 100 in the vault, 1-minute cooling-off. Vault funding: 500 USDC.
- `npm run verify` checks the published proof (`proof/latest.json`, [PROOF.md](PROOF.md)) with no keys, falling back to the saved raw records once public RPC has dropped the error details (about 7 days).
- CI (`.github/workflows/ci.yml`): contract tests in Rust plus a check that the committed WASM matches its sha256; app typecheck and offline tests on Node 22.18, 22.x, 24.x and the latest. Node 22.18 is the oldest that runs TypeScript and `node:sqlite` without flags.
- `.github/workflows/desktop.yml`: the desktop installers (§10).

## 10. Desktop app (25 Dec)

The desktop app is a second way to run the same code, added alongside the command line and the browser dashboard; neither changed for users.

```
Electron main process (desktop/dist/main.mjs, one esbuild bundle of desktop/main.ts + app/src)
  ├─ protocol warden://app ── static files from web/ ──────────────┐
  │                        └─ /api/* → createDashboard().handle()  │  no TCP port: other programs
  │                                    createFirstRun().handle()   │  on the computer can't reach it
  ├─ InboxRunner (app/src/mail/runner.ts), only when Email is on   │
  └─ key store (safeStorage) → sealed warden.env and data/ai.json  │
Renderer: sandboxed window, no Node, no navigation away, no pop-ups ┘
```

- **One request handler, two front doors.** The desktop app calls `createDashboard()` from its `warden://` scheme handler, where no token is needed because nothing outside the app can send it requests.
- **First run.** With no finished vault, `/` serves `web/setup.html`. Its routes (`app/src/web/firstrun.ts`) run the same `runSetup()` as `npm run setup` (`app/src/ops/setup.ts`) in the background and report each step for the checklist. "Sample invoices" mode uses the demo rules and a 1-minute cooling-off and adds Acme; "own rules" mode uses the owner's limits and 24 hours. The mode is saved in `state.json`, and `runDemo()` (`app/src/ops/demo.ts`) refuses to play sample invoices on an own-rules vault.
- **Secrets.** `config.ts` has one place that reads and writes secret files. In the app it is given a codec backed by Electron's `safeStorage`: files are written as `WARDEN-SEALED-1` plus the encrypted text, decrypted once at start and kept in memory. Where Linux has no key store, files stay plain with mode 600, and Settings says so. The command line never sees sealed files (it uses `.env` in the repo).
- **Data folder.** Electron's per-user folder (`~/.config/Warden`, `%APPDATA%\Warden`, `~/Library/Application Support/Warden`) holds `warden.env`, `data/` and `warden.log`, which never contains secrets. `WARDEN_HOME` overrides it, for tests.
- **Email.** The Email page's routes save the mailbox settings through the same secret store; in the app they also start or stop the `InboxRunner`, the same loop as `npm run inbox`.
- **Packaging.** `npm run desktop:dist` bundles and minifies the main process (no `node_modules` shipped; the dashboard's command-line entry point is compiled out) and packs `web/`, `fixtures/` and the vault's WASM into the app, with only Chromium's English strings. Output: an AppImage on Linux (zstd runtime, which starts fast and needs no libfuse2), a per-user NSIS installer on Windows, a dmg and a zip on macOS (ad-hoc signed; no Apple certificate yet). `.github/workflows/desktop.yml` builds all of them when a `v*` tag is pushed and attaches them, with SHA-256 files, to a draft release; `install.sh` and `install.ps1` install the latest published one with one command. v0.1.0 was published on 25 Dec.
