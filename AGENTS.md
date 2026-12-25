# AGENTS.md: how to run Warden

Warden runs on the Stellar testnet with test money only. It needs no paid API key, no wallet extension and no faucet captcha.

## Requirements

- Node.js 22.18 or later. Check with `node --version`. Older versions stop with an engine error; `nvm use` picks a suitable version from `.nvmrc`.
- Internet access to the Stellar testnet (Horizon, Soroban RPC, Friendbot), Circle's testnet attestation service and the public RPCs of the destination test chains.
- Optional: Rust with the `wasm32v1-none` target, only to run the contract tests or rebuild the contract. Running Warden uses the prebuilt `contracts/vault/warden_vault.wasm` and needs no Rust and no Stellar CLI.

## 1. Install

    npm ci

## 2. Check the published proof (read-only, no keys)

    npm run verify

Reads every transaction listed in `proof/latest.json` (also shown in `docs/PROOF.md`) from Stellar testnet and the destination chains (Base Sepolia, Arc testnet), and prints whether each one succeeded, or failed with the expected contract error number. Takes about 20 seconds.

## 3. Everything in one command

    npm start

On a fresh clone this:

1. creates fresh testnet keys in `.env` and funds them with Friendbot,
2. swaps test XLM for test USDC on the testnet DEX,
3. deploys your own vault from the prebuilt WASM, funds it and sets the rules,
4. adds the demo supplier and waits out its 1-minute cooling-off,
5. plays the 9-step demo (payments, cross-chain payments to Base Sepolia and Arc testnet, an approval, five scams refused on-chain, a leaked AI key that cannot change the rules), with an explorer link for every transaction,
6. starts the dashboard and prints its private link.

Takes about 5 minutes the first time. Run it again and it reuses the vault, so only the demo and the dashboard run. Press Ctrl+C to stop the dashboard. `npm start -- --no-dashboard` skips the dashboard.

## 4. The same steps one at a time

    cp .env.example .env     # optional; setup creates .env if it is missing
    npm run setup            # keys, test USDC, vault, rules, demo supplier (about 2 minutes)
    npm run demo             # the 9-step story (about 2 minutes; runs setup first if there is no vault yet)
    npm run dashboard        # the dashboard, at the link it prints (127.0.0.1:4402 by default)
    npm run desktop          # or: the desktop app from source; it shows the setup screen the first time
    npm run proof            # turn the latest correct demo run into proof/latest.json and docs/PROOF.md
    npm run renew            # keep the vault's storage alive on testnet for 60 days (safe to repeat)
    npm run rotate-key       # replace the AI's key if it may have leaked (asks first; sends one owner transaction)
    npm run chains           # optional: pay the demo supplier 1 USDC on each of the 7 cross-chain destinations (about 3 minutes)

The vault allows 500 USDC a day and a demo run spends about 180. When today's allowance is used up, `npm run demo` says so and deploys a fresh vault first (about 2 minutes more).

## 5. Rules in plain English

    npm run rules
    npm run rules -- "At most 200 USDC a day. Payments over 50 USDC need my OK."
    npm run rules -- --apply

The first command shows the rules the vault enforces, read from the chain. The second previews a change and asks before sending it. Stricter rules apply at once; looser rules wait out the cooling-off and are then applied with `--apply`.

## 6. Tests

    npm test                 # app tests, offline
    npm run typecheck
    npm run test:contract    # contract tests (needs Rust)
    npm run test:live        # optional, uses the testnet and your vault

## If something fails

- "Could not reach a Stellar testnet service": a testnet service is down or slow. Run the same command again; finished steps are kept.
- The testnet was reset (the vault no longer exists): `npm start` notices and deploys a new vault. Old links in `docs/PROOF.md` stop working; `npm run verify` reports that.
- "Port 4402 is already in use": another program uses the port. Stop it, or set `PORT=` in `.env`.
- Node engine error: install Node.js 22.18 or later.
