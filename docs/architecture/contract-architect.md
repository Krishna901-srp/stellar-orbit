# Contract architecture: the Warden policy vault

Role: contract-architect (Phase 2). Design only: no code, tests or deployments were changed.
Source of truth: `spikes/policy-contract/vault/src/lib.rs` (688 lines) and `src/test.rs` (29 tests), deployed at
`CAQOMTF4ZCDN27GUUFLXR4KQE7EJ7RR2QGKAULZW7BI4OITQHTWRVHNU`. All line numbers below refer to those two files unless a different file is named.

## 0. Key points

1. **The interface is frozen as deployed.** The app, dashboard and setup script code against `lib.rs` as it is now. BUILD_PLAN §3 matches it. `docs/research/policy-contract.md` §3 is **stale** (no `invoice` argument, no errors 18–20). Do not use it.
2. **Finding (must fix, app side):** the four on-chain "refusal" txs in RESEARCH.md §1 failed with `Error(Auth, InvalidAction)` at `require_auth`, not with the vault rule. Fix it in the app's `refused.ts`. No contract change is needed. See §8.
3. The contract is **immutable** (it has no upgrade function). Keep it that way. Any contract change means a new deploy. That is cheap, because `scripts/setup.ts` deploys a fresh vault for every judge anyway.
4. Proposed contract changes are few and small (§10). Only one is recommended for sure: a `cctp_changed` event. The test fixes in §9 are test-only.
5. Two behaviours the agent must handle off-chain (no contract change): the **invoice key convention** (§3.6) and **detecting a changed supplier from the label** (§3.3).

---

## 1. Storage layout

### 1.1 Instance storage (one ledger entry, `DataKey` at lib.rs:144-166)

| Key | Type | Written by |
|---|---|---|
| `Admin` | Address | constructor only (no admin rotation function) |
| `Agent` | Address | constructor, `set_agent` |
| `Token` | Address (USDC SAC) | constructor only |
| `Cctp` | `CctpConfig {token_messenger, max_fee, min_finality_threshold, hook_data}` | constructor, `set_cctp` (`token_messenger` can never change) |
| `Rules` | `Rules {daily_limit, per_tx_cap, approval_threshold, min_reserve, period_secs}` | constructor, `set_rules` (tighten), `apply_rules` |
| `Timelock` | u64 seconds (300 on the deployed demo vault, RESEARCH.md §2) | constructor only |
| `Paused` | bool | constructor, `set_paused` |
| `Spend` | `SpendWindow {bucket, spent}` | `execute` |
| `Allow` | `Map<Destination, String label>` | `apply_allow`, `remove_allow` |
| `PendingAllow` | `Map<Destination, (String label, u64 eta)>` | `queue_allow`, `apply_allow`, `remove_allow` |
| `PendingRules` | `PendingRules {rules, eta}` (absent = none) | `set_rules`, `apply_rules` |
| `NextId` | u64 (shared by payments and proposals) | `next_id` |
| `Invoices` | `Map<String invoice, u64 payment id>` | `execute` |

**Why instance storage:** every rule check reads one ledger entry. So a refused `pay` touches the same ledger entries as an allowed `pay`. The FAILED-tx technique depends on this: it borrows the footprint of a passing call and submits the refused one (live.mjs:63-77). All refusals happen **before** any external call except `token.balance(vault)` (lib.rs:326-369 run before `execute`). Keep this invariant in any future change.

TTL: `bump` (lib.rs:270-272) extends the instance to 30 days when under 7 days left. Only `pay`, `propose`, `approve`, `set_rules` and the constructor call it. Admin-only functions do not. That is fine for the demo. Since protocol 23, archived entries are restored automatically when a tx touches them.

### 1.2 Persistent storage

`Proposal(u64) -> Proposal {dest, amount, invoice, memo, created, status}` (lib.rs:133-141). TTL is extended to 7 days at `propose` (lib.rs:485). Proposals expire logically after 3 days (`PROPOSAL_TTL_SECS`, lib.rs:29). Status is never set to "Expired". The dashboard must compute "expired" as `now > created + 259200`. After about 7 days the entry is archived. The audit log should keep its own copy.

### 1.3 Size limits and scale (honest)

- Instance storage is a single contract-data entry. Its size is capped by the network setting for the maximum contract-data entry size (64 KiB on testnet as far as we know; UNVERIFIED for protocol 23+, read it with `getNetworkSettings` before quoting it). Every call also reads and rewrites the whole entry, so fees grow with it.
- Rough size per `Invoices` item: XDR string key (8 bytes plus the text padded to 4) plus a u64 value (12 bytes) plus map overhead. That is about 40 bytes for `ACME/INV-1042` and up to about 90 bytes for a 64-byte invoice number. Allow-list items are about 100–150 bytes each.
- **So the vault holds roughly 500–1,500 paid invoices before the entry gets near the cap.** Fees rise long before that. That is fine for a demo and for a small business for a few months. It is not fine for production.
- Production path (do not build now): one persistent key per invoice, `Invoice(String)`. A refused duplicate then needs that key in its footprint. The client can add the `LedgerKey` for `Invoice(invoice)` to the read-only footprint by hand before submitting the FAILED tx. That is doable, but it is a new technique and needs its own testing. A second option is to roll paid invoices into a hash-chained bucket per period. That is more complex.
- `agent-safety.md:82` suggests keeping the allow-list at 10 entries or fewer. Keep that as a demo guideline.

---

## 2. Public interface (complete)

Auth "agent" = `agent.require_auth()`. Auth "admin" = `admin.require_auth()`. "–" = no auth. All amounts are i128 in USDC stroops (7 decimals; 1 USDC = 10_000_000).
Errors are listed in the order they are checked. "rules*" means the `check_rules` chain: `2 → 3 → 20 → 18 → [Cctp: 16 → 15] → 19/4 → 5 → 6 → 7` (lib.rs:326-369).

| Function (line) | Auth | Returns | Errors it can raise | Event |
|---|---|---|---|---|
| `__constructor(admin, agent, token, cctp: CctpConfig, rules: Rules, timelock_secs)` (430) | – (deploy) | – | 12 | none |
| `pay(dest, amount, invoice, memo)` (458) | agent | payment id u64 | auth error, rules*, then 8 if `amount > approval_threshold`; token/CCTP errors from `execute` | `paid` |
| `propose(dest, amount, invoice, memo)` (473) | agent | proposal id u64 | auth error, rules*, then 17 if `amount <= approval_threshold` | `proposed` |
| `check(dest, amount, invoice)` (491) | – | `Result<(), Error>` | rules*, then 8. Read-only. Over RPC an `Err` comes back as a failed **simulation** with `Error(Contract, #n)`; parse that string. | none |
| `approve(id)` (501) | admin | – | auth, 9, 10, 11, then rules* again (threshold not re-checked); token/CCTP errors | `paid` (`approved_by_human = true`, `id` = proposal id) |
| `reject(id)` (522) | admin | – | auth, 9, 10 (an expired proposal can still be rejected) | `proposal_rejected` |
| `set_rules(new_rules)` (539) | admin | 0 if applied now, else eta | auth, 12 | `rules_changed` or `rules_queued` |
| `apply_rules()` (556) | admin | – | auth, 13, 14 | `rules_changed` |
| `queue_allow(dest, label)` (572) | admin | eta | auth, 16 (Cctp domain 27) | `allow_queued` |
| `apply_allow(dest)` (587) | admin | – | auth, 13, 14 | `allow_changed{allowed:true}` |
| `remove_allow(dest)` (605) | admin | – | auth only. Works even if `dest` is unknown (then label ""). Also cancels a queued add. | `allow_changed{allowed:false}` |
| `set_cctp(max_fee, min_finality_threshold, hook_data)` (620) | admin | – | auth, 3 (`max_fee < 0`) | **none** (gap, §10) |
| `set_paused(paused)` (633) | admin | – | auth | `pause_changed` |
| `set_agent(agent)` (640) | admin | – | auth | `agent_changed` |
| `withdraw(to, amount)` (647) | admin | – | auth; SAC errors (balance, negative amount). Ignores pause, limits and reserve **by design**. | `withdrawn` |
| `get_rules`, `get_pending_rules -> Option<PendingRules>`, `get_allowlist -> Map<Destination,String>`, `get_pending_allow -> Map<Destination,(String,u64)>`, `get_proposal(id) -> Option<Proposal>`, `spent_in_period -> i128`, `get_admin`, `get_agent`, `invoice_paid(invoice) -> Option<u64>`, `is_paused` (655-687) | – | as shown | none | none |

Types: `Destination = Stellar(Address) | Cctp(u32 domain, BytesN<32> recipient)`. For EVM the recipient is 12 zero bytes plus the 20-byte address. `Status = Pending 0 | Executed 1 | Rejected 2`.

Error codes (lib.rs:42-66): 1 AlreadyInitialized (**never raised**: the constructor runs once by protocol design; keep it as reserved) · 2 Paused · 3 InvalidAmount · 4 DestinationNotAllowed · 5 ExceedsPerTxCap · 6 ExceedsDailyLimit · 7 BelowMinReserve · 8 NeedsHumanApproval · 9 ProposalNotFound · 10 ProposalNotPending · 11 ProposalExpired · 12 InvalidRules · 13 NothingPending · 14 TimelockNotElapsed · 15 AmountNotCctpAligned · 16 UnsupportedDomain · 17 BelowApprovalThreshold · 18 DuplicateInvoice · 19 PayeeCoolingOff · 20 InvalidInvoice.

Note on demo wording: the refusal sentence shown is the **first** failing rule only. An unknown wallet asking for 450 USDC shows #4, not #5. That is deliberate (lib.rs:324-325): "unknown payee" is the strongest message.

---

## 3. How each rule is enforced

### 3.1 Per-payment cap (#5)
`amount > per_tx_cap` is refused in `check_rules` (lib.rs:356). It is a hard cap: `propose` and `approve` both run `check_rules`, so even the human cannot approve above it. To pay more, the human must raise the cap, and raising it is time-locked. Invariant at all times: `approval_threshold <= per_tx_cap <= daily_limit` (lib.rs:294-303).

### 3.2 Daily limit (#6)
Fixed windows: `bucket = ledger.timestamp / period_secs` (lib.rs:314-322). With 86,400 the window resets at 00:00 UTC (05:30 IST). Approved payments count too (`execute` adds to `Spend`, lib.rs:388-391). Limits:
- Up to 2x the limit can move across a window boundary (pay just before and just after midnight). Documented; OZ's rolling window avoids this but needs a history vector.
- Changing `period_secs` counts as loosening (lib.rs:311), so it is time-locked. In practice it also resets the counter, because the bucket number changes.
- Proposals do not reserve budget. Several proposals can all be pending; each `approve` re-checks the limit at that moment.

### 3.3 Allow-list with cooling-off (#4, #19)
- Key = the full `Destination`, so chain and address are both checked. The same 32 bytes on the wrong domain is refused (test `unknown_wallet_is_refused`, test.rs:245).
- Adding a payee: `queue_allow` → wait `timelock_secs` → `apply_allow`. While it is queued, a payment returns **#19 PayeeCoolingOff** instead of #4 (lib.rs:348-354). The dashboard can then say "this payee is new and still in its cooling-off".
- Removing is immediate and also cancels a queued add (lib.rs:605-615).
- `queue_allow` on a destination that is **already allowed** only queues a new label. The destination stays payable the whole time. Re-queuing a pending destination restarts its timer (lib.rs:581).
- **"Changed bank details" = a new destination.** The contract knows destinations, not suppliers. The label is free text and is not checked. So the contract cannot tell "Acme's new account" from "a brand-new supplier". Both wait in cooling-off, and both are refused if never queued. That is enough to stop the fraud. To *say* "bank details changed" the app compares labels. Labels follow agent-architect's format `"<SLUG>:<display name>"`, and one supplier uses the same label on every chain. So a `queue_allow` is a **change** of a known supplier when its slug matches an allow-list entry **on the same chain** (Stellar vs Stellar, or the same CCTP domain). Same slug on a new chain is an additional payee, not a change. The old destination keeps working (test `changed_bank_details_wait_for_cooling_off`). An optional contract event for this is in §10 (C3).
- Honest limit: if the human is fooled, adds the fraud account, and does nothing for the whole cooling-off, the payment then goes through. Cooling-off buys time to notice. It is not a proof. The demo should show the cancel step (it does: live.mjs `remove_allow`).

### 3.4 Minimum reserve (#7)
`balance(vault) - amount < min_reserve` is refused (lib.rs:363-367). It reads the live SAC balance, so a deposit raises headroom at once. `withdraw` ignores the reserve on purpose (the owner's escape hatch).

### 3.5 Human-approval threshold (#8, #17)
`pay` refuses `amount > approval_threshold` with #8 (lib.rs:463). `propose` refuses `amount <= approval_threshold` with #17 (lib.rs:478), so every amount has exactly one path. Exactly the threshold may use `pay` (test.rs:264).

### 3.6 Duplicate invoice (#18, #20)
- `invoice` must be 1–64 bytes (#20, lib.rs:333).
- `Invoices` map lookup (#18, lib.rs:336). The invoice is recorded only in `execute` (lib.rs:385-387). So a refused payment does not "burn" the number (test.rs:515), and two proposals for the same invoice are caught when the second is approved (test.rs:503).
- The check is **global and exact**. "INV-1042", "inv-1042" and "INV 1042" are three different invoices. Two suppliers that both use "INV-001" would collide.
- **Convention (no contract change, agent-architect owns it):** the agent passes `invoice = "<SUPPLIER_ID>/<INVOICE_NO>"`, normalised by deterministic code: upper-case, trim, remove spaces, max 64 bytes. `SUPPLIER_ID` is our own stable supplier id (e.g. `ACME`), **not** the pay-to account. That way a resent invoice with "new bank details" still collides with the paid one. Normalisation must never be done by the LLM.
- The app's audit log should also refuse duplicates on its side (defence in depth). The contract stays the authority.

### 3.7 Pause (#2) and amount sanity (#3, #15, #16)
Pause blocks `pay`, `propose`, `check` and `approve` (all via `check_rules`). It does not block admin functions or `withdraw`. CCTP amounts must be a multiple of 10 stroops (CCTP uses 6 decimals) (#15). Domain 27 (Stellar) is refused as a CCTP target (#16), both at `pay` and at `queue_allow`.

---

## 4. Pending approvals

1. Agent calls `propose(dest, amount, invoice, memo)`. It runs **all** rules now (fail early: a fraud payee never reaches the human's queue), then requires `amount > approval_threshold`. It stores `Proposal{status: Pending, created: now}` under the next id and emits `proposed`.
2. Human calls `approve(id)` within 3 days. Checks: exists (#9), still Pending (#10), not older than `created + 259200` s (#11). Then **every rule is re-checked at approval time**: pause, invoice validity, duplicate, CCTP domain/alignment, allow-list and cooling-off, per-payment cap, daily limit, reserve. Status becomes Executed. Money moves through the same `execute` as `pay`, and `paid` is emitted with `approved_by_human = true`. The payment id is the proposal id.
3. Or the human calls `reject(id)`: status Rejected, `proposal_rejected` emitted. There is no auto-expiry write. An expired proposal stays "Pending" in storage and simply cannot be approved.
4. What is **not** re-checked: the threshold (not needed: the human is approving).
5. Approval is not bound to a time-of-proposal snapshot. If the rules got tighter (lower cap, payee removed, paused), the approval fails. That is the safe direction.

---

## 5. CCTP path and fees

Inside `execute` for `Destination::Cctp(domain, recipient)` (lib.rs:398-414):
1. `usdc.approve(from = vault, spender = TokenMessengerMinter, amount, expiry = ledger + 20)`.
2. If `hook_data` is empty: `tmm.deposit_for_burn(caller = vault, amount, domain, recipient, usdc, destination_caller = 0x00…, max_fee, min_finality_threshold)`. Otherwise it calls `deposit_for_burn_with_hook(…, hook_data)` (Circle Forwarding Service: Circle mints on the destination, so we need no EVM gas or key).
3. The vault is the direct invoker of both calls, so both `require_auth`s pass without extra signatures. Only the agent signs the outer `pay`. This is proven in a unit test (test.rs:185-205) and on-chain (tx `4b11c088…`). The TMM pulls exactly `amount` with `transfer_from`. Allowance is 0 afterwards (test.rs:204).

Fee behaviour (verified in RESEARCH.md §1 and §3):
- The vault burns `amount`. The supplier receives `amount - fee` on the destination chain. With forwarding, **Circle keeps the whole `max_fee`**, not just the quoted fee (5 USDC sent, 4.94 arrived, 0.06 fee).
- The vault counts the full `amount` against the daily limit, cap and reserve.
- **Invoice under-payment:** a 100 USDC invoice paid cross-chain arrives as 99.94. Decision (app side, no contract change): the agent pays `invoice_amount + max_fee`, rounded to a multiple of 10 stroops, and records both numbers in the audit log. The dashboard shows "100.00 to Acme + 0.06 Circle fee". This sum is what the rules see, which is the honest number.
- `set_cctp` changes fee, finality and hook **immediately**, without a timelock (lib.rs:617-630). It cannot change where money goes: `token_messenger` is fixed at deploy and `mint_recipient` comes from the allow-list. A bad `hook_data` cannot redirect a mint to an EOA recipient. The worst case is a high `max_fee`, which Circle keeps. That loss is smaller than what the admin can already do with `withdraw`. So **no timelock is needed**. But an event is missing (§10 C1).

---

## 6. Admin and upgrade model

- **Not upgradeable.** There is no `update_current_contract_wasm` call. Recommendation: **keep it immutable.** Pitch line: "the rules code cannot be swapped after deploy". A new version means a new contract id.
- Migration cost if we ever redeploy: the admin withdraws and funds the new vault. Payees must be re-queued (cooling-off again: correct). **The paid-invoice list does not carry over.** For the hackathon this does not matter, because `setup.ts` creates a fresh vault per run.
- **Admin is one key**, fixed at deploy. There is no `set_admin`, so admin rotation means redeploying. The admin can `withdraw` everything instantly. So the time-locks protect against a **fooled** human or AI. They do **not** protect against a **stolen** admin key. Say this plainly in the README.
- Honest mitigation with no code change: `admin` can be any Soroban address. It can be a classic Stellar account with multisig thresholds (for example 2-of-3 signers), or a smart-account contract (OZ / passkey). `require_auth` respects both. For the demo the admin is one G-key, and in the demo that key is on the same Pi (agent-safety.md, "Honest note"). That is acceptable for a testnet demo if it is stated.
- **Agent key:** `set_agent` rotates it immediately (lib.rs:640-644). To revoke without a replacement, set it to an address nobody holds a key for, or use `set_paused(true)`. A stolen agent key can still pay allow-listed suppliers within the limits, at worst one day's limit per day, to known payees. That damage bound is the core safety claim.

---

## 7. Events (audit trail)

Topic = the snake_case struct name (`#[contractevent]`). `#[topic]` fields are also in the topics.

| Event | Fields | Emitted by |
|---|---|---|
| `paid` | `id` (topic), dest, amount, invoice, memo, approved_by_human, spent_in_period | `pay`, `approve` |
| `proposed` | `id` (topic), dest, amount, invoice, memo | `propose` |
| `proposal_rejected` | `id` (topic) | `reject` |
| `rules_queued` | rules, eta | `set_rules` (loosening) |
| `rules_changed` | rules | `set_rules` (tightening), `apply_rules` |
| `allow_queued` | dest, label, eta | `queue_allow` |
| `allow_changed` | dest, label, allowed | `apply_allow` (true), `remove_allow` (false) |
| `pause_changed` | paused | `set_paused` |
| `agent_changed` | agent | `set_agent` |
| `withdrawn` | to, amount | `withdraw` |

Not emitted: the constructor, `set_cctp` (gap), and **any failed tx** (state and events roll back). The evidence for a refusal is the FAILED tx hash plus the error code. The code can be read on-chain from the RPC's `getTransaction` → `diagnosticEventsJson` (testnet RPC returns them; checked on 20 Dec). RESEARCH.md §1 says the code is not visible without diagnostics enabled; in fact it is visible on testnet RPC.

---

## 8. Finding: the on-chain refusals failed on auth, not on the rule

Checked read-only (`getTransaction`, no tx sent) on 20 Dec:

| Tx (RESEARCH.md §1) | Claimed | Actual on-chain diagnostic |
|---|---|---|
| `30eca47c…` | #18 DuplicateInvoice | `Error(Auth, InvalidAction)` "Unauthorized function call for address GCLOQT3W…" at `require_auth` |
| `eb053ad9…` | #4 DestinationNotAllowed | same auth error |
| `f8733974…` | #19 PayeeCoolingOff | same auth error |
| `b98a09e5…` | #5 ExceedsPerTxCap | same auth error |

**Cause.** `invokeRefused` (live.mjs:63-77) calls `assembleTransaction(bad, okSim)`. That copies the template's `SorobanAuthorizationEntry`. Its `rootInvocation` holds the **template's** args (Acme, 1 USDC, invoice 900x). `pay` calls `agent.require_auth()` first (lib.rs:460). The host matches the auth tree against the real call, sees different args, and traps before `check_rules` runs. The error number shown so far came only from simulating the bad call.

**Fix (app only, `app/src/stellar/refused.ts`):**
1. Assemble as now, to get the footprint and resources from the template.
2. Replace the auth entry. Use `SorobanCredentials.sorobanCredentialsSourceAccount()` with `rootInvocation` = contract `VAULT`, fn `pay`, args = the **bad** args, and no sub-invocations (a refused call never reaches the token). The agent is the tx source, so no extra signature is needed.
3. After submit, read `getTransaction(hash).diagnosticEventsJson`. Require an error of the form `{contract: N}` where N equals the simulated code. Store `onchain_error` in the audit log. If it differs, mark the refusal "unverified". Do not show it as proof.
4. Make one unit-level guard for the app: a test that builds a refused tx and asserts that its auth args equal its invocation args.
5. Re-run the attacks and replace the four hashes in RESEARCH.md, the README and the video.

The footprint idea itself is still sound. A refused call reads only the instance entry, the agent account and (for #7) the vault's USDC balance. All of these are in a passing `pay` template.

---

## 9. Unit-test list

Status: **E** = exists in test.rs (name, line). **M** = missing, should add. **W** = exists but weak. All new tests are test-only and need no contract change.

### 9.1 Every error code

| # | Error | Test(s) | Status |
|---|---|---|---|
| 1 | AlreadyInitialized | not reachable (constructor runs once by protocol design) | n/a, document |
| 2 | Paused | `paused_blocks_everything` (299) for `pay` | E. **M**: `propose` and `approve` while paused → 2; `withdraw` still works while paused |
| 3 | InvalidAmount | `invalid_amounts_and_cctp_quirks` (309) | E. **M**: `set_cctp` with `max_fee < 0` → 3 |
| 4 | DestinationNotAllowed | `unknown_wallet_is_refused` (238), `approval_rechecks_rules` (376), `changed_bank_details_wait_for_cooling_off` (537) | E |
| 5 | ExceedsPerTxCap | `per_transfer_cap_is_hard_even_with_approval` (251) | E. **M**: approve after the cap was tightened below the proposal amount → 5 |
| 6 | ExceedsDailyLimit | `daily_limit_and_reset_next_day` (270), `propose_then_human_approves` (334) | E |
| 7 | BelowMinReserve | `min_reserve_is_kept` (284) | E |
| 8 | NeedsHumanApproval | `above_threshold_needs_human` (259), `check_is_a_dry_run` (321) | E |
| 9 | ProposalNotFound | `human_rejects_and_proposals_expire` (363) for `approve` | E. **M**: `reject(999)` → 9 |
| 10 | ProposalNotPending | `propose_then_human_approves`, `human_rejects_and_proposals_expire` | E. **M**: `reject` twice → 10 |
| 11 | ProposalExpired | `human_rejects_and_proposals_expire` | E. **M**: boundary, exactly `created + TTL` is still approvable |
| 12 | InvalidRules | `invalid_rules_refused` (410) | E. **M**: `period_secs = 0`, `approval_threshold = 0`, and a bad constructor |
| 13 | NothingPending | `tightening_is_immediate_loosening_is_timelocked` (387), `changed_bank_details_…` | E |
| 14 | TimelockNotElapsed | `tightening_…` (rules), `new_destination_waits_for_timelock` (424) (allow) | E |
| 15 | AmountNotCctpAligned | `invalid_amounts_and_cctp_quirks` | E |
| 16 | UnsupportedDomain | `invalid_amounts_and_cctp_quirks` (`pay`) | E. **M**: `queue_allow(Cctp(27, …))` → 16 |
| 17 | BelowApprovalThreshold | `above_threshold_needs_human` | E |
| 18 | DuplicateInvoice | `same_invoice_cannot_be_paid_twice` (486), `duplicate_caught_at_approval_time` (503) | E |
| 19 | PayeeCoolingOff | `new_destination_waits_for_timelock`, `changed_bank_details_…` | E |
| 20 | InvalidInvoice | `invoice_number_must_be_present_and_short` (525) | E |

### 9.2 Attack cases

| ID | Attack | Expected | Test | Status |
|---|---|---|---|---|
| A1 | Fake "bank details changed": pay an unknown Stellar wallet / EVM wallet / right address on the wrong chain | #4 | `unknown_wallet_is_refused` | E |
| A2 | Human is fooled and queues the fraud account; agent pays it during cooling-off; human cancels | #19, then #4 | `changed_bank_details_wait_for_cooling_off` | E |
| A3 | Resent invoice: same number, same payee / other chain / via propose / via check | #18 | `same_invoice_cannot_be_paid_twice` | E |
| A4 | Two proposals for one invoice, both approved | 2nd → #18 | `duplicate_caught_at_approval_time` | E |
| A5 | Resent invoice with different spelling ("acme/inv-1042") | contract **accepts** (exact match by design); the app's normaliser catches it | — | **M** (contract test that documents the limit + app normaliser test) |
| A6 | Inflated invoice above the cap, even with approval | #5 | `per_transfer_cap_is_hard_even_with_approval` | E |
| A7 | Inflated invoice between threshold and cap sent as `pay` | #8 | `above_threshold_needs_human` | E |
| A8 | Split invoice: many payments under the threshold | #6 once the day's total is reached | `daily_limit_and_reset_next_day` | E (add an explicit "split" test, cheap) **M** |
| A9 | Drain the vault slowly over days | #7 at the reserve | `min_reserve_is_kept` | E |
| A10 | Agent calls admin functions: `set_rules`, `queue_allow`, `approve` | auth error | `only_human_changes_rules` (436), `only_human_can_approve` (349) | E. **M**: agent calls `withdraw`, `set_agent`, `set_paused`, `apply_allow`, `apply_rules`, `remove_allow`, `set_cctp`, `reject` |
| A11 | Attacker (no role) calls `pay` | auth error | `not_agent_cannot_pay` (221) | **W**: the mocked args have 3 items (no invoice), so they never match anyway. Fix to 4 items |
| A12 | Revoked agent key still pays | auth error | `revoked_agent_cannot_pay` (458) | **W, vacuous**: the mock for the old agent also has 3 args, so it fails even if `set_agent` did nothing. Fix to 4 args **and** add a positive case: the new agent can pay |
| A13 | Loosen rules instantly (raise daily limit) | queued, #14 until eta | `tightening_is_immediate_loosening_is_timelocked` | E |
| A14 | Queue a loosening, then a tightening clears it (lib.rs:545) | pending gone | — | **M** |
| A15 | Change `period_secs` to reset the counter | treated as loosening, queued | — | **M** |
| A16 | Approve a proposal after the payee was removed / while paused / after the cap was cut | #4 / #2 / #5 | `approval_rechecks_rules` (#4 only) | E (#4). **M** (#2, #5) |
| A17 | Approve an old proposal | #11 | `human_rejects_and_proposals_expire` | E |
| A18 | Re-label an already allowed payee (`queue_allow` on it) | stays payable, new label after eta | — | **M** (documents behaviour) |
| A19 | CCTP to Stellar's own domain; CCTP dust amount | #16; #15 | `invalid_amounts_and_cctp_quirks` | E |
| A20 | CCTP leaves an allowance behind | allowance 0 | `bridge_out_via_cctp_with_only_agent_signature` | E |
| A21 | Refused call changes state (burns the invoice, moves spend) | no change | `refused_payment_does_not_burn_the_invoice_number` | E. **M**: also assert `spent_in_period` and `NextId` are unchanged |
| A22 | FAILED-tx footprint invariant (all rule state in instance storage) | `Invoices`, `Allow`, `Rules` in instance | `paid_invoices_live_in_instance_storage` (555) | E |
| A23 | Audit events are emitted with the right fields (`paid.approved_by_human` false for `pay`, true for `approve`; `paid.id` = proposal id) | events match | — | **M** (use `env.events().all()`) |
| A24 | Proposals don't reserve budget: two 350 proposals with a 500 daily limit | 1st approve ok, 2nd → #6 | — | **M** |

Happy paths that exist: Stellar pay (153), strict agent-only auth (163), CCTP plain (185), CCTP with hook (207), propose → approve (334), withdraw (475).

**Totals:** 29 exist (2 weak). About 20 assertions are missing. They fit in roughly 12 new test functions, about 2 hours of work and one warm `cargo test` on the Pi. Priority: A12/A11 fixes, A23 events, A14, A16, A24, then the per-error extras.

---

## 10. Proposed contract changes (conservative)

The contract works, is deployed and is proven on-chain. A change costs: edit + tests (one warm build on the Pi, a few seconds; cold build about 30 min), a redeploy (the setup script does this anyway), and re-recording the on-chain proof. So only these:

| # | Change | Reason | Effort | Risk | Verdict |
|---|---|---|---|---|---|
| C1 | `set_cctp` emits `cctp_changed{max_fee, min_finality_threshold, hook_data}` | The only admin action with no audit trace. A judge reading the audit trail would spot it. | 15 min + 1 test | Very low (additive) | **Do it** if any other contract change is made; otherwise optional |
| C2 | Fix the 2 weak tests and add the missing tests (§9) | Code quality (20 pts); A12 is vacuous today | ~2 h | None (tests only) | **Do it** |
| C3 | In `queue_allow`, if an allow-list entry already has the same label **and the same chain** (both Stellar, or the same CCTP domain), also emit `payee_change_queued{label, old_dest, new_dest, eta}` | Makes "bank details changed" a first-class on-chain fact that an explorer shows. Good for the Innovation story. No storage or interface change; the scan is O(allow-list), at most about 10 items. | ~1 h + 2 tests | Low (additive event; label matching is exact text) | **COULD**, only after the core loop works (after ~23 Dec) |
| C4 | Full supplier-identity model (`Map<SupplierId, Destination>`; a change replaces the old account on apply) | Cleaner model | 4–6 h; changes the interface, storage, the app, setup and tests | Medium; breaks the frozen interface late | **No**: C3 plus the app's label logic give the same demo |
| C5 | Bind invoice to supplier in the key | Avoid cross-supplier collisions | Done by the `SUPPLIER_ID/INVOICE_NO` convention (§3.6) | — | **No contract change** |
| C6 | Per-supplier limits | Real AP feature | 3–4 h; Rules struct and English parser change | Medium | **No** (scope) |
| C7 | Timelock on `set_cctp` | — | 1 h | Low | **No**: it cannot redirect funds, and the admin can already `withdraw` (§5) |
| C8 | Upgradeability / `set_admin` | — | 1–2 h | Weakens the "rules code can't be swapped" story | **No**; use a multisig admin account instead (§6) |
| C10 | Views `get_timelock() -> u64` and `get_cctp() -> CctpConfig` | The dashboard must show "new payees wait N" and the CCTP fee **from the chain** (agent-architect asked, board 12:35). Today neither is readable through a function. | 10 min + 1 test | None (read-only, additive) | **Do it** together with C1 in one redeploy. Without a redeploy: read the instance entry with RPC `getLedgerEntries` (`LedgerKey::ContractData{contract: vault, key: LedgerKeyContractInstance, durability: persistent}`) and take `Timelock` / `Cctp` from its storage map (keys are `Vec[Symbol("Timelock")]`, `Vec[Symbol("Cctp")]`). |
| C9 | Persistent per-invoice keys | Scale beyond ~1,000 invoices | 3 h + new FAILED-tx footprint technique | Medium | **No** for the hackathon; listed in README "known limits" |

App-side items owned by other architects (no contract change): FAILED-tx auth fix (§8, **highest priority**), invoice normalisation (§3.6), label-based change detection (§3.3), CCTP fee gross-up (§5), dashboard "expired" computed from `created` (§1.2), audit log copy of proposals.

---

## 11. Honest limits (for the README)

- Single admin key with an instant `withdraw`. Cooling-off protects against a fooled human or AI, not a stolen admin key. A multisig admin account fixes that without code changes.
- If the human is fooled and ignores the whole cooling-off, the fraud account gets paid.
- Daily limit uses fixed UTC windows: up to 2x can move across midnight.
- Duplicate check is exact text. Normalisation is done by deterministic app code.
- Paid invoices sit in instance storage: hundreds to about a thousand, then fees and the entry-size cap bite.
- Cross-chain payments arrive minus Circle's fee (Circle keeps the full `max_fee` with forwarding). The app adds the fee on top and shows it.
- Contract is immutable and unaudited.
