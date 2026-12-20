// Owner (human) actions, signed with the human's key. Only this module gets
// that key; app/src/agent/ must never import it (a test checks this).
import crypto from "node:crypto";
import type { Keypair } from "@stellar/stellar-sdk";
import type { Dest, Rules } from "../agent/types.ts";
import { AuditDb, explorerUrl, sha256 } from "../audit/db.ts";
import { destText, fromUnits } from "../stellar/codec.ts";
import type { Vault } from "../stellar/vault.ts";

export type Channel = "dashboard" | "cli" | "demo-script";

export interface OwnerResult {
  hash: string;
  url: string;
  eta?: number;
}

export class Owner {
  private readonly vault: Vault;
  private readonly key: Keypair;
  private readonly db: AuditDb;

  constructor(vault: Vault, humanKey: Keypair, db: AuditDb) {
    this.vault = vault;
    this.key = humanKey;
    this.db = db;
  }

  get address(): string {
    return this.key.publicKey();
  }

  private action(role: "approve" | "reject" | "queue_allow" | "remove_allow" | "apply_allow" | "set_rules" | "apply_rules", channel: Channel, extra: { invoiceId?: string | null; dest?: Dest; reason: string }) {
    return this.db.createAction({
      invoiceId: extra.invoiceId ?? null,
      idempotencyKey: sha256(`${this.vault.id}|owner|${role}|${crypto.randomUUID()}`),
      vaultId: this.vault.id,
      role,
      actor: "human",
      channel,
      dest: extra.dest ?? null,
      reason: extra.reason,
      status: "submitted",
    }).id;
  }

  private record(actionId: number, role: Parameters<AuditDb["addTx"]>[0]["role"], hash: string, ok: boolean, ledger: number | null) {
    this.db.addTx({ actionId, chain: "stellar-testnet", role, hash, status: ok ? "success" : "failed", ledger });
    this.db.updateAction(actionId, { status: ok ? "success" : "failed" });
  }

  /** Approve the agent's proposal for `proposalActionId`; the vault re-checks every rule. */
  async approve(proposalActionId: number, channel: Channel): Promise<OwnerResult> {
    return this.decide(proposalActionId, "approve", channel);
  }

  async reject(proposalActionId: number, channel: Channel): Promise<OwnerResult> {
    return this.decide(proposalActionId, "reject", channel);
  }

  private async decide(proposalActionId: number, decision: "approve" | "reject", channel: Channel): Promise<OwnerResult> {
    const p = this.db.db.prepare("SELECT proposal_id, invoice_id, status FROM actions WHERE id = ? AND role = 'propose'").get(proposalActionId) as
      | { proposal_id: number | null; invoice_id: string | null; status: string }
      | undefined;
    if (!p || p.proposal_id === null) throw new Error(`no proposal for action ${proposalActionId}`);
    if (p.status !== "awaiting_approval") throw new Error(`proposal ${p.proposal_id} is ${p.status}`);
    const id = this.action(decision, channel, { invoiceId: p.invoice_id, reason: `Owner ${decision}s proposal ${p.proposal_id}.` });
    const tx = decision === "approve" ? await this.vault.approve(this.key, p.proposal_id) : await this.vault.reject(this.key, p.proposal_id);
    const ok = tx.status === "SUCCESS";
    this.record(id, decision, tx.hash, ok, tx.ledger);
    this.db.addApproval({ actionId: proposalActionId, approver: this.address, decision, channel, txHash: tx.hash });
    if (ok) {
      this.db.updateAction(proposalActionId, { status: decision === "approve" ? "approved" : "rejected" });
      if (p.invoice_id) this.db.setInvoiceStatus(p.invoice_id, decision === "approve" ? "paid" : "rejected");
    }
    this.db.audit(`owner_${decision}`, { proposalId: p.proposal_id, channel, tx: tx.hash, ok }, p.invoice_id, id);
    return { hash: tx.hash, url: explorerUrl("stellar-testnet", tx.hash) };
  }

  /** Add a payee. It only becomes payable after the cooling-off, and only by a second owner action. */
  async queuePayee(dest: Dest, label: string, channel: Channel): Promise<OwnerResult> {
    const id = this.action("queue_allow", channel, { dest, reason: `Owner adds ${label} → ${destText(dest)} (starts the cooling-off).` });
    const { tx, eta } = await this.vault.queueAllow(this.key, dest, label);
    this.record(id, "queue_allow", tx.hash, tx.status === "SUCCESS", tx.ledger);
    this.db.audit("payee_queued", { label, dest: destText(dest), eta, channel, tx: tx.hash }, null, id);
    return { hash: tx.hash, url: explorerUrl("stellar-testnet", tx.hash), eta };
  }

  async applyPayee(dest: Dest, channel: Channel): Promise<OwnerResult> {
    const id = this.action("apply_allow", channel, { dest, reason: `Owner activates ${destText(dest)} after the cooling-off.` });
    const tx = await this.vault.applyAllow(this.key, dest);
    this.record(id, "apply_allow", tx.hash, tx.status === "SUCCESS", tx.ledger);
    this.db.audit("payee_applied", { dest: destText(dest), channel, tx: tx.hash }, null, id);
    return { hash: tx.hash, url: explorerUrl("stellar-testnet", tx.hash) };
  }

  /** Remove a payee, or cancel one that is still cooling off. Immediate. */
  async removePayee(dest: Dest, channel: Channel): Promise<OwnerResult> {
    const id = this.action("remove_allow", channel, { dest, reason: `Owner removes ${destText(dest)}.` });
    const tx = await this.vault.removeAllow(this.key, dest);
    this.record(id, "remove_allow", tx.hash, tx.status === "SUCCESS", tx.ledger);
    this.db.audit("payee_removed", { dest: destText(dest), channel, tx: tx.hash }, null, id);
    return { hash: tx.hash, url: explorerUrl("stellar-testnet", tx.hash) };
  }

  /** Tightening takes effect now (eta 0); any loosening waits out the cooling-off. */
  async setRules(rules: Rules, sourceText: string, channel: Channel): Promise<OwnerResult> {
    const summary = `daily ${fromUnits(rules.dailyLimit)}, cap ${fromUnits(rules.perTxCap)}, approval ${fromUnits(rules.approvalThreshold)}, reserve ${fromUnits(rules.minReserve)}`;
    const id = this.action("set_rules", channel, { reason: `Owner sets rules: ${summary}.` });
    const { tx, eta } = await this.vault.setRules(this.key, rules);
    this.record(id, "set_rules", tx.hash, tx.status === "SUCCESS", tx.ledger);
    this.db.audit("rules_set", { rules, sourceText, eta, channel, tx: tx.hash }, null, id);
    return { hash: tx.hash, url: explorerUrl("stellar-testnet", tx.hash), eta };
  }

  async applyRules(channel: Channel): Promise<OwnerResult> {
    const id = this.action("apply_rules", channel, { reason: "Owner applies the queued rules after the cooling-off." });
    const tx = await this.vault.applyRules(this.key);
    this.record(id, "apply_rules", tx.hash, tx.status === "SUCCESS", tx.ledger);
    this.db.audit("rules_applied", { channel, tx: tx.hash }, null, id);
    return { hash: tx.hash, url: explorerUrl("stellar-testnet", tx.hash) };
  }
}
