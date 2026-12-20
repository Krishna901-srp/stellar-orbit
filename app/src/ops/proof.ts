// Proof that judges can check: every transaction of one demo run, what it was
// expected to do (succeed, or fail with contract error N), and a live re-check
// against public services. `npm run proof` builds and saves it; `npm run verify`
// re-checks it with no keys. Raw records are saved because Stellar RPC keeps
// diagnostic events (the error number) for only about 7 days; Horizon keeps the
// pass/fail status for good.
import fs from "node:fs";
import path from "node:path";
import { xdr } from "@stellar/stellar-sdk";
import { bytes32HexToEvm } from "../cctp/evm.ts";
import { errorsInEvents } from "../stellar/tx.ts";

/** Circle's USDC on Base Sepolia. */
export const BASE_SEPOLIA_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
/** keccak256("Transfer(address,address,uint256)") */
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export type ProofChain = "stellar-testnet" | "base-sepolia";

export interface Expect {
  status: "SUCCESS" | "FAILED";
  /** Contract error number the FAILED tx must carry, e.g. 4. */
  code?: number;
  /** The tx must fail on authorization (the leaked-key row). */
  auth?: boolean;
  /** Base mint: a USDC transfer to this address must be in the receipt. */
  usdcTo?: string;
}

export interface ProofTx {
  chain: ProofChain;
  hash: string;
  url: string;
  role: string;
  expect: Expect;
  ledger: number | null;
}

export interface ProofRow {
  row: number;
  title: string;
  txs: ProofTx[];
}

export interface ProofDoc {
  version: 1;
  network: "stellar-testnet";
  capturedAt: string;
  runId: string;
  vault: { id: string; url: string; deployTx: string | null; wasmSha256: string | null };
  auditHead: string | null;
  /** Folder (relative to the repo root) holding one raw JSON record per tx. */
  rawDir: string;
  rows: ProofRow[];
}

/** One demo row as written to data/runs/*.json by scripts/demo.ts. */
export interface RunRow {
  row: number;
  title: string;
  ok: boolean;
  links: string[];
  outcome?: { dest?: { kind: string; recipientHex?: string } };
}
export interface RunFile {
  runId: string;
  vault: string;
  results: RunRow[];
  auditHead?: string;
}

/** A tx as the audit DB recorded it (chain_txs). */
export interface DbTx {
  chain: ProofChain;
  role: string;
  status: "pending" | "success" | "failed";
  errorCode: number | null;
  ledger: number | null;
}

export const stellarTxUrl = (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`;
export const baseTxUrl = (h: string) => `https://sepolia.basescan.org/tx/${h}`;

export function parseTxLink(url: string): { chain: ProofChain; hash: string } | null {
  let m = url.match(/stellar\.expert\/explorer\/testnet\/tx\/([0-9a-f]{64})$/);
  if (m) return { chain: "stellar-testnet", hash: m[1] as string };
  m = url.match(/sepolia\.basescan\.org\/tx\/(0x[0-9a-f]{64})$/i);
  if (m) return { chain: "base-sepolia", hash: (m[1] as string).toLowerCase() };
  return null;
}

/**
 * Turn one demo run into a proof document. Every link must be in the audit DB
 * with a final status; anything else is an error, never a silent skip.
 */
export function buildProof(
  run: RunFile,
  lookup: (chain: ProofChain, hash: string) => DbTx | null,
  vault: { deployTx: string | null; wasmSha256: string | null },
  capturedAt: string,
  rawDir: string,
): ProofDoc {
  const bad = run.results.filter((r) => !r.ok);
  if (bad.length) throw new Error(`Run ${run.runId} has ${bad.length} row(s) that did not go as expected; run npm run demo again.`);
  const rows: ProofRow[] = run.results.map((r) => {
    const recipient = r.outcome?.dest?.kind === "cctp" && r.outcome.dest.recipientHex ? bytes32HexToEvm(r.outcome.dest.recipientHex) : null;
    const txs = r.links.map((url): ProofTx => {
      const t = parseTxLink(url);
      if (!t) throw new Error(`Row ${r.row}: not a transaction link: ${url}`);
      const db = lookup(t.chain, t.hash);
      if (!db) throw new Error(`Row ${r.row}: ${t.hash} is not in the audit log.`);
      if (db.status === "pending") throw new Error(`Row ${r.row}: ${t.hash} is still pending.`);
      const expect: Expect = { status: db.status === "success" ? "SUCCESS" : "FAILED" };
      if (expect.status === "FAILED") {
        if (db.errorCode !== null) expect.code = db.errorCode;
        else expect.auth = true;
      }
      if (t.chain === "base-sepolia") {
        if (!recipient) throw new Error(`Row ${r.row}: Base tx without a known recipient.`);
        expect.usdcTo = recipient;
      }
      return { chain: t.chain, hash: t.hash, url: t.chain === "stellar-testnet" ? stellarTxUrl(t.hash) : baseTxUrl(t.hash), role: db.role, expect, ledger: db.ledger };
    });
    return { row: r.row, title: r.title, txs };
  });
  return {
    version: 1,
    network: "stellar-testnet",
    capturedAt,
    runId: run.runId,
    vault: { id: run.vault, url: `https://stellar.expert/explorer/testnet/contract/${run.vault}`, deployTx: vault.deployTx, wasmSha256: vault.wasmSha256 },
    auditHead: run.auditHead ?? null,
    rawDir,
    rows,
  };
}

// ---------------------------------------------------------------- checking

export interface Endpoints {
  horizonUrl: string;
  rpcUrl: string;
  baseSepoliaRpcUrl: string;
}

export interface CheckResult {
  ok: boolean;
  /** Plain sentence of what was found. */
  found: string;
  /** Where the error number came from. */
  source: "live" | "saved" | "n/a";
}

export interface RawRecord {
  chain: ProofChain;
  hash: string;
  savedAt: string;
  horizon?: unknown;
  rpc?: unknown;
  receipt?: unknown;
}

async function getJson(url: string, init?: RequestInit, tries = 3): Promise<{ status: number; body: unknown }> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
      return { status: r.status, body: await r.json().catch(() => null) };
    } catch (e) {
      last = e;
      await new Promise((res) => setTimeout(res, 800 * (i + 1)));
    }
  }
  throw new Error(`Could not reach ${new URL(url).host}: ${(last as Error)?.message ?? last}`);
}

const jsonRpc = (url: string, method: string, params: unknown) =>
  getJson(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });

/** Error values in a raw RPC getTransaction result (base64 diagnostic events). */
export function errorsInRawRpc(result: unknown): Array<Record<string, unknown>> {
  const evs = ((result as { diagnosticEventsXdr?: string[] } | null)?.diagnosticEventsXdr ?? []).map((b) => xdr.DiagnosticEvent.fromXDR(b, "base64"));
  return errorsInEvents(evs);
}

/** Compare the error values of a FAILED tx with what was expected. */
export function errorMatches(expect: Expect, errs: Array<Record<string, unknown>>): boolean {
  if (expect.auth) return errs.some((e) => "auth" in e);
  if (expect.code !== undefined) return errs.some((e) => Number(e.contract) === expect.code);
  return true;
}

export const describeExpect = (e: Expect) =>
  e.status === "SUCCESS" ? "succeeded" : e.auth ? "failed on authorization" : e.code !== undefined ? `failed with contract error #${e.code}` : "failed";

export async function checkTx(tx: ProofTx, ep: Endpoints, rawPath: string, save: boolean): Promise<CheckResult> {
  const saved = fs.existsSync(rawPath) ? (JSON.parse(fs.readFileSync(rawPath, "utf8")) as RawRecord) : null;
  const record: RawRecord = { chain: tx.chain, hash: tx.hash, savedAt: new Date().toISOString() };
  let result: CheckResult;
  if (tx.chain === "stellar-testnet") {
    const h = await getJson(`${ep.horizonUrl}/transactions/${tx.hash}`);
    if (h.status === 404) return { ok: false, found: "not found on Horizon (was the testnet reset?)", source: "n/a" };
    const hb = h.body as { successful?: boolean; ledger?: number; created_at?: string; envelope_xdr?: string; result_xdr?: string };
    record.horizon = { successful: hb.successful, ledger: hb.ledger, created_at: hb.created_at, envelope_xdr: hb.envelope_xdr, result_xdr: hb.result_xdr };
    const succeeded = hb.successful === true;
    if (succeeded !== (tx.expect.status === "SUCCESS")) {
      result = { ok: false, found: succeeded ? "succeeded, but it should have failed" : "failed, but it should have succeeded", source: "n/a" };
    } else if (tx.expect.status === "SUCCESS") {
      result = { ok: true, found: `succeeded (ledger ${hb.ledger})`, source: "n/a" };
    } else {
      const r = await jsonRpc(ep.rpcUrl, "getTransaction", { hash: tx.hash });
      const live = (r.body as { result?: { status?: string } } | null)?.result;
      let errs: Array<Record<string, unknown>>;
      let source: CheckResult["source"];
      if (live && live.status !== "NOT_FOUND") {
        record.rpc = live;
        errs = errorsInRawRpc(live);
        source = "live";
      } else if (saved?.rpc) {
        record.rpc = saved.rpc;
        errs = errorsInRawRpc(saved.rpc);
        source = "saved";
      } else {
        return { ok: false, found: "failed, but its error number is past the RPC window and no saved record exists", source: "n/a" };
      }
      const ok = errorMatches(tx.expect, errs);
      const what = errs.map((e) => ("contract" in e ? `#${e.contract}` : "auth" in e ? `auth (${String(e.auth)})` : "")).filter(Boolean).join(", ");
      result = { ok, found: `failed (ledger ${hb.ledger}) with ${what || "no error in events"}`, source };
    }
  } else {
    const r = await jsonRpc(ep.baseSepoliaRpcUrl, "eth_getTransactionReceipt", [tx.hash]);
    const rc = (r.body as { result?: { status?: string; blockNumber?: string; logs?: Array<{ address: string; topics: string[] }> } } | null)?.result;
    if (!rc) return { ok: false, found: "receipt not found on Base Sepolia", source: "n/a" };
    record.receipt = rc;
    const to = (tx.expect.usdcTo ?? "").toLowerCase().replace(/^0x/, "");
    const paid = (rc.logs ?? []).some(
      (l) => l.address.toLowerCase() === BASE_SEPOLIA_USDC.toLowerCase() && l.topics[0] === TRANSFER_TOPIC && (l.topics[2] ?? "").toLowerCase().endsWith(to),
    );
    const okStatus = rc.status === "0x1";
    result = {
      ok: okStatus && paid,
      found: !okStatus ? "reverted on Base Sepolia" : paid ? `succeeded (block ${Number(rc.blockNumber)}), USDC paid to ${tx.expect.usdcTo}` : "succeeded, but no USDC transfer to the supplier",
      source: "n/a",
    };
  }
  if (save) {
    fs.mkdirSync(path.dirname(rawPath), { recursive: true });
    fs.writeFileSync(rawPath, `${JSON.stringify(record, null, 2)}\n`);
  }
  return result;
}

// ---------------------------------------------------------------- report

const chainName = (c: ProofChain) => (c === "stellar-testnet" ? "Stellar testnet" : "Base Sepolia");
const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;

export function renderMarkdown(doc: ProofDoc, results: Map<string, CheckResult>): string {
  const out: string[] = [];
  out.push("# Proof");
  out.push("");
  out.push(`Captured ${doc.capturedAt.slice(0, 16).replace("T", " ")} UTC from demo run ${doc.runId}, made by the code in this repository on the Stellar testnet. Every link is a real transaction. Refused payments are real FAILED transactions: the vault contract rejected them with the error number shown.`);
  out.push("");
  out.push("Check it yourself, with no keys: `npm run verify`.");
  out.push("");
  out.push(`- Vault contract: [${doc.vault.id}](${doc.vault.url})`);
  if (doc.vault.deployTx) out.push(`- Deployed in: [${short(doc.vault.deployTx)}](${stellarTxUrl(doc.vault.deployTx)})`);
  if (doc.vault.wasmSha256) out.push(`- Contract WASM sha256: \`${doc.vault.wasmSha256}\``);
  if (doc.auditHead) out.push(`- Audit log head after the run: \`${doc.auditHead}\``);
  out.push(`- Raw records (kept after Stellar RPC's 7-day window): \`${doc.rawDir}/\``);
  out.push("");
  out.push("| Row | What happened | Chain | Transaction | Expected | Checked |");
  out.push("|---|---|---|---|---|---|");
  for (const r of doc.rows) {
    r.txs.forEach((t, i) => {
      const res = results.get(t.hash);
      out.push(`| ${i === 0 ? r.row : ""} | ${i === 0 ? r.title : ""} | ${chainName(t.chain)} | [${short(t.hash)}](${t.url}) ${t.role.replace(/_/g, " ")} | ${describeExpect(t.expect)} | ${res ? `${res.ok ? "✓" : "✗"} ${res.found}` : "not checked"} |`);
    });
  }
  out.push("");
  return out.join("\n");
}
