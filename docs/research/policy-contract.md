# policy-contract: how Warden enforces the human's rules on-chain

Status: research + design + spike. Spike code: `spikes/policy-contract/vault/` (Rust, soroban-sdk 30.1.0).
Helper: `spikes/policy-contract/cctp_spec.mjs` (prints any testnet contract's function signatures from its on-chain spec).

## 1. Decision

**Build a small custom "policy vault" Soroban contract that holds the treasury USDC.**
The agent's key can only call `pay` / `propose` on the vault; it has no key that can move the USDC directly.
The human (admin) approves above-threshold payments and is the only one who can change rules.

Our bias ("small, well-tested custom vault") is **confirmed**, with one correction: the OpenZeppelin
building blocks add little here. The only parts that would fit (Ownable / Pausable) are 5-line patterns, and
pulling OZ v0.8.0 would pin us to soroban-sdk 28 while the hackathon pins SDK 30. So the spike uses plain
soroban-sdk 30.1.0. (We can still cite OZ's audited SpendingLimit design as the reference for the window logic.)

## 2. Options compared (evidence below)

| Option | Time to build | Audit / safety | Clear on-chain rejection | Can call CCTP deposit_for_burn | Covers all 5 rules |
|---|---|---|---|---|---|
| **Custom policy vault** (chosen) | ~1 day incl. tests (spike already written) | Our code, unaudited, but ~450 lines, 20+ unit tests, one trust boundary | Yes: `Error(Contract, #4)` = DestinationNotAllowed etc. | **Yes**, vault is the `caller`; direct-invoker auth covers approve + deposit_for_burn (proven in unit test with a TMM mock that does the same token calls as Circle's source) | Yes, all in one place |
| OZ smart account (stellar-accounts v0.8.0) + policies | 2-4 days | Library audited (v0.8.0 audit PDF in repo); our custom policies would not be | Yes (policy panics, e.g. SpendingLimitExceeded) | Awkward: the OZ SpendingLimit policy only counts `fn_name == "transfer"` and returns NotAllowed for anything else, so approve + deposit_for_burn would need our own policy anyway | No: only spending limit + signer thresholds ship; allowlist, reserve, amount-based approval = 3 custom policy contracts |
| Smart Account Kit (TS client for OZ smart accounts, passkeys) | same as above + passkey UX | Kit is a client; contracts as above | same | same | same |
| Raw custom account `__check_auth` (agent signs as the treasury account, contract checks every auth context) | 2-3 days | Unaudited; `__check_auth` must inspect every nested auth context (approve, transfer_from, deposit_for_burn) correctly. Easy to get wrong | Yes, but errors surface as auth failures, less readable | Yes, but every sub-invocation must be whitelisted by fn name and args | Yes, but harder to reason about |

### Evidence
- OZ releases: v0.8.0 published 2026-10-20 (stable, audited: `audits/Stellar Contracts Library v0.8.0 Audit.pdf`); v0.9.0-rc.1 2026-12-04 says "has not yet been audited". Source: `api.github.com/repos/OpenZeppelin/stellar-contracts/releases`, `.../contents/audits`.
- OZ v0.8.0 workspace pins `soroban-sdk = "28.0.0"` (Cargo.toml line 57). Latest soroban-sdk on crates.io: 30.1.0 (2026-12-18). Full Orbit Resources tab pins SDK 30.0.0 (landscape agent, BOARD).
- OZ SpendingLimit policy (`packages/accounts/src/policies/spending_limit.rs@v0.8.0`, lines 233-318): counts only `transfer` (arg 2), rolling window in ledgers, any other context panics `NotAllowed`. Policies shipped in v0.8.0: `simple_threshold.rs`, `spending_limit.rs`, `weighted_threshold.rs` only. Max 5 policies per context rule (README).
- v0.8.0 smart accounts changed the signed digest (`AuthDigestPreimage`), so TS signing needs the new flow: more client work for a smart account; none for the vault (agent is a plain G-account).
- CCTP on Stellar (`circlefin/stellar-cctp`, `contracts/token-messenger-minter-v2/src/contract.rs` 237-248 and `deposit.rs` 300-306): `deposit_for_burn` does `caller.require_auth()`, then `usdc.transfer_from(spender = TMM, from = caller, to = TMM)` and `usdc.burn(TMM)`. So the depositor must `approve` the TMM first. Signature (from the testnet contract spec via `cctp_spec.mjs`): `deposit_for_burn(caller: Address, amount: i128, destination_domain: u32, mint_recipient: BytesN<32>, burn_token: Address, destination_caller: BytesN<32>, max_fee: i128, min_finality_threshold: u32)`, plus `deposit_for_burn_with_hook(..., hook_data: Bytes)`. Testnet TMM: `CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP`.
- Amount is in 7-decimal local units; TMM floors to a multiple of 10 and leaves the dust with the caller. The vault therefore refuses CCTP amounts with `amount % 10 != 0`.

## 3. Design

### Roles
- **admin** = the human (G-address). Approves big payments; the only one who changes rules, allowlist, agent, CCTP settings; can pause; can withdraw (escape hatch).
- **agent** = the AI's key (G-address). Can only call `pay` and `propose`. Rotatable/revocable by admin (`set_agent`).
- Nobody else can do anything except read.

### Rules (all amounts i128, USDC 7 decimals: 1 USDC = 10_000_000)
```
Rules { daily_limit, per_tx_cap, approval_threshold, min_reserve, period_secs }
invariant: period_secs > 0, min_reserve >= 0, 0 < approval_threshold <= per_tx_cap <= daily_limit
```
- **Allowlist**: `Map<Destination, String label>`, `Destination = Stellar(Address) | Cctp(u32 domain, BytesN<32> recipient)`. EVM recipient = 12 zero bytes + 20-byte address. Domain 27 (Stellar itself) is refused for Cctp.
- **Daily limit**: fixed windows by ledger timestamp, `bucket = ledger.timestamp / period_secs`. With 86400 it resets at 00:00 UTC (05:30 IST). Known limit: up to 2x the limit can move across a midnight boundary (OZ's rolling window avoids this at the cost of a history vector; acceptable for the demo, documented).
- **Per-transfer cap**: hard, even with human approval.
- **Approval threshold**: `amount > threshold` cannot use `pay`; must `propose` then admin `approve`. Approved payments count toward the daily limit.
- **Min reserve**: `vault_balance - amount >= min_reserve`, checked on every payment.

### Check order (what error the demo shows)
`paused(2) -> amount<=0(3) -> [Cctp only: domain 27(16), amount%10(15)] -> allowlist(4) -> per_tx_cap(5) -> daily(6) -> reserve(7) -> threshold(8, pay only)`.
`propose` runs the same checks (an attacker's address never reaches the human's queue); `approve` re-runs them at execution time.

### Rule changes (only the human; tightening immediate, loosening time-locked)
- `set_rules(new)`: if every field is at least as strict (and period unchanged) -> applied now, returns 0. Otherwise queued with `eta = now + timelock_secs`, returns eta; `apply_rules()` after eta.
- `queue_allow(dest, label)` -> eta; `apply_allow(dest)` after eta. `remove_allow(dest)` immediate (also cancels a queued add).
- `set_paused(bool)`, `set_agent(addr)`: immediate (kill switch / key rotation).
- `set_cctp(max_fee, min_finality, hook_data)`: immediate (cannot change where money goes; the TMM address is fixed at deploy).
- `timelock_secs` is set at deploy (e.g. 60 s for the demo, 24 h for "real").

### Storage layout
Instance storage (ONE ledger entry, so an allowed and a refused `pay` have the same footprint; this matters for agent-safety's "submit a failing tx on-chain" trick):
`Admin, Agent, Token, Cctp(CctpConfig), Rules, Timelock(u64), Paused(bool), Spend(SpendWindow{bucket, spent}), Allow(Map), PendingAllow(Map<Destination,(String,u64)>), PendingRules(Option), NextId(u64)`.
Persistent: `Proposal(u64) -> Proposal{dest, amount, memo, created, status}` (TTL extended 7 days; proposals expire after 3 days).
A refused `pay` reads only instance + the vault's own USDC balance entry, and never touches the recipient's balance (it panics before the transfer).

### Interface
```rust
// deploy (constructor)
__constructor(admin: Address, agent: Address, token: Address, cctp: CctpConfig, rules: Rules, timelock_secs: u64)
CctpConfig { token_messenger: Address, max_fee: i128, min_finality_threshold: u32 /*1000 fast, 2000 std*/, hook_data: Bytes /*empty = plain burn*/ }

// agent (agent.require_auth)
pay(dest: Destination, amount: i128, memo: String) -> u64            // <= threshold
propose(dest: Destination, amount: i128, memo: String) -> u64        // > threshold

// anyone, read-only dry run (for the dashboard "policy simulator")
check(dest: Destination, amount: i128) -> Result<(), Error>

// human (admin.require_auth)
approve(id: u64)        reject(id: u64)
set_rules(new_rules: Rules) -> u64       apply_rules()
queue_allow(dest: Destination, label: String) -> u64   apply_allow(dest)   remove_allow(dest)
set_paused(paused: bool)   set_agent(agent: Address)   set_cctp(max_fee, min_finality_threshold, hook_data)
withdraw(to: Address, amount: i128)

// views
get_rules, get_pending_rules, get_allowlist, get_pending_allow, get_proposal(id), spent_in_period, get_admin, get_agent, is_paused
```
CCTP path inside the vault: `usdc.approve(vault, tmm, amount, ledger+20)` then `tmm.deposit_for_burn(caller = vault, ..., destination_caller = 0x00..)` (or `_with_hook` if `hook_data` is set). The approval is exactly the amount and is fully consumed (test asserts allowance 0 after).

### Error codes (`Error(Contract, #n)` on-chain)
| # | name | meaning for the dashboard |
|---|---|---|
| 1 | AlreadyInitialized | (reserved; constructor runs once) |
| 2 | Paused | Treasury is frozen by the owner |
| 3 | InvalidAmount | Amount must be positive |
| 4 | DestinationNotAllowed | Wallet/chain is not on the approved list |
| 5 | ExceedsPerTxCap | Above the per-payment maximum |
| 6 | ExceedsDailyLimit | Would break today's spending limit |
| 7 | BelowMinReserve | Would drop the treasury below its safety reserve |
| 8 | NeedsHumanApproval | Above the approval threshold; use propose |
| 9 | ProposalNotFound | |
| 10 | ProposalNotPending | Already approved/rejected |
| 11 | ProposalExpired | Older than 3 days |
| 12 | InvalidRules | Rules inconsistent (threshold > cap > daily, negative) |
| 13 | NothingPending | No queued change |
| 14 | TimelockNotElapsed | Change still waiting |
| 15 | AmountNotCctpAligned | CCTP amount must be a multiple of 0.000001 USDC |
| 16 | UnsupportedDomain | Cctp destination cannot be Stellar (27) |
| 17 | BelowApprovalThreshold | propose is only for amounts above threshold |

### Events (audit trail; NOTE a failed tx emits no events, its evidence is the failed tx hash + error code)
`paid{id; dest, amount, memo, approved_by_human, spent_in_period}`, `proposed{id; dest, amount, memo}`, `proposal_rejected{id}`,
`rules_queued{rules, eta}`, `rules_changed{rules}`, `allow_queued{dest, label, eta}`, `allow_changed{dest, label, allowed}`,
`pause_changed{paused}`, `agent_changed{agent}`, `withdrawn{to, amount}`. (Topic = snake_case struct name via `#[contractevent]`; `#[topic]` fields also in topics.)

### Known limits / follow-ups
- Admin is a single G-key. For the demo that is the human's wallet; a real deployment would make admin a multisig or an OZ smart account (passkey). Out of scope.
- `withdraw` lets the human take funds out without rules (by design: the human is the owner).
- Contract is not upgradeable in the spike (simplest + safest story: "the rules code cannot be swapped"). If we want upgrades, admin-only + time-locked.
- Fixed-window daily limit (see above).

## 4. Test results
(filled in below after running on the Pi)
