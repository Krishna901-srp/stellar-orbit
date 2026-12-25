# Warden — build plan, 20–28 Dec (replaces the 20 Dec morning version)

> **Historical record, written 19–20 Dec 2026 and kept as it was.** What was built since differs (for example, a language model is now used in Ask Warden and live email, rules can be changed in the dashboard, and there is a desktop app). For the system as it is, see [README.md](../README.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

Design: `docs/ARCHITECTURE.md` (frozen values §9). Detail: `docs/architecture/*.md`. Evidence: `docs/RESEARCH.md`.
Budget ≈ 70 h of build (critic's estimate after cuts) against ≈ 60–75 h available. **MUST** first, then **SHOULD**; **COULD** only if a day finishes early.

**Milestone "core loop working" (target: end of 22 Dec):** `npm run demo` on a fresh vault runs all 9 red-team rows from the command line, with the right outcome for each (3 paid incl. cross-chain, 1 approved, 5 FAILED with codes 4/19/18/5/4 confirmed on-chain, 1 auth failure).

## Already done (19–20 Dec)
Toolchain · CCTP both directions · vault with AP rules, 29/29 tests · deployed and proven on testnet (pay, cross-chain pay, 4 confirmed refusals) · rule parser prototype · Phase 2 design.

**Update, end of 20 Dec:** the 20–25 Dec MUST/SHOULD rows below are done and committed (`aa028d2` … `ef3e4d5`): contract 45/45, setup, demo 9/9 on testnet, rules CLI, `npm start` from a fresh clone, dashboard with all pages and the trick box, 62/62 offline tests. Remaining core: the dashboard redesign (new, below), the 26 Dec docs and the 27 Dec proof and video.

**Update, 23 Dec:** every MUST row through 26 Dec is built, except fresh-clone test #2 on another machine. Beyond the plan, the dashboard can now change rules and suppliers (with a review step) and has "Ask Warden", a chat that uses the owner's own AI key. Contract 45/45, app 135/135, `npm run verify` 14/14. **Left:** fresh-clone test #2; on 27 Dec fresh proof, the 2-minute video and the market-fit post; on 28 Dec the public repo, the push and the submission. W1 (live email) is not started.

**Update, later on 23 Dec:** added a purchase-order check (`app/src/agent/orders.ts`, sample orders in `fixtures/orders.json`); app tests 139/139. The README now says plainly that the invoice reader is fixed rules, not a language model. The published run R6 predates the check, so the 27 Dec proof run will be the first on testnet with it. The explainer video still says "the AI reads" the invoice: fix its wording before sharing it.

**Security pass, 23 Dec:** emergency stop, `npm run rotate-key`, audit-log hash on Stellar, clearer approvals, axios 1.23.0 (closes the `npm audit` alert), CI actions pinned to exact commits. App tests 147/147. The owner calls were simulated against the live vault but not sent: press each once in the practice run before 27 Dec.

**24 Dec:** receipts and the trick page show the vault's checks in order (`web/js/checks.js`). App tests 150/150.

## Day by day

| Day | Task | Tier | Hours | Depends on | Done when |
|---|---|---|---|---|---|
| **20 Dec (Sat, afternoon)** | Repo move: `git mv` vault to `contracts/vault`, cargo workspace, root `package.json`, `tsconfig`, `.nvmrc`, `.npmrc` (no experimental flags), `node --test` runs | MUST | 1.5 | — | `cargo test` + empty `npm test` pass from root |
| | Contract redeploy items (ARCHITECTURE §3 ★): invoice-book cap + error 21, 1 USDC minimum, `get_timelock`, `get_cctp`, `cctp_changed` event, weak-test fixes, missing tests; build release WASM, commit WASM + sha256 | MUST | 3 | repo move | all contract tests pass incl. fill-to-cap test |
| | CI: `contract` + `app` jobs, Node matrix 22.18 / 22.x / 24.x / latest (H6) | MUST | 1 | repo move | CI green (once a remote exists; run locally until Krishna creates the repo) |
| **21 Dec (Sun)** | `config.ts` (required keys, testnet-only), `agent/types.ts` (frozen enums), `stellar/vault.ts`, `tx.ts` (one in-flight tx, resend same XDR, `invoice_paid` check), `refused.ts` (auth-args fix + on-chain code read-back), `errors.ts` (1–21 + Auth → sentences) | MUST | 5 | redeploy items | typed calls work against a testnet vault; unit tests for errors |
| | `scripts/setup.ts`: keys via Friendbot, XLM→USDC DEX swap, deploy committed WASM via JS SDK, fund 500, queue Acme (Stellar + Base), wait 60 s, apply; idempotent; `data/state.json` | MUST | 4 | vault.ts | `npm run setup` on a clean `.env` gives a ready vault in ≈ 2 min |
| **22 Dec (Mon)** | `fixtures/` (9 inbox files with `{{RUN}}`, `suppliers.json`, `rules.txt`, `expected.json`); `agent/extract.ts` (H2 fixes, L8), `payees.ts` (slug from chain label), normalisation; tests per fixture and per spelling/renamed-sender variant | MUST | 4 | types | every fixture extracts to the expected key/amount |
| | `agent/planner.ts` + loop with attempt-level idempotency (H1), `cctp/iris.ts` (5-min poll), `audit/` (schema, hash chain, triggers), `scripts/demo.ts` + `scripts/redteam.ts` (row 9), `[scripted owner action]` labels | MUST | 5 | extract, setup | **Milestone: core loop working** |
| **23 Dec (Tue)** | `rules/parse.ts` (port; wallets optional, threshold > 0 — H5), `rules/render.ts` (from chain, timelock from `get_timelock`), `npm run rules -- "…"` CLI (diff → confirm → `set_rules`) | MUST | 4 | vault.ts | exact `fixtures/rules.txt` → (500, 400, 100, 100); render round-trip test |
| | `scripts/start.ts` (setup → demo → dashboard), `health()` reset detection message, fresh-clone test #1 on the Pi in a temp dir | MUST | 2 | demo | `npm start` works from a fresh clone |
| | Buffer for testnet flakiness / fixes from the milestone | — | 2 | | |
| **24 Dec (Wed)** | `web/server.ts` (`node:http`, 127.0.0.1, session token, JSON + Host checks on every POST — H4), read endpoints, agent + human write endpoints, `human/signer.ts` (not importable from `agent/`; static test) | MUST | 5 | loop, audit | API tests: 401/403/415 cases pass |
| | Dashboard: Overview + Inbox list/detail (decision, refusal sentence, tx links both chains, Approve/Reject on waiting rows, Retry) | MUST | 4 | API | the demo run is readable in the browser |
| **25 Dec (Thu)** | Suppliers (list, cooling-off countdown, Cancel/Activate), Rules (read-only), Audit trail (hash-chain check), "ledger paper" style, accessibility basics, 3-s polling | MUST | 5 | dashboard skeleton | all pages show live state |
| | "Try to trick it" box: presets filled from this vault's state, dry run, Record as FAILED tx (never pays) | SHOULD | 3 | API, refused.ts | each preset gives the expected verdict; record shows "confirmed on-chain" |
| **26 Dec (Fri)** | README (demo-architect §4: diagram, rules table, error-code table, known limits, 7-day RPC note, AI-assistance note), AGENTS.md (run instructions only), `.env.example`, LICENSE | MUST | 4 | everything | a stranger can follow it |
| | `npm run proof` / `npm run verify` (Horizon status + RPC code while in window) | MUST | 2 | demo | `verify` passes with no keys |
| | Fresh-clone test #2 (another machine/OS if possible) + fixes | MUST | 2 | README | clean run end to end |
| | ✅ **Done 22 Dec.** Dashboard redesign: pixel-art receipt printer (`docs/DESIGN.md`), every page, desktop + phone screenshots in `docs/screens/` | MUST | 6 | dashboard | every page in the new style, checked in a browser |
| | COULD (only if ahead): `POST /api/pause` button; contract `payee_change_queued` event (C3); optional LLM reader | COULD | — | | |
| **27 Dec (Sat)** | Capture fresh proof on a new vault; record the 2-minute video (demo-architect §2); final README hashes; market-fit post (Krishna sends) and quote replies | MUST | 5 | all MUST | proof committed; video link ready |
| **28 Dec (Sun)** | Krishna: create public repo, push (with Claude), DoraHacks BUIDL, Didit ID check, W-8BEN, video link. Claude: final fresh-clone check on the pushed repo | MUST | 2 | 27 Dec | submitted (deadline 30 Dec 01:30 IST) |

Total MUST ≈ 72 h + 2 h buffer (incl. the 6 h redesign); SHOULD 3 h.

## After the core: wild upgrades (from `~/docs/stellar-orbit/WILD.md`)

**Status, 21 Dec:** W2.1–W2.5 done. 7 chains (Base, Ethereum, Avalanche, OP, Polygon, Unichain, Arc testnets) each received a real 1 USDC payment from the vault (`proof/chains.json`); no contract change and no vault fee change (Arbitrum left out: its fee is above the 0.06 cap). Demo step 3 now pays on Arc; run R6 9/9, proof 14/14; fresh clone `npm start` 9/9 in 3 m 51 s. README has the chain table. W2.6 done 22 Dec: every receipt, card and transaction shows its chain and links to that chain's explorer.
Built only once every core row above works end to end. Each is cuttable without breaking anything. Order if time runs short: **core → W2 → W1**. Because the core is about two days ahead, both can fit before the 27 Dec proof capture, so the video and README can show them; if either slips, it is cut, not squeezed.

| # | Task | Hours | Depends on | Done when |
|---|---|---|---|---|
| **W2** | **Pay suppliers on 5+ chains** | **6** | core done | README lists 5+ chains with real burn and mint hashes; `npm start` pays at least one non-Base chain |
| W2.1 | Ask Iris which domains (0, 1, 2, 3, 6, 7, 10, 26) the Forwarding Service supports from Stellar (`/v2/burn/USDC/fees/27/<d>?forward=true`); record each fee | 0.5 | — | list of in-scope chains with fees |
| W2.2 | One real testnet payment from the vault to each working chain; record Stellar burn + destination mint | 1.5 | W2.1 | 5+ chains incl. Stellar with real hashes |
| W2.3 | Confirm the vault's domain check (error 16) only rejects 27. **If a contract change is needed: stop and ask Krishna before redeploying** | 0.25 | — | no contract change |
| W2.4 | `app/src/cctp/chains.ts` (domain, name, explorer, max fee); gross-up per chain; tx links per chain | 1 | W2.1 | unit tests per chain |
| W2.5 | Fixtures and demo: suppliers on 3+ chains; at least one payment lands off Base; `expected.json` updated | 1.5 | W2.4 | demo 9/9 (or more rows) on testnet |
| W2.6 | Dashboard shows each supplier's chain and links each tx to the right explorer; README chain table | 1.25 | W2.5 | table with real hashes both sides |
| **W1** | **Email the AI live** | **12** | W2 (or core if W2 is cut) | a phone email gives a public REFUSED receipt within ≈ 30 s with a working FAILED-tx link; rate limits tested; owner dashboard still unreachable from outside |
| W1.0 | Krishna: create the mailbox + app password (into `.env`), a Cloudflare account, and approve exposing the public page. Claude asks before adding an IMAP library (Node has none built in) | — | — | credentials in `.env`, approval given |
| W1.1 | IMAP poller every 15–30 s: new messages only, plain text only (no HTML, attachments or links), `source: 'email'` | 2.5 | W1.0 | test mailbox messages reach the agent |
| W1.2 | Same agent path as the fixtures: extract → on-chain payee match → `vault.check` → pay / propose / refused-with-proof | 1.5 | W1.1 | a stranger's email can only give REFUSED or an in-rules payment |
| W1.3 | Separate read-only public server: receipts and the receipt book only, no POST routes; owner dashboard stays on 127.0.0.1 with its token | 2.5 | W1.2 | test: every write route absent on the public server |
| W1.4 | Abuse limits: per-sender and global hourly caps ("skipped: rate limit", nothing on-chain), escape + truncate text, mask sender addresses, low-XLM alert + Friendbot top-up script, `LIVE_EMAIL=off` kill switch, privacy note | 2.5 | W1.3 | tests for each limit |
| W1.5 | Cloudflare Tunnel from the Pi (or a small cloud host) and README section; `npm start` still works with no inbox and no tunnel | 1.5 | W1.3 | public URL serves the receipts page |
| W1.6 | End-to-end test from a phone, plus fixes | 1.5 | all W1 | done-when above |

Wild total ≈ 18 h on top of the core.

## Cut (decided, from the critic's list)
Optional LLM path until after 26 Dec · SSE (poll instead) · rules editing in the dashboard (CLI instead) · live CI job and reproducible-WASM rebuild check · automatic testnet-reset recovery · complex tx/Iris state persistence and manual mint · proof meta-decoding fallback · audit export/search · look-alike sender flag, readers-disagree flag, Arc, dark mode, PUBLIC_MODE, Telegram, Freighter · separate Approvals page · config `Secret` class.

## Things only Krishna can do (with dates)
- **By 27 Dec:** send the market-fit post (draft in `docs/architecture/demo-architect.md` §8.1) and share replies.
- **28 Dec:** say yes to creating the public GitHub repo and pushing; DoraHacks submission, Didit ID check, W-8BEN.
- **Before 28 Dec:** check the announced Stellar testnet reset dates (a reset deletes the vault; setup can redeploy).
- **Before W1 starts:** create the Warden mailbox and its app password (put it in `.env` yourself), create a Cloudflare account (or pick a host), approve exposing the public receipts page, and keep the Pi on during judging (or approve a cloud host).
