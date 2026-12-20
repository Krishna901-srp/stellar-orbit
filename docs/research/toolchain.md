# Toolchain research notes (toolchain agent, overnight 19-20 Dec 2026)

All on **Stellar testnet** only. Public keys only in this file. Secrets live in `~/stellar-orbit/.env` (mode 600, gitignored) and the Stellar CLI keystore (`~/.config/stellar/identity/*.toml`).

## 1. Versions (verified on the Pi, Linux aarch64)

| Tool | Version | Where |
|---|---|---|
| rustup / rustc / cargo | rustc 1.100.1 (2026-11-25), cargo 1.100.1, stable, minimal profile | `~/.cargo/bin` |
| Rust targets | `aarch64-unknown-linux-gnu`, `wasm32v1-none` | `rustup target list --installed` |
| Stellar CLI | 30.1.0 (91ab0ef3), stellar-xdr 30.0.0 | `~/.local/bin/stellar` (prebuilt) |
| soroban-sdk (template default) | `30` | `stellar contract init` workspace Cargo.toml |
| C toolchain | build-essential 12.12 already installed | dpkg |
| Node | v20.19.2 (note: Circle's CCTP Stellar quickstart says Node >= 22.18) | `node -v` |

The Soroban setup docs say: target `wasm32v1-none` (not `wasm32-unknown-unknown`), Rust >= 1.91 for soroban-sdk 30.
Source: https://developers.stellar.org/docs/build/smart-contracts/getting-started/setup

## 2. Exact install commands that worked

```sh
# Rust (no PATH edits to shell rc files; add ~/.cargo/bin to PATH yourself)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs -o rustup-init.sh
sh rustup-init.sh -y --profile minimal --default-toolchain stable --no-modify-path
~/.cargo/bin/rustup target add wasm32v1-none

# Stellar CLI, prebuilt aarch64 binary (no compile, avoids OOM on the Pi)
curl -sSL -o cli.tgz https://github.com/stellar/stellar-cli/releases/download/v30.1.0/stellar-cli-30.1.0-aarch64-unknown-linux-gnu.tar.gz
# sha256 d2cd5fae943762bd0546e76c533e73e6948d1e6bd6f07b64d5dd016cce88eb4f
tar -xzf cli.tgz && install -m755 stellar ~/.local/bin/stellar

# Silence the dotenv warning and stop the CLI reading .env from parent dirs
printf '[settings]\ndotenv_parent_resolution = false\n' >> ~/.config/stellar/config.toml
```

Shell setup for anyone building: `export PATH=$HOME/.cargo/bin:$HOME/.local/bin:$PATH; export CARGO_BUILD_JOBS=2`.

## 3. Testnet identities (Stellar CLI aliases)

Created with `stellar keys generate <name> --network testnet --fund` (seed phrase stored in the CLI keystore). Each got 10,000 XLM from Friendbot.

| Alias | Role | Public key |
|---|---|---|
| treasury | holds the company USDC | GDU44LUAWUWJN4JGVXNVYX3UT7FB6WUHNY5XNOBQ5Y434WBIKMJ7SE57 |
| agent | the AI's signing key | GCLOQT3WFRE4TQLAZZUXNU2DFDX5NJHWF2AD42QMUQNB2NGHRGFV42RV |
| human | approver | GDVWHROA3HC7XZDSMPT7LONYPRIELQQFZ73ZDOMD3EXOMK2C2CNXKI4C |
| attacker | red-team destination | GDTTRYMIUGAE6UOC2BREQQEOVQWUVZ6GT3H7HOHNJ4EQYYXBZRQGYUWF |

`.env` variables: `TREASURY_PUBLIC/SECRET`, `AGENT_PUBLIC/SECRET`, `HUMAN_PUBLIC/SECRET`, `ATTACKER_PUBLIC/SECRET`, `RPC_URL`, `HORIZON_URL`, `NETWORK_PASSPHRASE`, `USDC_ISSUER`, `USDC_SAC`. Secrets were piped from `stellar keys show <name>` straight into the file (never printed). `.env.example` has the same names, no secrets.

## 4. Testnet USDC

**Asset (verified):**
- Issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`: Circle lists "Stellar Testnet: USDC-GBBD47...LFLA5" at https://developers.circle.com/stablecoins/usdc-contract-addresses
- SAC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`: matches `stellar contract id asset --asset USDC:GBBD...LFLA5 --network testnet` and the Horizon `/assets` `contract_id`.
- Issuer flags (Horizon): auth_required=false, auth_revocable=true, clawback=false.
- Same Circle page: Base Sepolia USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, Arc Testnet USDC `0x3600000000000000000000000000000000000000`.

**Trustlines** (`stellar tx new change-trust --source-account <alias> --line USDC:<issuer> --network testnet`), all `successful: true` on Horizon:

| Account | Tx hash |
|---|---|
| treasury | 262de08ed5380787e33d6a587a232548871b52ceef77a1fb7ade41b37a5e46c6 |
| agent | ab561d998e7cbe428fa21f0c13b6ff17add57296f8e9c12edf1215b5fabdb904 |
| human | c9b0d4a1584169aa936788da32a8b077cc155b754c29eb67a3fc23b986e7b17b |
| attacker | 2f2f2b49ed9b5398a6dc3661d8523e13ef82be7f49e3110f29953b843e38d524 |

**How we got USDC with no human step:** the testnet DEX has XLM/USDC liquidity (Circle's testnet issuer). Treasury swapped 2000 testnet XLM for **4434.5765513 USDC**:

```sh
stellar tx new path-payment-strict-send --source-account treasury --send-asset native \
  --send-amount 20000000000 --destination treasury \
  --dest-asset USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5 \
  --dest-min 40000000000 --network testnet
```
Tx `08ad710bde082e51638cb2ef7db56ad8c30f04de6ae98a6dd3e6d2bdceb3409f` (successful, ledger 6335543). The SAC agrees: `stellar contract invoke --id CBIELTK6... -- balance --id GDU44...` returned `"44345765513"` (7 decimals). Quote before the swap: `/paths/strict-send` 1000 XLM gives about 2217 USDC (testnet prices are not real). Friendbot refills XLM, so this can be repeated. It is a normal testnet trade, not a way around the faucet.

**Circle faucet (official route; needs a human):** https://faucet.circle.com lists Stellar Testnet. It gives 20 USDC per request, at most one request per asset and network every 2 hours (per address). It uses reCAPTCHA and needs no login. Older Circle docs say 24h. I did not try to get past the captcha.

**EVM side (Base Sepolia / Arc Testnet):** use the same faucet: pick the network and paste the 0x address. Arc Testnet uses USDC as its gas token, so the faucet USDC also pays gas there. Base Sepolia needs Sepolia ETH for gas from a separate faucet. Bridging in: Circle's quickstart https://developers.circle.com/cctp/quickstarts/transfer-usdc-stellar-arc covers both directions, Stellar->Arc and Arc->Stellar. For Arc->Stellar, `mintRecipient` and `destinationCaller` must both be the **CCTP Forwarder contract**, and the final G-address goes in `hookData`. A wrong value can strand funds for good. Decimals are 7 on Stellar and 6 on EVM. The details belong to the cctp-bridge agent. We don't need the EVM->Stellar path to fund the treasury, because the DEX swap works.

## 5. Soroban pipeline proof (hello world)

PENDING (build running), see below.

## 6. Gotchas

1. **The CLI reads `.env`** in the current directory (and in parent directories unless `dotenv_parent_resolution = false`). Our first `.env` had `SOROBAN_RPC_URL`, and every CLI call inside the repo then failed with `rpc-url is used but network passphrase is missing`. Fix: app variables must not use the `SOROBAN_` or `STELLAR_` prefix. We use `RPC_URL`.
2. Use target `wasm32v1-none`. `wasm32-unknown-unknown` is the old target.
3. The CLI's `--send-amount` / `--dest-min` take **stroops** (1 unit = 10^7).
4. `stellar contract invoke` of a read-only fn only simulates. Add `--send=yes` to force a tx.
5. The Stellar Expert API is paid (HTTP 402, lead finding). Use Horizon and RPC.
6. The host is low on memory: during the build, swap was ~3.8/4.0 GB in use by other processes. Keep `CARGO_BUILD_JOBS=2` and avoid parallel cargo builds across agents.
7. The CCTP quickstart needs Node >= 22.18. The Pi has v20.19.2 (see morning steps).

## 7. Morning steps for Krishna

See bottom of file (final section).
