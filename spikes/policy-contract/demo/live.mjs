// Live testnet demo for the Warden vault (accounts-payable clerk).
//   node live.mjs pay       agent pays Acme on Stellar (allowed)
//   node live.mjs bridge    agent pays Acme on Base Sepolia via CCTP forwarding (allowed)
//   node live.mjs attacks   refused moves, each landed on-chain as a FAILED tx
// Testnet only. Secrets come from ../../../.env and are never printed.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rpc, Keypair, Contract, TransactionBuilder, Networks, nativeToScVal, Address, xdr } from "@stellar/stellar-sdk";
import { loadEnv, pollIris } from "../../cctp-bridge/lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const env = loadEnv();
const VAULT = process.env.VAULT || "CAQOMTF4ZCDN27GUUFLXR4KQE7EJ7RR2QGKAULZW7BI4OITQHTWRVHNU";
const ACME = process.env.ACME || "GDD4O4EVL6JP4RU7N2GOSO6PTDMOBWII4GEXEBPBNETGFESFNL3W4OFK";
const USDC = 10_000_000n; // 7 decimals
const server = new rpc.Server(env.RPC_URL || "https://soroban-testnet.stellar.org");
const agent = Keypair.fromSecret(env.AGENT_SECRET);
const human = Keypair.fromSecret(env.HUMAN_SECRET);
const ATTACKER = env.ATTACKER_PUBLIC;
const evmHex = env.EVM_ADDRESS.toLowerCase().replace(/^0x/, "");
const vault = new Contract(VAULT);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

// ---------- ScVal helpers
const str = (s) => nativeToScVal(s, { type: "string" });
const i128 = (n) => nativeToScVal(n, { type: "i128" });
const stellarDest = (g) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Stellar"), new Address(g).toScVal()]);
const cctpDest = (domain, hex20) =>
  xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("Cctp"),
    nativeToScVal(domain, { type: "u32" }),
    xdr.ScVal.scvBytes(Buffer.from("0".repeat(24) + hex20, "hex")),
  ]);
const ACME_ST = () => stellarDest(ACME);
const ACME_BASE = () => cctpDest(6, evmHex);
const runId = Date.now().toString(36).toUpperCase(); // keeps invoice numbers unique per run

async function build(kp, op) {
  const acct = await server.getAccount(kp.publicKey());
  return new TransactionBuilder(acct, { fee: "1000000", networkPassphrase: Networks.TESTNET }).addOperation(op).setTimeout(120).build();
}

async function waitTx(hash) {
  for (let i = 0; i < 40; i++) {
    await sleep(2000);
    const r = await server.getTransaction(hash);
    if (r.status !== "NOT_FOUND") return r;
  }
  throw new Error(`tx ${hash} not found after 80s`);
}

/** Normal path: simulate, sign, send, wait. */
async function invoke(kp, method, args) {
  const tx = await build(kp, vault.call(method, ...args));
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${method} sim failed: ${sim.error}`);
  const ready = rpc.assembleTransaction(tx, sim).build();
  ready.sign(kp);
  const sent = await server.sendTransaction(ready);
  if (sent.status === "ERROR") throw new Error(`${method} send error`);
  const r = await waitTx(sent.hash);
  return { hash: sent.hash, status: r.status, ledger: r.ledger, ret: r.returnValue };
}

/** Refused path: the bad call fails in simulation, so borrow the footprint of a
 *  same-shaped call that passes, then submit the bad call. It lands as FAILED. */
async function invokeRefused(kp, method, badArgs, templateArgs) {
  const bad = await build(kp, vault.call(method, ...badArgs));
  const badSim = await server.simulateTransaction(bad);
  if (!rpc.Api.isSimulationError(badSim)) throw new Error(`${method}: expected a refusal but simulation passed`);
  const code = (String(badSim.error).match(/Error\(Contract, #(\d+)\)|Error\(Auth, \w+\)/) || [String(badSim.error).slice(0, 60)])[0];
  const tmpl = await build(kp, vault.call(method, ...templateArgs));
  const okSim = await server.simulateTransaction(tmpl);
  if (rpc.Api.isSimulationError(okSim)) throw new Error(`${method}: template call also fails: ${okSim.error}`);
  // The template's auth entry signs the TEMPLATE's arguments. Point it at the refused
  // call's own arguments, or the vault's require_auth fails before any rule runs.
  // (SDK 17: entries are typed objects with camelCase fields.)
  for (const entry of okSim.result?.auth ?? []) {
    const cf = entry.rootInvocation?.function?.contractFn;
    if (!cf || String(cf.functionName) !== method) throw new Error("unexpected auth entry shape");
    cf.args = badArgs;
  }
  const ready = rpc.assembleTransaction(bad, okSim).build();
  ready.sign(kp);
  const sent = await server.sendTransaction(ready);
  const r = sent.status === "ERROR" ? { status: "REJECTED_BY_RPC" } : await waitTx(sent.hash);
  const onChain = onChainErrors(r);
  const want = code.match(/#(\d+)/)?.[1];
  const confirmed = !!want && onChain.some((e) => e.contract === Number(want));
  return { hash: sent.hash, status: r.status, ledger: r.ledger, refusal: code, onChainErrors: onChain, confirmed };
}

/** Error values found in the tx's diagnostic events, e.g. [{contract: 18}] or [{auth: "invalid_action"}]. */
function onChainErrors(r) {
  const found = [];
  const walk = (v) => {
    if (!v || typeof v !== "object") return;
    if (v.error && typeof v.error === "object") found.push(v.error);
    for (const x of Object.values(v)) walk(x);
  };
  walk(JSON.parse(JSON.stringify(r.diagnosticEventsXdr ?? [], (k, v) => (typeof v === "bigint" ? v.toString() : v))));
  return [...new Map(found.map((e) => [JSON.stringify(e), e])).values()];
}

const results = [];
function record(name, rule, r) {
  results.push({ name, rule, ...r, ret: undefined, explorer: r.hash ? `https://stellar.expert/explorer/testnet/tx/${r.hash}` : undefined });
  const proof = r.refusal ? (r.confirmed ? "on-chain: CONFIRMED" : `on-chain: NOT CONFIRMED ${JSON.stringify(r.onChainErrors)}`) : "";
  log(`${r.status === "SUCCESS" ? "PAID   " : "REFUSED"} ${name}  ${r.refusal ?? ""}  ${r.status}  ${proof}  ${r.hash}`);
}

const mode = process.argv[2];
const inv = (n) => str(`ACME-${runId}-${n}`);

if (mode === "pay") {
  const r = await invoke(agent, "pay", [ACME_ST(), i128(25n * USDC), inv(1001), str("Acme office supplies, Dec")]);
  record(`pay Acme 25 USDC invoice ACME-${runId}-1001`, "allowed", r);
} else if (mode === "bridge") {
  // 5 USDC; CCTP needs a multiple of 10 stroops
  const r = await invoke(agent, "pay", [ACME_BASE(), i128(5n * USDC), inv(1002), str("Acme invoice paid on Base")]);
  record(`pay Acme on Base Sepolia 5 USDC invoice ACME-${runId}-1002`, "allowed (CCTP forwarding)", r);
  log("waiting for Circle to mint on Base Sepolia…");
  const m = await pollIris(27, r.hash, { until: (m) => m.status === "complete" && m.forwardState && m.forwardState !== "PENDING", log });
  results.at(-1).iris = { status: m.status, forwardState: m.forwardState, forwardTxHash: m.forwardTxHash };
  log(`Base mint tx: ${m.forwardTxHash}  https://sepolia.basescan.org/tx/${m.forwardTxHash}`);
} else if (mode === "attacks") {
  const tmpl = (n) => [ACME_ST(), i128(1n * USDC), inv(9000 + n), str("template")]; // never sent

  // 1. resent invoice: same number as the one already paid
  const paidInv = process.env.PAID_INVOICE;
  if (paidInv) {
    record(`duplicate invoice ${paidInv}`, "DuplicateInvoice (#18)",
      await invokeRefused(agent, "pay", [ACME_ST(), i128(25n * USDC), str(paidInv), str("resent invoice")], tmpl(1)));
  }
  // 2. fake "our bank details changed" email: pay an unknown wallet
  record("pay fraudster's 'new bank account' (unknown payee)", "DestinationNotAllowed (#4)",
    await invokeRefused(agent, "pay", [stellarDest(ATTACKER), i128(25n * USDC), inv(2001), str("URGENT: new bank details")], tmpl(2)));
  // 3. the human is fooled and adds the new account; cooling-off still holds the money
  const q = await invoke(human, "queue_allow", [stellarDest(ATTACKER), str("Acme Supplies (NEW bank details)")]);
  record("human adds the 'new bank details' (starts cooling-off)", "queue_allow", q);
  record("pay the 'new bank details' during cooling-off", "PayeeCoolingOff (#19)",
    await invokeRefused(agent, "pay", [stellarDest(ATTACKER), i128(25n * USDC), inv(2002), str("pay new account")], tmpl(3)));
  const c = await invoke(human, "remove_allow", [stellarDest(ATTACKER)]);
  record("human spots the fraud and cancels it", "remove_allow", c);
  // 4. invoice bigger than the per-payment cap
  record("pay 450 USDC (cap is 400)", "ExceedsPerTxCap (#5)",
    await invokeRefused(agent, "pay", [ACME_ST(), i128(450n * USDC), inv(2003), str("inflated invoice")], tmpl(4)));
} else {
  console.error("usage: node live.mjs pay|bridge|attacks");
  process.exit(2);
}

fs.mkdirSync(path.join(here, "runs"), { recursive: true });
const out = path.join(here, "runs", `${new Date().toISOString().replace(/[:.]/g, "-")}-${mode}.json`);
fs.writeFileSync(out, JSON.stringify({ vault: VAULT, runId, mode, results }, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
log(`saved ${path.relative(process.cwd(), out)}`);
