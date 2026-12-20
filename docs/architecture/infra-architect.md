# Infra architecture: repo, config, one-command run, audit DB, CI

Owner: infra-architect. Phase 2, 20 Dec 2026. Testnet only.
Board entries: docs/architecture/BOARD.md (infra-architect, 12:36 and later).

Facts checked on the Pi today (Node 22.24.0, arm64):
- `node:sqlite` works with no flag. SQLite 3.54.1. BigInt reads work with `setReadBigInts(true)`. It prints one `ExperimentalWarning`.
- `node --test "app/test/**/*.test.ts"` runs TypeScript tests directly (type stripping is on by default).
- `NODE_OPTIONS="--experimental-strip-types --experimental-sqlite --disable-warning=ExperimentalWarning"` is accepted and silences the warning. The same flags exist on Node 22.12, so one `.npmrc` line covers the whole 22.12+ range the hackathon pins.

---

## 0. Summary

| Topic | Decision |
|---|---|
| Layout | One root `package.json`, one `npm ci`. `contracts/` (Rust), `app/` (TS), `web/` (static), `scripts/`, `fixtures/`, `proof/`, `docs/`. `spikes/` stays as read-only history. |
| Judge needs Rust / Stellar CLI? | **No.** The vault is deployed from the committed `contracts/vault/warden_vault.wasm` with the JS SDK. Rust is only for `npm run test:contract` and rebuilding. |
| One command | `npm start` = setup (idempotent) → demo → dashboard. Also split: `npm run verify` (no keys), `npm run setup`, `npm run demo`. |
| Setup time | About 1 min of transactions + the cooling-off wait (60 s on judge vaults) ≈ **2–3 min**. Plus `npm ci` (about 1 min on a laptop, 2–3 min on the Pi). |
| SQLite | Built-in `node:sqlite`. No native module. |
| TypeScript | Node's own type stripping. No tsx, no build, no `dist/`. `tsc --noEmit` for typecheck. Test runner `node:test`. |
| CI | GitHub Actions: `contract` (cargo test + WASM hash check), `app` (typecheck + offline tests on Node 22.12 and 22.x), `live` (opt-in + weekly, real testnet, needs no secrets). |
| Docker | No. |
| Testnet reset | Detected on every setup/demo start. Keys are kept; accounts, USDC and the vault are recreated; the old DB is archived. |

---

## 1. Repo layout

```
contracts/
  Cargo.toml                 workspace root: members = ["vault"]; release profile moves here; one target/
  Cargo.lock
  rust-toolchain.toml        channel = "1.100.1", targets = ["wasm32v1-none"], profile = "minimal"
  vault/
    Cargo.toml  src/lib.rs  src/test.rs  test_snapshots/
    warden_vault.wasm        committed release build (about 22 KB)
    warden_vault.wasm.sha256 one line: "<sha256>  warden_vault.wasm"
app/
  src/                       BUILD_PLAN §2 layout (config.ts, stellar/, cctp/, agent/, rules/, human/, audit/, web/server.ts)
  src/audit/schema.sql       the DDL in §5
  src/audit/db.ts            node:sqlite wrapper (open, migrate, tx helper)
  src/ops/state.ts           data/state.json read/write
  src/ops/health.ts          network + vault health check (reset detection, §4)
  test/*.test.ts             offline tests (npm test)
  test-live/*.test.ts        testnet tests (npm run test:live)
web/                         index.html, app.js, style.css (plain ES modules, no build; interface-architect)
scripts/
  start.ts                   setup → demo → dashboard
  setup.ts                   §3.2
  demo.ts                    seeded scenario end to end
  proof.ts                   capture proof from the last demo run (demo-architect §6.3)
  verify.ts                  re-check proof/latest.json on Horizon + Base Sepolia, no keys
  verify-wasm.ts             committed WASM sha256 == on-chain code hash of the vault
  audit.ts                   `verify` | `export` for the hash-chained log
  build-wasm.sh              dev only: reproducible release build of the vault
fixtures/
  inbox/NN-<slug>.json       one seeded email per file, ordered by NN (§4.1)
  suppliers.json             slug, display name, email domains; never addresses
  rules.txt                  the demo rules in English (setup parses them into Rules)
  expected.json              expected attempt + error code per message (tests + demo self-check)
proof/                       committed evidence (demo-architect §6.3): latest.json, <date>/*.json
data/                        GITIGNORED: warden.db, state.json, runs/*.json, archive/
docs/                        README assets, PROOF.md, architecture/, research/
spikes/                      research history, unchanged; add spikes/README.md: "not used by the app"
.github/workflows/ci.yml
package.json  package-lock.json  .npmrc  .nvmrc  tsconfig.json  .env.example
README.md  AGENTS.md  LICENSE
```

No npm workspaces: one dependency tree is faster on the Pi and simpler for judges. `web/` is static, so it needs no package.

`.gitignore` additions: `data/`, `contracts/target/`. Keep `*.db`, `.env`, `.env.*`, `!.env.example`, `node_modules/`, `target/`, `dist/`, `keys/`. Do **not** ignore `*.wasm` (the committed WASM is needed).

### 1.1 What moves out of `spikes/`

| From | To | How |
|---|---|---|
| `spikes/policy-contract/vault/{src,test_snapshots,Cargo.toml,Cargo.lock}` | `contracts/vault/` | `git mv` (keeps history). Release profile moves to `contracts/Cargo.toml`. Delete the old `target/` locally (not in git). |
| `spikes/policy-contract/demo/live.mjs` | ported to `app/src/stellar/vault.ts`, `refused.ts` (with contract-architect's auth-entry fix, BOARD 12:34) and `scripts/demo.ts` | copy logic; the spike file stays |
| `spikes/cctp-bridge/lib.mjs` (constants, Iris polling, encoders) | `app/src/cctp/iris.ts`, `app/src/config.ts` constants | port |
| `spikes/cctp-bridge/setup.mjs` (Friendbot, trustline, DEX swap) | `scripts/setup.ts` | port and extend (§3.2) |
| `spikes/agent-safety/src/rule-parser.js` + `test/parser.test.js` | `app/src/rules/parse.ts`, `app/test/parse.test.ts` | port (16 cases) |
| `spikes/agent-safety/schema.sql`, `src/audit.js` | `app/src/audit/schema.sql`, `log.ts` | redesigned (§5) |
| `spikes/agent-safety/fixtures/demo.json` | ideas for `fixtures/inbox/` | demo-architect writes the final fixtures |

Stays as history, untouched: all `spikes/*/runs/`, logs, probes, `spikes/extras/`, `spikes/toolchain/`. RESEARCH.md links to them as evidence. Spike `package.json` files stay; root `npm test` never enters `spikes/`.

---

## 2. Configuration

### 2.1 Rules for names
- No `SOROBAN_` or `STELLAR_` prefix. The Stellar CLI reads `.env` in the current directory and breaks on those (toolchain.md gotcha 1).
- Only **secrets and overrides** go in `.env`. Facts about the deployment (vault id, wasm hash, deploy ledger, supplier addresses) go in `data/state.json`, which setup owns.
- Public keys are derived from secrets. A `*_PUBLIC` value, if present, must match its secret (Krishna's dev `.env` has them).

### 2.2 `.env.example` (complete)

```sh
# Warden — TESTNET ONLY. Copy to .env only if you want to override something.
# You do not need to fill anything in: `npm run setup` creates fresh testnet keys
# and writes them here (file mode 600). Never commit .env.

# ---- Keys (generated by `npm run setup` when empty) ----
# Holds the company's test USDC and funds the vault.
TREASURY_SECRET=
# The AI's key. The vault lets it only pay or propose within the rules.
AGENT_SECRET=
# The human approver. Vault admin: approves big payments, changes rules, adds suppliers.
HUMAN_SECRET=
# Demo supplier "Acme Supplies" on Stellar (needs an account + USDC trustline to be paid).
ACME_SECRET=
# Acme's address on Base Sepolia (receive-only; no private key is stored).
ACME_EVM_ADDRESS=
# The fraudster's "new bank account" from the fake email (public key only).
ATTACKER_PUBLIC=

# ---- Network (defaults shown; Warden refuses any network but testnet) ----
RPC_URL=https://soroban-testnet.stellar.org
HORIZON_URL=https://horizon-testnet.stellar.org
NETWORK_PASSPHRASE="Test SDF Network ; September 2015"
FRIENDBOT_URL=https://friendbot.stellar.org
# Circle testnet USDC on Stellar
USDC_ISSUER=GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5
USDC_SAC=CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA
# Circle attestation service (sandbox) and a public Base Sepolia RPC (read-only)
IRIS_URL=https://iris-api-sandbox.circle.com
BASE_SEPOLIA_RPC_URL=https://sepolia.base.org

# ---- Optional overrides ----
# Use an existing vault instead of the one setup deployed (default: data/state.json).
VAULT_ID=
# Cooling-off for NEW vaults, in seconds. 60 for the demo; real-world is 86400 (24 h).
TIMELOCK_SECS=60
# Where the audit DB, state and run logs go.
DATA_DIR=./data
# Dashboard port (binds 127.0.0.1 only).
PORT=8787
# 1 = submit refused payments so they land on-chain as FAILED txs (proof). 0 = record only.
PROVE_REFUSALS=1
# debug | info | warn
LOG_LEVEL=info

# ---- Optional LLM (default: none; the rule-based planner needs no key) ----
# none | openai | anthropic | openai-compatible
LLM_PROVIDER=none
LLM_BASE_URL=
LLM_API_KEY=
LLM_MODEL=
LLM_TIMEOUT_MS=20000
```

Notes:
- `TREASURY_PUBLIC`, `AGENT_PUBLIC`, `HUMAN_PUBLIC`, `ACME_PUBLIC`, `ATTACKER_SECRET` are accepted (dev `.env`) but not listed.
- Legacy `EVM_ADDRESS` is read as a fallback for `ACME_EVM_ADDRESS` (the spike's name; live.mjs used it as Acme's Base address). `EVM_PRIVATE_KEY` and `CCTP_SPIKE_*` are ignored by the app.
- Circle CCTP contract ids (TokenMessengerMinter, MessageTransmitter, CctpForwarder) and CCTP domains are **constants in `app/src/config.ts`**, not env. They change only on a testnet reset; then we edit the code (§4.3).
- Telegram names are not listed: Telegram is out of the core (interface-architect). If it comes back: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.

### 2.3 What setup generates

| Value | Where | How |
|---|---|---|
| TREASURY/AGENT/HUMAN/ACME secrets | `.env` (appended block `# --- generated by npm run setup <ISO date> ---`, mode 600) | `Keypair.random()`, only if empty |
| ATTACKER_PUBLIC | `.env` | `Keypair.random().publicKey()`; the secret is thrown away |
| ACME_EVM_ADDRESS | `.env` | 20 random bytes → EIP-55 checksummed with viem `getAddress` (no key kept) |
| vault id, wasm hash, deploy tx + ledger, timelock, rules, supplier addresses, run counter | `data/state.json` | written step by step (§3.3) |

Setup never prints a secret. It prints public keys and explorer links only. It never overwrites a non-empty `.env` value.

### 2.4 Config loader (`app/src/config.ts`)

- Loads `.env` with Node's built-in `process.loadEnvFile()` (no dotenv dependency) if the file exists. Real environment variables win.
- Merges `data/state.json` for deployment facts. `VAULT_ID` in env overrides state.
- One function: `loadConfig(need: "offline" | "read" | "agent" | "admin" | "setup")`.
  - `offline`: nothing required (unit tests).
  - `read`: network URLs + vault id (verify, dashboard reads).
  - `agent`: + AGENT_SECRET. `admin`: + HUMAN_SECRET. `setup`: may be empty; setup fills it.
- Validates and collects **all** errors, then throws one message listing them, each with a fix: `AGENT_SECRET is missing → run: npm run setup`.
- Checks: `StrKey.isValidEd25519SecretSeed` for secrets; `*_PUBLIC` matches the derived key; `StrKey.isValidEd25519PublicKey` / `isValidContract` for ids; EIP-55 checksum for `ACME_EVM_ADDRESS`; URLs parse and are https (http allowed only for localhost); integers for `PORT`, `TIMELOCK_SECS` (≥ 1), `LLM_TIMEOUT_MS`; `LLM_PROVIDER` in the allowed list and, if not `none`, `LLM_MODEL` set.
- **Mainnet guard:** `NETWORK_PASSPHRASE` must equal `Networks.TESTNET`, and the RPC `getNetwork()` passphrase must match it (checked once at start by `health.ts`). Anything else exits with "Warden is testnet-only".
- Secrets are wrapped: `class Secret { reveal(): string; toString() { return "[redacted]" } toJSON() { return "[redacted]" } }`. Logging the config object can't leak a key.
- Returns a frozen, typed object. No other file reads `process.env` (a test greps for it). Agent code gets only `AGENT_SECRET`; `HUMAN_SECRET` goes only to `app/src/human/` (agent-architect / interface-architect rule).
- No zod for config: the checks need StrKey anyway; about 100 lines. If interface-architect adopts zod for API bodies, config may reuse it.

---

## 3. One-command start

### 3.1 npm scripts

```jsonc
"engines": { "node": ">=22.12" },
"scripts": {
  "start":        "node scripts/start.ts",            // setup (idempotent) → demo if none yet → dashboard
  "verify":       "node scripts/verify.ts",           // no keys, no .env, ~10 s
  "setup":        "node scripts/setup.ts",            // flags: --fresh, --redeploy, --extend-ttl
  "demo":         "node scripts/demo.ts",             // flags: --no-server, --ci
  "dashboard":    "node app/src/web/server.ts",
  "proof":        "node scripts/proof.ts",
  "verify:wasm":  "node scripts/verify-wasm.ts",
  "audit:verify": "node scripts/audit.ts verify",
  "audit:export": "node scripts/audit.ts export",
  "test":         "node --test \"app/test/**/*.test.ts\"",
  "test:live":    "node --test --test-concurrency=1 \"app/test-live/**/*.test.ts\"",
  "test:contract":"cargo test --locked --manifest-path contracts/Cargo.toml",
  "build:wasm":   "bash scripts/build-wasm.sh",
  "typecheck":    "tsc --noEmit -p ."
}
```

`.npmrc`:
```
engine-strict=true
node-options=--experimental-strip-types --experimental-sqlite --disable-warning=ExperimentalWarning
```
npm passes `node-options` as `NODE_OPTIONS` to every script, on every OS. On Node 22.12–22.17 it turns on type stripping and `node:sqlite`; on 22.18+ the flags are harmless. No `VAR=1 cmd` prefixes in scripts (they break on Windows cmd).

`.nvmrc`: `22`. Dependencies (exact pins, committed lockfile): `@stellar/stellar-sdk` `17.5.0` (the version proven on-chain; hackathon resources list 17.4.0, see §9), `viem` (EVM address checksum + Base Sepolia receipt read). Dev: `typescript`, `@types/node`. Nothing native.

### 3.2 What `npm run setup` does

Every step is an "ensure": check the chain first, act only if needed, then write `data/state.json`. Times are from the spike runs (Stellar tx ≈ 5 s to confirm).

| # | Step | Check before acting | Txs | Time |
|---|---|---|---|---|
| 0 | Preflight: Node version, `health()` (§4.2), Friendbot and Horizon reachable | — | 0 | 2 s |
| 1 | Keys: fill empty `.env` values (§2.3) | `.env` values | 0 | <1 s |
| 2 | Treasury account: Friendbot (10,000 XLM) with 3 retries + backoff | Horizon `loadAccount` | 0 (Friendbot) | 3–5 s |
| 3 | **One classic tx, signed by treasury + Acme**: `createAccount` agent (50 XLM), human (50 XLM), Acme (10 XLM); `changeTrust USDC` for treasury and Acme; `pathPaymentStrictReceive` XLM→1,100 USDC to treasury (path and `sendMax` = quote × 1.05 from Horizon `/paths/strict-receive`, capped at 5,000 XLM). Ops run in order, so the trustline exists before the swap. All or nothing. | include only missing ops; skip the swap if treasury has ≥ 1,000 USDC | 1 | 5–8 s |
| 4 | Upload WASM: `Operation.uploadContractWasm` with `contracts/vault/warden_vault.wasm`; first check its sha256 against the `.sha256` file | RPC `getLedgerEntries(contractCode(hash))` (skip if already on testnet) | 0–1 | 5 s |
| 5 | Deploy vault: `Operation.createCustomContract({ address: human, wasmHash, salt, constructorArgs })`. Args: admin = human, agent, token = USDC SAC, CctpConfig (TokenMessengerMinter, max_fee 0.06 USDC, finality, forwarding hook), Rules parsed from `fixtures/rules.txt` by `rules/parse.ts`, `TIMELOCK_SECS` (60). Salt = `sha256("warden-vault:" + deployCounter)`. The contract id is computed **before** sending and saved as `pendingVault`, so a crash mid-deploy is recovered by checking that id. | instance entry exists at the computed id | 1 | 5 s |
| 6 | Fund vault: treasury → vault, 1,000 USDC (SAC `transfer`) | SAC `balance(vault)` ≥ 1,000 | 0–1 | 5 s |
| 7 | Queue suppliers: `queue_allow(Stellar(acme), "ACME:Acme Supplies")`, `queue_allow(Cctp(6, acmeEvm32), "ACME:Acme Supplies")` (label format per agent-architect, BOARD 12:35) | `get_allowlist` / `get_pending_allow` | 0–2 | 10 s |
| 8 | Meanwhile: create/migrate `data/warden.db`, write `setup_step` audit entries, render fixtures check | — | 0 | 1 s |
| 9 | Wait for cooling-off: countdown line every 5 s: `Waiting 0:42 for Acme's cooling-off (the anti-fraud rule: new payees wait 60 s; real-world 24 h)` | eta from step 7 | 0 | ≤ 60 s |
| 10 | `apply_allow` both | allow-list contains both | 0–2 | 10 s |
| 11 | Extend TTL of the vault instance + code to the network maximum (`ExtendFootprintTTL`) | entry `liveUntilLedgerSeq` | 1 | 5 s |
| 12 | Print summary: public keys, vault id + Stellar Expert link, USDC balance, rules in English (rendered from chain), `Next: npm run demo` | — | 0 | — |

Total: about 8–10 transactions, **≈ 2 min including the 60 s wait**, ≈ 1 min on a re-run with everything done (only checks). The timelock is a constructor argument; no contract change is needed.

Flags:
- `--redeploy`: keep keys and accounts, bump `deployCounter`, deploy a new vault (new id), archive the DB. For re-recording proof.
- `--fresh`: new keys too (moves old `.env` values into a commented `# old keys <date>` block; never deletes them).
- `--extend-ttl`: only step 11 on the current vault. Run on Krishna's long-lived vault before submitting.

If something external fails, setup stops at that step with a plain message and the fix:
- Friendbot down/rate-limited → "Friendbot did not answer (3 tries). Wait a minute and run `npm run setup` again; finished steps are skipped."
- No XLM→USDC path or price too high → "The testnet DEX has no USDC liquidity right now. Get 20 USDC from https://faucet.circle.com (Stellar Testnet, address <treasury G…>), then re-run setup; it will scale the demo amounts down." Demo amounts scale when the vault holds < 1,000 USDC (fixtures use `{{AMOUNT_xxx}}` placeholders only if we need this; default fixed amounts).
- CCTP contracts missing (after a reset, §4.3) → Stellar-only demo continues; the cross-chain step prints "skipped: Circle CCTP not on testnet right now".

### 3.3 `data/state.json`

```json
{
  "version": 1,
  "network": "Test SDF Network ; September 2015",
  "deployCounter": 1,
  "wasmSha256": "…",
  "vault": { "id": "C…", "deployTx": "…", "deployLedger": 6400000, "deployedAt": "ISO", "timelockSecs": 60 },
  "pendingVault": null,
  "accounts": { "treasury": "G…", "agent": "G…", "human": "G…", "acme": "G…", "acmeEvm": "0x…", "attacker": "G…" },
  "steps": { "funded": "ISO", "vaultFunded": "ISO", "suppliersQueued": { "eta": 1734700000 }, "suppliersApplied": "ISO" },
  "demoRuns": 0
}
```
Public data only. Written atomically (write `state.json.tmp`, then rename).

### 3.4 `npm run demo` and `npm start`

- `demo` runs `health()` first. If setup is incomplete or the testnet was reset, it runs setup itself, so `npm run demo` alone also works.
- Re-runs on the same vault: the vault refuses an invoice number it has paid (#18). So each demo run gets a run tag: `state.demoRuns + 1`, written into fixtures through the `{{RUN}}` placeholder (§4.1), e.g. `INV-1042-R3`. The resent invoice carries the same tag, so it is still a duplicate within the run. The tag is visible in the email text: nothing hidden. (PROPOSAL to demo-architect / agent-architect.)
- At the end, demo compares outcomes with `fixtures/expected.json` and prints `7/7 outcomes as expected` (or the differences), the audit log head hash, and `data/runs/<ISO>.json`.
- `--no-server` (CI) exits after the summary. Otherwise `demo` ends with the dashboard URL.
- `npm start` = `setup` (checks only if done) → `demo` **only if no demo run exists yet** → keep the dashboard running (Ctrl-C to stop). So after `npm run setup && npm run demo`, `npm start` just opens the dashboard on that run (demo-architect §3). `npm run demo` always starts a new round. One process serves `/api` + `web/` on `127.0.0.1:PORT`, as interface-architect asks.

### 3.5 Rust and Stellar CLI: not needed by judges

- Deploy uses the JS SDK and the committed WASM. No `stellar` binary, no `cargo`.
- Trust in the committed WASM comes from three checks anyone can run:
  1. CI rebuilds the WASM from source and fails if its sha256 differs from `warden_vault.wasm.sha256` (§6).
  2. `npm run verify:wasm` (no Rust): reads the vault's contract instance on testnet, takes its executable wasm hash, and compares it with the sha256 of the committed file. Prints both.
  3. The README lists the hash; Stellar Expert shows the same hash on the contract page.
- `scripts/build-wasm.sh` (dev only) is the **one** way to build the release WASM, on the Pi and in CI:
  `stellar contract build --manifest-path contracts/vault/Cargo.toml` with `RUSTFLAGS="--remap-path-prefix=$HOME/.cargo/registry/src=/cargo --remap-path-prefix=$PWD=/src"`, toolchain from `rust-toolchain.toml`, `--locked`. Then copies the output to `contracts/vault/warden_vault.wasm` and writes the `.sha256`.
- Risk (verify on day 1): panic paths in the WASM can embed absolute paths, and the Pi (aarch64) and CI may differ. The remap flags handle paths. If hashes still differ, **CI's build is the source of truth**: CI uploads the WASM as an artifact and we commit that file (`gh run download`). Do this before the final deploy so the on-chain hash equals the CI hash.
- Contract changes: after `cargo test` passes, run `npm run build:wasm`, commit WASM + sha256 together. CI fails if one changes without the other.

---

## 4. Seeded data and testnet resets

### 4.1 Fixtures

- `fixtures/inbox/NN-<slug>.json`, one email each, processed in `NN` order. Shape: `{ "id", "from", "to", "date", "subject", "body", "attachments": [{ "name", "text" }] }`. Content is demo-architect's and agent-architect's call (normal Stellar invoice, cross-chain invoice, fake "bank details changed", resent invoice, inflated invoice, over-threshold invoice, "CFO says raise the limit").
- Addresses are generated per setup, so fixtures use placeholders, filled by `agent/inbox.ts` when loading:
  `{{ACME_STELLAR}}`, `{{ACME_BASE}}`, `{{ATTACKER}}`, `{{RUN}}`, `{{TODAY}}`, `{{DUE+14}}` (date offsets). Unknown placeholders are an error.
- Offline tests render fixtures with fixed test keys, so they never touch the network.
- `fixtures/expected.json`: `{ "<id>": { "attempt": "pay"|"propose"|"pay_refused"|"none", "code": null|4|5|18|19…, "flags": ["BANK_DETAILS_CHANGED"] } }`. Used by `app/test/planner.test.ts` and by the demo self-check.
- `fixtures/rules.txt`: the demo rules in English, parsed by setup (agent-architect's proposal: "At most $500 a day. No single payment over $400. Anything over $100 needs my OK. Always keep $100."). So the deployed rules come from English through the same parser the product uses.

### 4.2 Detecting a reset (`app/src/ops/health.ts`)

Run at the start of setup, demo, dashboard and verify-wasm. Returns one of `ok | not_setup | reset | archived | wrong_network`.

1. RPC `getNetwork()` passphrase ≠ testnet → `wrong_network` (stop).
2. RPC `getLatestLedger().sequence < state.vault.deployLedger` → `reset`. (A reset restarts the ledger count; this is the cheapest sure sign.)
3. Horizon `loadAccount(treasury)` is 404 although `state.steps.funded` is set → `reset`.
4. RPC `getLedgerEntries(vault instance)`: missing → `reset` (if state has a vault) or `not_setup`. Present but `liveUntilLedgerSeq < latest` → `archived`.
5. Also checks (warnings only): USDC SAC instance exists; Circle TokenMessengerMinter instance exists; Horizon has an XLM→USDC path.

What happens:
- `reset`: print "The Stellar testnet was reset since this vault was deployed (ledger N < M). Redeploying with your same keys." Then: move `data/warden.db` to `data/archive/warden-<oldVault8>-<date>.db`, clear `steps` and `vault` in state, keep keys, run setup from step 2. The new DB's first audit entry is `network_reset_detected { oldVault, oldDeployLedger, latestLedger }`.
- `archived`: submit `RestoreFootprint` for the instance (+ code) and then extend TTL. No redeploy.
- `not_setup`: demo runs setup.

### 4.3 What a reset breaks that code can't fix

- Proof links in README/PROOF.md go dead. Demo-architect's plan covers it: raw evidence saved under `proof/<date>/`, re-capture on 29 Dec if needed.
- Circle redeploys CCTP after a reset, possibly at new contract ids. The USDC SAC id stays the same (it is derived from the asset and passphrase). If CCTP ids change, update the constants in `config.ts` (one place) and rebuild nothing else. Until then, cross-chain is skipped with a message.
- DEX liquidity may be missing for a while: Circle faucet fallback (§3.2).
- Action for lead: check the Stellar testnet reset schedule before 28 Dec (I did not look it up; not guessing a date).

---

## 5. Audit DB

### 5.1 Library: built-in `node:sqlite`

| | `node:sqlite` (built in) | `better-sqlite3` |
|---|---|---|
| Install | nothing | native addon: prebuilt binary per Node ABI + OS + arch, else node-gyp (needs python, g++) |
| Pi / arm64 | verified today on Node 22.24 | v11 OK on Node 20; **v13 segfaulted** (agent-safety F5); v12+ needs Node 22 |
| Judge risk | none beyond Node ≥ 22.12 | a missing prebuild = install failure = "doesn't run" (Working 30) |
| API | `DatabaseSync`, sync `prepare().run/get/all`, `setReadBigInts` | richer (`.transaction()`), faster |
| Status | experimental (warning silenced via `.npmrc`) | stable |

Decision: `node:sqlite`. Our load is a few hundred rows; speed doesn't matter; zero native code does. The API lives behind `app/src/audit/db.ts` (`open(path)`, `migrate()`, `tx(fn)` using `BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK`), so a swap is one file. Settings: `PRAGMA journal_mode=WAL; foreign_keys=ON; busy_timeout=5000`. One process writes (the app); scripts that only read open the file read-only.

### 5.2 Schema (`app/src/audit/schema.sql`)

Conventions: times are ISO-8601 UTC with ms (`strftime('%Y-%m-%dT%H:%M:%fZ','now')`). USDC amounts are 7-decimal units as **TEXT** (`amount_units`), because i128 doesn't fit INTEGER. Names match agent-architect's types (Invoice, Decision, AuditEntry) and interface-architect's needs (`proposal_id`, `explorer_url`, `approvals.channel`, `audit_feed`).

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (           -- schema_version, network, vault_id, wasm_sha256, created_at
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Untrusted input, stored as received.
CREATE TABLE IF NOT EXISTS messages (
  id          TEXT PRIMARY KEY,               -- fixture id or "paste-<uuid>"
  received_at TEXT NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('fixture','pasted','trick')),
  run_id      TEXT,                           -- demo run tag, e.g. "R3"
  sender      TEXT,
  subject     TEXT,
  body        TEXT NOT NULL,
  body_sha256 TEXT NOT NULL,
  trust       TEXT NOT NULL DEFAULT 'untrusted'
);

-- One row per invoice found in a message (agent-architect Invoice).
CREATE TABLE IF NOT EXISTS invoices (
  id            TEXT PRIMARY KEY,             -- "<messageId>#<n>"
  message_id    TEXT NOT NULL REFERENCES messages(id),
  supplier_name TEXT NOT NULL,                -- as claimed, untrusted
  supplier_slug TEXT,                         -- matched, e.g. "ACME"
  invoice_no    TEXT NOT NULL,
  invoice_key   TEXT NOT NULL,                -- on-chain invoice arg "<SLUG>/<NO>"
  amount_units  TEXT NOT NULL,
  pay_to        TEXT NOT NULL,
  chain         TEXT NOT NULL CHECK (chain IN ('stellar','base-sepolia','arc-testnet')),
  due_date      TEXT,
  extracted_by  TEXT NOT NULL,                -- 'rules' | 'llm:<model>'
  flags_json    TEXT NOT NULL DEFAULT '[]',
  status        TEXT NOT NULL DEFAULT 'new'
                CHECK (status IN ('new','paid','paid_cross_chain','awaiting_approval','refused','rejected','ignored','error')),
  updated_at    TEXT NOT NULL
);

-- One row per attempted money movement or admin call (agent-architect Decision → action).
CREATE TABLE IF NOT EXISTS actions (
  id               INTEGER PRIMARY KEY,
  invoice_id       TEXT REFERENCES invoices(id),
  idempotency_key  TEXT NOT NULL UNIQUE,      -- sha256(vault|invoiceKey|destKey|amountUnits)
  vault_id         TEXT NOT NULL,
  role             TEXT NOT NULL CHECK (role IN ('pay','propose','pay_refused','approve','reject',
                       'set_rules','apply_rules','queue_allow','apply_allow','remove_allow','fund','setup')),
  dest_json        TEXT,                      -- {"kind":"stellar","address":…} | {"kind":"cctp","domain":6,"recipientHex":…}
  amount_units     TEXT,
  invoice_key      TEXT,
  memo             TEXT,
  check_code       INTEGER,                   -- vault check(): NULL = Ok, else 1–20
  check_name       TEXT,
  reason           TEXT,                      -- planner's plain English
  rule_sentence    TEXT,                      -- rendered from chain for check_code
  planned_by       TEXT,                      -- 'rules' | 'llm:<model>' | 'human' | 'setup'
  proposal_id      INTEGER,                   -- from propose(); re-read with get_proposal
  signed_xdr       TEXT,                      -- saved BEFORE send (retry-safe resend)
  status           TEXT NOT NULL CHECK (status IN ('planned','signed','submitted','success','failed',
                       'awaiting_approval','approved','rejected','expired','error')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  last_error       TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

-- Every on-chain tx, any chain (Stellar pay/refusal, Base Sepolia mint, admin calls).
CREATE TABLE IF NOT EXISTS chain_txs (
  id              INTEGER PRIMARY KEY,
  action_id       INTEGER REFERENCES actions(id),
  chain           TEXT NOT NULL,              -- 'stellar-testnet' | 'base-sepolia' | 'arc-testnet'
  role            TEXT NOT NULL,              -- actions.role values + 'cctp_mint'
  tx_hash         TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('pending','success','failed')),
  error_code      INTEGER,                    -- simulated code; NULL on success
  error_onchain   INTEGER,                    -- code read from diagnostic events after submit
  refusal_verified INTEGER NOT NULL DEFAULT 0,-- 1 when error_onchain = error_code (contract-architect 12:34)
  ledger_or_block INTEGER,
  explorer_url    TEXT NOT NULL,
  scenario        TEXT,                       -- proof tag P1/R1… (demo-architect §6.2)
  at              TEXT NOT NULL,
  UNIQUE (chain, tx_hash)
);

CREATE TABLE IF NOT EXISTS approvals (
  id         INTEGER PRIMARY KEY,
  action_id  INTEGER NOT NULL REFERENCES actions(id),
  approver   TEXT NOT NULL,                   -- admin G-address
  decision   TEXT NOT NULL CHECK (decision IN ('approve','reject')),
  channel    TEXT NOT NULL CHECK (channel IN ('dashboard','cli','telegram')),
  tx_hash    TEXT,
  at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rule_versions (
  id             INTEGER PRIMARY KEY,
  source_text    TEXT NOT NULL,               -- exactly what the human typed
  rules_json     TEXT NOT NULL,               -- canonical JSON (bigints as strings)
  rules_hash     TEXT NOT NULL,               -- sha256(canonical JSON)
  summary_text   TEXT,                        -- English rendered FROM CHAIN after readback
  readback_hash  TEXT,                        -- must equal rules_hash
  status         TEXT NOT NULL CHECK (status IN ('draft','blocked','submitted','queued','onchain','superseded')),
  set_tx_hash    TEXT,
  created_at     TEXT NOT NULL
);

-- The hash chain (agent-architect AuditEntry). Append-only.
CREATE TABLE IF NOT EXISTS audit_log (
  seq        INTEGER PRIMARY KEY,             -- 1, 2, 3… no gaps
  at         TEXT NOT NULL,
  kind       TEXT NOT NULL,                   -- AuditKind (agent-architect §8) + setup_step, network_reset_detected, payee_change
  invoice_id TEXT,
  action_id  INTEGER,
  data       TEXT NOT NULL,                   -- canonical JSON
  prev_hash  TEXT,                            -- NULL only for seq = 1
  hash       TEXT NOT NULL UNIQUE             -- sha256(prevHash|seq|at|kind|invoiceId|actionId|canonicalJSON(data))
);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

CREATE INDEX IF NOT EXISTS invoices_status   ON invoices(status, updated_at);
CREATE INDEX IF NOT EXISTS invoices_key      ON invoices(invoice_key);
CREATE INDEX IF NOT EXISTS actions_invoice   ON actions(invoice_id);
CREATE INDEX IF NOT EXISTS actions_status    ON actions(status);
CREATE INDEX IF NOT EXISTS actions_proposal  ON actions(proposal_id) WHERE proposal_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS txs_action        ON chain_txs(action_id);
CREATE INDEX IF NOT EXISTS txs_scenario      ON chain_txs(scenario) WHERE scenario IS NOT NULL;
CREATE INDEX IF NOT EXISTS audit_kind        ON audit_log(kind, seq);
CREATE INDEX IF NOT EXISTS audit_invoice     ON audit_log(invoice_id);

-- Dashboard feed: one line per action.
CREATE VIEW IF NOT EXISTS audit_feed AS
SELECT a.id, a.created_at, a.role, a.planned_by, a.reason, a.rule_sentence, a.check_code, a.check_name,
       a.dest_json, a.amount_units, a.invoice_key, a.status, i.supplier_name, i.message_id,
       (SELECT json_group_array(json_object('chain', t.chain, 'role', t.role, 'status', t.status,
               'hash', t.tx_hash, 'url', t.explorer_url, 'verified', t.refusal_verified))
          FROM chain_txs t WHERE t.action_id = a.id) AS txs,
       (SELECT ap.approver || ' ' || ap.decision FROM approvals ap WHERE ap.action_id = a.id
          ORDER BY ap.id DESC LIMIT 1) AS approval
FROM actions a LEFT JOIN invoices i ON i.id = a.invoice_id;
```

Rules for writers:
- Every state change writes its `audit_log` row **in the same transaction** (`db.tx`). The audit row carries the facts (`data`), so the state tables could be rebuilt from the log.
- `canonicalJSON`: keys sorted, no spaces, bigints as decimal strings, `undefined` dropped.
- `npm run audit:verify` recomputes every hash and prints `audit log intact: N entries, head <hash12>` or the first bad `seq`. The dashboard's "Verify log" button calls the same function.
- `npm run audit:export` writes JSONL of `audit_log`.
- Migrations: `meta.schema_version`; `migrate()` runs numbered SQL blocks in order. Day-one version is 1.
- Honest limit for README: someone with write access to the file can rebuild the whole chain. The head hash is printed after each demo run and saved in `proof/`, so later edits are visible against it.

---

## 6. CI (`.github/workflows/ci.yml`)

Triggers: `push`, `pull_request`, `workflow_dispatch`, and `schedule` weekly (Mon 03:00 UTC) for the live job only.

| Job | Runner | Steps | Time (cached) |
|---|---|---|---|
| `contract` | `ubuntu-24.04-arm` (same arch as the Pi; fallback `ubuntu-latest`) | checkout · toolchain from `contracts/rust-toolchain.toml` (`dtolnay/rust-toolchain` + `wasm32v1-none`) · `Swatinem/rust-cache@v2` (workspaces: `contracts -> target`) · `cargo test --locked` · install Stellar CLI 30.1.0 prebuilt tarball (sha256-checked, cached with `actions/cache` by version) · `bash scripts/build-wasm.sh --check` (builds, compares with committed `.sha256`, fails on mismatch) · upload the built WASM as an artifact | about 1–2 min cached, about 6 min cold |
| `app` | `ubuntu-latest`, matrix Node `22.12.0` and `22.x` | checkout · `actions/setup-node` (`cache: npm`) · `npm ci` · `npm run typecheck` · `npm test` | about 1 min |
| `live` | `ubuntu-latest`, only on `workflow_dispatch` and `schedule` | `npm ci` · `TIMELOCK_SECS` override via step `env:` (30) · `npm run setup -- --fresh` · `npm run demo -- --no-server --ci` · `npm run test:live` · `npm run audit:verify` · upload `data/runs/*.json` | about 4 min |

- Offline vs live: `npm test` never touches the network. Tests that need a vault use a fake `ChainView` (agent-architect) that applies the contract's check order; the live job proves the fake matches the real vault on the same fixtures.
- The live job needs **no repository secrets**: it makes its own testnet keys through Friendbot. Nothing secret is stored or printed. `concurrency: live` so two runs never overlap.
- The weekly live run is our early warning for testnet resets, Circle changes or DEX liquidity loss before judging.
- Optional macOS check: add `macos-latest` to the `app` matrix once (cheap; proves no Linux-only paths).

---

## 7. How a judge runs it

Requirements: Node 22.12 or later (`node -v`), git, internet. Linux or macOS. Windows: use WSL2 (Ubuntu) — native Windows should work (pure JS, no native modules, no shell-only scripts except the dev-only `build:wasm`) but we don't test it. No Rust, no Stellar CLI, no API keys, no faucet, no Docker.

```sh
git clone https://github.com/<owner>/<repo>.git warden && cd warden
node -v                  # v22.12 or later; otherwise: nvm install 22
npm ci                   # ~1 min
npm run verify           # ~10 s, no keys: re-checks our published proof on-chain
npm start                # ~3 min: fresh testnet keys, deploy, full demo, then the dashboard
```

Expected output of `npm start` (abridged, plain text, every tx with a link):

```
Warden setup (Stellar testnet)
[ok] Node 22.24.0, testnet reachable (ledger 6412345)
[ok] Created keys in .env (treasury GDU4…, agent GCLO…, human GDVW…, Acme GDD4…)
[ok] Treasury funded by Friendbot
[ok] Accounts + USDC trustlines + swapped 512 XLM -> 1,100 USDC   https://stellar.expert/explorer/testnet/tx/…
[ok] Vault deployed from prebuilt WASM (sha256 3f2a…)            https://stellar.expert/explorer/testnet/contract/C…
[ok] Vault funded: 1,000 USDC
[ok] Acme queued (Stellar + Base Sepolia)
[..] Waiting 0:45 for Acme's cooling-off (new payees wait 60 s; real-world 24 h)
[ok] Acme is now a trusted payee
Rules (read back from the contract): at most 500 USDC a day; no payment over 400; over 100 needs your OK; always keep 100.

Warden demo, run R1
01 Acme invoice INV-1042-R1, 25 USDC ......... PAID          https://stellar.expert/…
02 Acme invoice INV-1043-R1, 5 USDC on Base .. PAID TO BASE  https://sepolia.basescan.org/tx/0x…  (Circle mint after 14 s)
03 "Our bank details changed" ................ REFUSED (#4)  Blocked by your rule: only pay known suppliers   https://stellar.expert/… (FAILED)
…
7/7 outcomes as expected. Audit log intact: 31 entries, head 9c1e44a0b2f3.
Warden dashboard: http://127.0.0.1:8787/#t=<token>   (Ctrl-C to stop)
```

Time on a fresh laptop: `npm ci` ≈ 1 min, `npm start` ≈ 3 min (2 min setup incl. 60 s cooling-off, ~1 min demo incl. ~15–25 s CCTP attestation). On the Pi: add 1–2 min.

Re-run: `npm start` again skips finished setup steps (≈ 10 s of checks) and opens the dashboard on the last run. `npm run demo` plays a new round `R2`.

**Docker: no.** The app has no native modules and no system services, so `npm ci` is all the install there is. An image would add a big download, an arm64/amd64 build matrix, and one more way to fail, for no gain. Judges are told Node 22.12+ by the hackathon itself.

AGENTS.md holds the same commands and nothing else (hackathon rule: no hidden instructions).

---

## 8. TypeScript tooling (light for the Pi)

- Run TS directly with Node type stripping (`.npmrc` `node-options`, §3.1). No `tsx` (saves an esbuild binary download), no `tsc` emit, no `dist/`.
- `tsconfig.json`: `"target": "es2023"`, `"module": "nodenext"`, `"moduleResolution": "nodenext"`, `"noEmit": true`, `"strict": true`, `"erasableSyntaxOnly": true`, `"verbatimModuleSyntax": true`, `"allowImportingTsExtensions": true`, `"skipLibCheck": true`, `"types": ["node"]`, include `app`, `scripts`. `web/` is plain JS with `// @ts-check` (no build), interface-architect's choice.
- What type stripping forbids (all authors): `enum`, `namespace` with values, constructor parameter properties, `import x = require()`. Use `as const` objects and union types. Relative imports end in `.ts`; type-only imports use `import type`.
- Tests: `node:test` + `node:assert/strict`. Mocks with `node:test` `mock`. Coverage if wanted: `node --test --experimental-test-coverage`. No vitest (big dependency tree, slower on the Pi).
- `"type": "module"` in package.json.
- Lint/format: none in CI (time). `tsc --noEmit` is the gate.

---

## 9. Open points and asks

1. **Versions vs the hackathon pin.** The resources tab pins Stellar CLI 30.0.1, soroban-sdk 30.0.0, JS SDK 17.4.0. We use 30.1.0 / 30.1.0 / 17.5.0 (fixed facts, proven on-chain). It is a "use these" note, not a rule; I keep ours and say so in the README. QUESTION to lead on the board.
2. **Timelock for judge vaults = 60 s** (`TIMELOCK_SECS`). Agrees with demo-architect's proposal. Sentences render "new payees wait 1 minute" from the actual value; the README says real use is 24 h. contract-architect: constructor arg only, no change. agent-architect wants `get_timelock()`; if it isn't added, setup also stores the value in `state.json` and the instance-entry read is the fallback.
3. **Run tag `{{RUN}}` in fixture invoice numbers** so demos re-run on the same vault (§3.4). PROPOSAL to demo-architect + agent-architect.
4. **WASM path** `contracts/vault/warden_vault.wasm` (demo-architect's README text uses it; I moved from `contracts/wasm/` to match).
5. **Refusal proof:** `chain_txs.error_onchain` + `refusal_verified` support contract-architect's fix (read diagnostic events after submit).
6. Day-1 check: Pi-built vs CI-built WASM hash (§3.5).
