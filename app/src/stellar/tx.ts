// Soroban + classic transaction plumbing: simulate, sign, send, poll.
// One transaction in flight per source account (no sequence-number races).
// Retries never create a second payment: the same signed XDR is resent, and a
// rebuild only happens when the network says the first one was not applied.
import {
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  rpc,
  TransactionBuilder,
  xdr,
  type Operation,
  type Transaction,
  type FeeBumpTransaction,
} from "@stellar/stellar-sdk";
import type { Config } from "../config.ts";
import type { TxResult } from "../agent/types.ts";
import { isAuthError, parseContractCode } from "./errors.ts";

const INCLUSION_FEE = "1000000"; // 0.1 XLM ceiling on testnet; the resource fee is added by simulation
const TIMEOUT_SECS = 120;
const POLL_MS = 2000;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The simulation refused the call. `code` = vault error, `auth` = missing signature. */
export class SimulationRefused extends Error {
  readonly code: number | null;
  readonly auth: boolean;
  constructor(method: string, message: string) {
    super(`${method} refused in simulation: ${message.slice(0, 300)}`);
    this.code = parseContractCode(message);
    this.auth = isAuthError(message);
  }
}

/** The tx never landed before its time bound. Check the chain before rebuilding. */
export class TxExpired extends Error {
  readonly hash: string;
  constructor(hash: string) {
    super(`transaction ${hash} did not land before its time bound`);
    this.hash = hash;
  }
}

async function withRetry<T>(what: string, fn: () => Promise<T>, tries = 4): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (e instanceof SimulationRefused) throw e;
      await sleep(500 * 2 ** i + Math.random() * 250);
    }
  }
  throw new Error(`${what} failed after ${tries} tries: ${(last as Error)?.message ?? last}`);
}

/** Error values in a tx's diagnostic events, e.g. [{contract: 18}] or [{auth: …}]. */
export function errorsInEvents(diagnosticEvents: unknown): Array<Record<string, unknown>> {
  const found: Array<Record<string, unknown>> = [];
  const walk = (v: unknown): void => {
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if (o.error && typeof o.error === "object") found.push(o.error as Record<string, unknown>);
    for (const x of Object.values(o)) walk(x);
  };
  walk(JSON.parse(JSON.stringify(diagnosticEvents ?? [], (_k, val) => (typeof val === "bigint" ? val.toString() : val))));
  return [...new Map(found.map((e) => [JSON.stringify(e), e])).values()];
}

export class StellarClient {
  readonly server: rpc.Server;
  readonly horizon: Horizon.Server;
  readonly passphrase: string;
  private queues = new Map<string, Promise<unknown>>();

  constructor(cfg: Pick<Config, "rpcUrl" | "horizonUrl" | "networkPassphrase">) {
    this.server = new rpc.Server(cfg.rpcUrl);
    this.horizon = new Horizon.Server(cfg.horizonUrl);
    this.passphrase = cfg.networkPassphrase;
  }

  /** Run `fn` after every earlier job for the same account has finished. */
  serial<T>(account: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(account) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.queues.set(account, next);
    return next;
  }

  async build(source: string, op: xdr.Operation, fee = INCLUSION_FEE): Promise<Transaction> {
    const acct = await withRetry("getAccount", () => this.server.getAccount(source));
    return new TransactionBuilder(acct, { fee, networkPassphrase: this.passphrase })
      .addOperation(op)
      .setTimeout(TIMEOUT_SECS)
      .build();
  }

  async simulate(tx: Transaction): Promise<rpc.Api.SimulateTransactionResponse> {
    return withRetry("simulate", () => this.server.simulateTransaction(tx));
  }

  /** Read-only call (views, `check`): simulate with any funded account as source. */
  async view(source: string, contractId: string, method: string, args: xdr.ScVal[]): Promise<xdr.ScVal> {
    const tx = await this.build(source, new Contract(contractId).call(method, ...args));
    const sim = await this.simulate(tx);
    if (rpc.Api.isSimulationError(sim)) throw new SimulationRefused(method, String(sim.error));
    const ret = (sim as rpc.Api.SimulateTransactionSuccessResponse).result?.retval;
    return ret ?? xdr.ScVal.scvVoid();
  }

  /** Simulate, assemble, sign, send, wait. Throws SimulationRefused on a refusal. */
  invoke(kp: Keypair, contractId: string, method: string, args: xdr.ScVal[]): Promise<TxResult> {
    return this.runSoroban(kp, new Contract(contractId).call(method, ...args), method);
  }

  /** Any single Soroban operation (contract call, WASM upload, deploy). */
  runSoroban(kp: Keypair, op: xdr.Operation, label: string): Promise<TxResult> {
    return this.serial(kp.publicKey(), async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const tx = await this.build(kp.publicKey(), op, attempt === 2 ? String(Number(INCLUSION_FEE) * 2) : INCLUSION_FEE);
        const sim = await this.simulate(tx);
        if (rpc.Api.isSimulationError(sim)) throw new SimulationRefused(label, String(sim.error));
        const ready = rpc.assembleTransaction(tx, sim).build();
        ready.sign(kp);
        const r = await this.sendAndWait(ready);
        if (r !== "rebuild") return r;
      }
      throw new Error(`${label}: network kept rejecting the transaction`);
    });
  }

  /**
   * Send a signed tx and wait for its result. Returns "rebuild" only when the
   * network rejected it without applying it (bad sequence / fee).
   */
  async sendAndWait(tx: Transaction | FeeBumpTransaction): Promise<TxResult | "rebuild"> {
    const hash = Buffer.from(tx.hash()).toString("hex");
    const deadline = Date.now() + (TIMEOUT_SECS + 30) * 1000;
    for (;;) {
      const sent = await withRetry("sendTransaction", () => this.server.sendTransaction(tx));
      if (sent.status === "ERROR") {
        const code = /tx[A-Z]\w+/.exec(JSON.stringify(sent.errorResult ?? {}, (_k, v) => (typeof v === "bigint" ? String(v) : v)))?.[0] ?? "unknown";
        if (code === "txBadSeq" || code === "txInsufficientFee") return "rebuild";
        throw new Error(`transaction rejected by the network: ${code}`);
      }
      if (sent.status === "TRY_AGAIN_LATER") {
        if (Date.now() > deadline) throw new TxExpired(hash);
        await sleep(POLL_MS);
        continue; // resend the same signed XDR
      }
      break; // PENDING or DUPLICATE: poll the hash
    }
    while (Date.now() < deadline) {
      await sleep(POLL_MS);
      const r = await withRetry("getTransaction", () => this.server.getTransaction(hash));
      if (r.status === rpc.Api.GetTransactionStatus.NOT_FOUND) continue;
      return this.toResult(hash, r);
    }
    throw new TxExpired(hash);
  }

  /** Poll a known hash (e.g. after a restart). */
  async lookup(hash: string): Promise<TxResult | null> {
    const r = await withRetry("getTransaction", () => this.server.getTransaction(hash));
    return r.status === rpc.Api.GetTransactionStatus.NOT_FOUND ? null : this.toResult(hash, r);
  }

  private toResult(hash: string, r: rpc.Api.GetTransactionResponse): TxResult {
    const anyR = r as rpc.Api.GetSuccessfulTransactionResponse | rpc.Api.GetFailedTransactionResponse;
    const errs = errorsInEvents((anyR as { diagnosticEventsXdr?: unknown }).diagnosticEventsXdr);
    const chainCodes = errs.map((e) => Number(e.contract)).filter((n) => Number.isInteger(n));
    return {
      hash,
      status: r.status === rpc.Api.GetTransactionStatus.SUCCESS ? "SUCCESS" : "FAILED",
      ledger: anyR.ledger ?? null,
      chainCodes,
      authError: errs.some((e) => "auth" in e),
      returnValue: r.status === rpc.Api.GetTransactionStatus.SUCCESS ? (r as rpc.Api.GetSuccessfulTransactionResponse).returnValue : undefined,
    };
  }

  /** Classic (non-Soroban) transaction through Horizon, signed by every key in `signers`. */
  async classic(source: Keypair, ops: xdr.Operation[], signers: Keypair[] = []): Promise<string> {
    return this.serial(source.publicKey(), async () => {
      const acct = await withRetry("loadAccount", () => this.horizon.loadAccount(source.publicKey()));
      const b = new TransactionBuilder(acct, { fee: String(Number(BASE_FEE) * 100), networkPassphrase: this.passphrase });
      for (const op of ops) b.addOperation(op);
      const tx = b.setTimeout(TIMEOUT_SECS).build();
      tx.sign(source, ...signers);
      try {
        const res = await this.horizon.submitTransaction(tx);
        return res.hash;
      } catch (e) {
        const codes = (e as { response?: { data?: { extras?: { result_codes?: unknown } } } }).response?.data?.extras?.result_codes;
        throw new Error(`classic transaction failed: ${JSON.stringify(codes ?? (e as Error).message)}`);
      }
    });
  }
}

export type { Operation };
