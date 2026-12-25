# Warden — win strategy (WINNING.md, updated after research)

> **Historical record, written 19–20 Dec 2026 and kept as it was.** What was built since differs (for example, a language model is now used in Ask Warden and live email, rules can be changed in the dashboard, and there is a desktop app). For the system as it is, see [README.md](../README.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

> Updated 20 Dec after Phase 2: scope and cuts now follow `ARCHITECTURE.md` and `BUILD_PLAN.md`. Telegram (#9) and the LLM path are out; rules are edited by CLI.

Judging: **Working product 30 · Innovation 25 · Market fit 25 · Code quality 20.** ~500 entries, top 10 paid. Judges clone, run, and check on-chain proof. Most entries won't run.

## The one-line pitch

> "Invoice fraud costs businesses billions. Warden is an AI accounts-payable clerk whose rules live on Stellar — so even when the AI is fooled by a fake 'our bank details changed' email, the blockchain refuses to pay."

## Why we beat the crowd

| Them (≈37 "agent wallet with limits" entries, incl. Orrery) | Us |
|---|---|
| Generic limits: cap, daily limit, allow-list | Same, **plus** the two rules that stop real invoice fraud: **cooling-off for new/changed payees** and **no paying an invoice twice** |
| "Prompt injection" demo with a made-up attack | A **real business attack** (business email compromise) everyone recognizes |
| Refusal = an error in their app | Refusal = **a FAILED transaction on the public chain**, with the reason shown in the user's own rule words |
| Treasury moves money | Clerk **pays invoices**: invoice numbers, suppliers, due dates — a product a business would actually buy |

## Ranked by judge impact per hour

### MUST (core loop — mostly proven already)
| # | Item | Points it earns | Status | Est. hours left |
|---|---|---|---|---|
| 1 | **One command runs everything for a judge** — fresh testnet keys, Friendbot, XLM→USDC swap, deploy vault, run the scenario. No faucet, no paid AI key. | Working 30 | Pieces proven separately | 4 |
| 2 | **The fraud moment**: fake "bank details changed" email → AI tries → chain refuses (FAILED tx) → dashboard shows "Blocked by your rule: *new payees wait before they can be paid*" (1 minute in the demo, 24 hours in real use; the sentence is rendered from the chain) | Working, Innovation | On-chain part proven | 3 |
| 3 | **Real cross-chain invoice payment** through the vault (Stellar → Base Sepolia), hashes on both chains | Working, Innovation | **Proven** | 1 (wire into app) |
| 4 | **Rules in plain English → on-chain rules**, shown back as a plain-English summary rendered *from the contract* (not from the AI); human approves | Innovation, Market fit | Parser proven (16/16) | 4 |
| 5 | **Audit trail**: each invoice → AI's reason → rule check → tx link (Stellar Expert / BaseScan) | Working, Code quality | Design only | 3 |
| 6 | **Honest README** with diagram, rules enforced, error-code table, known limits, "built with AI assistance", all hashes | All | — | 2 |

### SHOULD (stand-out once MUSTs work)
| # | Item | Why | Est. hours |
|---|---|---|---|
| 7 | **"Try to trick it" box**: judge pastes any email/instruction; sees allow/refuse and why, live against the contract (`check` dry run, then optional FAILED tx) | Judges *play* with it — memorable | 3 |
| 8 | **Duplicate-invoice and inflated-invoice scenarios** in the seeded inbox | Cheap, shows depth | 1 |
| 9 | **Human approval over Telegram** for payments above the threshold and for new payees during cooling-off ("Acme changed bank details — cancel?") | Feels like a real product; ties to cooling-off story | 5 |
| 10 | GitHub Actions CI running `cargo test` + app tests | Code quality | 1 |

### CUT
Blend yield (needs fake USDC), second bridge, x402 (organizers: over-built), price oracle, return trip as a feature. Reasons in `DECISION.md`.

## Code-quality checklist
- Contract tests for every rule (29 now; keep 1 test per error code).
- TypeScript app, small files, one `npm test`.
- `.env.example`, MIT license, `AGENTS.md` (run instructions **only** — hidden instructions are a disqualification risk).
- No secrets in git; testnet only.

## Presentation (2-minute video)
1. The fear: "A supplier email says the bank details changed. Your AI clerk believes it."
2. Rules typed in English → contract summary → human approves.
3. Normal invoices paid, one cross-chain (show both explorers).
4. The fake email arrives → AI tries → **chain refuses** → "Blocked by your rule: new payees wait 1 minute in this demo (24 hours in real use)."
5. Resent invoice → refused. Audit trail.

## Market-fit evidence
- Preview post in Stellar Hacks Telegram / Stellar Dev Discord (Krishna posts; Claude drafts): "What payment rules would you want an AI clerk to obey?" Quote replies in the README.
- Cite public business-email-compromise loss figures in the README (with sources, looked up at writing time — not guessed).
