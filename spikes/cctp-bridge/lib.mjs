// Shared helpers for the CCTP Stellar <-> EVM spike. Testnet only.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Address, Asset, Contract, Horizon, Keypair, Networks, Operation,
  StrKey, TransactionBuilder, nativeToScVal, rpc, xdr,
} from "@stellar/stellar-sdk";
import { createPublicClient, createWalletClient, defineChain, http, pad, parseAbi } from "viem";
import { baseSepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ENV_PATH = path.resolve(here, "../../.env");

// ---------- .env (never print secret values) ----------
export function loadEnv() {
  const env = {};
  if (fs.existsSync(ENV_PATH)) {
    for (const line of fs.readFileSync(ENV_PATH, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
  return env;
}
export function appendEnv(pairs, comment) {
  const lines = Object.entries(pairs).map(([k, v]) => `${k}=${v}`).join("\n");
  fs.appendFileSync(ENV_PATH, `\n# ${comment}\n${lines}\n`, { mode: 0o600 });
}

// ---------- Constants (Circle docs + on-chain checks, 2026-12-19) ----------
export const STELLAR = {
  domain: 27,
  rpcUrl: "https://soroban-testnet.stellar.org",
  horizonUrl: "https://horizon-testnet.stellar.org",
  passphrase: Networks.TESTNET,
  tokenMessengerMinter: "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP",
  messageTransmitter: "CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY",
  cctpForwarder: "CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ",
  usdcSac: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
  usdcIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  explorerTx: (h) => `https://stellar.expert/explorer/testnet/tx/${h}`,
};
export const USDC_ASSET = new Asset("USDC", STELLAR.usdcIssuer);

const arcTestnet = defineChain({
  id: 5042002, name: "Arc Testnet",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.testnet.arc.io"] } },
});
const EVM_COMMON = {
  tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
  messageTransmitter: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
};
export const EVM = {
  base: { ...EVM_COMMON, domain: 6, chain: baseSepolia, usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    explorerTx: (h) => `https://sepolia.basescan.org/tx/${h}` },
  arc: { ...EVM_COMMON, domain: 26, chain: arcTestnet, usdc: "0x3600000000000000000000000000000000000000",
    explorerTx: (h) => `https://explorer.testnet.arc.io/tx/${h}` },
};
export const IRIS = "https://iris-api-sandbox.circle.com";
// Circle Forwarding Service hook: "cctp-forward" + version 0 + length 0
export const FORWARD_HOOK = "636374702d666f72776172640000000000000000000000000000000000000000";

// ---------- Encoding ----------
export const evmToBytes32 = (addr) => Buffer.from(pad(addr, { size: 32 }).slice(2), "hex");
export const contractToBytes32 = (c) => Buffer.from(StrKey.decodeContract(c));
export const bytesN = (buf) => xdr.ScVal.scvBytes(buf);
/** USDC human string -> Stellar 7-dec i128 (must be a multiple of 10 to avoid dust). */
export const toStellarUnits = (s) => {
  const [i, f = ""] = String(s).split(".");
  return BigInt(i) * 10_000_000n + BigInt((f + "0000000").slice(0, 7));
};

// ---------- Stellar ----------
export const server = new rpc.Server(STELLAR.rpcUrl);
export const horizon = new Horizon.Server(STELLAR.horizonUrl);

export async function sorobanInvoke(kp, contractId, method, args) {
  const account = await server.getAccount(kp.publicKey());
  const tx = new TransactionBuilder(account, { fee: "10000000", networkPassphrase: STELLAR.passphrase })
    .addOperation(new Contract(contractId).call(method, ...args)).setTimeout(120).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`simulate ${method} failed: ${sim.error}`);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(kp);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(`send ${method} failed: ${JSON.stringify(sent.errorResult)}`);
  const t0 = Date.now();
  let res = await server.getTransaction(sent.hash);
  while (res.status === "NOT_FOUND") {
    if (Date.now() - t0 > 120_000) throw new Error(`tx ${sent.hash} not confirmed in 120s`);
    await new Promise((r) => setTimeout(r, 2000));
    res = await server.getTransaction(sent.hash);
  }
  if (res.status !== "SUCCESS") throw new Error(`${method} tx ${sent.hash} status ${res.status}`);
  return { hash: sent.hash, ledger: res.ledger };
}

export async function classicTx(kp, ops) {
  const account = await horizon.loadAccount(kp.publicKey());
  let b = new TransactionBuilder(account, { fee: "1000", networkPassphrase: STELLAR.passphrase });
  for (const op of ops) b = b.addOperation(op);
  const tx = b.setTimeout(120).build();
  tx.sign(kp);
  const r = await horizon.submitTransaction(tx);
  return r.hash;
}

export async function usdcBalance(gAddress) {
  try {
    const a = await horizon.loadAccount(gAddress);
    const b = a.balances.find((x) => x.asset_code === "USDC" && x.asset_issuer === STELLAR.usdcIssuer);
    return b ? b.balance : null; // null = no trustline
  } catch { return undefined; } // undefined = account missing
}

/** approve TMM, then deposit_for_burn(_with_hook). Returns tx hashes. */
export async function stellarBurn(kp, { amount, destDomain, mintRecipient32, destCaller32 = Buffer.alloc(32), maxFee, finality, hookHex }) {
  const latest = await server.getLatestLedger();
  const approve = await sorobanInvoke(kp, STELLAR.usdcSac, "approve", [
    new Address(kp.publicKey()).toScVal(),
    new Address(STELLAR.tokenMessengerMinter).toScVal(),
    nativeToScVal(amount, { type: "i128" }),
    nativeToScVal(latest.sequence + 1000, { type: "u32" }),
  ]);
  const args = [
    new Address(kp.publicKey()).toScVal(),          // caller
    nativeToScVal(amount, { type: "i128" }),        // amount (7-dec local units)
    nativeToScVal(destDomain, { type: "u32" }),     // destination_domain
    bytesN(mintRecipient32),                        // mint_recipient BytesN<32>
    new Address(STELLAR.usdcSac).toScVal(),         // burn_token
    bytesN(destCaller32),                           // destination_caller BytesN<32>
    nativeToScVal(maxFee, { type: "i128" }),        // max_fee (7-dec local units)
    nativeToScVal(finality, { type: "u32" }),       // min_finality_threshold
  ];
  const method = hookHex ? "deposit_for_burn_with_hook" : "deposit_for_burn";
  if (hookHex) args.push(xdr.ScVal.scvBytes(Buffer.from(hookHex, "hex")));
  const burn = await sorobanInvoke(kp, STELLAR.tokenMessengerMinter, method, args);
  return { approve, burn, method };
}

// ---------- Iris ----------
export async function pollIris(srcDomain, txHash, { until = (m) => m.status === "complete", everyMs = 5000, timeoutMs = 30 * 60_000, log = () => {} } = {}) {
  const t0 = Date.now();
  let last = "";
  while (Date.now() - t0 < timeoutMs) {
    const r = await fetch(`${IRIS}/v2/messages/${srcDomain}?transactionHash=${txHash}`);
    if (r.ok) {
      const j = await r.json();
      const m = j.messages?.[0];
      if (m) {
        const s = `${m.status}/${m.forwardState ?? "-"}`;
        if (s !== last) { log(`  iris: status=${m.status} forwardState=${m.forwardState ?? "-"} (+${((Date.now() - t0) / 1000).toFixed(0)}s)`); last = s; }
        if (until(m)) return m;
      }
    } else if (r.status === 429) {
      await new Promise((res) => setTimeout(res, 5 * 60_000));
    }
    await new Promise((res) => setTimeout(res, everyMs));
  }
  throw new Error(`Iris timeout after ${timeoutMs / 1000}s for ${txHash}`);
}

// ---------- EVM ----------
export const ERC20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)"]);
export const MT_ABI = parseAbi(["function receiveMessage(bytes message, bytes attestation) returns (bool)"]);
export const TM_ABI = parseAbi(["function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)"]);
export function evmClients(dest, pk) {
  const cfg = EVM[dest];
  const pub = createPublicClient({ chain: cfg.chain, transport: http() });
  const wallet = pk ? createWalletClient({ chain: cfg.chain, transport: http(), account: privateKeyToAccount(pk) }) : null;
  return { cfg, pub, wallet };
}
export { Asset, Keypair, Operation, StrKey };
