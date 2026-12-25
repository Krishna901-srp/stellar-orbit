# Warden — decision (plain English)

> **Historical record, written 19–20 Dec 2026 and kept as it was.** What was built since differs (for example, a language model is now used in Ask Warden and live email, rules can be changed in the dashboard, and there is a desktop app). For the system as it is, see [README.md](../README.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

Written for Krishna, 20 Dec 2026.

## What we're building and how (after the architecture review, 20 Dec afternoon)

**What:** an AI clerk that pays supplier invoices in USDC, on Stellar or on another blockchain (Base), and can't be tricked into paying a fraudster. The money sits in a Stellar contract (the "vault") that checks every payment against your rules. The AI can only *ask* the vault to pay; it can't change the rules or the supplier list.

**How a judge will see it:** they download the project and type one command (`npm start`). In about two minutes it makes fresh test accounts, gets free test money, sets up its own vault, adds a supplier, and plays a 9-step story: three invoices paid (one across chains), one big one approved by "you", then five tricks refused by the blockchain — a fake "new bank details" email, the same fake account during its waiting period, a resent invoice, an inflated invoice, and an email telling the AI to ignore its rules — plus a "stolen AI key" that can't change the rules. Then a simple web page shows every invoice, what the AI decided and why, and links to each transaction. A "try to trick it" box lets the judge type their own scam.

**What changed after the review:** five design agents planned the parts, and a reviewer checked them. The reviewer found real problems — two demo steps that would silently not happen, a way to sneak a duplicate invoice past the check, a way a stolen AI key could lock you out of the vault, an unprotected web route, and about 1.5× too much work for the time we have. All are fixed in the design (`ARCHITECTURE.md` §10), and we cut the extras: no optional AI model for now, no Telegram, rules are changed by a command instead of a web form, and simpler error recovery.

**One correction you should know about:** this morning I told you four refused payments were proven on-chain. They had actually failed on a signature mix-up in my script, before our rules ran. A design agent caught it; I fixed the script, re-ran them, and now each one shows our rule's number on-chain (details and new transaction IDs in `RESEARCH.md`).

**Plan:** core story working from the command line by 22 Dec, web page 24–25 Dec, README and proof 26 Dec, video 27 Dec, submit 28 Dec (`BUILD_PLAN.md`).

---

## The decision: GO, narrowed

We build **Warden, an AI accounts-payable clerk that can't be tricked into paying a fraudster.**

A small business gets supplier invoices by email. Warden's AI reads them and pays them in USDC — on Stellar, or on another blockchain through Circle. The AI can be fooled (a fake "our bank details changed" email is the classic trick). So the real rules don't live in the AI. They live in a Stellar contract — a "vault" that holds the money. If the AI tries something against the rules, the blockchain itself says no, and the refusal is on the public record.

## Why this pitch and not the old one

The old pitch was "an AI treasury with spending limits". The organizers suggested that idea themselves, about 37 teams are doing something like it, and one of them (**Orrery**) is already very good. We'd be one of many.

Invoice fraud is a real, expensive, well-known problem for businesses. Nobody we found is building for it. Two rules make us different:

1. **Cooling-off for new or changed bank details.** A new payee must wait (24 hours in real life, 1 minute in the demo) before it can be paid. A fraudster's "new account" can't be paid the same day, which gives a human time to notice.
2. **The same invoice can't be paid twice.** The vault remembers every invoice number it has paid.

Plus the usual safety limits: a daily limit, a maximum per payment, a minimum balance that is never touched, and your approval for big payments.

## What already works on testnet (real, checkable)

All of this happened on Stellar's public test network this morning. Each line has a transaction ID anyone can look up (full list in `docs/RESEARCH.md`).

- **The vault exists:** contract `CAQOMTF4ZCDN27GUUFLXR4KQE7EJ7RR2QGKAULZW7BI4OITQHTWRVHNU`, holding test USDC.
- **A normal invoice gets paid:** the AI paid supplier "Acme" 25 USDC on Stellar.
- **A cross-chain invoice gets paid:** the AI paid Acme 5 USDC on Base (a different blockchain). The vault sent it through Circle by itself; it arrived about 12 seconds later (4.94 USDC after Circle's 0.06 fee).
- **Fraud gets refused — on the blockchain, not just in our app:**
  - Paying the same invoice a second time → refused.
  - Paying a fraudster's "new bank account" → refused.
  - Even after you (fooled) added the new account, paying it during the cooling-off → refused. You then cancelled it.
  - An inflated invoice above the per-payment limit → refused.
- **The contract's 29 automatic tests all pass.**
- **Testnet USDC:** we got 4,434 test USDC by swapping free test XLM. No faucet, no captcha.

## What's not done yet

- The **AI part** (reading an invoice email, deciding, explaining) exists as a prototype but isn't connected to the real vault yet.
- No **dashboard / screen** yet.
- No **"type your rules in English"** step connected to the vault yet (the parser exists and passes its tests).
- Telegram approvals: not started (optional).

These are build work, not unknowns. The risky parts — the contract, the cross-chain payment, and refusals on-chain — are proven.

## What we cut (and why)

| Cut | Why |
|---|---|
| Earning yield with Blend | It works on testnet only with Blend's own fake USDC, not Circle's. We'd have to fake it. |
| Second bridge (Axelar / LayerZero) | Adds work, not points; Circle already works. |
| x402 payments | The organizers say too many teams have done it. |
| Price-feed check | Doesn't fit the invoice story. |
| Return trip (Base → Stellar) as a feature | It works (proven 19 Dec), but bills go out, not in. We mention it as proof only. |

## What I need from you

Nothing is blocked. No faucet or captcha needed.

You'll need to decide these later:
1. **When to create the public GitHub repo and push** (I won't do this without asking).
2. **Whether to add Telegram approvals** once the core is done.
3. **Market-fit evidence:** near the end, a short post in the Stellar Hacks Telegram / Stellar Dev Discord asking small-business or DAO people what payment rules they'd want. Judges give 25 points for market fit; real quotes help. You'd post it; I can draft it.
4. **Submission admin** (only you can do this): the Didit ID check and the W-8BEN form on DoraHacks, before 30 Dec 01:30 IST. Aim to submit 28 Dec.
