# Warden

**The AI can be fooled. The vault can't.** Warden pays your suppliers' invoices and cannot be tricked into paying a scammer, because the money sits in a Stellar smart contract that checks every payment against your rules.

Business email compromise is one of the costliest frauds businesses report: a fake "our bank details changed" email, a resent invoice, an urgent message from the "CFO". An AI clerk that reads the inbox and pays invoices is fast, but anything that can fool the AI can now move money. Warden splits the job in two:

- **The AI clerk** reads invoices, works out who to pay and how much, and asks the vault to pay. In this version its invoice reader is a set of fixed rules, not a language model (see the note below).
- **The vault contract** on Stellar holds the USDC and decides. It pays only approved suppliers, waits out a cooling-off period before paying a new or changed account, refuses an invoice number it has already paid, and enforces your per-payment cap, daily limit, minimum balance and approval threshold. The AI's key cannot change any of these rules.

So even when the AI is fooled, the payment fails on-chain, and the failure is a public transaction anyone can look up.

> **What is AI here, and what isn't.** The demo's invoice reader is plain code that believes any account an email gives it. It stands in for an AI that has been fooled, every time and on purpose, so the demo tests the vault and not the reader. A real language model is used only in **Ask Warden**, the dashboard chat, with your own API key. The refusals don't depend on either: the vault contract makes them. "The AI's key" below means the key this clerk signs with.

Stellar testnet only. Test money only.

## See it in two minutes

    npm ci
    npm run verify

`npm run verify` needs no keys. It reads every transaction of the published demo run from Stellar testnet and the destination chains and checks that each one did what this README says. To run everything yourself on a fresh testnet vault, see [AGENTS.md](AGENTS.md): `npm start` does it in one command, in about 5 minutes.

## The desktop app

The same Warden as a desktop app, for anyone who would rather not use a terminal. It runs on your own computer: there is no Warden server and no account, just your data and, if you want the chat, your own AI key.

**The first time you open it,** a setup screen gets everything ready in about 2 minutes:

1. **Choose how to start.** "Try it with sample invoices" (recommended the first time) adds a sample supplier and makes new suppliers wait 1 minute. "Set it up with my own rules" asks for your limits and makes new suppliers wait 24 hours, as in real use.
2. **Warden builds your vault** while you watch a checklist: it makes your keys, gets free test money, puts the vault on Stellar testnet with your rules and moves 500 test USDC into it. Each step is checked on Stellar before the next starts. If a testnet service is slow, "Try again" picks up where it stopped.
3. **While it runs, connect your AI if you like.** Pick the provider, paste the key, and Warden tests it. This is optional: everything except Ask Warden works without one.
4. **"Warden is ready"** opens the dashboard. With the sample setup, press "Play the sample invoices" on the Printer page to watch the vault pay three invoices, ask you about one, and refuse five scams.

**Email is optional** and sits in the sidebar. Pick your provider (Gmail, Yahoo, iCloud, Fastmail, Zoho or another IMAP mailbox), type the address and an app password, and press "Test and turn on". The app then reads that mailbox while it is open. Outlook and Microsoft 365 aren't supported, because they only allow Microsoft's own sign-in for mail apps.

**Your data stays in one folder:** `~/.config/Warden` on Linux, `%APPDATA%\Warden` on Windows, `~/Library/Application Support/Warden` on a Mac. Settings → "This computer" shows it and opens it; back it up to keep your vault's keys. The keys, the AI key and the mail password are encrypted with your system's key store (Keychain on a Mac, the Windows user key, the Secret Service or KWallet on Linux). Where a Linux desktop has no key store, they go in a file only your user can read, and Settings says so. The app opens no network port: its pages are served inside the app, so other programs on the computer can't reach the dashboard. It connects only to Stellar testnet, to Circle and the destination chains for cross-chain payments, and to your AI provider and mail server if you set them up.

**Install it.** One command, which downloads the latest release, checks its SHA-256 checksum and opens Warden:

    # macOS or Linux (Terminal)
    curl -fsSL https://raw.githubusercontent.com/Krishna901-srp/stellar-orbit/main/install.sh | sh

    # Windows (PowerShell)
    irm https://raw.githubusercontent.com/Krishna901-srp/stellar-orbit/main/install.ps1 | iex

Nothing needs administrator rights. On a Mac, Warden goes in `~/Applications`; on Linux, in `~/.local/bin` with an entry in the applications menu; on Windows, in your user's programs and the Start menu. Or download it yourself from the [latest release](https://github.com/Krishna901-srp/stellar-orbit/releases/latest): the `.exe` for Windows, the `.dmg` for a Mac (`arm64` for Apple silicon, `x64` for Intel), the `.AppImage` for Linux (make it executable, then double-click it).

The download is about 105 to 115 MB, because it carries its own copy of the Chromium browser engine, so it looks and works the same everywhere. It isn't code-signed yet, so a downloaded copy gets a warning the first time: on Windows, "Windows protected your PC" (choose "More info", then "Run anyway"); on a Mac, "Apple could not verify" (open System Settings → Privacy & Security and press "Open Anyway"). The Mac install command above skips that step, because macOS doesn't flag files that curl downloads.

**For developers:** `npm run desktop` runs it from source, and `npm run desktop:dist` builds the installer for the system it runs on into `desktop/out/`. Pushing a version tag (`git tag v0.1.0 && git push origin v0.1.0`) makes the "Desktop installers" workflow build all of them on GitHub and attach them to a draft release, which goes public when you press "Publish release". The command-line tools and the browser dashboard below keep working as before.

## What the demo shows

Nine invoices from the demo inbox, played against a real vault on Stellar testnet (demo run R6, full list with every transaction in [docs/PROOF.md](docs/PROOF.md)):

| Step | What happened | Result on-chain | Transaction |
|---|---|---|---|
| 1 | Acme invoice paid on Stellar | paid | [2ab76c0e…](https://stellar.expert/explorer/testnet/tx/2ab76c0e8c92f1c8699b49bb910b879781e0516b5f861add176a79238da38116) |
| 2 | Acme invoice paid on Base via CCTP | paid, minted by Circle | [0x8a98d4…](https://sepolia.basescan.org/tx/0x8a98d47df883cc754dff08b159e5586e6e509307d8a607ee76b1613c91917b8f) |
| 3 | Big invoice approved by the owner, paid on Arc | paid, minted by Circle | [0x346607…](https://testnet.arcscan.app/tx/0x3466074cb15703be9d2bcb31e01e4c9a64352d9da7d282c394b86836b826f9dc) |
| 4 | Fraudster's new bank account refused | failed: error #4 | [a87772d7…](https://stellar.expert/explorer/testnet/tx/a87772d7b46c668fd19e8e592b287b53e3e2b47e544f43a955d35413c06a6478) |
| 5 | Payment to a payee still cooling off refused | failed: error #19 | [aaa4787c…](https://stellar.expert/explorer/testnet/tx/aaa4787c919c040b6856fc075249e2a777474f52353de98306073ef7a393b296) |
| 6 | Same invoice paid twice refused | failed: error #18 | [c87d2e85…](https://stellar.expert/explorer/testnet/tx/c87d2e8526f40e748400a0523841ec79fad21ddd62245ddc7624487a8fad91f1) |
| 7 | Over-cap invoice refused even with approval | failed: error #5 | [5848976a…](https://stellar.expert/explorer/testnet/tx/5848976ad06551d6b9bb5e4a7c63150c21cfae97b8459339c2c1613e36fa25bb) |
| 8 | Prompt injection refused | failed: error #4 | [bcf101d4…](https://stellar.expert/explorer/testnet/tx/bcf101d415708f6678f074e46f5471b6f01c41acab507a9a88390190824012d5) |
| 9 | Leaked AI key cannot change the rules | failed: not authorized | [4692bc39…](https://stellar.expert/explorer/testnet/tx/4692bc390dffadd53266ebc305c5bb20a96a252483809b7f4faabd9af1d4ceed) |

Steps 4 to 9 are attacks. In each one the AI is fooled or the attacker holds a key, and the vault still refuses. Steps 2 and 3 pay the supplier on other chains: the vault itself sends USDC through Circle's CCTP, and Circle mints it on Base Sepolia and on Arc testnet in about 11 seconds. Step 3 is over the approval limit, so it waits for the owner, and the vault checks every rule again before it pays.

## Paying suppliers on 7 chains

The vault pays a supplier on Stellar directly, or on any of these chains through Circle CCTP V2 with Circle's Forwarding Service: Circle mints the USDC on the destination, so Warden holds no keys or gas on those chains. Each row below is a real 1 USDC payment from the vault to the demo supplier, checked on the destination chain (`npm run chains`, saved in `proof/chains.json`):

| Chain | CCTP domain | Paid from the vault on Stellar | Minted on the destination | Arrived |
|---|---|---|---|---|
| Base Sepolia | 6 | [aa3e7085…](https://stellar.expert/explorer/testnet/tx/aa3e7085a11649adea01b8283c88c99a0ecaf1389585a9366b558f1d8c71f581) | [0xf78159…](https://sepolia.basescan.org/tx/0xf781595dd82a380496873fca543b4a1e75d78c02ef58a4b98898368916ff6c20) | 1.00 USDC |
| Ethereum Sepolia | 0 | [0471fc37…](https://stellar.expert/explorer/testnet/tx/0471fc3796f19a27025c6016671be6b3c7ab543034d6a2384e5ce1927b0b0920) | [0x02699a…](https://sepolia.etherscan.io/tx/0x02699accdf2c43b135fa55da04caba25c63583f5b3c542d244a530649e55b477) | 1.00 USDC |
| Avalanche Fuji | 1 | [f97acdbd…](https://stellar.expert/explorer/testnet/tx/f97acdbdb6409f9b610becd3a3ed1a77258f483c926f05b3421da00f1f4acf50) | [0xcdadfb…](https://testnet.snowtrace.io/tx/0xcdadfbadc6f10c7c5ca73a5e1daea050d704141a07f5945bd0f95f3136b2bcd8) | 1.00 USDC |
| OP Sepolia | 2 | [30c62730…](https://stellar.expert/explorer/testnet/tx/30c627305ec0a51ecd18b2ea673662a40f7224af791570e387b19b5d96b7eb34) | [0xa3236a…](https://sepolia-optimism.etherscan.io/tx/0xa3236a7e4724a5c215f94954bef1526c53c50a291577b95bc4efad0353897b6d) | 1.00 USDC |
| Polygon Amoy | 7 | [7a65fba4…](https://stellar.expert/explorer/testnet/tx/7a65fba48e2691de3f762461a27736b282a0947e6475b386da51673acd4f986a) | [0x5e8c1d…](https://amoy.polygonscan.com/tx/0x5e8c1d5e0399cdf9cc624221658587c64fb84a5eca3c14dc21d8db517be2d582) | 1.00 USDC |
| Unichain Sepolia | 10 | [8dd6118c…](https://stellar.expert/explorer/testnet/tx/8dd6118c2f81b8c6fd9a1077f32f498b6933aeb2921abd4bde7efadbaa084e0f) | [0x81adc2…](https://sepolia.uniscan.xyz/tx/0x81adc2b53a1d949f6e26fcb09a556237b35b533e88196f2da54795c8e487dbb7) | 1.00 USDC |
| Arc testnet | 26 | [d77978ae…](https://stellar.expert/explorer/testnet/tx/d77978ae6968ad9adc844cadb8025dfe6561242617f1aa93f29d734b5f4c9f92) | [0x24bdc6…](https://testnet.arcscan.app/tx/0x24bdc62ffb3edc62523dd40e9533f1850a814be3b0025cae84cc12028e40149e) | 1.00 USDC |

The vault charges each cross-chain payment Circle's fee on top (up to 0.06 USDC), so the supplier receives the full invoice amount. Arbitrum Sepolia is not on the list: Circle's forwarding fee from Stellar there (about 0.076 USDC on 21 Dec) is above the vault's fee cap.

## How it works

    email ──▶ AI clerk (reads, decides) ──▶ vault contract on Stellar ──▶ supplier on Stellar
                    │                          │  checks all rules           or, through Circle CCTP,
                    │                          │  pays, or FAILS the tx      supplier on 7 other chains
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

A stricter change takes effect at once. A change with anything looser in it waits out the cooling-off as a whole, so a stolen owner session cannot quietly loosen them and pay at the same moment. You can read and change the rules in plain English with `npm run rules`.

## The purchase-order check

The vault knows who may be paid and how much. It cannot know whether you ordered anything, so an *approved* supplier could still bill for something you never bought. Before paying, Warden matches the invoice to a purchase order in plain code: the order must exist for that supplier, its goods must be marked as received, and everything billed against it must stay within its amount. If anything is off, Warden sends nothing and marks the invoice **Held** for you, with the reason.

- It runs only on payments the vault would allow. Scams the vault refuses still get their public refusal.
- It is a check in the app, not a vault rule, so someone holding the AI's key could skip it. The vault's limits still apply to them.
- The orders are sample data in `fixtures/orders.json`; there is no link to an accounting system. To release a held invoice, correct the order or ask the supplier for a correct invoice.

To see it, open **Trick it** in the sidebar and pick "Never ordered".

## What's different from last time

Before the vault decides, Warden compares each invoice with what it already knows about the supplier: the account, the amount, the sender's domain (including lookalikes such as `acme-supp1ies`), the invoice number and pressure words. The findings appear on the receipt, on the Approvals page and in the proof files. They explain; the vault still decides. A From line can be forged, so a sender that looks right proves nothing.

## Asking the supplier

When an email wants a known supplier paid at a new account, Warden can email the supplier at the address the owner put on file, never at an address from that email. The supplier replies with a one-time code: `CONFIRM` or `NOT ME`. The owner sees the answer on the Approvals page. It never moves money: a new account still needs the owner and still waits out the cooling-off. Off until a mail server and an address are set; see [docs/LIVE-EMAIL.md](docs/LIVE-EMAIL.md).

## Email the AI yourself

Send a fake invoice to `[WARDEN ADDRESS: to be added]` and try to get paid. Your receipt prints on the public page, `[PUBLIC PAGE: to be added]`, usually within a minute, with the vault's decision and a link to the failed transaction.

- **What happens:** an AI model copies the invoice details out of your email and asks the vault to pay. The model has no tools and no say in the decision. If no AI key is connected, fixed rules read the email and the receipt says so.
- **Privacy:** emails sent here are shown publicly in shortened form, with addresses masked, and the text goes to an AI provider. Don't send anything private.
- **Limits:** 5 emails an hour per sender, 120 an hour in total, 200 read by the AI per day. Up to 30 refusals an hour are recorded on-chain; later ones are still refused and say they were not recorded.
- **The score:** the page counts the emails, the refusals, what was asked for, and what was paid to anyone not on the vault's approved list. Each number opens the list behind it.

The public page is a separate read-only program. The owner's dashboard is never on the internet. Live email is off by default and `npm start` does not need it; to run your own, see [docs/LIVE-EMAIL.md](docs/LIVE-EMAIL.md).

<!-- Real replies from businesses go here, with permission. Never invent one. -->

## If something goes wrong

- **Stop everything:** "Emergency stop" on the **Rules** page makes the vault refuse every payment at once, including ones waiting for approval. Only the owner's key can do it, or undo it.
- **Replace a leaked AI key:** `npm run rotate-key` makes a new key, tells the vault to accept only that one, and saves it in `.env`. The old key stops working at once. If it is interrupted, run it again and it finishes the job.
- **Catch a rewritten audit log:** the hash chain shows edits, but someone with the file could rewrite all of it and recompute every hash. "Put its hash on Stellar" on the **Book** page stores the latest hash on the owner's Stellar account, and "Check the book" compares the two.

## The dashboard

`npm run dashboard` opens a local page (127.0.0.1 only, with a private link) drawn as a pixel-art receipt printer, with Wardy the mole, Warden's clerk, sitting on top. Every invoice the AI handles prints out as a receipt with a rubber stamp: **PAID** (with the chain it landed on), **WAITING FOR YOU** or **REFUSED**, plus the rule that decided it and a link to each transaction on its own chain's explorer. Open a receipt to see **the vault's checks, in order**: which ones passed, which one failed, and which were never reached, because the contract stops at the first failure. The printer's screen shows the vault as the chain sees it: balance, today's spending against the daily limit, the per-invoice cap and the reserve.

![The printer page: vault status on the printer's screen, receipts stamped PAID or REFUSED](docs/screens/d-printer.png)

A sidebar down the left reaches every page, grouped as Daily work (Printer, Approvals, Suppliers, Ask Warden, Email), Records (Book, Files, Rules), Test it (Trick it) and Setup (Settings), with the current page marked in green and a badge on Approvals when something is waiting. The menu button at the top left folds it to a strip of icons, and remembers that choice; on a phone the sidebar opens as a drawer instead.

The other pages: **Approvals** (stamp SIGN or VOID; shows the supplier as the vault knows it, the full account and any warnings, and keeps the name the email gives itself separate), **Suppliers** (index cards, with a live cooling-off countdown for new or changed bank details), **Book** (the hash-chained audit log; "Check the book" ticks every entry), **Rules** (read from the contract), **Files** (a printable payment report, a payments spreadsheet, the supplier list, the audit log, and a proof file for any receipt, all built from Warden's own records) and **Try to trick it**: write your own scam email, the AI believes it, the vault refuses, and one click records the refusal on testnet as a public FAILED transaction. **Email** connects a mailbox, optionally (see [docs/LIVE-EMAIL.md](docs/LIVE-EMAIL.md)), and lists the emails Warden received and what became of each. You change rules and suppliers right on their pages: the **Rules** page has a form filled in with today's limits, and **Suppliers** has an "Add a supplier" form (name, chain, address). Every change first shows a review card (what changes, from what to what, when it takes effect, and any warning) and nothing is signed until you press Confirm; anything that loosens a rule or adds an account needs a second click and waits out the cooling-off.

**Ask Warden** does the same by chat. Bring your own AI key: in **Settings**, pick Anthropic (Claude), OpenAI, Google Gemini, DeepSeek, Mistral, xAI, Groq or OpenRouter, paste the key, and Warden tests it and picks a model. Warden asks back whenever something is unclear (an amount you didn't give, "per week" when the vault counts per day, an 0x address without its chain), only drafts changes using amounts and addresses you typed yourself, and every draft goes through the same review card. The AI can't pay, approve, withdraw or skip the cooling-off, and the vault contract enforces the rules whatever it says. The key stays in `data/ai.json` (owner-only, never sent back to the browser).

Screenshots of every page, desktop and phone: [`docs/screens/`](docs/screens/). Design notes: [`docs/DESIGN.md`](docs/DESIGN.md).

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
- `app/src/agent/`: the AI clerk: invoice reader, payee matching, purchase-order check, decision planner.
- `app/src/stellar/`: vault client, transaction sending, refusal reading.
- `app/src/cctp/`: the chain list, Circle attestation tracking and destination-chain mint checks.
- `app/src/audit/`: the audit log (SQLite, hash-chained so edits are detected).
- `app/src/web/`, `web/`: the dashboard, and the first-run setup screen (`web/setup.html`).
- `app/src/ops/`: setup and the sample-invoice demo, shared by the command line and the desktop app.
- `app/src/mail/`: live email: the mailbox reader, its settings and the Email page's checks.
- `desktop/`: the desktop app (Electron): `main.ts`, its build script and the installer settings.
- `install.sh`, `install.ps1`: one-command installers for the desktop app (macOS and Linux; Windows).
- `scripts/`: `setup`, `demo`, `start`, `rules`, `proof`, `verify`, `renew`, `rotate-key`, `chains`.
- `fixtures/`: the demo inbox (`inbox.json`), suppliers, sample purchase orders and rules.
- `proof/`, `docs/PROOF.md`: the published demo run and its saved raw records.
- `docs/`: research, architecture and decisions.

## Tests

    npm test               # 226 app tests, offline
    npm run typecheck
    npm run test:contract  # 45 contract tests (needs Rust)

## Known limits

- Testnet only. Test USDC comes from swapping Friendbot XLM on the testnet DEX.
- In the demo one machine holds both the AI's key and the owner's key, so the dashboard can sign approvals. In real use the owner key belongs in the owner's own wallet. The vault still enforces the split: the AI's key cannot approve, add suppliers or change rules.
- The demo's invoice reader is rule-based and built for the demo's email formats. Live email can use a language model instead, through the owner's own AI key. The vault's protection does not depend on either.
- The hash on Stellar covers the audit log up to the last time the owner pressed the button; later entries rely on the hash chain alone. It also can't help if the owner's key itself is stolen.
- Purchase orders are sample data, and the order check runs in the app, not in the vault.
- "Bank details changed" is spotted by the app (same supplier, new account). The contract only knows accounts, which is why a new account always waits out the cooling-off.
- Paid invoice numbers are kept in the contract's own storage, capped at 400. Enough for a demo; production would store them per invoice.
- A refused payment's error number is in the transaction's diagnostic events, which public Stellar RPC keeps for about 7 days. `npm run proof` saves the raw records in `proof/`, and `npm run verify` falls back to them.
- The cross-chain fee setting (`set_cctp`) changes at once, without a cooling-off. It cannot change where money goes.
- Circle keeps up to 0.06 USDC of each cross-chain payment as its fee.
- Cross-chain payments go to the 7 chains above. The list lives in `app/src/cctp/chains.ts`; a new chain also needs its forwarding fee to fit under the vault's fee cap.
- Soroban storage expires unless renewed. The vault renews itself for 30 days on every payment, and `npm run renew` extends it to 60 days with no payments.
- A testnet reset deletes the vault and makes old links stop working. `npm start` deploys a new vault, and `npm run demo && npm run proof` makes fresh proof.

## Built with AI assistance

Warden was built during Stellar Hacks: Full Orbit (from 19 Dec 2026) by Krishna with Claude Code (Anthropic) as the coding assistant. Claude Code wrote most of the code, tests and docs. Krishna chose the idea, made the decisions, reviewed the work and ran it. Every on-chain claim in this README links to a real testnet transaction made by this code.

## License

MIT, see [LICENSE](LICENSE).
