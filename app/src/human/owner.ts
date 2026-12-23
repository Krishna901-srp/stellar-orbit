// Owner (human) actions, signed with the human's key. Only this module gets
// that key; app/src/agent/ must never import it (a test checks this).
import crypto from "node:crypto";
import { type Keypair, Operation } from "@stellar/stellar-sdk";
import type { Dest, Rules } from "../agent/types.ts";
import { AuditDb, explorerUrl, sha256 } from "../audit/db.ts";
import { destKey, destText, fromUnits } from "../stellar/codec.ts";
import type { Vault } from "../stellar/vault.ts";
import { ANCHOR_NAME, type Anchor, type AnchorStatus, compareAnchor, encodeAnchor, readAnchor } from "./anchor.ts";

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

  private action(role: "approve" | "reject" | "queue_allow" | "remove_allow" | "apply_allow" | "set_rules" | "apply_rules" | "set_paused" | "set_agent", channel: Channel, extra: { invoiceId?: string | null; dest?: Dest; reason: string }) {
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

  /** Proposals being decided right now: a double click must not send two transactions. */
  private readonly deciding = new Set<number>();

  private async decide(proposalActionId: number, decision: "approve" | "reject", channel: Channel): Promise<OwnerResult> {
    if (this.deciding.has(proposalActionId)) throw new Error("That decision is already being sent. Wait a few seconds.");
    this.deciding.add(proposalActionId);
    try {
      return await this.decideOnce(proposalActionId, decision, channel);
    } finally {
      this.deciding.delete(proposalActionId);
    }
  }

  private async decideOnce(proposalActionId: number, decision: "approve" | "reject", channel: Channel): Promise<OwnerResult> {
    const p = this.db.db
      // Same vault only: proposal ids restart at 1 on every new vault, so an old row's
      // "proposal 3" is a different payment on today's vault.
      .prepare("SELECT proposal_id, invoice_id, status, dest_json, amount_units, invoice_key FROM actions WHERE id = ? AND role = 'propose' AND vault_id = ?")
      .get(proposalActionId, this.vault.id) as
      | { proposal_id: number | null; invoice_id: string | null; status: string; dest_json: string | null; amount_units: string | null; invoice_key: string | null }
      | undefined;
    if (!p || p.proposal_id === null) throw new Error(`no proposal for action ${proposalActionId}`);
    if (p.status !== "awaiting_approval") throw new Error(`proposal ${p.proposal_id} is ${p.status}`);
    if (decision === "approve") {
      // What you sign must be what you were shown: the dashboard shows Warden's records,
      // the key signs the on-chain proposal. Refuse if the two disagree.
      const onChain = await this.vault.proposal(p.proposal_id);
      const problem = !onChain
        ? "is not in the vault"
        : onChain.status !== "pending"
          ? `is already ${onChain.status} in the vault`
          : p.dest_json === null || destKey(onChain.dest) !== destKey(JSON.parse(p.dest_json) as Dest)
            ? "pays a different account in the vault than Warden's records show"
            : p.amount_units === null || onChain.amount !== BigInt(p.amount_units)
              ? "is for a different amount in the vault than Warden's records show"
              : p.invoice_key !== null && onChain.invoice !== p.invoice_key
                ? "names a different invoice in the vault than Warden's records show"
                : null;
      if (problem) {
        this.db.audit("owner_approve_blocked", { proposalId: p.proposal_id, channel, problem }, p.invoice_id);
        throw new Error(`Not approved: proposal ${p.proposal_id} ${problem}. Nothing was signed.`);
      }
    }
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

  /** Emergency stop: no payment, proposal or approval goes through until the owner resumes. Immediate. */
  async setPaused(paused: boolean, channel: Channel): Promise<OwnerResult> {
    const id = this.action("set_paused", channel, { reason: paused ? "Owner stops all payments." : "Owner allows payments again." });
    const tx = await this.vault.setPaused(this.key, paused);
    const ok = tx.status === "SUCCESS";
    this.record(id, "set_paused", tx.hash, ok, tx.ledger);
    this.db.audit(paused ? "vault_paused" : "vault_resumed", { channel, tx: tx.hash, ok }, null, id);
    if (!ok) throw new Error(`The transaction failed, so payments are ${paused ? "NOT stopped" : "still stopped"}. Try again.`);
    return { hash: tx.hash, url: explorerUrl("stellar-testnet", tx.hash) };
  }

  /** Replace the AI's key: the vault refuses the old one at once. */
  async replaceAgent(address: string, channel: Channel): Promise<OwnerResult> {
    const id = this.action("set_agent", channel, { reason: `Owner replaces the AI's key with ${address}.` });
    const tx = await this.vault.setAgent(this.key, address);
    const ok = tx.status === "SUCCESS";
    this.record(id, "set_agent", tx.hash, ok, tx.ledger);
    this.db.audit("agent_replaced", { agent: address, channel, tx: tx.hash, ok }, null, id);
    if (!ok) throw new Error("The transaction failed, so the old AI key still works. Try again.");
    return { hash: tx.hash, url: explorerUrl("stellar-testnet", tx.hash) };
  }

  /** What Stellar says the log should contain, and whether it still does. */
  async checkAnchor(): Promise<{ anchor: Anchor | null; status: AnchorStatus }> {
    const anchor = await readAnchor(this.vault.client, this.address);
    return { anchor, status: compareAnchor(this.db, anchor) };
  }

  /** Put the log's latest hash on the owner's Stellar account. Never over an anchor the log contradicts. */
  async anchorLog(channel: Channel): Promise<OwnerResult & { seq: number }> {
    const { status } = await this.checkAnchor();
    const v = this.db.verifyChain();
    if (!v.ok) throw new Error(`The log is broken at entry ${v.brokenAt}, so it was not anchored.`);
    if (!v.head) throw new Error("The log is empty; there is nothing to anchor yet.");
    if (status === "rewritten" || status === "shortened") throw new Error("This log does not match the hash already on Stellar, so it was not anchored. Keep the file and find out who changed it.");
    const value = encodeAnchor({ seq: v.entries, hash: v.head });
    const hash = await this.vault.client.classic(this.key, [Operation.manageData({ name: ANCHOR_NAME, value })]);
    this.db.audit("log_anchored", { seq: v.entries, head: v.head, channel, tx: hash });
    return { hash, url: explorerUrl("stellar-testnet", hash), seq: v.entries };
  }
}
