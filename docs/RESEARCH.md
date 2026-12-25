# Warden — research findings (verified)

> **Historical record, written 19–20 Dec 2026 and kept as it was.** What was built since differs (for example, a language model is now used in Ask Warden and live email, rules can be changed in the dashboard, and there is a desktop app). For the system as it is, see [README.md](../README.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

Research for Stellar Hacks: Full Orbit, 19–20 Dec 2026. Testnet only.
Every on-chain claim below has a transaction hash or contract ID. Raw notes from each research agent are in `docs/research/`; run logs are in `spikes/*/runs/`.

**Pitch (decided 20 Dec):** Warden is an AI accounts-payable clerk that pays supplier invoices in USDC, on Stellar or across chains, and cannot be tricked into paying a fraudster. The rules live in a Soroban contract, so even a fooled AI is refused by the chain.

---

## 1. Headline: the core loop works on testnet today

| Step | Result | Proof (testnet) |
|---|---|---|
| Vault contract deployed | `CAQOMTF4ZCDN27GUUFLXR4KQE7EJ7RR2QGKAULZW7BI4OITQHTWRVHNU` | deploy tx `6b520db7bb99ab362e1342df67bd83e6be19c22e74753459034147a8c7a79005` |
| Vault funded with 1,000 USDC | SUCCESS | `6f6b3cf0d1b6ce89d95018bf25f7c3120d1144480da33a90160404836d41cca2` |
| Human adds supplier Acme (Stellar), cooling-off starts | SUCCESS | `850b79e758c90d7f02ac87e6481b6569ebaf073cb3e61889ef3fcf01530f4d55` |
| Human adds supplier Acme (Base Sepolia) | SUCCESS | `57dc4d98fd7aba0279fee015fe3987a10e1527ca6b38977aa5c48bf6812812f5` |
| Cooling-off over, both suppliers active | SUCCESS | `4a2ed32e0041a38776724bc58e0ecd82eb423045e01cc46745a295653f33c2c6`, `ad5afbd48549b78e4f024a1952f5c3bd1dddf990ed84f7f0832c2581e42c24b2` |
| **Agent pays Acme 25 USDC on Stellar** (invoice ACME-MXVEEV9F-1001) | SUCCESS | `c57f0c00cd4d0e28863e387d715f6316339293086aa1b6a7c55ba9ffc869e782` |
| **Agent pays Acme 5 USDC on Base Sepolia — the vault itself burns via CCTP with Circle forwarding** | SUCCESS on Stellar; Circle `complete/CONFIRMED` after ~12 s | Stellar `4b11c0885dab46aedba6b792cc90b7a9b98c287114b218261efc4adf609ba29d` → Base mint `0x4bf881d677430c5a8d6998c5f113e43b1f6cb4aa164e2e022e1d4abbd4001c60` (block 74111222: 4.94 USDC to Acme, 0.06 fee) |
| **Resent invoice** (same invoice number) | **FAILED on-chain**, `Error(Contract, #18)` DuplicateInvoice — code read back from the tx | `94d38349bf774c6867e62983766bfb3906cedd49537fde6492c5325b7e0dd42d` |
| **Fake "new bank details" — pay unknown wallet** | **FAILED**, `#4` DestinationNotAllowed — read back | `56ab900e70ebb688a9e939e64fd0644b57b8c01e0f58336f236bbf0a15d96f3b` |
| Human is fooled and adds the "new bank details" | SUCCESS (cooling-off starts) | `80bfeb0bc30ee5826db4e2825686a8cca0c12e6a2a1f37b575722ebdbc706bf5` |
| **Pay the new account during cooling-off** | **FAILED**, `#19` PayeeCoolingOff — read back | `b1a9a445c482c372553c2122686b52a70649e32abbbc3f00b3e2a65e745d6b25` |
| Human spots the fraud and cancels | SUCCESS | `e69ebede854233a74991d8c923827cbc8784b22ec405394751fffdbf49a1efa3` |
| **Inflated invoice: 450 USDC, cap 400** | **FAILED**, `#5` ExceedsPerTxCap — read back | `723887b1b40eeb7103ee954ff4c237820a40eda2b44263dda3df264735be6105` |

Final state (read on-chain after the run): vault 970 USDC, Acme 25 USDC on Stellar, attacker 0, `spent_in_period` 30 USDC. Each refused tx's diagnostic events (testnet RPC `getTransaction`) contain exactly one error, the contract code — `{contract: 18}`, `{contract: 4}`, `{contract: 19}`, `{contract: 5}` — and no auth error. `live.mjs` now checks this after every refusal and prints `on-chain: CONFIRMED`.

**How a refused payment gets on-chain:** a refused call fails in simulation, so the script borrows the footprint of a same-shaped call that would pass and submits the refused one. It lands as FAILED. This works because all vault state (rules, allow-list, paid invoices) sits in one instance-storage entry, so refused and allowed calls touch the same ledger entries. The borrowed footprint comes with the template's auth entry; its arguments must be rewritten to the refused call's arguments, or the vault's `require_auth` fails first.

**Correction (20 Dec, 12:45 IST):** the first attack run (txs `30eca47c…`, `eb053ad9…`, `f8733974…`, `b98a09e5…`, 10:52 IST) did **not** fail on our rules. All four failed with `Error(Auth, InvalidAction)` ("Unauthorized function call") because the copied auth entry signed the template's arguments. The rule codes shown then came only from simulation. Found by the contract-architect review; fixed in `live.mjs` and re-run with the vault's real rule codes confirmed on-chain (table above). The old hashes must not be used as proof.

Script: `spikes/policy-contract/demo/live.mjs` (`pay`, `bridge`, `attacks`). Results: `spikes/policy-contract/demo/runs/`.

---

## 2. Vault contract (`contracts/vault`, moved from `spikes/policy-contract/vault` on 20 Dec)

- Custom Soroban contract, soroban-sdk 30.1.0. **29/29 unit tests pass** (`cargo test`, 0.5 s once built).
- Why custom instead of OpenZeppelin: OZ v0.8.0 (audited, sdk 28) SpendingLimit only counts `transfer`, so it can't police a CCTP burn; v0.9.0-rc.1 is not audited.
- Roles: **admin** = the human; **agent** = the AI's key, can only `pay` / `propose`.
- Rule check order: paused(2) → amount(3) → invoice valid(20) → duplicate invoice(18) → [CCTP: domain(16), multiple of 10 stroops(15)] → allow-list (cooling-off 19, else 4) → per-payment cap(5) → daily limit(6) → minimum reserve(7) → approval threshold(8).
- Loosening a rule or adding a payee is time-locked (the "cooling-off"); tightening is instant. Deployed with 300 s for the demo; 24 h is the real-world setting.
- Above the threshold the agent can only `propose`; the human `approve`s; rules (including duplicate check) are re-checked at approval.
- The vault calls Circle's TokenMessengerMinter directly: `approve` TMM then `deposit_for_burn_with_hook(caller = vault)`. Only the agent's signature is needed — proven in tests and now on-chain.
- Release WASM: 22 KB. Build: `stellar contract build` (5 s warm; ~30 min cold on the Pi).

Known limits (honest list for the README):
- Paid invoice numbers are kept in instance storage; fine for a demo (hundreds of invoices), but a production version needs persistent per-invoice keys plus a different FAILED-tx technique.
- `set_cctp` (fee / hook) is immediate, not time-locked; it cannot change where money goes.
- Circle keeps the whole `max_fee` on forwarded transfers (0.06 USDC per payment at our setting).

## 3. Circle CCTP V2 on testnet (`spikes/cctp-bridge`)

- Stellar is domain 27; Base Sepolia 6; Arc 26. Contracts: TokenMessengerMinter `CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP`, MessageTransmitter `CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY`, CctpForwarder `CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ`.
- Quirks: Stellar USDC has 7 decimals, CCTP 6, so amounts must be multiples of 10 stroops. EVM recipient = 12 zero bytes + 20-byte address. Forwarding hook bytes = `"cctp-forward"` + version 0 + length 0.
- Plain-account transfers (19 Dec, before the vault existed):
  - Stellar → Base Sepolia, forwarded (no EVM gas): 25 s. Burn `a9cd8fbd…`, mint `0xdf7d4555…7e17`. Fee ≈ 0.053 USDC.
  - Stellar → Arc, forwarded: 16.6 s. Burn `e31b66fe…`, mint `0x19cdc741…`. Fee ≈ 0.15 USDC.
  - Stellar → Arc, manual mint: 17.8 s, no fee. Burn `6c266ee6…`, mint `0xc09c0990…`.
  - Arc → Stellar return trip: 10.5 s. Arc burn `0xf9f46c12…`, Stellar `mint_and_forward` `4f04769b…`.
  - Full hashes in `spikes/cctp-bridge/runs/*.json`.

## 4. Toolchain and accounts (`docs/research/toolchain.md`)

- Rust 1.100.1 + `wasm32v1-none`, Stellar CLI 30.1.0, @stellar/stellar-sdk 17.5.0. Node 22.24.0 installed side by side at `~/.local/opt/node22/bin` (hackathon pins Node 22.12+); system default is still Node 20.19.2.
- Testnet identities (CLI aliases; secrets only in `.env` / CLI keystore): treasury `GDU44LUA…SE57`, agent `GCLOQT3W…42RV`, human `GDVWHROA…KI4C`, attacker `GDTTRYMI…YUWF`, acme (supplier, added 20 Dec) `GDD4O4EV…4OFK`.
- **Testnet USDC without a faucet:** treasury swapped 2,000 XLM for 4,434.58 USDC on the testnet DEX (`08ad710b…409f`). Repeatable with Friendbot XLM. Circle's faucet has a captcha and is not needed.
- Pi limits: cold contract build 30 min with heavy swap; use one cargo target dir and one build at a time.

## 5. Agent and safety (`spikes/agent-safety`, `docs/research/agent-safety.md`)

- Rule-based English → rules parser: 16/16 tests pass. Anything it can't parse blocks approval rather than guessing.
- No paid AI key needed: rule-based planner works offline. Optional LLM via `LLM_PROVIDER / LLM_BASE_URL / LLM_API_KEY / LLM_MODEL`. A local LLM on the Pi is not feasible (memory).
- Hash-chained audit log design; better-sqlite3@11 on Node 20 (v13 segfaulted).
- The prompt-injection demo ran only against an offline stand-in; it now needs wiring to the deployed vault (the attacks in §1 are the on-chain half).

## 6. Competition and rules (`docs/research/landscape.md`)

- The organizers suggested "AI treasury with spending limits" themselves; it's the most crowded category (~37 entries seen).
- **Orrery** (github.com/astrorehan/orrery, created 15 Dec) already ships a CCTP treasury with 17/17 attacks refused, an injection demo and a live site. A generic "limits" pitch can't beat it on novelty.
- Our angle — invoice fraud (business email compromise): cooling-off for new or changed payees, duplicate-invoice refusal, refusals explained in the user's own rule words. Not seen in the entries reviewed.
- Rules: only work since 14 Dec counts; hidden or misleading content disqualifies; payee needs a Didit ID check and a W-8BEN; no tracks; x402 is on the organizers' "already built a lot" list. Resources tab pins Node 22.12+, CLI 30.0.1, SDK 30.0.0, JS SDK 17.4.0.

## 7. Extras (costed, mostly cut)

| Idea | Status on testnet | Decision |
|---|---|---|
| Blend yield | Live (pool `CCEBVDYM…44HGF`), round trip worked — but uses its **own** test USDC, not Circle's | Cut (would need faking) |
| Price oracles | Reflector `CCYOZJCO…`, Reflector FX `CCSSOHTB…`, RedStone `CBIHT4HV…` live | Cut |
| Axelar ITS | Live (`CC7LAC4S…`) | Cut |
| LayerZero | Endpoint live (`CALTBA5S…`), no testnet USDT0 | Cut |
| x402 | Organizers list it as over-built | Cut |
| Telegram approvals | Not costed (agent stopped early) | Open — see WIN_STRATEGY |
