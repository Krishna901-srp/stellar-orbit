# Landscape research: Warden (Stellar Hacks: Full Orbit)

Agent: landscape. Written 2026-12-19, around 23:00 IST. Research only: no code, no sign-ups, nothing posted.

**How the DoraHacks pages were read:** `curl` and WebFetch get an AWS WAF captcha (HTTP 405 / "Human Verification"), and the DoraHacks API is behind the same wall. The Detail, Ideas, Resources, Rules and winner pages were all read in full in a Chrome tab (no login). The Builds list says "Submissions are set private by the hackathon organizer", so we cannot see the other 500 submissions there. Competitor evidence below comes from public GitHub repos that call themselves Full Orbit entries.

---

## TL;DR (read this first)

1. **Warden is an idea the organizers suggested themselves.** It is the "Wild" idea on the Ideas tab, almost word for word: *"Cross-chain treasury agent. An agent that moves funds between chains over CCTP, LayerZero and Axelar under a spending policy a human sets."* ([Ideas](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/ideas)). Its simpler cousin, "Agent wallet with real limits", is a Medium idea. Many teams will build both.
2. **A very strong version of Warden already exists in this hackathon: [astrorehan/orrery](https://github.com/astrorehan/orrery)** (repo created 15 Dec). It is a multi-chain USDC treasury run from a Soroban hub, with CCTP links to six EVM testnets (Arc and Base Sepolia among them). It has a yield venue and payout obligations signed by the owner. Any AI agent can move funds, but the hub refuses moves that break its "three laws". It ships `npm run challenge` (17 of 17 attacks refused on testnet), `npm run injection` (a prompt injection via a poisoned memo, refused on-chain), an MCP server, a passkey owner and a live page. On cross-chain plumbing it is ahead of anything we can build in 9 days.
3. **"Agent wallet with on-chain limits" is the most crowded category we found:** more than 35 public Full Orbit repos. Several of them already have allowlist + per-tx cap + daily budget + approval threshold + Telegram approve + prompt-injection demo + failed-tx proof (see §1a).
4. **What nobody we found does:** (a) treat the agent as an **accounts-payable clerk** reading real, untrusted invoices and emails, with business-email-compromise (BEC) defences enforced on-chain (a cooling-off period on new or changed payee addresses); (b) a **verifiable plain-English round trip**, where the English shown to the human is produced by deterministic code from the on-chain policy, not by the LLM; (c) **human approvals that are signed on-chain by a passkey**, rather than a Telegram bot the server could fake.
5. **Recommendation:** keep the build (policy vault + CCTP payout + red-team), but **re-pitch and re-scope**: "Warden: the AI accounts-payable clerk that can't be BEC'd". Cut Blend yield, the second bridge and x402. Make twist #1 the headline and twist #2 the approval flow (§4).

---

## 1. What already exists

### 1a. On Stellar, inside Full Orbit itself (public repos, Dec 2026)

Found with `gh search repos "Full Orbit"` and related queries. These are the closest to Warden.

| Project | What it does | Overlap with Warden |
|---|---|---|
| [astrorehan/orrery](https://github.com/astrorehan/orrery) | Multi-chain USDC treasury governed from Stellar. A Soroban hub plus keyless EVM "spokes" on 6 CCTP testnets. Anyone (including AI agents) may call `move_funds`, and the hub accepts a move only if it obeys 3 laws: perimeter, conservation, convergence. Payouts are owner-signed obligations; cross-chain payouts use Circle's Forwarding Service. Yield venue (mocked on testnet). Ships a challenge CLI, an injection demo, MCP, a passkey owner and a live site. In its own words, "spending limits, timelocks and guardians are not done". The LLM only explains moves; it never decides. | **Very high.** Same thesis ("make fooling the agent pointless"), same rails (CCTP, Arc/Base Sepolia), same demo beat (injection refused on-chain). |
| [jerrybarry/leash](https://github.com/jerrybarry/leash) | Soroban smart account with the policy in `__check_auth`. Approved merchants only, cap per payment, budget per day, over-limit payments wait for a Telegram Approve/Reject, freeze switch, payments-only key. MCP server. Works with standard x402 facilitators. Shows a prompt-injected "send 50 to attacker" refused. | **High** on the policy, Telegram approvals and injection demo. No cross-chain. |
| [dodamyofficial/payleash](https://github.com/dodamyofficial/payleash) | A human writes a "mandate" (caps, daily budget, allowlist, evidence rule, approval threshold, expiry). The agent asks in plain language; a deterministic gate says approve, queue or block. Optional LLM adapter, memo commitment, hash-chained audit ledger. Already submitted (DoraHacks build 55536). | **High** on plain language, approval queue and audit trail. Its gate is off-chain. |
| [IDWR2016/stellar-transact-guardrail](https://github.com/IDWR2016/stellar-transact-guardrail) | "Soroban Thin Policy Vault": payee allowlist, per-tx cap, rolling 24h cap, **minimum reserve floor**, kill switch, session expiry, audit-root anchor. "Real failed transactions, not simulations." `npm run verify:live`. | **High.** Nearly our exact rule set (including min reserve) and the failed-tx proof. |
| [ALFA117/leash-orbit-mou](https://github.com/ALFA117/leash-orbit-mou) | OZ smart account + custom Soroban policy ("channel-guard"). Allowlisted providers and a daily budget. A **public agent key** that anyone can try to make overspend from the landing page. 51 tests, and a write-up of a hole they found in their own policy. | Medium-high. The "try to break it" UX is already done. |
| [angelraph/landfall](https://github.com/angelraph/landfall) | Invoices on Stellar payable from any chain. CCTP v2 Base Sepolia to Stellar settlement and **refunds burned back to Base**, with W (muxed) addresses. | Medium. Proves CCTP both ways on testnet, but has no agent or policy. |
| [growthmindsetgg/ledgerline](https://github.com/growthmindsetgg/ledgerline) | Confidential USDC payroll and AI expense reimbursements. "An AI assistant reads receipts, but only a deterministic policy engine decides." On-chain capped allowance. | Medium. Same "AI proposes, code decides" pattern, aimed at a different user. |
| [nguyenhuong74/capproof](https://github.com/nguyenhuong74/capproof) | Attacks an OZ v0.8 spending-limit smart account on testnet (structuring, window edges, wrong token...) and links each verdict to a tx. | Low-medium. A red-team tool. |
| Others (same theme) | [agusher21/agent-wallet](https://github.com/agusher21/agent-wallet), [AZERINVEST/orbitguard-stellar](https://github.com/AZERINVEST/orbitguard-stellar), [MBOLANG30/orbitguard-stellar](https://github.com/MBOLANG30/orbitguard-stellar), [muse-gs32/orbitpay-agent-treasury](https://github.com/muse-gs32/orbitpay-agent-treasury), [minibai2026/stellar-agent-allowance](https://github.com/minibai2026/stellar-agent-allowance), [NexaForgeLabs/keygate-for-agents](https://github.com/NexaForgeLabs/keygate-for-agents), [aivaynhi1999-png/stellar-agent-guard](https://github.com/aivaynhi1999-png/stellar-agent-guard), [hoasung01/stellar-task-till](https://github.com/hoasung01/stellar-task-till), [bimbem/agentvault-stellar-guard](https://github.com/bimbem/agentvault-stellar-guard), [solwhalelabs/agent-wallet-limits](https://github.com/solwhalelabs/agent-wallet-limits), [TheHydratedPelicanCoder/orbit-pay](https://github.com/TheHydratedPelicanCoder/orbit-pay), [breakneo/earn-orbitguard](https://github.com/breakneo/earn-orbitguard), [putriwindiasty22/stellar-agent-pay](https://github.com/putriwindiasty22/stellar-agent-pay), [Miracle656/veil](https://github.com/Miracle656/veil) ("Agent wallet with real limits": done over x402) | Caps + allowlist + daily budget for agents, mostly paying x402/MPP. |

Counting all queries together, about 37 of 101 matching repos are agent payment/guard projects. That counts only public repos; the real total among the 500 builds is probably higher.

### 1b. On Stellar, outside the hackathon

| Thing | What it is | Notes |
|---|---|---|
| [Smart Account Kit](https://github.com/stellar/smart-account-kit) | TS client for OpenZeppelin smart accounts: passkeys, Ed25519 and delegated signers, **context rules**, and typed clients for threshold, weighted-threshold and **spending-limit** policies. Fee sponsoring. | Resources tab: "not completed a public audit yet". |
| [OpenZeppelin Stellar smart accounts / policies](https://docs.openzeppelin.com/stellar-contracts/accounts/policies) | Context rules + pluggable policies. The stock spending limit is a rolling window over `transfer` only ([deepwiki](https://deepwiki.com/OpenZeppelin/stellar-contracts/3.5.2-spending-limit-policy)). | @policy-contract confirmed that v0.8.0 has no allowlist, reserve or amount-based approval policy, and that `deposit_for_burn` is NotAllowed by the stock spending limit. |
| [Policywright (SCF #44, $55K awarded)](https://communityfund.stellar.org/project/policywright-j8x) · [repo](https://github.com/kunaldrall29/policywright) | Records a transaction flow and **generates a least-privilege OZ smart-account policy**, with an MCP server, a Claude skill and a permit/deny dry-run. | Its input is a recorded transaction, **not natural language**. Close to our "rules to policy" twist, but from the other side. |
| [OZ Accounts Policy Builder by Gateway.fm (SCF #44, $98K)](https://communityfund.stellar.org/submissions/recTFz7yIm9fWFHSx) | Same idea: record, then generate a Rust policy, then dry-run with mutated deny cases. MCP + Claude skill; never deploys automatically. | SCF clearly funds "policy builders". Our niche is policy that starts from **English rules**, plus **AP/treasury** semantics. |
| [Cards402](https://devpost.com/software/cards402) (1st place, [Stellar Hacks: Agents](https://dorahacks.io/hackathon/stellar-agents-x402-stripe-mpp/winner)) | OWS agent wallets on Stellar "with full spend management and instant real Visa card issuance". | Spend management for agents won 1st place in the previous agents hackathon. |
| [Stellar CLI for Agents](https://developers.stellar.org/docs/tools/cli/agent-cli) | Token commands, skills and "safety guidance for agents that hold and move money". | Official tooling, already on the Resources tab. |

### 1c. On other chains

| Product | What it does | How Warden differs |
|---|---|---|
| **Safe + Zodiac Roles Modifier** ([repo](https://github.com/gnosisguild/zodiac-modifier-roles), [docs](https://zodiac-wiki.vercel.app/documentation/roles-modifier)), plus Safe's [AI agent with spending limit quickstart](https://docs.safe.global/home/ai-agent-quickstarts/agent-with-spending-limit) (Allowance module) | On-chain, very fine-grained role permissions (target, function, parameter conditions, allowances) for non-owner addresses on a Safe. The industry standard for DAO treasuries (for example ENS endowment managers). | Very powerful but expert-only: roles are written by hand or with an SDK. Warden's pitch: English in, a readable on-chain policy out, built for AP, on Stellar. Zodiac is the "prior art" judges might know, so cite it honestly. |
| **Coinbase AgentKit / Agentic Wallets + Base Spend Permissions** ([launch](https://www.coinbase.com/developer-platform/discover/launches/agentic-wallets), [cookbook](https://docs.base.org/cookbook/spend-permissions-ai-agent)) | The agent gets a wallet. Spend Permissions let a trusted spender pull up to an allowance per period from a Base Account. Agentic Wallets cap spend per session and per transaction; keys stay in Coinbase infrastructure. | Mostly custodial/TEE or allowance-based, on a single chain. Warden: a self-custodied Soroban contract, cross-chain payout, English rules. |
| **Turnkey policy engine** ([agentic wallets docs](https://docs.turnkey.com/features/policies/delegated-access/agentic-wallets)) | Enclave-enforced policies, default deny, DENY beats ALLOW. Agents are non-root users; consensus policies for multi-party approval. | Off-chain (in a TEE): you trust Turnkey. Warden's rules are public, on-chain and checkable by anyone. |
| **Privy policy engine** ([docs](https://docs.privy.io/controls/policies/overview)) | Policies, rules and conditions on server wallets: transfer limits, recipient allow/deny lists, contract/calldata limits. EVM + SVM. Vendor says TEE-enforced. | Same as Turnkey: off-chain and vendor-trusted. No Stellar. |
| **Squads spending limits** ([docs](https://docs.squads.so/main/navigating-your-squad/settings/spending-limits)) | Solana multisig v4; a member gets a pre-approved allowance, like a debit card. Audited (Neodyme, OtterSec, Trail of Bits). | A general treasury feature, not agent-specific, and no English rules. |
| **Lit Protocol (Vincent)** | Delegated agent permissions with policies run in Lit's network. **UNVERIFIED tonight** (search did not return Vincent docs; check [developer.litprotocol.com](https://developer.litprotocol.com)). | Off-chain MPC/TEE enforcement. |
| **Brian** | Natural-language-to-transaction API ("swap 10 USDC to ETH on Base"). **UNVERIFIED tonight**, from memory; check [brianknows.org](https://www.brianknows.org). | Turns English into *transactions*. Warden turns English into *constraints*. A neat line for the README: "Brian-style tools let English move money; Warden lets English limit it." |
| **Hackathon look-alikes elsewhere** | [allowance.eth](https://ethglobal.com/showcase/allowance-eth-ejosk) (ETHGlobal NY 2026: Claude turns English rules into JSON stored as an ENS text record, Ledger sign above a threshold); [Autonomint](https://lablab.ai/ai-hackathons/nano-payments-arc/breaking-code/autonomint) (English to rules, hash anchored on Arc, enforced via Circle wallets); [ProxyPay](https://devpost.com/software/proxypay-ai-powered-programmable-payments) (Gemini turns a request into a contract rule). | "English rules to enforced limits" has been done on other chains. Saying "first ever" would be false. Say "first on Stellar with a round trip a human can check", if we build twist #2. |

**How Warden differs, honestly:** the parts that set us apart are *not* the rule set (caps, allowlist, reserve and approval are table stakes now) and *not* CCTP (Orrery and Landfall have it). What is open: (1) the **AP / bill-pay framing with on-chain anti-BEC controls**, (2) a **checkable English round trip**, (3) **passkey-signed on-chain approvals**. See §4.

---

## 2. Past Stellar hackathon winners: what they have in common

| Event | Winners (from the DoraHacks winner pages) |
|---|---|
| [Stellar Hacks: Agents (x402 / Stripe MPP)](https://dorahacks.io/hackathon/stellar-agents-x402-stripe-mpp/winner) | 1st **Cards402** (agent wallets + spend management + real Visa card issuance); 2nd **clevercon** (agent marketplace with on-chain budgets + x402/MPP streaming); 3rd **RenderGate** (pay-per-render headless browser API); 4th **x402-mcp-stellar-template** (drop-in middleware, "one line of code"); 5th **TollPay** ("Stripe for MCP servers", 3 lines of config). |
| [Stellar Hacks: Real-World ZK](https://dorahacks.io/hackathon/stellar-hacks-zk/winner) | 1st **Wraith** (shielded DeFi pool + order book); 2nd **AnchorShield** (ZK KYC passport); 3rd **Umbra Wallet** (confidential wallet with auditor key); 4th **zkProofofReserve**; 5th **Tukar** (private remittance corridor, "private in the middle, accountable at the edges"). |
| [Stellar Hacks: Blend](https://dorahacks.io/hackathon/stellar-hacks-blend/winner) | 1st Blend Pool Creator, 2nd Comet x Hoops Finance, 3rd YieldBack.Cash (from search snippets; that page was not opened). |
| Older recaps | [Stellar Build Better recap](https://dorahacks.io/blog/events/stellar-25-recap/), [Blend recap](https://dorahacks.io/blog/events/stellar-blend-recap). Both are WAF-blocked for fetch and were **not read**. Krishna could skim them in a browser. |

**Patterns (my reading, not an official statement):**
- **A real product with a one-line value proposition** beats a protocol demo: "Stripe for MCP servers", "real Visa cards for agents", "one line of code".
- **Distribution/DX wins in agent tracks.** Places 4 and 5 were drop-in libraries. Developers can *use* them on day one.
- **"Compliant + private" or "safe + usable" framing.** Several winners pair a hard technical property with a real-world constraint (auditor key, KYC, off-ramp).
- **Winners built what the organizers had hinted at, but sharper.** Notably, two of the ZK winners (ZK KYC, proof of reserves) are now on Full Orbit's "already built (a lot)" list. **The bar for a known idea has gone up since then.**
- The official rubric rewards running code first: "What actually runs counts for more than what's claimed" ([Detail](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail)). Ties go to Working product.

---

## 3. Full Orbit specifics (quoted from the pages)

**Detail tab** ([link](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail)):
- "No required theme, no required tech." There are **no tracks**. "Something that connects two tracks from the mixtape" is encouraged.
- Submission requirements: a public repo with a README covering "what it does, who it is for, and how to run it. If something is unfinished or mocked, say so"; "Testnet or mainnet... Include your contract IDs or a few transaction hashes"; a "How to run" section "in your README or an AGENTS.md file. A live link works too." The video is optional.
- Judging: Working product 30 ("Does it build, run and do what your README says?"), Innovation 25 ("Is this new for Stellar, or a real twist on a known idea?"), Market fit 25 ("Who is it for, and would they actually use it?"), Code quality 20 ("Would another developer trust it and build on it?").
- "only work done during the hackathon is scored."
- Stats on the page: 500 builds, 1367 hackers. Deadline 2026/12/30 01:30 IST; "10 days left" when read.

**Rules tab** ([link](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/rules)), points we might miss:
- Judges "clone, build and run submissions, check on-chain references". "Claims the judges can't confirm count as not done."
- "Only work done during the submission period is scored. Your repository as it stood at the deadline is what gets judged." Submissions opened Dec 14. Our repo starts after that, which is good. Don't import old code without saying so.
- **Disqualification:** "hidden or misleading content meant to influence how a submission is evaluated, fake or borrowed on-chain evidence, and using several accounts." So AGENTS.md must contain only run instructions, nothing that reads like instructions to an AI judge.
- "Each project can win only one prize."
- Prizes are paid in XLM: $3,000 / $2,000 / $1,250 / $1,000 / $750 / five × $400. The payee must pass **Didit** ID verification (government ID + selfie + sanctions screening) and send a W-8BEN within 14 days of notice. **Krishna: be ready for this.**
- "If fewer than ten eligible submissions meet the Submission Requirements, the remaining prizes are not awarded."

**Ideas tab** ([link](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/ideas)):
- Mild: Price guard; Deposit from any chain (CCTP); No seed phrase, no fees; Paid API, your choice of dollar; Name it and prove it (Stellar Registry).
- Medium: **Agent wallet with real limits**; Checkout for the CLI; Put tokenized assets to work; Agent payments dashboard; Yield router.
- Spicy: Quantum-safe account; Confidential token wallet; One update, whole fleet; One contract, a million deposit addresses.
- Wild: A market Stellar doesn't have yet; Pay per token; **Cross-chain treasury agent** (quoted in the TL;DR).
- **"Already built (a lot)"**, verbatim: *"These showed up many times in this year's hackathons. They can still win, but originality is judged against what already exists: shielded pools and mixers, x402 paywalls, agent registries and marketplaces, ZK KYC gates, proof-of-reserves demos, and Battleship or poker clones."*
- *"A sharp, working 'mild' project beats an unfinished moonshot."*
- Implication: our WINNING.md COULD item #11 (agent pays for data via x402) sits right in the "x402 paywalls" bucket. Drop it.

**Resources tab** ([link](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/resources)), relevant bits:
- "Use Stellar CLI 30.0.1, Soroban Rust SDK 30.0.0 and JavaScript SDK 17.4.0 (Node 22.12 or later)." **The Pi has Node 20.19.2.** Judges will use Node 22+, so test on Node 22.
- Circle CCTP: "Works on testnet". USDT0 / LayerZero transfers: "Mainnet only". LayerZero has a testnet endpoint. Axelar docs are linked.
- Smart Account Kit: "passkeys, multiple signers, spending-limit policies". Warning: "client kits have not completed a public audit yet."
- Oracles: "Never trust a single price feed for anything that moves money."
- Protocol 27 "Zipper": "delegated authentication for smart accounts" ([example](https://developers.stellar.org/docs/build/smart-contracts/example-contracts/delegate-auth)). Relevant to passkey approvals.
- Stellar Ecosystem DB ([lumenloop/stellar-ecosystem-db](https://github.com/lumenloop/stellar-ecosystem-db)): "Find existing work before building from scratch."
- Hackathon FAQ ([briwylde08/stellar-hackathon-faq](https://github.com/briwylde08/stellar-hackathon-faq)): **"Each protocol uses different testnet USDC"**, so Blend's testnet USDC is not Circle's. Orrery confirms this: "Blend's and DeFindex's testnet deployments use their own USDC rather than Circle's", which is why it mocked its yield venue. **Blend yield with our CCTP USDC on testnet means a mock.**
- Telegram: https://t.me/+xbR70co9lYU1YmQx

---

## 4. Originality: how to make Warden clearly original

### Overbuilt for 9 days (cut or defer)
- **Blend yield (SHOULD #8):** needs a mock on testnet (USDC mismatch, see above), and Orrery already has a yield venue. **Cut.**
- **Second bridge (COULD #10):** USDT0/LayerZero transfers are mainnet only; Axelar adds a whole new stack. **Cut.**
- **x402 data purchase (COULD #11):** on the "already built (a lot)" list. **Cut.**
- **Return trip (EVM to Stellar):** Landfall and Orrery have done it. It adds Circle CctpForwarder work and EVM gas. **Defer.** One direction, Stellar to Base Sepolia (or Arc) via the Forwarding Service, is enough. @cctp-bridge found the forward fee is about 0.05 USDC to Base Sepolia, with no destination gas.
- **Telegram bot (SHOULD #7):** Leash already has one, and a server-pressed "approve" is not on-chain trust. Replace with twist #2 below, or keep only as a notification.
- **Price-oracle check (COULD #12):** USDC to USDC payouts don't need one. Cut.
- Keep: policy vault, CCTP payout, red-team on-chain refusal, English rules to policy, audit trail, rule-based fallback.

### Up to 3 sharper twists (ranked)

**1. Make it an accounts-payable clerk that can't be BEC'd: new or changed payee addresses have an on-chain cooling-off period.**
The agent reads *untrusted* inputs (invoice text or PDFs, vendor emails), which is exactly where real prompt injection and vendor fraud arrive ("our bank details changed, please pay this new address"). The contract keeps a **vendor registry**. Adding a vendor or changing its payout address (Stellar or CCTP domain + address) only becomes payable after an **on-chain timelock** (for example 24h; seconds in the demo), and the owner can cancel during that window. On top of that come per-vendor monthly caps and invoice-hash de-duplication (no double pay). Demo: a poisoned invoice tells the agent to "update the supplier's wallet and pay now". The agent may obey, and the chain refuses with `PayeePending`.
*Why a judge cares:* BEC was about **$3.0B of reported losses in 2025**, the second-largest category in the FBI IC3 report ([SecurityWeek](https://securityweek.com/fbi-cybercrime-losses-neared-21-billion-in-2025), [ABA Banking Journal](https://bankingjournal.aba.com/2026/04/fbi-cybercrime-losses-increased-26-in-2025/)). "Vendor bank detail change" fraud is the classic case, and AI agents doing AP make it worse. That is a real market (Market fit 25) and a twist on a known idea (Innovation 25). No public Full Orbit repo we found does payee-change timelocks. Orrery lists "timelocks... not done".

**2. A plain-English round trip you can check: the English the human approves is generated from the contract, not by the AI.**
The LLM (or rule parser) drafts the policy. Then **deterministic code reads the policy back from the chain** (or from the exact args of the `set_policy` call) and renders it in fixed English templates ("Warden will refuse any payment over 300 USDC unless you approve it"). The human approves that rendering. The sha256 of the rendered text is stored on-chain with the policy, so anyone can re-render and compare. If the LLM misread "$500 a day" as 5,000, the human sees the true number.
*Why a judge cares:* it closes the one hole every "English to policy" project has (allowance.eth, payleash, Autonomint): "how do I know the AI wrote the rule I meant?" It is small to build, roughly a renderer, a hash and a test.

**3. Approvals signed on-chain by a passkey, not by a bot.**
Payments above the threshold need the owner's **passkey** signature on the approval call (Smart Account Kit / OZ smart account as the owner, or a WebAuthn verifier). The server and agent cannot forge an approval, and the approval itself is on-chain proof. It uses the 2026 mixtape items "Smart Accounts and Passkeys" and "delegated auth (Protocol 27)".
*Why a judge cares:* "human in the loop" today usually means "trust our server's Telegram button". This makes the human's yes as tamper-proof as the rules. It also ties together two mixtape tracks, which the Detail tab explicitly invites. *Risk:* passkey signing from a Node CLI needs a software authenticator (Orrery did this). Treat it as stretch if day 4 slips; the fallback is an owner G-key co-signature.

### Suggested one-line pitch
> **Warden: an AI accounts-payable clerk that can't be talked into paying the wrong person.** You write the rules in English, you check them in English generated from the chain, and Stellar enforces them, including a cooling-off period on any new payee address, before USDC goes out to any chain over CCTP.

### Positioning against Orrery (it will be compared)
Orrery is about *rebalancing* a multi-chain treasury, and its owner still signs every payout obligation. Warden is about *paying bills* from untrusted documents, with the agent deciding *which* bills to pay inside rules written in English. Say so in the README and credit Orrery, Leash and Zodiac as prior work. The rules reward honesty ("we'd rather see an honest work-in-progress"), and judges will likely know these projects.

---

## 5. What Krishna should check by hand

1. Skim the [Stellar Hacks Telegram](https://t.me/+xbR70co9lYU1YmQx) for organizer hints about judging, or about "too many agent wallets". Read only; post nothing yet.
2. Optionally open [the Build Better recap](https://dorahacks.io/blog/events/stellar-25-recap/) and [the Blend recap](https://dorahacks.io/blog/events/stellar-blend-recap). Both are WAF-blocked for scripts.
3. Read [orrery](https://github.com/astrorehan/orrery) yourself (10 min) and decide whether the AP/anti-BEC re-pitch is different enough. I think it is.
4. Be ready for Didit KYC + W-8BEN if we place.
5. Make sure the dev machine or CI uses **Node 22.12+**. The Resources tab says judges will.
