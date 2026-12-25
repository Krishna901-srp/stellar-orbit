// Warden setup as a library: from an empty settings file to a ready vault on
// Stellar testnet. Used by `npm run setup` (prints each step) and by the desktop
// app's first-run wizard (shows each step as a checklist). Every step checks the
// chain first and only acts if needed, so running it again is safe.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Address, Asset, Keypair, Operation, scValToNative, rpc } from "@stellar/stellar-sdk";
import type { Dest, Rules } from "../agent/types.ts";
import { type CctpChain, type EvmChain, chainById } from "../cctp/chains.ts";
import { evmToBytes32Hex, randomEvmAddress } from "../cctp/evm.ts";
import { CCTP, ROOT, flushSecretFiles, loadConfig, loadDotEnv, type Config } from "../config.ts";
import { appendEnv, readState, writeState, type State } from "./state.ts";
import { addr, cctpToScVal, destText, fromUnits, i128, ONE_USDC, rulesToScVal, toUnits, u64 } from "../stellar/codec.ts";
import { formatDuration, ruleSentence, type RuleId } from "../stellar/errors.ts";
import { SimulationRefused, sleep, StellarClient } from "../stellar/tx.ts";
import { Vault } from "../stellar/vault.ts";

/** Chains besides Stellar where the demo supplier is paid (steps 2 and 3). */
const DEMO_CCTP_CHAINS: EvmChain[] = ["base-sepolia", "arc-testnet"];

/** Demo rules (ARCHITECTURE §9). */
export const DEMO_RULES: Rules = {
  dailyLimit: 500n * ONE_USDC,
  perTxCap: 400n * ONE_USDC,
  approvalThreshold: 100n * ONE_USDC,
  minReserve: 100n * ONE_USDC,
  periodSecs: 86_400n,
};
const VAULT_FUNDING = 500n * ONE_USDC;
const TREASURY_BUY_USDC = "1100"; // enough for two vaults
const TREASURY_MIN_USDC = 600n * ONE_USDC;
const MAX_XLM_FOR_SWAP = 5000;
export const ACME_LABEL = "ACME:Acme Supplies";
const XLM_FOR = { agent: 50, human: 100, acme: 10 } as const;
const WASM = path.join(ROOT, "contracts/vault/warden_vault.wasm");
/** Real use: a new or changed supplier account waits a day. */
export const BUSINESS_TIMELOCK_SECS = 86_400;

export type SetupStep = "network" | "keys" | "treasury" | "accounts" | "code" | "vault" | "funding" | "supplier" | "cooling" | "activate" | "ready";
/** In the order they run. The wizard shows these words. */
export const SETUP_STEPS: { id: SetupStep; title: string; demoOnly?: boolean }[] = [
  { id: "network", title: "Checking the connection to Stellar testnet" },
  { id: "keys", title: "Creating your keys" },
  { id: "treasury", title: "Getting free test money" },
  { id: "accounts", title: "Opening accounts and buying test USDC" },
  { id: "code", title: "Putting Warden's vault code on Stellar" },
  { id: "vault", title: "Creating your vault with your rules" },
  { id: "funding", title: "Moving 500 test USDC into the vault" },
  { id: "supplier", title: "Adding the sample supplier, Acme", demoOnly: true },
  { id: "cooling", title: "Waiting out Acme's cooling-off", demoOnly: true },
  { id: "activate", title: "Activating Acme", demoOnly: true },
  { id: "ready", title: "Reading everything back from the vault" },
];

export interface SetupReport {
  step(id: SetupStep, title: string): void;
  info(text: string): void;
  /** Seconds left in a countdown (the cooling-off). */
  wait?(secondsLeft: number): void;
}

export interface SetupOptions {
  /** Keep keys and accounts, deploy a new vault. */
  redeploy?: boolean;
  /** "demo" (default): the demo rules, a 1-minute cooling-off and the sample supplier Acme.
   *  "business": the given rules, a 24-hour cooling-off and no sample supplier. */
  mode?: "demo" | "business";
  rules?: Rules;
  timelockSecs?: number;
  report?: SetupReport;
  /** Stop between steps (the app's Cancel button). */
  signal?: AbortSignal;
}

export interface SetupResult {
  vaultId: string;
  mode: "demo" | "business";
}

const expert = (kind: "tx" | "contract" | "account", id: string) => `https://stellar.expert/explorer/testnet/${kind}/${id}`;
const quiet: SetupReport = { step: () => undefined, info: () => undefined };
let out: SetupReport = quiet;
const info = (text: string) => out.info(text);

export async function runSetup(opts: SetupOptions = {}): Promise<SetupResult> {
  out = opts.report ?? quiet;
  try {
    return await setup(opts);
  } finally {
    out = quiet;
  }
}

async function setup(opts: SetupOptions): Promise<SetupResult> {
  const redeploy = opts.redeploy === true;
  const step = (id: SetupStep) => {
    opts.signal?.throwIfAborted();
    out.step(id, SETUP_STEPS.find((s) => s.id === id)?.title ?? id);
  };

  // ---- 0. preflight
  loadDotEnv();
  let cfg = loadConfig("setup");
  const client = new StellarClient(cfg);
  step("network");
  const net = await client.server.getNetwork();
  if (net.passphrase !== cfg.networkPassphrase) throw new Error("The RPC server is not Stellar testnet. Warden is testnet-only.");
  info(`RPC ${cfg.rpcUrl} is testnet.`);

  // ---- 1. keys
  step("keys");
  const gen: Record<string, string> = {};
  if (!cfg.secrets.treasury) gen.TREASURY_SECRET = Keypair.random().secret();
  if (!cfg.secrets.agent) gen.AGENT_SECRET = Keypair.random().secret();
  if (!cfg.secrets.human) gen.HUMAN_SECRET = Keypair.random().secret();
  if (!cfg.secrets.acme) gen.ACME_SECRET = Keypair.random().secret();
  if (!cfg.acmeEvmAddress) gen.ACME_EVM_ADDRESS = randomEvmAddress();
  if (!cfg.attackerPublic) gen.ATTACKER_PUBLIC = Keypair.random().publicKey(); // its secret is thrown away
  const written = appendEnv(gen);
  info(written.length ? `Created ${written.join(", ")} (testnet keys; never shown or committed).` : "All keys already saved.");
  await flushSecretFiles(); // the keys must be on disk before anything is sent with them
  loadDotEnv(); // adds the new names to this process
  cfg = loadConfig("setup");
  const kp = {
    treasury: Keypair.fromSecret(cfg.secrets.treasury),
    agent: Keypair.fromSecret(cfg.secrets.agent),
    human: Keypair.fromSecret(cfg.secrets.human),
    acme: Keypair.fromSecret(cfg.secrets.acme),
  };

  let state = readState(cfg.dataDir, cfg.networkPassphrase);
  if (redeploy && state.vault) {
    info(`Starting a new vault; leaving vault ${state.vault.id} behind.`);
    state = { ...state, deployCounter: state.deployCounter + 1, vault: null, pendingVault: null, steps: { funded: state.steps.funded } };
  }
  // A vault keeps the kind it was made as; the choice only applies to a new one.
  const mode = state.vault ? (state.mode ?? "demo") : (opts.mode ?? "demo");
  const plan = {
    rules: mode === "business" && opts.rules ? opts.rules : DEMO_RULES,
    timelockSecs: opts.timelockSecs ?? (mode === "business" ? BUSINESS_TIMELOCK_SECS : cfg.timelockSecs),
  };
  state.accounts = {
    treasury: kp.treasury.publicKey(),
    agent: kp.agent.publicKey(),
    human: kp.human.publicKey(),
    acme: kp.acme.publicKey(),
    acmeEvm: cfg.acmeEvmAddress,
    attacker: cfg.attackerPublic,
  };
  writeState(cfg.dataDir, state);
  for (const [role, k] of Object.entries(kp)) info(`${role.padEnd(8)} ${k.publicKey()}`);
  info(`acme on Base Sepolia ${cfg.acmeEvmAddress} (receive-only, no key stored)`);
  info(`attacker ${cfg.attackerPublic} (the fake "new bank account")`);

  // ---- 2. treasury account
  step("treasury");
  await ensureFriendbot(client, cfg, kp.treasury.publicKey());

  // ---- 3. accounts, trustlines, USDC
  step("accounts");
  await ensureAccountsAndUsdc(client, cfg, kp);
  state.steps.funded = state.steps.funded ?? new Date().toISOString();
  writeState(cfg.dataDir, state);

  // ---- 4. upload the contract code
  step("code");
  const wasm = fs.readFileSync(WASM);
  const sha = crypto.createHash("sha256").update(wasm).digest("hex");
  const expected = fs.readFileSync(`${WASM}.sha256`, "utf8").split(/\s+/)[0];
  if (sha !== expected) throw new Error(`contracts/vault/warden_vault.wasm does not match its .sha256 file (${sha} vs ${expected}).`);
  state.wasmSha256 = sha;
  try {
    await client.server.getContractWasmByHash(sha, "hex");
    info(`Already on testnet (sha256 ${sha.slice(0, 16)}…).`);
  } catch {
    const r = await client.runSoroban(kp.human, Operation.uploadContractWasm({ wasm }), "upload");
    info(`Uploaded: ${expert("tx", r.hash)}`);
  }

  // ---- 5. deploy the vault
  step("vault");
  if (!state.vault) state = await deployVault(client, cfg, kp, state, sha, plan);
  else info(`Using vault ${state.vault.id}.`);
  state.mode = mode;
  writeState(cfg.dataDir, state);
  const vaultId = (state.vault as NonNullable<State["vault"]>).id;
  const vault = new Vault(client, vaultId, kp.agent.publicKey(), cfg.usdcSac);
  info(expert("contract", vaultId));

  // ---- 6. fund it
  step("funding");
  const bal = await vault.balance();
  if (bal < VAULT_FUNDING) {
    const r = await client.invoke(kp.treasury, cfg.usdcSac, "transfer", [addr(kp.treasury.publicKey()), addr(vaultId), i128(VAULT_FUNDING - bal)]);
    info(`Sent ${fromUnits(VAULT_FUNDING - bal)} USDC: ${expert("tx", r.hash)}`);
  } else info(`Vault holds ${fromUnits(bal)} USDC.`);
  state.steps.vaultFunded = state.steps.vaultFunded ?? new Date().toISOString();
  writeState(cfg.dataDir, state);

  // ---- 7. queue Acme (Stellar and each demo chain). Only for the demo vault.
  if (mode === "demo") await addAcme(client, cfg, kp, vault, state, step);
  state.steps.suppliersApplied = state.steps.suppliersApplied ?? new Date().toISOString();
  writeState(cfg.dataDir, state);

  // ---- 10. summary, read back from the chain
  step("ready");
  const [rules, timelock, balance, payees] = await Promise.all([vault.rules(), vault.timelockSecs(), vault.balance(), vault.allowlist()]);
  info(`Vault ${vaultId} holds ${fromUnits(balance)} USDC.`);
  info("Rules, as stored in the contract:");
  const ids: RuleId[] = ["allowlist", "cooling_off", "duplicate", "approval", "per_tx_cap", "daily_limit", "min_reserve"];
  for (const id of ids) info(`  • ${ruleSentence(id, rules, timelock)}`);
  info(payees.length ? "Approved payees:" : "No suppliers yet: add them on the Suppliers page.");
  for (const p of payees) info(`  • ${p.label} → ${destText(p.dest)}`);
  return { vaultId, mode };
}

async function addAcme(client: StellarClient, cfg: Config, kp: Record<"agent" | "human" | "acme", Keypair>, vault: Vault, state: State, step: (id: SetupStep) => void): Promise<void> {
  step("supplier");
  const acmeDests: Dest[] = [
    { kind: "stellar", address: kp.acme.publicKey() },
    ...DEMO_CCTP_CHAINS.map((id): Dest => ({ kind: "cctp", domain: (chainById(id) as CctpChain).domain, recipientHex: evmToBytes32Hex(cfg.acmeEvmAddress) })),
  ];
  const keyOf = (d: Dest) => JSON.stringify(d);
  const active = new Set((await vault.allowlist()).map((p) => keyOf(p.dest)));
  const pending = new Map((await vault.pendingAllow()).map((p) => [keyOf(p.dest), p.eta ?? 0]));
  for (const d of acmeDests) {
    if (active.has(keyOf(d)) || pending.has(keyOf(d))) continue;
    const { tx, eta } = await vault.queueAllow(kp.human, d, ACME_LABEL);
    info(`Queued ${destText(d)}: ${expert("tx", tx.hash)}`);
    pending.set(keyOf(d), eta);
  }
  const waitFor = acmeDests.filter((d) => !active.has(keyOf(d)));
  if (waitFor.length) state.steps.suppliersQueued = { eta: Math.max(...waitFor.map((d) => pending.get(keyOf(d)) ?? 0)) };
  writeState(cfg.dataDir, state);

  // ---- 8/9. wait out the cooling-off, then apply
  if (waitFor.length) {
    const timelock = await vault.timelockSecs();
    step("cooling");
    info(`New payees wait ${formatDuration(timelock)} in this demo (24 hours in real use).`);
    await countdown(state.steps.suppliersQueued?.eta ?? 0, "Acme's cooling-off");
    step("activate");
    for (const d of waitFor) {
      for (let i = 0; ; i++) {
        try {
          const r = await vault.applyAllow(kp.human, d);
          info(`Active: ${destText(d)}: ${expert("tx", r.hash)}`);
          break;
        } catch (e) {
          if (e instanceof SimulationRefused && e.code === 14 && i < 12) {
            await sleep(5000); // ledger clock a little behind ours
            continue;
          }
          throw e;
        }
      }
    }
  } else info("Acme is already active on both chains.");
}

async function ensureFriendbot(client: StellarClient, cfg: Config, account: string): Promise<void> {
  if (await accountExists(client, account)) return info("Exists.");
  for (let i = 1; i <= 3; i++) {
    const r = await fetch(`${cfg.friendbotUrl}?addr=${account}`);
    if (r.ok) return info("Funded with 10,000 test XLM by Friendbot.");
    await sleep(2000 * i);
  }
  throw new Error("Friendbot, the free test-money service, did not answer (3 tries). Wait a minute and try again; finished steps are skipped.");
}

async function accountExists(client: StellarClient, account: string): Promise<boolean> {
  try {
    await client.horizon.loadAccount(account);
    return true;
  } catch (e) {
    if ((e as { response?: { status?: number } }).response?.status === 404) return false;
    throw e;
  }
}

type Balances = { xlm: number; usdc: bigint | null };

async function balances(client: StellarClient, cfg: Config, account: string): Promise<Balances | null> {
  try {
    const a = await client.horizon.loadAccount(account);
    let xlm = 0;
    let usdc: bigint | null = null;
    for (const b of a.balances) {
      if (b.asset_type === "native") xlm = Number(b.balance);
      else if ("asset_code" in b && b.asset_code === "USDC" && b.asset_issuer === cfg.usdcIssuer) usdc = toUnits(b.balance);
    }
    return { xlm, usdc };
  } catch (e) {
    if ((e as { response?: { status?: number } }).response?.status === 404) return null;
    throw e;
  }
}

/** One classic transaction: create/top up accounts, USDC trustlines, XLM→USDC swap. Only missing pieces. */
async function ensureAccountsAndUsdc(client: StellarClient, cfg: Config, kp: Record<"treasury" | "agent" | "human" | "acme", Keypair>): Promise<void> {
  const usdc = new Asset("USDC", cfg.usdcIssuer);
  const ops = [];
  const signers: Keypair[] = [];
  for (const role of ["agent", "human", "acme"] as const) {
    const b = await balances(client, cfg, kp[role].publicKey());
    const want = XLM_FOR[role];
    if (!b) ops.push(Operation.createAccount({ destination: kp[role].publicKey(), startingBalance: String(want) }));
    else if (b.xlm < want / 2) ops.push(Operation.payment({ destination: kp[role].publicKey(), asset: Asset.native(), amount: String(want) }));
  }
  const tb = await balances(client, cfg, kp.treasury.publicKey());
  if (!tb) throw new Error("treasury account missing after Friendbot");
  if (tb.usdc === null) ops.push(Operation.changeTrust({ asset: usdc }));
  const ab = await balances(client, cfg, kp.acme.publicKey());
  if (!ab || ab.usdc === null) {
    ops.push(Operation.changeTrust({ asset: usdc, source: kp.acme.publicKey() }));
    signers.push(kp.acme);
  }
  if ((tb.usdc ?? 0n) < TREASURY_MIN_USDC) {
    const paths = await client.horizon.strictReceivePaths([Asset.native()], usdc, TREASURY_BUY_USDC).call();
    const best = paths.records.find((p) => p.source_asset_type === "native");
    if (!best) throw new Error(`The testnet DEX has no USDC for XLM right now. Get 20 USDC from https://faucet.circle.com (Stellar Testnet, address ${kp.treasury.publicKey()}), then run setup again.`);
    const sendMax = Number(best.source_amount) * 1.05;
    if (sendMax > MAX_XLM_FOR_SWAP) throw new Error(`USDC is too expensive on the testnet DEX right now (${sendMax.toFixed(0)} XLM). Try again later.`);
    ops.push(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: sendMax.toFixed(7),
        destination: kp.treasury.publicKey(),
        destAsset: usdc,
        destAmount: TREASURY_BUY_USDC,
        path: best.path.map((a) => (a.asset_type === "native" ? Asset.native() : new Asset(a.asset_code, a.asset_issuer))),
      }),
    );
    info(`Buying ${TREASURY_BUY_USDC} test USDC for about ${Number(best.source_amount).toFixed(0)} test XLM on the testnet DEX.`);
  }
  if (ops.length === 0) {
    info(`All accounts exist; treasury holds ${fromUnits(tb.usdc ?? 0n)} USDC.`);
    return;
  }
  const hash = await client.classic(kp.treasury, ops, signers);
  info(`${ops.length} operation(s) in one transaction: ${expert("tx", hash)}`);
}

async function deployVault(client: StellarClient, cfg: Config, kp: Record<"agent" | "human", Keypair>, state: State, sha: string, plan: { rules: Rules; timelockSecs: number }): Promise<State> {
  // Crash recovery: a deploy that was sent but not recorded.
  if (state.pendingVault) {
    const v = new Vault(client, state.pendingVault, kp.agent.publicKey(), cfg.usdcSac);
    const exists = await v.admin().then(() => true, () => false);
    if (exists) {
      info(`Recovered vault ${state.pendingVault} from an interrupted run.`);
      state.vault = { id: state.pendingVault, deployTx: "unknown (recovered)", deployLedger: null, deployedAt: new Date().toISOString(), timelockSecs: plan.timelockSecs };
      state.pendingVault = null;
      writeState(cfg.dataDir, state);
      return state;
    }
  }
  const op = (counter: number) =>
    Operation.createCustomContract({
      address: new Address(kp.human.publicKey()),
      wasmHash: Buffer.from(sha, "hex"),
      salt: crypto.createHash("sha256").update(`warden-vault:${counter}`).digest(),
      constructorArgs: [
        addr(kp.human.publicKey()), // admin = the human approver
        addr(kp.agent.publicKey()), // the AI's key: pay / propose only
        addr(cfg.usdcSac),
        cctpToScVal({ tokenMessenger: CCTP.tokenMessengerMinter, maxFee: CCTP.maxFee, minFinalityThreshold: CCTP.minFinality, hookDataHex: CCTP.forwardHookHex }),
        rulesToScVal(plan.rules),
        u64(plan.timelockSecs),
      ],
    });
  // The simulation returns the new contract's id before anything is sent.
  for (let tries = 0; tries < 5; tries++) {
    const tx = await client.build(kp.human.publicKey(), op(state.deployCounter));
    const sim = await client.simulate(tx);
    if (rpc.Api.isSimulationError(sim)) {
      if (/exist/i.test(String(sim.error))) {
        state.deployCounter += 1; // that salt is taken (e.g. a vault from an earlier state file)
        continue;
      }
      throw new Error(`deploy simulation failed: ${String(sim.error).slice(0, 300)}`);
    }
    const id = String(scValToNative((sim as rpc.Api.SimulateTransactionSuccessResponse).result?.retval as never));
    state.pendingVault = id;
    writeState(cfg.dataDir, state);
    const r = await client.runSoroban(kp.human, op(state.deployCounter), "deploy");
    state.vault = { id, deployTx: r.hash, deployLedger: r.ledger, deployedAt: new Date().toISOString(), timelockSecs: plan.timelockSecs };
    state.pendingVault = null;
    writeState(cfg.dataDir, state);
    info(`Deployed with a ${formatDuration(plan.timelockSecs)} cooling-off: ${expert("tx", r.hash)}`);
    return state;
  }
  throw new Error("could not find a free deploy salt");
}

async function countdown(eta: number, what: string): Promise<void> {
  const target = eta + 3; // small margin for ledger close times
  for (;;) {
    const left = target - Math.floor(Date.now() / 1000);
    if (left <= 0) return;
    const m = Math.floor(left / 60);
    const s = String(left % 60).padStart(2, "0");
    info(`Waiting ${m}:${s} for ${what}…`);
    out.wait?.(left);
    await sleep(Math.min(5, left) * 1000);
  }
}

