// Typed client for the Warden vault contract (contracts/vault/src/lib.rs).
// Agent calls take the agent's keypair; admin calls take the human's keypair.
// The agent module must never be handed the human's key (see app/src/human/).
import type { Keypair, xdr } from "@stellar/stellar-sdk";
import type { CctpConfig, CheckResult, Dest, PayeeEntry, Proposal, Rules, TxResult, Units } from "../agent/types.ts";
import {
  addr,
  allowlistFromScVal,
  bool,
  cctpFromScVal,
  destToScVal,
  fieldsOf,
  i128,
  isVoid,
  native,
  pendingAllowFromScVal,
  proposalFromScVal,
  rulesFromScVal,
  rulesToScVal,
  str,
  u64,
} from "./codec.ts";
import { ERROR_NAMES } from "./errors.ts";
import { SimulationRefused, type StellarClient } from "./tx.ts";

export interface PayResult {
  tx: TxResult;
  /** Payment id (pay) or proposal id (propose). */
  id: number;
}

export class Vault {
  readonly client: StellarClient;
  readonly id: string;
  /** Any funded account, used as the source of read-only simulations. */
  private readonly reader: string;
  private readonly usdcSac: string;

  constructor(client: StellarClient, vaultId: string, readerAccount: string, usdcSac: string) {
    this.client = client;
    this.id = vaultId;
    this.reader = readerAccount;
    this.usdcSac = usdcSac;
  }

  private view(method: string, ...args: xdr.ScVal[]): Promise<xdr.ScVal> {
    return this.client.view(this.reader, this.id, method, args);
  }

  // ------------------------------------------------------------ views
  async rules(): Promise<Rules> {
    return rulesFromScVal(await this.view("get_rules"));
  }
  async pendingRules(): Promise<{ rules: Rules; eta: number } | null> {
    const v = await this.view("get_pending_rules");
    if (isVoid(v)) return null;
    const f = fieldsOf(v);
    const r = f.get("rules");
    const eta = f.get("eta");
    if (!r || !eta) throw new Error("bad PendingRules");
    return { rules: rulesFromScVal(r), eta: Number(native<bigint>(eta)) };
  }
  async timelockSecs(): Promise<number> {
    return Number(native<bigint>(await this.view("get_timelock")));
  }
  async cctp(): Promise<CctpConfig> {
    return cctpFromScVal(await this.view("get_cctp"));
  }
  async allowlist(): Promise<PayeeEntry[]> {
    return allowlistFromScVal(await this.view("get_allowlist"));
  }
  async pendingAllow(): Promise<PayeeEntry[]> {
    return pendingAllowFromScVal(await this.view("get_pending_allow"));
  }
  async proposal(id: number): Promise<Proposal | null> {
    const v = await this.view("get_proposal", u64(id));
    return isVoid(v) ? null : proposalFromScVal(v);
  }
  async spentInPeriod(): Promise<Units> {
    return native<bigint>(await this.view("spent_in_period"));
  }
  async invoicePaid(invoice: string): Promise<number | null> {
    const v = await this.view("invoice_paid", str(invoice));
    return isVoid(v) ? null : Number(native<bigint>(v));
  }
  async invoiceCount(): Promise<number> {
    return native<number>(await this.view("invoice_count"));
  }
  async isPaused(): Promise<boolean> {
    return native<boolean>(await this.view("is_paused"));
  }
  async admin(): Promise<string> {
    return native<string>(await this.view("get_admin"));
  }
  async agent(): Promise<string> {
    return native<string>(await this.view("get_agent"));
  }
  /** USDC held by the vault (or any address). */
  async balance(of: string = this.id): Promise<Units> {
    const v = await this.client.view(this.reader, this.usdcSac, "balance", [addr(of)]);
    return native<bigint>(v);
  }

  /** Dry run: would the agent's `pay` go through right now? Never changes state. */
  async check(dest: Dest, amount: Units, invoice: string): Promise<CheckResult> {
    try {
      await this.view("check", destToScVal(dest), i128(amount), str(invoice));
      return { ok: true, code: null, name: null };
    } catch (e) {
      if (e instanceof SimulationRefused && e.code !== null) {
        return { ok: false, code: e.code, name: ERROR_NAMES[e.code] ?? null };
      }
      throw e;
    }
  }

  // ------------------------------------------------------------ agent
  async pay(agent: Keypair, dest: Dest, amount: Units, invoice: string, memo: string): Promise<PayResult> {
    const tx = await this.client.invoke(agent, this.id, "pay", payArgs(dest, amount, invoice, memo));
    return { tx, id: idOf(tx) };
  }
  async propose(agent: Keypair, dest: Dest, amount: Units, invoice: string, memo: string): Promise<PayResult> {
    const tx = await this.client.invoke(agent, this.id, "propose", payArgs(dest, amount, invoice, memo));
    return { tx, id: idOf(tx) };
  }

  // ------------------------------------------------------------ admin (human key)
  approve(human: Keypair, proposalId: number): Promise<TxResult> {
    return this.client.invoke(human, this.id, "approve", [u64(proposalId)]);
  }
  reject(human: Keypair, proposalId: number): Promise<TxResult> {
    return this.client.invoke(human, this.id, "reject", [u64(proposalId)]);
  }
  /** Starts the cooling-off. Returns the tx and the unix time the payee may be applied. */
  async queueAllow(human: Keypair, dest: Dest, label: string): Promise<{ tx: TxResult; eta: number }> {
    const tx = await this.client.invoke(human, this.id, "queue_allow", [destToScVal(dest), str(label)]);
    return { tx, eta: Number(native<bigint>(tx.returnValue as xdr.ScVal)) };
  }
  applyAllow(human: Keypair, dest: Dest): Promise<TxResult> {
    return this.client.invoke(human, this.id, "apply_allow", [destToScVal(dest)]);
  }
  removeAllow(human: Keypair, dest: Dest): Promise<TxResult> {
    return this.client.invoke(human, this.id, "remove_allow", [destToScVal(dest)]);
  }
  /** Tightening applies now (eta 0); loosening waits for the cooling-off (eta = unix time). */
  async setRules(human: Keypair, rules: Rules): Promise<{ tx: TxResult; eta: number }> {
    const tx = await this.client.invoke(human, this.id, "set_rules", [rulesToScVal(rules)]);
    return { tx, eta: Number(native<bigint>(tx.returnValue as xdr.ScVal)) };
  }
  applyRules(human: Keypair): Promise<TxResult> {
    return this.client.invoke(human, this.id, "apply_rules", []);
  }
  setPaused(human: Keypair, paused: boolean): Promise<TxResult> {
    return this.client.invoke(human, this.id, "set_paused", [bool(paused)]);
  }
  setAgent(human: Keypair, agent: string): Promise<TxResult> {
    return this.client.invoke(human, this.id, "set_agent", [addr(agent)]);
  }
}

export function payArgs(dest: Dest, amount: Units, invoice: string, memo: string): xdr.ScVal[] {
  return [destToScVal(dest), i128(amount), str(invoice), str(memo)];
}

function idOf(tx: TxResult): number {
  return Number(native<bigint>(tx.returnValue as xdr.ScVal));
}
