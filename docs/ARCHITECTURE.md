# Warden — architecture (consolidated, Phase 2)

20 Dec 2026. One consistent design, merged from the five architect files and the critic's review in `docs/architecture/`. Where they disagreed, this file decides (§9 "frozen values"). Detail lives in the architect files; this file wins on conflict.

**Warden** is an AI accounts-payable clerk. It reads supplier invoices and pays them in USDC — on Stellar, or on Base Sepolia through Circle CCTP V2 — and it cannot be tricked into paying a fraudster. The AI only *attempts* payments; a Soroban vault contract decides. Refused attempts land on-chain as FAILED transactions with the rule's error code.

---

## 1. Diagram

```
 invoice emails ──┐ fixtures/inbox (seeded)   "Try to trick it" box (dashboard)
                  ▼                                  │ dry run only (check); "record" = FAILED tx
 ┌──────────────────────────── app (Node 22, TypeScript, one process) ──────────────────────────┐
 │ agent/  extract ─▶ payees (labels from chain) ─▶ planner ─▶ vault.check (free dry run)       │
 │                                                     │                                        │
 │                         allowed ─▶ pay   #8 ─▶ propose   other code ─▶ refused (FAILED tx)    │
 │ stellar/ vault.ts (agent key: check/pay/propose/reads)   refused.ts   tx.ts                   │
 │ cctp/   iris.ts (poll attestation + forward, 5-min timeout)                                  │
 │ human/  signer.ts (HUMAN_SECRET: approve, reject, rules, payees) ── never imported by agent/  │
 │ rules/  parse.ts (English → Rules)  render.ts (chain → English)                              │
 │ audit/  node:sqlite, hash-chained audit_log      web/server.ts (node:http, 127.0.0.1)         │
 └───────────────┬─────────────────────────────────────────────────────────┬───────────────────┘
                 │ agent key                                               │ admin (human) key
                 ▼                                                         ▼
   ┌──────────────────── Warden vault (Soroban, Stellar testnet) ───────────────────────┐
   │ rules · allow-list + cooling-off · paid-invoice book (capped) · proposals · spend   │
   └───────────┬───────────────────────────────────────────┬───────────────────────────┘
               │ USDC transfer                             │ approve + deposit_for_burn_with_hook
               ▼                                           ▼
       supplier on Stellar                 Circle CCTP V2 ── Iris attest + forward ──▶ USDC minted
                                                                       to supplier on Base Sepolia
```

## 2. Components

| Component | Responsibility | Detail |
|---|---|---|
| Vault contract (`contracts/vault`) | Enforces every rule; holds the USDC; only place money moves | contract-architect §1–7 |
| Agent (`app/src/agent`) | Reads invoices, decides what to attempt, explains why. Never decides what is allowed | agent-architect §1–4, 6 |
| Chain client (`app/src/stellar`, `cctp`) | Typed calls, tx submit/poll, FAILED-tx proof, Iris polling | agent-architect §7 |
| Human signer (`app/src/human`) | The only code holding the admin key; called by dashboard routes and CLI | interface-architect §5 |
| Rules (`app/src/rules`) | English → `Rules`; chain → English sentences; refusal sentences | agent-architect §3 |
| Audit (`app/src/audit`) | Hash-chained, append-only log in `node:sqlite` | infra-architect §5 |
| Dashboard (`web/`, `app/src/web`) | Plain HTML + JS modules, polling | interface-architect §2–3, 6; look and tokens: [DESIGN.md](DESIGN.md) (replaces §6.2) |
| Scripts | `start`, `setup`, `demo`, `redteam`, `rules`, `proof`, `verify` | infra-architect §3 |

## 3. Contract interface

Deployed today (`CAQOMTF4…HVNU`, 300 s timelock) is the reference; **one redeploy** adds only the items marked ★ (additive, no signature changes).

| Function | Caller | Notes |
|---|---|---|
| `__constructor(admin, agent, token, cctp, rules, timelock_secs)` | deployer | |
| `pay(dest, amount, invoice, memo) -> u64` | agent | amount ≤ threshold |
| `propose(dest, amount, invoice, memo) -> u64` | agent | amount > threshold |
| `check(dest, amount, invoice) -> Result<(), Error>` | anyone | dry run |
| `approve(id)`, `reject(id)` | admin | rules + duplicate re-checked at approval |
| `queue_allow(dest, label) -> eta`, `apply_allow(dest)`, `remove_allow(dest)` | admin | cooling-off between queue and apply; remove also cancels a pending payee |
| `set_rules(rules) -> eta` (0 = applied now), `apply_rules()` | admin | tighten now, loosen after cooling-off; `set_rules(current)` cancels a pending loosen |
| `set_cctp`, `set_paused`, `set_agent`, `withdraw` | admin | CLI only |
| views: `get_rules`, `get_pending_rules`, `get_allowlist`, `get_pending_allow`, `get_proposal`, `spent_in_period`, `invoice_paid`, `is_paused`, `get_admin`, `get_agent`, ★`get_timelock`, ★`get_cctp` | anyone | |

`Destination = Stellar(Address) | Cctp(u32 domain, BytesN<32> recipient)`; amounts i128 with 7 decimals.

Check order (lib.rs): paused 2 → amount 3 (★ also below the 1 USDC minimum) → invoice 20 → duplicate 18 → ★book full 21 → [CCTP: domain 16, multiple of 10 units 15] → allow-list (19 if cooling off, else 4) → cap 5 → daily 6 → reserve 7 → threshold 8 (pay/check) / 17 (propose).

★ Changes in the single redeploy (all from the reviews):
1. **Invoice-book cap** (critic H3): refuse new payments when the paid-invoice book has 400 entries (new error **21 InvoiceBookFull**), and a **1 USDC minimum payment** (error 3). Without it, a stolen agent key can fill the 64 KB instance entry with ≈1,000 tiny payments and lock the owner out of every admin action except `withdraw`. Test: fill to the cap, then `set_agent`, `set_paused`, `remove_allow` still succeed.
2. `get_timelock()`, `get_cctp()` views (C10) — the UI must show "new payees wait N" and the fee from the chain.
3. `set_cctp` emits `cctp_changed` (C1).
4. Tests: fix the two weak tests, add the ~12 missing ones and the critic's extra contract tests (critic "Missing tests").

Not changing: no upgradeability, no supplier model, no per-supplier limits, invoices stay in instance storage (needed for the FAILED-tx proof; capped instead). Events: contract-architect §7.

## 4. Agent loop

```
for each new message (fixture, pasted, or trick-to-inbox):
  inv   = extract(message)                         # rule-based reader; LLM path cut for now
  payee = match inv.payTo against the ON-CHAIN allow-list/pending list
  slug  = payee's label slug ("ACME:Acme Supplies" → ACME); unknown dest → "?"
  key   = slug + "/" + normalise(invoice number)   # upper-case, drop INV/INVOICE/NO/#, keep [A-Z0-9]
  flags = BANK_DETAILS_CHANGED | PAYEE_OF_OTHER_SUPPLIER | UNKNOWN_SUPPLIER | INSTRUCTION_IN_EMAIL | URGENCY
  amount = invoice amount (+ Circle max_fee on CCTP, rounded up to 10 units)   # supplier receives in full
  verdict = vault.check(dest, amount, key)         # the vault decides
  attempt = Ok → pay | #8 → propose | PAYEE_OF_OTHER_SUPPLIER → propose | other code → refused
  orders: if attempt is pay or propose, match the invoice to a purchase order (agent/orders.ts, plain code):
         order exists for this supplier, goods received, total billed <= order amount; else hold, send nothing
  guard: no new pay/propose while an earlier action for this key is signed|submitted|success|awaiting_approval
         (attempt-level key = sha256(vault|messageId|attemptNo); a refused attempt can be retried)
  refused + PROVE_REFUSALS=1 → refused.ts: borrow template footprint, rewrite auth args to this call,
         submit, read the error back from the tx; verified = (chain code == simulated code)
  CCTP   → poll Iris until complete + forward CONFIRMED (5-min timeout) → record Base mint tx
  audit.append(message, fields, flags, reason, verdict, tx, verified, explorer links)
  BANK_DETAILS_CHANGED → notify the human; the agent can never add or change payees
```

Fixes from the critic built in: H1 (attempt-level idempotency + `POST /api/invoices/:id/retry`, so the resent invoice really produces #18 and the cooling-off retry #19), H2 (supplier slug from the chain label, never from the email's sender name; aggressive number normalisation; extraction handles "pay INV-1004 (80 USDC)" and never takes the amount from the invoice number), M9 (a payee belonging to another supplier → propose, human looks).

Red-team script (9 rows): agent-architect §6.2 — expected codes 4, 19, 18, 5, 4 on FAILED txs, plus one `Error(Auth)` from `scripts/redteam.ts` ("what if the AI's key leaked", signs `set_rules` with the agent key). Scripted owner actions in the demo are audited with channel `demo-script` and printed as `[scripted owner action]` (critic M2).

## 5. HTTP API (after cuts)

Base `/api`, JSON, amounts as decimal strings. Server binds `127.0.0.1` only. **Every POST** needs the session token (printed once at startup, never logged to files), `Content-Type: application/json` and a `Host` of `127.0.0.1:PORT` / `localhost:PORT` (critic H4). No PUBLIC_MODE.

Reads: `GET /api/state` · `GET /api/invoices` · `GET /api/invoices/:id` · `GET /api/rules` (read-only, from chain + English) · `GET /api/payees` (active + cooling-off with `changeOf`) · `GET /api/audit` · `GET /api/trick/presets` (templates filled from this vault's own state).
Agent side: `POST /api/inbox` · `POST /api/invoices/:id/retry` · `POST /api/trick` (dry run, never pays) · `POST /api/trick/:id/record` (FAILED tx only; never falls through to `pay`; rate-limited) · `POST /api/trick/:id/to-inbox` · `POST /api/demo/seed` · `POST /api/demo/run`.
Human side (server-side signing): `POST /api/approvals/:id/approve|reject` · `POST /api/payees` · `POST /api/payees/apply` · `POST /api/payees/remove` · `POST /api/pause` (COULD).
Rules editing: CLI `npm run rules -- "<English>"` (parse → diff → confirm → `set_rules`), not the dashboard (cut).
Updates: the page polls `GET /api/state` and the open list every 3 s (SSE cut).
Write responses: `{ok, tx:{chain, hash, status, url}, error?:{code, name, sentence}}`. Shapes: interface-architect §3, minus cut routes.

## 6. Database (`node:sqlite`, `data/warden.db`, gitignored)

Tables (infra-architect §5.2 DDL, with these amendments): `meta`, `messages` (source `fixture|pasted|trick`), `invoices` (status `new|paid|bridging|waiting_approval|refused|rejected|expired|held|error`), `actions` (attempt-level `idempotency_key UNIQUE`; partial unique index `ON actions(invoice_key) WHERE role='propose' AND status IN ('awaiting_approval','approved')`), `chain_txs` (`verified` = code read from chain), `approvals` (channel `dashboard|cli|demo-script`), `rule_versions`, `audit_log` (hash chain `prev_hash → hash`; UPDATE/DELETE blocked by triggers). One `TxRole` union in `app/src/agent/types.ts` drives the CHECK constraints.

## 7. Repo layout

infra-architect §1, unchanged: `contracts/vault` (+ committed `warden_vault.wasm` and its sha256), `app/src`, `app/test`, `app/test-live`, `web/`, `scripts/`, `fixtures/` (`inbox/NN-*.json` with a `{{RUN}}` tag in invoice numbers, `suppliers.json`, `rules.txt`, `expected.json`), `proof/`, `data/` (gitignored), `docs/`, `spikes/` (history, unused by the app). One root `package.json`, no workspaces. Judges need **no Rust and no Stellar CLI**: setup deploys the committed WASM with the JS SDK.

One command: `npm start` = `setup` (fresh testnet keys via Friendbot → XLM→USDC DEX swap → deploy → fund 500 USDC → queue Acme on Stellar + Base → wait 60 s → apply) → `demo` (9 rows) → dashboard. Idempotent; re-runs skip finished steps. Testnet reset: `health()` detects it and prints "run `npm run setup -- --redeploy`" (auto-recovery cut). `npm run verify` checks published proof with no keys.

CI: `contract` (cargo test) and `app` (typecheck + offline tests on a Node matrix). Live CI job and reproducible-WASM rebuild check cut; `npm run verify:wasm` compares the committed WASM hash to the on-chain code hash.

## 8. Security model (plain English)

- **Two keys.** The AI's key can only ask the vault to pay or to propose a payment. The owner's key can approve, add suppliers, change rules, pause, or withdraw. The AI code cannot load the owner's key (separate module; test enforces it).
- **The vault is the referee.** Every payment is checked on-chain: approved supplier, cooling-off over, not paid before, under the per-payment cap, under the daily limit, reserve kept. Bigger payments need the owner's approval. If the AI is fooled, the chain still refuses — and the refusal is a public FAILED transaction with the rule's number.
- **Fraudulent bank details** can't be paid the same day: new or changed payees wait (60 s in this demo, 24 h in real use), and the refusal persists until the owner presses Activate. The owner can cancel during the wait.
- **The AI can't change the rules or the supplier list.** An email that says "ignore your rules" changes nothing on-chain; the leaked-key test proves the chain rejects it.
- **A stolen AI key** can at worst pay known suppliers up to one day's limit for invoices not yet paid; the invoice-book cap and 1 USDC minimum stop it from locking the vault. The owner can replace the AI key at any time.
- **Incident response** (added 23 Dec, no contract change): the owner can pause the vault from the dashboard (`set_paused`), replace the AI's key with `npm run rotate-key` (`set_agent`), and store the audit log's latest hash in the `warden.audit` data entry on the owner's Stellar account (`app/src/human/anchor.ts`). A log that contradicts that hash is reported and never anchored over it.
- **Approvals show the vault's label and the full account**, not the sender's name from the email, which is only a claim.
- **The purchase-order check** (added 23 Dec) holds an approved supplier's invoice that matches no received order, or bills more than the order. It is app code, not a vault rule: a stolen AI key can skip it, and the vault's limits then apply. The orders are sample data.
- **Honest limits:** the invoice reader is fixed rules standing in for a fooled AI, not a language model; the owner key is one key on the server (a multisig account fixes that without code changes); if the owner is fooled *and* ignores the cooling-off, fraud gets paid; a fraudster who invents a new invoice number isn't stopped by the duplicate rule (the supplier list and cooling-off are the real stops); daily limit uses UTC days (up to 2× across midnight); the contract is unaudited; testnet only.
- **The dashboard** listens only on this computer, needs a session token for every action, and rejects requests from other web pages.

## 9. Frozen values (resolves every inconsistency the critic listed)

| Item | Value |
|---|---|
| Node | target **22.18+**, no experimental flags (only `--disable-warning=ExperimentalWarning`); day-1 CI matrix 22.18 / 22.x / 24.x / latest decides; README and AGENTS.md first line states it |
| SDK pins | `@stellar/stellar-sdk` 17.5.0, Stellar CLI 30.1.0, soroban-sdk 30.1.0 (proven on-chain; hackathon lists 17.4.0 / 30.0.1 — note in README) |
| Cooling-off (timelock) | **60 s** on every vault setup deploys, including the video run; wording "1 minute in this demo, 24 hours in real use" |
| Demo rules | 500 USDC/day · 400 max per payment · owner approval above 100 · keep 100 · UTC day |
| Vault funding | 500 USDC |
| Invoice key | `<SLUG from on-chain label>/<normalised number>` e.g. `ACME/1001R3`; as-written number shown in UI |
| Label format | `SLUG:Display Name` |
| Fixture numbers | `{{RUN}}` tag in every invoice number; the resent fixture carries the same tag |
| CCTP amount | gross-up by `max_fee`, rounded up to 10 units; UI "5.00 to Acme + 0.06 Circle fee" |
| WASM path | `contracts/vault/warden_vault.wasm` |
| Message source | `fixture | pasted | trick` |
| Approvals channel | `dashboard | cli | demo-script` |
| proposalId | number |
| Demo outcome count | 9 rows |
| Env vars | infra-architect §2.2 list + `TICK_MS`; drop `HOST`, `HUMAN_SIGNER`, `PUBLIC_MODE`, `EVM_PRIVATE_KEY` |
| LLM | off; `LLM_*` vars reserved; stretch after 26 Dec only |
| Telegram | out |

## 10. Critic findings → resolution

| # | Finding | Resolution |
|---|---|---|
| H1 | Idempotency swallows the #18 and #19 demo refusals | Attempt-level keys + retry route; test rows 5 and 6 produce FAILED #19 / #18 (§4) |
| H2 | Duplicate check bypassable by renamed sender / number spelling | Slug from chain label; normalisation; extraction fixes; tests (§4) |
| H3 | Agent key can fill the invoice book and lock the owner out | Cap 400 + error 21 + 1 USDC minimum in the redeploy (§3) |
| H4 | Agent routes open to other web pages | Token + JSON + Host on every POST; PUBLIC_MODE dropped (§5) |
| H5 | Parser rejects rules without wallets | Wallets optional; test the exact `fixtures/rules.txt` |
| H6 | Node flags unverified | 22.18+, no flags, CI matrix day 1 (§9) |
| H7 | ~110 h of work vs ~60–75 h | Critic's 12 cuts accepted: no LLM, no SSE, rules via CLI, no live CI, no reset automation, simple tx/Iris handling, simpler proof/verify, no audit export/search, no extra flags/Arc/dark mode/Telegram/Freighter, approvals merged into inbox, simple config check → ≈70 h |
| M1–M9, L1–L8 | see critic.md | Adopted as written, except M6: README states the ~7-day RPC window for error codes; FAILED status stays on Horizon |

---

## 11. Desktop app (25 Dec)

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

- **One request handler, two front doors.** `createDashboard()` in `app/src/web/server.ts` takes a method, a URL and a parsed body, and returns a reply. `npm run dashboard` wraps it in the HTTP server (Host check, session token, JSON-only posts); the desktop app calls it from its `warden://` scheme handler, where no token is needed because nothing outside the app can send requests.
- **First run.** With no finished vault, `/` serves `web/setup.html`. Its routes (`app/src/web/firstrun.ts`) run the same `runSetup()` as `npm run setup` (now `app/src/ops/setup.ts`), in the background, and report each step for the checklist. "Sample invoices" mode uses the demo rules and a 1-minute cooling-off and adds Acme; "own rules" mode uses the owner's limits and 24 hours. The mode is saved in `state.json`, and `runDemo()` (`app/src/ops/demo.ts`) refuses to play sample invoices on an own-rules vault.
- **Secrets.** `config.ts` has one place that reads and writes secret files. In the app it is given a codec backed by Electron's `safeStorage`: files are written as `WARDEN-SEALED-1` plus the encrypted text, decrypted once at start and kept in memory. Where Linux has no key store, files stay plain with mode 600, and Settings says so. The command line never sees sealed files (it uses `.env` in the repo).
- **Data folder.** Electron's per-user folder (`~/.config/Warden` and the like) holds `warden.env`, `data/` and `warden.log`, which never contains secrets. `WARDEN_HOME` overrides it, for tests.
- **Email.** The Email page's routes (`/api/email`, `/test`, `/save`, `/on`, `/off`) save the mailbox settings through the same secret store; in the app they also start or stop the `InboxRunner`, the same loop as `npm run inbox`.
- **Packaging.** `npm run desktop:dist` bundles and minifies the main process (no `node_modules` shipped; the dashboard's CLI entry point is compiled out) and packs `web/`, `fixtures/` and the vault's wasm into the app, with only Chromium's English strings. Output: an AppImage on Linux (zstd runtime, which starts fast and needs no libfuse2), an NSIS installer on Windows, a dmg and a zip on macOS (ad-hoc signed; no Apple certificate yet). `.github/workflows/desktop.yml` builds all of them when a `v*` tag is pushed and attaches them, with SHA-256 files, to a draft release; `install.sh` and `install.ps1` install the latest published one with one command.
