# Warden — build plan

Status at 20 Dec, 11:00 IST: plan days 1–3 are effectively done (toolchain, CCTP, contract + tests, deployed, agent pays through the vault, refusals on-chain). See `RESEARCH.md` §1. Build days now go to the app, the demo and polish.

## 1. Architecture

```
            invoice emails (seeded inbox / pasted by judge)
                               │
                               ▼
 ┌──────────────────────── app (Node 22, TypeScript) ────────────────────────┐
 │  inbox ──▶ planner ──▶ policy pre-check ──▶ chain client ──▶ audit log    │
 │            (rule-based;     (vault.check,      (pay / propose;    (SQLite, │
 │             LLM optional)    dry run)           FAILED-tx submit)  hash-   │
 │                                                       │            chained)│
 │  rules: English ──▶ parser ──▶ Rules struct ──▶ human approves ──▶ set_rules│
 │  dashboard (HTTP + static page): inbox, decisions, refusals, tx links      │
 └───────────────────────────────────────┬──────────────────────────────────-┘
                                         │ agent key: pay / propose only
                                         ▼
       ┌──────────── Warden vault (Soroban, Stellar testnet) ─────────────┐
       │ rules · allow-list + cooling-off · paid invoices · proposals     │
       │ admin = human key (approve, rules, payees, pause, withdraw)      │
       └───────────────┬───────────────────────────────┬──────────────────┘
                       │ USDC transfer                 │ approve + deposit_for_burn_with_hook
                       ▼                               ▼
              supplier on Stellar          Circle CCTP V2 ──(Iris attest + forward)──▶
                                           supplier on Base Sepolia (USDC minted)
```

Trust boundary: the AI holds only the **agent** key. Everything it can do is limited by the vault. The human holds the **admin** key.

## 2. File layout (target repo)

```
contracts/vault/            Rust contract (moved from spikes/policy-contract/vault)
  src/lib.rs  src/test.rs  Cargo.toml
app/
  src/config.ts             env loading, network constants, contract IDs
  src/stellar/vault.ts      typed calls: pay, propose, check, approve, queue/apply/remove_allow, set_rules, reads
  src/stellar/refused.ts    FAILED-tx submit (borrowed footprint)
  src/stellar/errors.ts     error code → name → plain-English sentence from the user's rule
  src/cctp/iris.ts          wait for Circle attestation / forward
  src/agent/inbox.ts        load invoice emails (fixtures + pasted)
  src/agent/extract.ts      invoice fields: supplier, amount, invoice no., pay-to, chain
  src/agent/planner.ts      decide pay / propose / ask human / refuse; rule-based, LLM optional
  src/agent/llm.ts          optional provider via LLM_* env vars
  src/rules/parse.ts        English → Rules (from spikes/agent-safety)
  src/rules/render.ts       Rules (read from chain) → English summary
  src/audit/log.ts          SQLite, hash-chained entries
  src/web/server.ts         dashboard API + static files
  web/index.html, app.js, style.css
  scripts/setup.ts          fresh testnet keys, Friendbot, DEX swap XLM→USDC, deploy vault, add suppliers
  scripts/demo.ts           seeded scenario end to end
  test/*.test.ts
fixtures/inbox/*.eml|json   seeded invoices incl. the fraud email and a resent invoice
.github/workflows/ci.yml    cargo test + npm test
README.md  AGENTS.md  LICENSE  .env.example
```

## 3. Contract interface (deployed: `CAQOMTF4ZCDN27GUUFLXR4KQE7EJ7RR2QGKAULZW7BI4OITQHTWRVHNU`)

| Function | Who | What |
|---|---|---|
| `__constructor(admin, agent, token, cctp, rules, timelock_secs)` | deployer | one-time setup |
| `pay(dest, amount, invoice, memo) -> u64` | agent | pay at or below threshold |
| `propose(dest, amount, invoice, memo) -> u64` | agent | ask the human for a bigger payment |
| `check(dest, amount, invoice) -> Result<(), Error>` | anyone | dry run, used by the dashboard |
| `approve(id)` / `reject(id)` | admin | decide a proposal (rules re-checked) |
| `queue_allow(dest, label)` → `apply_allow(dest)` | admin | add/change payee; cooling-off between |
| `remove_allow(dest)` | admin | remove a payee or cancel a pending one |
| `set_rules(rules)` → `apply_rules()` | admin | tighten now, loosen after cooling-off |
| `set_cctp(max_fee, min_finality, hook)`, `set_paused`, `set_agent`, `withdraw` | admin | ops |
| reads: `get_rules`, `get_allowlist`, `get_pending_allow`, `get_proposal`, `spent_in_period`, `invoice_paid`, `is_paused`, `get_admin`, `get_agent` | anyone | dashboard |

`Destination = Stellar(Address) | Cctp(domain u32, recipient BytesN<32>)`.
Errors: 1 AlreadyInitialized · 2 Paused · 3 InvalidAmount · 4 DestinationNotAllowed · 5 ExceedsPerTxCap · 6 ExceedsDailyLimit · 7 BelowMinReserve · 8 NeedsHumanApproval · 9 ProposalNotFound · 10 ProposalNotPending · 11 ProposalExpired · 12 InvalidRules · 13 NothingPending · 14 TimelockNotElapsed · 15 AmountNotCctpAligned · 16 UnsupportedDomain · 17 BelowApprovalThreshold · 18 DuplicateInvoice · 19 PayeeCoolingOff · 20 InvalidInvoice.

## 4. Agent loop

```
for each new invoice email:
  fields = extract(email)                      # supplier, amount, invoice no., pay-to, chain
  payee  = match fields.pay_to to the on-chain allow-list
  if pay-to differs from the supplier's known payee:
       flag "bank details changed" → tell the human; do NOT queue the payee (only the admin can)
  verdict = vault.check(dest, amount, invoice) # free dry run
  decision = planner(fields, payee, verdict)   # pay | propose | refuse | ask human
  if pay:      tx = vault.pay(...)             # money moves, or the chain refuses
  if propose:  id = vault.propose(...); notify human
  if the AI was talked into an attempt the rules forbid (demo/red-team mode):
               tx = submit_refused(...)        # FAILED tx on-chain as proof
  audit.append(email id, fields, AI reason, verdict, tx hash, explorer link)
  if CCTP: wait for Iris → record the destination mint tx
```

The AI never decides what is allowed; the contract does. The planner only chooses what to *attempt*, and why.

## 5. Test list

Contract (29 passing; keep one per error code):
- happy paths: Stellar pay, CCTP pay (plain and forwarding hook), propose → approve, withdraw
- each refusal: paused, amount, invoice empty/long, duplicate (pay, propose, check, at approval), unknown payee, cooling-off, changed bank details cancelled, per-payment cap (even with approval), daily limit + reset, min reserve, threshold, proposal expiry/not pending, CCTP domain and 10-stroop alignment
- auth: only the agent pays; only the human approves, changes rules, adds payees; revoked agent
- storage: paid invoices in instance storage (FAILED-tx technique)

App:
- rules parser (16 from the spike) + render round-trip (parse → render → parse gives the same rules)
- invoice extraction on every fixture, including the fraud email and the resent invoice
- planner decisions per fixture (rule-based mode, no network)
- error code → sentence mapping covers 1–20
- audit log hash chain detects tampering
- integration (testnet, opt-in `npm run test:live`): the `live.mjs` scenario

## 6. Today, 20 Dec — hour by hour (core loop first)

| Time (IST) | Task | Done when |
|---|---|---|
| 11:00–11:30 | Make Node 22 the project default (`.nvmrc`/PATH note); move the vault to `contracts/vault`; set up `app/` TypeScript + test runner | `cargo test` and an empty `npm test` both pass from repo root |
| 11:30–12:30 | `app/src/stellar/vault.ts`, `refused.ts`, `errors.ts`, `config.ts` (port from `live.mjs`) | `pay`, `check`, refused submit work against the deployed vault from TypeScript |
| 12:30–13:30 | `scripts/setup.ts`: fresh keys, Friendbot, XLM→USDC DEX swap, deploy, fund, add Acme (Stellar + Base) | one command on a clean `.env` gives a ready vault |
| 13:30–14:00 | Lunch |  |
| 14:00–15:00 | Inbox fixtures (normal, cross-chain, fraud "new bank details", resent invoice, inflated) + `extract.ts` + tests | every fixture extracts correctly |
| 15:00–16:00 | Rule-based `planner.ts` + tests; `audit/log.ts` | planner decision per fixture matches expected |
| 16:00–17:00 | `scripts/demo.ts`: whole scenario end to end, incl. CCTP wait and FAILED-tx refusals | `npm run demo` prints each step with explorer links |
| 17:00–18:00 | `rules/parse.ts` (port) + `render.ts` (from chain) + approve flow (CLI first) | English rules → `set_rules` → summary read back from chain |
| 18:00–18:30 | Commit; update README skeleton with today's hashes | clean commit, no secrets |
| 18:30+ (if energy) | Dashboard skeleton: inbox list, decision, refusal sentence, tx links | page loads and shows the demo run |

Next days (fits the existing plan): dashboard + "try to trick it" box → optional LLM path → Telegram approvals (if chosen) → CI, README, AGENTS.md, diagram, video, fresh-clone test on another machine → submit 28 Dec.
