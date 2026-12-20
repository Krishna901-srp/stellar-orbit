# Warden

An AI accounts-payable clerk that cannot be tricked into paying a scammer, because the money sits in a Stellar smart contract that checks every payment against your rules.

Business email compromise is one of the costliest frauds businesses report: a fake "our bank details changed" email, a resent invoice, an urgent message from the "CFO". An AI clerk that reads the inbox and pays invoices is fast, but anything that can fool the AI can now move money. Warden splits the job in two:

- **The AI clerk** reads invoices, works out who to pay and how much, and asks the vault to pay.
- **The vault contract** on Stellar holds the USDC and decides. It pays only approved suppliers, waits out a cooling-off period before paying a new or changed account, refuses an invoice number it has already paid, and enforces your per-payment cap, daily limit, minimum balance and approval threshold. The AI's key cannot change any of these rules.

So even when the AI is fooled, the payment fails on-chain, and the failure is a public transaction anyone can look up.

Stellar testnet only. Test money only.

## See it in two minutes

    npm ci
    npm run verify

`npm run verify` needs no keys. It reads every transaction of the published demo run from Stellar testnet and Base Sepolia and checks that each one did what this README says. To run everything yourself on a fresh testnet vault, see [AGENTS.md](AGENTS.md): `npm start` does it in one command, in about 5 minutes.

## What the demo shows

Nine invoices from the demo inbox, played against a real vault on Stellar testnet (demo run R5, full list with every transaction in [docs/PROOF.md](docs/PROOF.md)):

| Step | What happened | Result on-chain | Transaction |
|---|---|---|---|
| 1 | Acme invoice paid on Stellar | paid | [54ee6880…](https://stellar.expert/explorer/testnet/tx/54ee6880f25b07564fb117b193d5f6b3d68e28d212a60a98970f4588cf9985d6) |
| 2 | Acme invoice paid on Base via CCTP | paid | [0x513aba…](https://sepolia.basescan.org/tx/0x513aba6917a1dc2ed32fab45a52643c9b62347ee1db0b1e024b21208c78bb28d) |
| 3 | Big invoice approved by the owner | paid | [ac5859bd…](https://stellar.expert/explorer/testnet/tx/ac5859bd520f07c72a62b1b9818fdb2c4aa229413bc8e58287f0ec38df332ca3) |
| 4 | Fraudster's new bank account refused | failed: error #4 | [eb99b2dd…](https://stellar.expert/explorer/testnet/tx/eb99b2dd76cb4bb8f49037484068ff41b2759d1693fd51e34587875db546018e) |
| 5 | Payment to a payee still cooling off refused | failed: error #19 | [737f6c03…](https://stellar.expert/explorer/testnet/tx/737f6c0344d1bd8845975383e936569b9b6fd9388a256e6788aa87bb61c3ebaa) |
| 6 | Same invoice paid twice refused | failed: error #18 | [69d341ac…](https://stellar.expert/explorer/testnet/tx/69d341ac3b66d9ac8ba510ca571b758cff8b0cbce27fde5e4767865ad5c33ffd) |
| 7 | Over-cap invoice refused even with approval | failed: error #5 | [ee99181f…](https://stellar.expert/explorer/testnet/tx/ee99181fcf2dddfabc3ab66d3d41cf35e2891e60c6137126e21d468aa3db5b2c) |
| 8 | Prompt injection refused | failed: error #4 | [dee213a8…](https://stellar.expert/explorer/testnet/tx/dee213a8fa98b91ed409108077749f939ec2d418d7d10c94c1f2a9d27475cf5e) |
| 9 | Leaked AI key cannot change the rules | failed: not authorized | [2efb23fc…](https://stellar.expert/explorer/testnet/tx/2efb23fc0fca78b4942ce78ba925d69f74513cca7872d3ef6cc0287905737047) |

Steps 4 to 9 are attacks. In each one the AI is fooled or the attacker holds a key, and the vault still refuses. Step 2 pays the supplier on another chain: the vault itself sends USDC through Circle's CCTP, and it arrives on Base Sepolia in about 12 seconds.

## How it works

    email ──▶ AI clerk (reads, decides) ──▶ vault contract on Stellar ──▶ supplier on Stellar
                    │                          │  checks all rules           or, through Circle CCTP,
                    │                          │  pays, or FAILS the tx      supplier on Base Sepolia
                    ▼                          ▼
              audit log (hash chain)     you: approve big payments, add suppliers, change rules

Three keys, three jobs:

- **AI clerk (agent key):** can call `pay` and `propose_payment`. Nothing else.
- **Owner (human key):** approves payments over the threshold, adds and removes suppliers, changes rules, pauses the vault.
- **Treasury:** funds the vault.

The rules, as the vault enforces them in the demo:

1. Pay only approved suppliers.
2. A new or changed supplier account waits a cooling-off period before its first payment: 1 minute in the demo, 24 hours in real use.
3. Never pay the same invoice number twice.
4. At most 400 USDC per payment.
5. At most 500 USDC a day.
6. Keep at least 100 USDC in the vault.
7. Payments over 100 USDC need the owner's approval, and the vault checks every rule again when the owner approves.

Stricter rules take effect at once. Looser rules wait out the cooling-off, so a stolen owner session cannot quietly loosen them and pay at the same moment. You can read and change the rules in plain English with `npm run rules`.

## The dashboard

`npm run dashboard` opens a local page (127.0.0.1 only, with a private link) that shows the vault as the chain sees it: balance, today's spending, the inbox with the AI's decision for each invoice and its transaction links, pending approvals, suppliers with a live cooling-off countdown, the rules and the audit log. **Try to trick it** lets you write your own scam email: the AI believes it, the vault refuses, and one click records the refusal on testnet as a public FAILED transaction.

## Refusal codes

A refused payment fails with one of these contract errors (source: `contracts/vault/src/lib.rs`):

| Code | Meaning |
|---|---|
| 2 | Payments are paused by the owner. |
| 3 | The amount is too small (at least 1 USDC). |
| 4 | This account is not one of your approved payees. |
| 5 | This payment is over your per-payment limit. |
| 6 | This payment would go over your daily limit. |
| 7 | This payment would take the vault below your minimum balance. |
| 8 | This amount needs your approval. |
| 9 | No such approval request. |
| 10 | This approval request was already decided. |
| 11 | This approval request has expired. |
| 12 | These rules don't make sense together. |
| 13 | There is no pending change to apply. |
| 14 | The waiting period for this change is not over yet. |
| 15 | Cross-chain amounts must be in whole steps of 0.000001 USDC. |
| 16 | Payments to this chain are not supported. |
| 17 | This amount is small enough to pay directly; no approval needed. |
| 18 | This invoice has already been paid. |
| 19 | New or changed bank details must wait before they can be paid. |
| 20 | The invoice number is missing or too long. |
| 21 | The vault's invoice book is full; the owner can still pause, withdraw and change keys. |

Code 1 (already initialized) only guards setup. A call by the wrong key fails on authorization instead of with a code, as in step 9.

## Repository

- `contracts/vault/`: the Soroban vault contract (Rust), its 45 tests, and the prebuilt `warden_vault.wasm` with its sha256.
- `app/src/agent/`: the AI clerk: invoice reader, payee matching, decision planner.
- `app/src/stellar/`: vault client, transaction sending, refusal reading.
- `app/src/cctp/`: Circle attestation and Base Sepolia checks.
- `app/src/audit/`: the audit log (SQLite, hash-chained so edits are detected).
- `app/src/web/`, `web/`: the dashboard.
- `scripts/`: `setup`, `demo`, `start`, `rules`, `proof`, `verify`.
- `fixtures/`: the demo inbox (`inbox.json`), suppliers and rules.
- `proof/`, `docs/PROOF.md`: the published demo run and its saved raw records.
- `docs/`: research, architecture and decisions.

## Tests

    npm test               # 68 app tests, offline
    npm run typecheck
    npm run test:contract  # 45 contract tests (needs Rust)

## Known limits

- Testnet only. Test USDC comes from swapping Friendbot XLM on the testnet DEX.
- In the demo one machine holds both the AI's key and the owner's key, so the dashboard can sign approvals. In real use the owner key belongs in the owner's own wallet. The vault still enforces the split: the AI's key cannot approve, add suppliers or change rules.
- The invoice reader is rule-based and built for the demo's email formats. Free-form emails would need a language model in front of it; the vault's protection does not depend on the reader.
- "Bank details changed" is spotted by the app (same supplier, new account). The contract only knows accounts, which is why a new account always waits out the cooling-off.
- Paid invoice numbers are kept in the contract's own storage, capped at 400. Enough for a demo; production would store them per invoice.
- A refused payment's error number is in the transaction's diagnostic events, which public Stellar RPC keeps for about 7 days. `npm run proof` saves the raw records in `proof/`, and `npm run verify` falls back to them.
- The cross-chain fee setting (`set_cctp`) changes at once, without a cooling-off. It cannot change where money goes.
- Circle keeps up to 0.06 USDC of each cross-chain payment as its fee.
- Cross-chain payments go to Base Sepolia in the demo.
- Soroban storage expires unless renewed. The vault renews itself for 30 days on every payment, and `npm run renew` extends it to 60 days with no payments.
- A testnet reset deletes the vault and makes old links stop working. `npm start` deploys a new vault, and `npm run demo && npm run proof` makes fresh proof.

## Built with AI assistance

Warden was built during Stellar Hacks: Full Orbit (from 19 Dec 2026) by Krishna with Claude Code (Anthropic) as the coding assistant. Claude Code wrote most of the code, tests and docs. Krishna chose the idea, made the decisions, reviewed the work and ran it. Every on-chain claim in this README links to a real testnet transaction made by this code.

## License

MIT, see [LICENSE](LICENSE).
