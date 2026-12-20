# Critic review: Warden Phase 2 architecture

Role: critic (independent; wrote none of the designs). 20 Dec 2026, about 12:50 IST.
Read: BOARD.md (to the lead's 12:44 entry), the five architect files, RESEARCH/DECISION/WIN_STRATEGY/BUILD_PLAN, `vault/src/lib.rs` + `test.rs`, `demo/live.mjs`, `cctp-bridge/lib.mjs`, `agent-safety/src/{rule-parser,inbox}.js`.
Read-only chain checks run today: testnet RPC `getHealth` (retention window 120,960 ledgers, about 7 days), network setting `contract_data_entry_size_bytes = 65536`, vault instance entry = 1,416 bytes (2 invoices), Horizon strict-receive path XLM→1,100 USDC = 498 XLM (pool depth ≈ 20k USDC for 9k XLM).

Severity: **HIGH** = breaks a headline claim, the judge's run, or safety. **MED** = a judge or attacker would notice; fix before 27 Dec. **LOW** = polish / README honesty.

---

## HIGH

### H1. Local idempotency swallows the two headline refusals (resent invoice #18, cooling-off #19)
- Where: agent-architect.md §1.3 (`if (!actions.claim(d.idempotencyKey)) continue;`), §7.4 layer 1; infra-architect.md §5.2 `actions.idempotency_key UNIQUE` = `sha256(vault|invoiceKey|destKey|amountUnits)`.
- Row 6 (resent INV-1001, same payee, same 25 USDC) produces **the same key as row 1**, so the claim fails and the agent does nothing: no #18 FAILED tx, no REFUSED stamp. Row 5 (re-run message 4 after the owner queues the fraud account) has the same key as row 4 **and** message 4 is already `markProcessed`, so the #19 refusal never happens either. Video shots 6–7 and proof rows R2/R4 depend on exactly these two.
- The same rule also means an invoice refused once (#19 because the payee was cooling off) can never be paid after the owner legitimately activates the payee.
- Fix: the on-chain #18 is the double-pay guard; the local key must identify an **attempt**, not an invoice. Key = `sha256(vault|messageId|n|attemptNo)`. Local guard = "no new `pay`/`propose` while an earlier action for this `invoiceKey` is `signed|submitted|success|awaiting_approval`". Add `POST /api/invoices/:id/retry` (and a "Try again" button + a `retry()` used by demo.ts for row 5). Test: rows 5 and 6 each produce one FAILED tx with codes 19 and 18.

### H2. The duplicate-invoice defence is bypassable by changing the supplier *name* or the invoice-number spelling
- Where: agent-architect.md §2.2 steps 1–2 (`supplierSlug` from the email's claimed `supplierName`; `invoiceKey = slug ?? "?" + "/" + norm(no)`), §2.1 invoice regex.
- Attack: resend Acme's paid invoice with "From: Acme Supplies Ltd" (no name match → slug `null` → key `?/INV-1001`) and Acme's real, allow-listed address. Key differs from `ACME/INV-1001`, the vault accepts it, Acme is paid twice. Same with spelling: tested today, the proposed regex returns `1001` for "invoice 1001" but `INV-1001` for "Invoice INV-1001" → two keys for one invoice. It also returns **nothing** for "please pay INV-1004 (80 USDC)" (the wording of fixture 04 / trick preset 1), so that invoice becomes MISSING_FIELD and nothing is attempted.
- Fix (no contract change): take the slug from the **destination's on-chain label** (`get_allowlist`/`get_pending_allow`, `SLUG:Name`), never from the email. Unknown destination → the chain refuses #4 anyway, so `?/` only ever appears on refused calls. Normalise the number in code: upper-case, drop a leading `INVOICE|INV|NO|#` token, drop every non-`[A-Z0-9]` char (`INV-1001`, `inv 1001`, `#1001` → `1001`). Show the as-written number in the UI. Tests for each variant and for the renamed-sender attack.
- README honest limit stays: a fraudster who changes the *number* still gets past #18; cooling-off and the allow-list are the real fraud stops.

### H3. Agent key can brick the vault's admin plane by filling the `Invoices` map
- Where: lib.rs:290-292, 384-387 (whole map in one instance entry, rewritten on every pay); contract-architect.md §1.3 treats it only as a scale limit.
- Verified: max contract-data entry = **65,536 bytes** (read from the network today). One invoice ≈ 40 bytes (short key) to ≈ 84 bytes (64-byte key, which the agent chooses). So ≈ 760–1,600 payments fill it. A stolen agent key can do that with 1-stroop payments to an allow-listed supplier (well inside the daily limit). After that **every** call that writes instance storage fails: `pay`, `propose`, `approve`, `set_rules`, `queue_allow`, `remove_allow`, `set_paused`, **`set_agent`** (so the owner cannot even revoke the key). Only `withdraw` still works. This contradicts contract-architect §6 "a stolen agent key can at worst pay known payees one day's limit".
- Fix (one-line contract change, rides the planned C1/C10 redeploy): in `check_rules`, refuse when `invoices.len() >= MAX_INVOICES` (e.g. 400) with a new error 21 `InvoiceBookFull`, and a minimum payment (e.g. `amount >= 1 USDC`, or reuse error 3). That keeps ≥ 30 KB headroom so admin calls keep working. Add a test that fills the book to the cap and then `set_agent`/`set_paused` still succeed. README: "paid-invoice book holds 400 entries in this version".

### H4. Agent-side HTTP routes are unauthenticated: CSRF from any web page, and open in PUBLIC_MODE
- Where: interface-architect.md §3.4 (`/api/inbox`, `/api/trick`, `/trick/:id/record`, `/trick/:id/to-inbox` have no token), §5 guard 5 (PUBLIC_MODE disables human routes and `record` only).
- Any site the judge visits can `fetch("http://127.0.0.1:8787/api/inbox", {method:"POST", mode:"no-cors", body})` (a `text/plain` simple request, no preflight). If the server parses the body as JSON regardless of content type, the agent then pays allow-listed suppliers real money for invented invoice numbers (up to the daily limit), fills the invoice map (H3) and spends XLM on FAILED txs. DNS rebinding reaches the same routes. In PUBLIC_MODE anyone on the internet can do it.
- Fix: session token on **every** POST; reject unless `Content-Type: application/json`; reject unless `Host` is `127.0.0.1:PORT` or `localhost:PORT`; PUBLIC_MODE disables `/api/inbox` and `to-inbox` too (or drop PUBLIC_MODE: nothing is hosted). Tests for each.

### H5. The rule parser cannot parse the demo rules (setup would fail)
- Where: spikes/agent-safety/src/rule-parser.js:79 `if (!allowlist.length) errors.push('missing allowed wallets …')`. infra §3.2 step 5 deploys Rules parsed from `fixtures/rules.txt` = "At most $500 a day. No single payment over $400. Anything over $100 needs my OK. Always keep $100." (no wallets). The Rules page example has no wallets either.
- agent-architect §3.2 noticed the allow-list moves to `queue_allow` and the threshold-0 default, but not this hard error. Ported as is, `npm run setup` stops at step 5 for every judge.
- Fix: in `rules/parse.ts`, wallets are optional; a wallet line becomes a separate `queue_allow` item. Test: the exact `fixtures/rules.txt` parses to (500, 400, 100, 100).

### H6. Node launch flags: an unverified gate in front of everything
- Where: infra-architect.md §3.1 `.npmrc` `node-options=--experimental-strip-types --experimental-sqlite --disable-warning=ExperimentalWarning`; engines `>=22.12`; CI matrix 22.12.0 and 22.x only.
- Verified only on 22.24. Judges in Dec 2026 are as likely to run Node 24 (LTS) or 26 as 22. Any flag that a later Node rejects in `NODE_OPTIONS` stops **every** npm script before a line of our code runs. 22.12 itself is also unverified (strip-types + `.ts` imports + `node --test` glob).
- Fix, day 1 (30 min): CI app matrix = `22.12.0`, `22.x`, `24.x`, `latest`; run `npm test` + a `node scripts/verify.ts --offline` smoke. If any fails, switch to `engines >=22.18` with no strip/sqlite flags (both unflagged from 22.18/22.13), keep only `--disable-warning=ExperimentalWarning`, and say "Node 22.18+" in the first line of README/AGENTS.md. Make the agent/demo files agree (agent-architect §1.1 and demo-architect §3/§5 still say 22.18; infra says 22.12).

### H7. Scope is about 1.5x what one coder can finish by 27 Dec (see §Hours)
- Combined designs ≈ 95 h of build + ≈ 15 h integration/debug on a Pi with testnet waits. Realistic capacity 20–27 Dec ≈ 60–75 h. Without cuts, the dashboard, proof capture and video all land on 27–28 Dec with no fresh-clone test. Cut list in §Hours.

---

## MED

### M1. Timelock / "24 hours" wording is still three different numbers
- 300 s (deployed vault, agent §3.3, demo video "five minutes", interface wireframes "4:58"), 60 s (infra `.env.example` default, setup countdown, CI 30), 24 h (WIN_STRATEGY MUST #2 and pitch: "Blocked by your rule: new payees wait 24 hours").
- The dashboard sentence is rendered from the chain, so on a judge's vault it will say "1 minute" while the video says "5 minutes" and WIN_STRATEGY says "24 hours".
- Recommend: **60 s for every vault setup deploys, including the video run**; narration "one minute in this demo, 24 hours in real use"; WIN_STRATEGY/DECISION copy changed to "new payees wait (24 h in production)". Note the useful fact for the README: the #19 refusal persists **after** the timer until the owner presses Activate (`apply_allow`), so a short demo timelock does not weaken the story.

### M2. Scripted "human" actions must be labelled as scripted
- demo.ts signs `queue_allow` (the "fooled owner"), `approve` (INV-1003) and `remove_allow` with HUMAN_SECRET. That is the human-in-the-loop being played by the script. Fine for a demo, but a judge reading the audit trail sees "human approved" with no human.
- Fix: audit `channel: "demo-script"` (add to `approvals.channel` CHECK, infra §5.2), CLI prints `[scripted owner action]`, dashboard shows it. The rule-based reader's "trusts the email on purpose" note is already honest (agent §2.1, demo §2); keep it.

### M3. "Try to trick it" can mis-route and its presets don't work on a judge's vault
- Preset 2 "Resent invoice INV-1001" is not a duplicate on any vault that used run tags (`INV-1042-R1`, infra §3.4) → `check` Ok → "Warden would pay this". Preset 1 hard-codes Krishna's attacker `GDTT…YUWF`. Preset 5 ("raise my daily limit") needs an agent-key `set_rules` path that agent-architect D5 says does not exist.
- `record` re-simulates; agent §7.2 step 1 says if it now passes, "go back to the planner" — in the main loop that means **pay**. In the trick box it must mean "no longer refused, nothing sent".
- Free-text pastes: the rule reader (H2) fails on common wording, so judges will mostly see "HELD: no invoice number found". That looks broken.
- Fix: presets are templates filled from the judge's own state (`{{ATTACKER}}`, last paid invoice of the latest run); preset 5 calls a separate, labelled red-team harness (`scripts/redteam.ts`), not the agent; `payRefused` never falls through to `pay`; widen the reader to the 5 preset phrasings plus "pay X USDC to <addr>" with tests.

### M4. CCTP fee: under-payment vs gross-up is undecided
- contract-architect §5: pay `invoice + max_fee`. agent-architect §2.1/§6.2: pay the invoice amount (5 USDC → Acme receives 4.94). Interface shows "4.94 USDC, 0.06 fee". An AP clerk that short-pays every cross-chain invoice is a market-fit flaw a judge can spot on BaseScan.
- Recommend gross-up in the planner using `get_cctp().max_fee` (C10), rounded up to 10 units; the rules (cap, threshold) see the gross amount and the UI says "5.00 to Acme + 0.06 Circle fee". Note: an invoice exactly at the threshold then becomes a `propose`. Test the rounding.

### M5. `{{RUN}}` tags vs "stable invoice numbers"
- agent §6.2 note: numbers must be stable; infra §3.4/§4.1: `{{RUN}}` in every number. Both are needed for different reasons (re-runs on one vault vs a duplicate inside a run). Adopt infra's run tag; the resent fixture carries the same tag; tests render fixtures with a fixed tag. Update agent §6.2 and demo §10 to match.

### M6. Refusal proof decays after ≈ 7 days and `verify` then checks only our own file
- RPC retention is 120,960 ledgers (≈ 7 days, checked today). Captured 27 Dec → gone ≈ 3 Jan; judging may run later. Horizon `successful=false` stays, but it does not carry the contract code; `verify`'s fallback decodes **our** saved meta, which is self-attested.
- Fix: say so in README ("after ~7 days, the code comes from the saved meta in proof/; the FAILED status is still on Horizon"); check on capture day whether stellar.expert shows the code and screenshot it into `proof/`. Do not claim more.

### M7. Undefined pieces that other files depend on
- `POST /api/demo/seed|run` ("Load sample inbox"): interface says demo-architect owns them; demo-architect never defines them. `npm run demo:attack` and `scripts/redteam.ts` (agent §6.2) are not in infra's script list. Partial unique index on proposals (agent §7.4) is missing from infra's DDL. Retry route (H1) missing. Assign each in the lead's resolution.

### M8. Proposal rebuild after DB loss
- interface-architect's CONFLICT (BOARD 12:40) is right: `get_proposal(1..)` stops at the first direct payment. Use NextId from the instance entry and scan 1..NextId-1. Low priority: setup deploys a fresh vault and the DB is the source; just don't implement the broken scan.

### M9. Flags are advisory even when the payee belongs to another supplier
- An "Acme" invoice whose pay-to is Globex's allow-listed account is paid without a pause (`PAYEE_OF_OTHER_SUPPLIER` is a flag only). Cheap, honest improvement: for that flag the planner sends `propose` (human looks) instead of `pay`. Or leave it and list it as a known limit. Decide explicitly.

---

## LOW

- L1. `refused.ts` template = `pay(first allow-listed payee, 1 unit)`: a #6 refusal can't be landed when the day's budget is exactly exhausted, and nothing can be landed while paused (#2). Already handled by "codeSource: simulation"; document it.
- L2. DEX liquidity: the XLM→USDC path is an AMM pool (≈ 20k USDC deep today) we don't control. Fund the vault with 500 USDC, not 1,100 (the demo spends < 300 and keeps 100); keep the Circle-faucet message.
- L3. Forwarding failure leaves USDC attested but not minted; anyone can relay with `receiveMessage` (destination_caller = 0). Cut the `mint-manual.ts` script; document the recovery in one README line.
- L4. `memo` and `label` have no length limit in the contract (event/tx size only). Agent memos are app-generated; fine. Mention in limits.
- L5. Every fraud email in the main loop costs an agent FAILED-tx fee (PROVE_REFUSALS=1). Fine on testnet; say "real deployments set PROVE_REFUSALS=0".
- L6. Interface wireframes show the withdrawn hash `30ec…` and illustrative rules (300/200, GLOBEX). Don't let them leak into screenshots or README.
- L7. Startup URL prints the session token; make sure it never goes into `data/runs/*.json`, the audit log or CI logs.
- L8. Agent amount extraction must not pick digits from the invoice number ("pay INV-1004 (80 USDC)" → the spike's regex in inbox.js would take 1004). Covered by a fixture test.

---

## Hours: combined designs vs capacity

| Area | Items | Est. hours |
|---|---|---|
| Contract | 2 weak-test fixes + ~12 tests (contract §9); C1 + C10 + H3 cap; release WASM + redeploy | 5.5 |
| Agent | types, extract, payees/flags, planner, errors, render, parse port, vault.ts + tx.ts state machine, refused.ts, Iris tracker, loop/events, audit log, LLM two-reader, red-team harness, unit tests | 33 |
| Interface | 7 pages, router, SSE hub, read/write endpoints (their own estimate 15.5; realistic) | 20 |
| Infra | repo move, config loader, setup (12 steps), start/demo scripts, health/reset/archive/restore, DB + migrations, proof + verify (+ meta fallback), verify-wasm, 3 CI jobs incl. reproducible WASM | 26 |
| Demo/docs | README (20 sections), AGENTS.md, PROOF capture ×2, video script/drive, market post | 10 |
| **Total build** | | **≈ 95** |
| Integration, testnet flakiness, Pi build waits (~15%) | | ≈ 15 |
| **Total** | | **≈ 110 h** |

Capacity 20 Dec afternoon → 27 Dec evening with one coder and a non-coder orchestrator: ≈ 60–75 h. **Cut ≈ 35–40 h.**

Cuts, in order (hours saved):
1. LLM path (two readers, grounding, provider adapters, mocks): stretch only after 26 Dec. (−4)
2. SSE hub with replay → `GET /api/state` + list polling every 3 s. (−2.5)
3. Rules **edit** UI with per-field LOOSEN ticks/pending/cancel → read-only rules from chain + CLI `npm run rules -- "text"` (parse → diff → set_rules). Video shot 3 uses the CLI or setup's English → chain readback. (−3)
4. CI `live` job, arm runner, reproducible-WASM rebuild check → keep `contract` (cargo test) + `app` matrix; trust = `verify:wasm` vs on-chain hash. (−3)
5. Testnet reset auto-archive/RestoreFootprint → `health()` detects and prints "run `npm run setup -- --redeploy`". (−2)
6. Tx state-machine matrix + crash-restart recovery → one in-flight tx, resend same XDR, `invoice_paid` check on unknown outcome. (−2.5)
7. Iris tracker persistence, 429 lock-out, manual mint → in-process poll with 5-min timeout. (−2)
8. `proof.ts` + `verify.ts` meta-decoding fallback → one script, Horizon status + RPC code while in window. (−2)
9. Audit export, search/filter, "verify log" button → keep the hash chain + `npm run audit:verify`. (−1.5)
10. Flags LOOKALIKE (edit distance), READERS_DISAGREE; Arc chain; dark mode; PUBLIC_MODE/HOST/HUMAN_SIGNER options; Telegram; Freighter; C3 event. (−4)
11. Approvals page merged into Inbox detail ("Approve / Reject" buttons on WAITING rows) and Suppliers page reduced to list + Cancel/Activate. (−2)
12. Config `Secret` class + exhaustive validation → required-key check with fix hints. (−1)

Result ≈ 70–75 h. Order: CLI core loop with all 9 rows correct (22 Dec) → setup one-command on a clean clone (23 Dec) → dashboard Overview + Inbox detail + Trick box (24–25 Dec) → README/AGENTS/proof (26 Dec) → capture + video (27 Dec).

---

## Missing tests

Contract (in addition to contract-architect §9, which is a good list):
- invoice book capacity: fill to `MAX_INVOICES`, next `pay` refused with the new code, then `set_agent`, `set_paused`, `remove_allow` still succeed (H3).
- `set_rules(current)` clears pending (A14) — the Cancel button depends on it.
- `pay` at exactly `threshold` Ok and `threshold + 1` → 8; `propose` at `threshold` → 17.
- every admin fn called by the agent → auth error (A10), with **4-arg** mocks; `try_*` asserts the specific error, not just `is_err()` (the weak tests pass for the wrong reason).
- `check` while paused → 2; `approve` while paused → 2; `withdraw` while paused works.

App (none of these exist yet; all offline unless marked):
- Each red-team row through a FakeVault with lib.rs's exact check order: codes 4, 19, 18, 5, 4 + auth for row 9; **and** rows 5/6 actually produce a tx attempt (H1).
- Resent invoice with a renamed sender and with spelling variants → same `invoiceKey` (H2).
- Extraction on every fixture and every trick preset; amount never taken from the invoice number (L8).
- `rules.txt` parses with no wallets (H5); threshold 0 never reaches `set_rules`.
- `payRefused` when the re-simulation passes → no pay, no tx (M3); `/api/trick` never calls `pay`; `record` rejects an allowed verdict; `to-inbox` rejects a refused one.
- Every POST: 401 without token, 403 on wrong Host, 415 on non-JSON (H4).
- errors.ts covers 1–20 + Auth; #19 sentence uses the chain timelock (60 → "1 minute").
- CCTP: `0x…` → 12 zero bytes + 20 (left pad), bad EIP-55 rejected, gross-up rounds up to 10 units (M4).
- Audit hash chain: tamper detected; UPDATE/DELETE triggers abort.
- Config: refuses non-testnet passphrase; logging the config prints no secret.
- `agent/` imports nothing from `human/` (static).
- Live (`test:live`): rows 1–9 on a fresh vault, FAILED rows with `codeSource:"chain"`; re-run of `npm run demo` on the same vault still gives the same 9 outcomes (run tag).

---

## Inconsistencies between the five files (recommended version in **bold**)

| Item | Versions found | Recommend |
|---|---|---|
| Node | agent §1.1 ≥22.18; demo §3/§5 22.18; infra 12:41 ≥22.12 + flags | **Decide by CI on day 1 (H6)**; one value in all files |
| Timelock | 300 (agent, demo, interface); 60 (infra); 24 h (WIN_STRATEGY) | **60 s on all setup vaults, incl. video** (M1) |
| Demo rules | agent/demo/infra: 500/400/100/keep 100; interface wireframes 500/400/300/keep 200; deployed vault 500/400/300/100 | **500 / 400 / 100 / keep 100** |
| Invoice key | contract "upper, trim, no spaces"; agent keeps `[A-Z0-9-_/.]`; interface shows `ACME/1001`; demo `ACME/INV-1004`; infra `INV-1042-R3` | **`<SLUG from dest label>/<digits-letters only, INV prefix dropped>`**, e.g. `ACME/1001R3` (H2) |
| Fixture numbers | agent: stable; infra: `{{RUN}}` | **`{{RUN}}`** (M5) |
| WASM path | infra/demo board: `contracts/vault/warden_vault.wasm`; demo §3 + AGENTS.md draft: `contracts/wasm/` | **`contracts/vault/warden_vault.wasm`** |
| Message channel enum | agent `email|paste|demo`; interface `email|pasted|demo|trick`; infra `messages.source fixture|pasted|trick` | **`fixture|pasted|trick`** everywhere |
| Invoice status | interface `new|paid|bridging|waiting_approval|refused|rejected|expired|held`; infra `new|paid|paid_cross_chain|awaiting_approval|refused|rejected|ignored|error` | **interface's list + `error`**; put it in types.ts and the CHECK |
| Tx role | agent 7 roles; interface 11 (+`cctp_mint`); infra actions 12 (+`fund`,`setup`, no `cctp_mint`) | **one `TxRole` union in types.ts** = interface list + `fund`,`setup`; `actions.role` CHECK from it |
| Table names | agent `inbox_messages`, `policy_versions`; infra `messages`, `rule_versions` | **infra's** |
| Refusal verified | agent `codeSource`; interface `verified`; infra `refusal_verified` | keep all, **`verified = codeSource==="chain"`**, documented in types.ts |
| proposalId | agent `string`; interface/infra number | **number** (ids are small) |
| Chain names | `stellar` (invoice) vs `stellar-testnet` (tx) | keep both, **documented**: asset chain vs tx network |
| SSE event name | interface §4 `payee.changed` and `payees.changed` | moot if SSE is cut; else **`payee.changed`** |
| Env vars | agent `TICK_MS`, `EVM_PRIVATE_KEY` (manual mint); interface `HOST`,`HUMAN_SIGNER`,`PUBLIC_MODE`; infra lists none of these, ignores `EVM_PRIVATE_KEY`; LLM_PROVIDER `none|openai|anthropic` (agent) vs `+openai-compatible` (infra) | **infra's list + `TICK_MS`**; drop the rest with the cuts |
| Approvals channel | infra `dashboard|cli|telegram` | **add `demo-script`** (M2) |
| Proposal uniqueness | agent: partial unique index; infra DDL: plain index | **`CREATE UNIQUE INDEX … ON actions(invoice_key) WHERE role='propose' AND status IN ('awaiting_approval','approved')`** |
| Fixture shape | infra `{id,from,to,date,subject,body,attachments}`; agent `InboxMessage{…,channel,bodySha256}` | **infra file shape; loader maps to InboxMessage** |
| Demo outcome count | infra "7/7"; agent 9 rows | **9** |
| CCTP amount | contract: gross-up; agent: invoice amount | **gross-up** (M4) |

---

## Top 10 changes the lead must make

1. **Fix idempotency (H1):** attempt-level keys, a retry path, and a test that rows 5 and 6 really produce #19 and #18 FAILED txs.
2. **Derive the supplier slug from the destination's on-chain label and normalise invoice numbers aggressively (H2)**; fix the extraction regex for "pay INV-1004 (80 USDC)".
3. **Add an invoice-book cap + minimum amount to the vault in the one planned redeploy (H3)**, together with C1 (`cctp_changed`) and C10 (`get_timelock`, `get_cctp`); test that admin calls still work at the cap.
4. **Token + JSON content type + Host check on every POST route; drop or tighten PUBLIC_MODE (H4).**
5. **Make the parser accept rules without wallets (H5)**; test with the exact `fixtures/rules.txt`.
6. **Prove the Node launch on 22.12.0 / 22.x / 24.x / latest in CI on day 1, then fix one Node line in all docs (H6).**
7. **Apply the cut list (H7, §Hours):** no LLM, no SSE, rules edit via CLI, no live CI, no reset automation, simple tx/Iris handling. Target ≈ 70 h.
8. **One timelock (60 s) and one wording** ("one minute here, 24 h in real use") across setup, video, README, WIN_STRATEGY (M1); label scripted owner actions as `demo-script` (M2).
9. **Decide CCTP gross-up (M4) and the `{{RUN}}` run tag (M5)**, and make trick presets fill from the judge's own vault state; `payRefused` never falls through to `pay` (M3).
10. **Assign the orphans (M7):** `/api/demo/seed|run`, red-team harness script name, proposal unique index, retry route; and publish the resolved values from the inconsistency table above as one "frozen values" board entry before coding starts.
