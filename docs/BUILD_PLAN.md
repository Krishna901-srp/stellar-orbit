# Warden — build plan, 20–28 Dec (replaces the 20 Dec morning version)

Design: `docs/ARCHITECTURE.md` (frozen values §9). Detail: `docs/architecture/*.md`. Evidence: `docs/RESEARCH.md`.
Budget ≈ 70 h of build (critic's estimate after cuts) against ≈ 60–75 h available. **MUST** first, then **SHOULD**; **COULD** only if a day finishes early.

**Milestone "core loop working" (target: end of 22 Dec):** `npm run demo` on a fresh vault runs all 9 red-team rows from the command line, with the right outcome for each (3 paid incl. cross-chain, 1 approved, 5 FAILED with codes 4/19/18/5/4 confirmed on-chain, 1 auth failure).

## Already done (19–20 Dec)
Toolchain · CCTP both directions · vault with AP rules, 29/29 tests · deployed and proven on testnet (pay, cross-chain pay, 4 confirmed refusals) · rule parser prototype · Phase 2 design.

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
| | COULD (only if ahead): `POST /api/pause` button; contract `payee_change_queued` event (C3); optional LLM reader | COULD | — | | |
| **27 Dec (Sat)** | Capture fresh proof on a new vault; record the 2-minute video (demo-architect §2); final README hashes; market-fit post (Krishna sends) and quote replies | MUST | 5 | all MUST | proof committed; video link ready |
| **28 Dec (Sun)** | Krishna: create public repo, push (with Claude), DoraHacks BUIDL, Didit ID check, W-8BEN, video link. Claude: final fresh-clone check on the pushed repo | MUST | 2 | 27 Dec | submitted (deadline 30 Dec 01:30 IST) |

Total MUST ≈ 66 h + 2 h buffer; SHOULD 3 h.

## Cut (decided, from the critic's list)
Optional LLM path until after 26 Dec · SSE (poll instead) · rules editing in the dashboard (CLI instead) · live CI job and reproducible-WASM rebuild check · automatic testnet-reset recovery · complex tx/Iris state persistence and manual mint · proof meta-decoding fallback · audit export/search · look-alike sender flag, readers-disagree flag, Arc, dark mode, PUBLIC_MODE, Telegram, Freighter · separate Approvals page · config `Secret` class.

## Things only Krishna can do (with dates)
- **By 27 Dec:** send the market-fit post (draft in `docs/architecture/demo-architect.md` §8.1) and share replies.
- **28 Dec:** say yes to creating the public GitHub repo and pushing; DoraHacks submission, Didit ID check, W-8BEN.
- **Before 28 Dec:** check the announced Stellar testnet reset dates (a reset deletes the vault; setup can redeploy).
