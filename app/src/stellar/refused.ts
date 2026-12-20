// Land a refused payment on-chain as a FAILED transaction, as proof that the
// vault (not the app) said no. A refused call fails simulation, so it has no
// footprint of its own: we borrow the footprint of a same-shaped `pay` that
// passes, point its auth entry at the refused call's own arguments, submit,
// and then read the error code back from the chain.
//
// All rule state lives in the vault's one instance entry, and every refusal
// panics inside check_rules before any token call, so the template's footprint
// covers what the refused call reads.
import crypto from "node:crypto";
import { Contract, rpc, type Keypair } from "@stellar/stellar-sdk";
import type { Dest, Units } from "../agent/types.ts";
import { ONE_USDC } from "./codec.ts";
import { ERROR_NAMES, isAuthError, parseContractCode } from "./errors.ts";
import type { Vault } from "./vault.ts";
import { payArgs } from "./vault.ts";

export type RefusedOutcome =
  | {
      kind: "recorded";
      hash: string;
      status: "SUCCESS" | "FAILED";
      ledger: number | null;
      /** Code the simulation predicted. */
      code: number;
      name: string;
      /** Codes found in the tx's own diagnostic events. */
      chainCodes: number[];
      /** "chain" only when the chain reported exactly the predicted code. */
      codeSource: "chain" | "simulation";
    }
  /** Simulation passed after all: state changed since `check`. Nothing was sent. */
  | { kind: "would_pass" }
  /** No passing template (paused, empty allow-list, limit reached): code known from simulation only. */
  | { kind: "simulation_only"; code: number; name: string; why: string };

interface AuthEntryShape {
  rootInvocation?: { function?: { contractFn?: { functionName: unknown; args: unknown } } };
}

export async function submitRefusedPay(
  vault: Vault,
  agent: Keypair,
  dest: Dest,
  amount: Units,
  invoice: string,
  memo: string,
): Promise<RefusedOutcome> {
  const client = vault.client;
  const contract = new Contract(vault.id);
  const badArgs = payArgs(dest, amount, invoice, memo);

  // 1. The refused call must fail in simulation with a vault error.
  const bad = await client.build(agent.publicKey(), contract.call("pay", ...badArgs));
  const badSim = await client.simulate(bad);
  if (!rpc.Api.isSimulationError(badSim)) return { kind: "would_pass" };
  const msg = String(badSim.error);
  const code = parseContractCode(msg);
  if (code === null) {
    throw new Error(isAuthError(msg) ? "pay was refused for a missing signature, not by a rule" : `unexpected simulation error: ${msg.slice(0, 200)}`);
  }
  const name = ERROR_NAMES[code] ?? `Error${code}`;

  // 2. A template pay that passes: 1 USDC to the first active Stellar payee. Never sent as-is.
  const payee = (await vault.allowlist()).find((p) => p.dest.kind === "stellar");
  if (!payee) return { kind: "simulation_only", code, name, why: "no active Stellar payee to borrow a footprint from" };
  const tplInvoice = `TPL/${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
  const tpl = await client.build(agent.publicKey(), contract.call("pay", ...payArgs(payee.dest, ONE_USDC, tplInvoice, "template")));
  const okSim = await client.simulate(tpl);
  if (rpc.Api.isSimulationError(okSim)) {
    return { kind: "simulation_only", code, name, why: `template also refused (${parseContractCode(String(okSim.error)) ?? "?"})` };
  }

  // 3. The template's auth entry signs the template's arguments; point it at ours,
  //    or require_auth fails before any rule runs (the bug in the first proof run).
  //    SDK 17 returns these entries as plain objects with camelCase fields (proven in the spike).
  for (const entry of (okSim.result?.auth ?? []) as unknown as AuthEntryShape[]) {
    const cf = entry.rootInvocation?.function?.contractFn;
    if (!cf || String(cf.functionName) !== "pay") throw new Error("unexpected auth entry in template simulation");
    cf.args = badArgs;
  }

  // 4. Sign, send, wait (the agent is the tx source, so no extra signature is needed).
  let base = bad;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ready = rpc.assembleTransaction(base, okSim).build();
    ready.sign(agent);
    const r = await client.serial(agent.publicKey(), () => client.sendAndWait(ready));
    if (r === "rebuild") {
      base = await client.build(agent.publicKey(), contract.call("pay", ...badArgs)); // fresh sequence
      continue;
    }
    // 5. Verify against the chain itself.
    const codeSource = r.status === "FAILED" && r.chainCodes.includes(code) && !r.authError ? "chain" : "simulation";
    return { kind: "recorded", hash: r.hash, status: r.status, ledger: r.ledger, code, name, chainCodes: r.chainCodes, codeSource };
  }
  throw new Error("refused pay: network kept rejecting the transaction");
}
