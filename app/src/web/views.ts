// Turns audit-DB rows into the small JSON shapes the dashboard draws.
// Everything chain-shaped is linked to a public explorer.
import type { AuditDb } from "../audit/db.ts";
import { explorerUrl } from "../audit/db.ts";
import { chainById } from "../cctp/chains.ts";
import type { Dest, TxChain } from "../agent/types.ts";
import { fromUnits } from "../stellar/codec.ts";
import type { Finding } from "../xray/types.ts";

export interface TxView {
  chain: TxChain;
  /** Display name of the chain, e.g. "Stellar testnet", "Arc testnet". */
  chainName: string;
  role: string;
  hash: string;
  status: "pending" | "success" | "failed";
  url: string;
  verified: boolean;
  errorCode: number | null;
}

type TxRow = {
  action_id: number | null;
  chain: TxView["chain"];
  role: string;
  tx_hash: string;
  status: TxView["status"];
  refusal_verified: number;
  error_code: number | null;
  explorer_url: string;
};

/** Display name for a chain id: "Stellar testnet", "Base Sepolia", "Arc testnet"… Unknown ids are shown as they are. */
export function chainLabel(id: string | null): string | null {
  if (!id) return null;
  if (id === "stellar" || id === "stellar-testnet") return "Stellar testnet";
  return chainById(id)?.name ?? id;
}

const txView = (t: TxRow): TxView => ({
  chain: t.chain,
  chainName: chainLabel(t.chain) as string,
  role: t.role,
  hash: t.tx_hash,
  status: t.status,
  url: t.explorer_url,
  verified: t.refusal_verified === 1,
  errorCode: t.error_code,
});

const units = (s: string | null) => (s === null ? null : fromUnits(BigInt(s)));

type InvoiceRow = {
  id: string;
  message_id: string;
  supplier_name: string;
  supplier_slug: string | null;
  invoice_no: string | null;
  invoice_key: string | null;
  amount_units: string | null;
  pay_to: string | null;
  chain: string | null;
  due_date: string | null;
  flags_json: string;
  xray_json: string | null;
  status: string;
  updated_at: string;
  sender: string | null;
  subject: string | null;
  source: string;
  run_id: string | null;
};

/** Stamp shown for an invoice: status plus the chain for cross-chain payments ("Paid on Arc"). */
export function stampOf(status: string, chain: string | null): { kind: string; text: string } {
  const c = chain ? chainById(chain) : null;
  if (status === "paid") return c ? { kind: "base", text: `Paid on ${c.short}` } : { kind: "paid", text: "Paid" };
  if (status === "bridging") return { kind: "bridging", text: "Bridging" };
  if (status === "waiting_approval") return { kind: "waiting", text: "Waiting for you" };
  if (status === "refused") return { kind: "refused", text: "Refused" };
  if (status === "rejected") return { kind: "rejected", text: "Rejected by you" };
  if (status === "error") return { kind: "error", text: "Error" };
  if (status === "held") return { kind: "held", text: "Held" };
  return { kind: "new", text: "New" };
}

const xrayOf = (json: string | null) => (json === null ? null : (JSON.parse(json) as Finding[]));

function invoiceSummary(r: InvoiceRow) {
  return {
    id: r.id,
    messageId: r.message_id,
    from: r.sender,
    subject: r.subject,
    supplier: r.supplier_name,
    slug: r.supplier_slug,
    invoiceNo: r.invoice_no,
    invoiceKey: r.invoice_key,
    amount: units(r.amount_units),
    payTo: r.pay_to,
    chain: r.chain,
    chainName: chainLabel(r.chain),
    dueDate: r.due_date,
    flags: JSON.parse(r.flags_json) as { code: string; detail: string }[],
    /** Null: read before the X-ray existed. Empty: nothing stood out. */
    xray: xrayOf(r.xray_json),
    status: r.status,
    stamp: stampOf(r.status, r.chain),
    source: r.source,
    runId: r.run_id,
    updatedAt: r.updated_at,
  };
}

const INVOICE_SQL = `SELECT i.*, m.sender, m.subject, m.source, m.run_id FROM invoices i JOIN messages m ON m.id = i.message_id`;

export function listInvoices(db: AuditDb, limit = 100) {
  const rows = db.db.prepare(`${INVOICE_SQL} ORDER BY i.updated_at DESC LIMIT ?`).all(limit) as InvoiceRow[];
  const lastAction = db.db.prepare("SELECT reason, rule_sentence FROM actions WHERE invoice_id = ? ORDER BY id DESC LIMIT 1");
  const txsOf = db.db.prepare("SELECT t.* FROM chain_txs t JOIN actions a ON a.id = t.action_id WHERE a.invoice_id = ? ORDER BY t.id");
  return rows.map((r) => {
    const a = lastAction.get(r.id) as { reason: string | null; rule_sentence: string | null } | undefined;
    return {
      ...invoiceSummary(r),
      /** One line on why: the rule that refused it, or the AI's reason. */
      note: (r.status === "refused" ? a?.rule_sentence : null) ?? a?.reason ?? null,
      txs: (txsOf.all(r.id) as TxRow[]).map(txView),
    };
  });
}

export function invoiceDetail(db: AuditDb, id: string) {
  const r = db.db.prepare(`${INVOICE_SQL} WHERE i.id = ?`).get(id) as InvoiceRow | undefined;
  if (!r) return null;
  const msg = db.db.prepare("SELECT body, received_at FROM messages WHERE id = ?").get(r.message_id) as { body: string; received_at: string };
  const actions = db.db
    .prepare(
      `SELECT id, role, actor, channel, amount_units, invoice_key, check_code, check_name, reason, rule_sentence, status, proposal_id, payment_id, last_error, created_at
         FROM actions WHERE invoice_id = ? ORDER BY id`,
    )
    .all(id) as Array<Record<string, string | number | null>>;
  const txs = db.db
    .prepare(`SELECT t.* FROM chain_txs t JOIN actions a ON a.id = t.action_id WHERE a.invoice_id = ? ORDER BY t.id`)
    .all(id) as TxRow[];
  const approvals = db.db
    .prepare(`SELECT p.decision, p.channel, p.tx_hash, p.at FROM approvals p JOIN actions a ON a.id = p.action_id WHERE a.invoice_id = ? ORDER BY p.id`)
    .all(id);
  return {
    ...invoiceSummary(r),
    body: msg.body,
    /** Live email only: which reader read it, and any early-payment terms. */
    reading: (db.db.prepare("SELECT reader, terms FROM mail_log WHERE message_id = ?").get(r.message_id) as { reader: string | null; terms: string | null } | undefined) ?? null,
    receivedAt: msg.received_at,
    attempts: actions.map((a) => ({
      id: a.id,
      role: a.role,
      actor: a.actor,
      channel: a.channel,
      amountSent: units(a.amount_units as string | null),
      checkCode: a.check_code,
      checkName: a.check_name,
      reason: a.reason,
      ruleSentence: a.rule_sentence,
      status: a.status,
      proposalId: a.proposal_id,
      error: a.last_error,
      at: a.created_at,
      txs: txs.filter((t) => t.action_id === a.id).map(txView),
    })),
    approvals,
  };
}

export function pendingApprovals(db: AuditDb) {
  const rows = db.db
    .prepare(
      `SELECT a.id AS action_id, a.proposal_id, a.amount_units, a.reason, a.created_at, a.invoice_key, a.dest_json,
              i.id AS invoice_id, i.supplier_name, i.chain, i.due_date, i.flags_json, i.xray_json, m.sender
         FROM actions a JOIN invoices i ON i.id = a.invoice_id JOIN messages m ON m.id = i.message_id
        WHERE a.role = 'propose' AND a.status = 'awaiting_approval' ORDER BY a.id`,
    )
    .all() as Array<Record<string, string | number | null>>;
  return rows.map((r) => {
    const tx = db.db.prepare("SELECT * FROM chain_txs WHERE action_id = ? ORDER BY id LIMIT 1").get(r.action_id as number) as TxRow | undefined;
    return {
      actionId: r.action_id,
      proposalId: r.proposal_id,
      invoiceId: r.invoice_id,
      invoiceKey: r.invoice_key,
      /** Written by whoever sent the email: never the only name shown to the owner. */
      claimedName: r.supplier_name,
      sender: r.sender,
      dest: r.dest_json ? (JSON.parse(r.dest_json as string) as Dest) : null,
      warnings: JSON.parse(r.flags_json as string) as { code: string; detail: string }[],
      xray: xrayOf(r.xray_json as string | null),
      chain: r.chain,
      chainName: chainLabel(r.chain as string | null),
      dueDate: r.due_date,
      amount: units(r.amount_units as string | null),
      reason: r.reason,
      createdAt: r.created_at,
      proposeTx: tx ? txView(tx) : null,
    };
  });
}

export function decidedApprovals(db: AuditDb, limit = 10) {
  return db.db
    .prepare(
      `SELECT p.decision, p.channel, p.tx_hash, p.at, a.invoice_key, a.amount_units, a.proposal_id
         FROM approvals p JOIN actions a ON a.id = p.action_id ORDER BY p.id DESC LIMIT ?`,
    )
    .all(limit)
    .map((r) => {
      const x = r as { decision: string; channel: string; tx_hash: string | null; at: string; invoice_key: string; amount_units: string; proposal_id: number };
      return {
        decision: x.decision,
        channel: x.channel,
        at: x.at,
        invoiceKey: x.invoice_key,
        amount: units(x.amount_units),
        proposalId: x.proposal_id,
        url: x.tx_hash ? explorerUrl("stellar-testnet", x.tx_hash) : null,
      };
    });
}

// ------------------------------------------------------------------ audit trail

type AuditRowDb = { seq: number; at: string; kind: string; invoice_id: string | null; action_id: number | null; data: string; hash: string };

function summarise(kind: string, d: Record<string, unknown>): { actor: string; text: string; tone: string } {
  const s = (k: string) => (d[k] === undefined || d[k] === null ? "" : String(d[k]));
  switch (kind) {
    case "decision": {
      const status = s("status");
      const what = `${s("invoiceKey") || "a message"}${d.amount ? ` · ${fromUnits(BigInt(s("amount")))} USDC` : ""}`;
      const tone = status === "refused" ? "refused" : status === "paid" ? "paid" : status === "bridging" ? "base" : status === "waiting_approval" ? "waiting" : "held";
      const verbs: Record<string, string> = {
        refused: "Refused by the vault",
        paid: "Paid",
        bridging: "Sent across chains",
        waiting_approval: "Asked you to approve",
        held: "Held",
        error: "Failed to send",
      };
      const rule = s("ruleSentence") && status === "refused" ? ` (${s("ruleSentence")})` : "";
      return { actor: "agent", text: `${verbs[status] ?? status}: ${what}${rule}`, tone };
    }
    case "owner_approve":
      return { actor: "you", text: `Approved proposal ${s("proposalId")} (${s("channel")})`, tone: "paid" };
    case "owner_reject":
      return { actor: "you", text: `Rejected proposal ${s("proposalId")} (${s("channel")})`, tone: "refused" };
    case "payee_queued":
      return { actor: "you", text: `Added payee ${s("label")}; cooling off`, tone: "waiting" };
    case "payee_applied":
      return { actor: "you", text: `Activated payee ${s("dest")}`, tone: "paid" };
    case "payee_removed":
      return { actor: "you", text: `Removed payee ${s("dest")}`, tone: "held" };
    case "rules_set":
      return { actor: "you", text: Number(d.eta) ? "Loosened the rules (waiting out the cooling-off)" : "Tightened the rules (in effect now)", tone: "waiting" };
    case "rules_applied":
      return { actor: "you", text: "Applied the queued rules", tone: "paid" };
    case "vault_paused":
      return d.ok === false ? { actor: "you", text: "Tried to stop all payments; the transaction failed", tone: "refused" } : { actor: "you", text: "Emergency stop: all payments stopped", tone: "refused" };
    case "vault_resumed":
      return d.ok === false ? { actor: "you", text: "Tried to allow payments again; the transaction failed", tone: "refused" } : { actor: "you", text: "Allowed payments again", tone: "paid" };
    case "agent_replaced":
      return d.ok === false ? { actor: "you", text: "Tried to replace the AI's key; the transaction failed", tone: "refused" } : { actor: "you", text: "Replaced the AI's key; the old one no longer works", tone: "paid" };
    case "supplier_email_set":
      return { actor: "you", text: d.email ? `Set the email on file for ${s("slug")}` : `Removed the email on file for ${s("slug")}`, tone: "held" };
    case "confirm_asked":
      return { actor: "inbox", text: `Asked ${s("slug")} at their address on file about a new account ending ${s("account")}`, tone: "waiting" };
    case "confirm_yes":
      return { actor: "supplier", text: `${s("slug")} confirmed the new account ending ${s("account")}`, tone: "paid" };
    case "confirm_no":
      return { actor: "supplier", text: `${s("slug")} says the new account ending ${s("account")} is NOT theirs`, tone: "refused" };
    case "confirm_locked":
      return { actor: "inbox", text: `Too many wrong codes for ${s("slug")}: email answers no longer count`, tone: "refused" };
    case "confirm_not_asked":
    case "confirm_failed":
      return { actor: "inbox", text: `Could not ask ${s("slug")} by email: ${s("why")}`, tone: "held" };
    case "mail_connected":
      return { actor: "you", text: `Connected the mailbox ${s("user")} for live email`, tone: "base" };
    case "mail_on":
      return { actor: "you", text: "Turned live email on", tone: "base" };
    case "mail_off":
      return { actor: "you", text: d.forgot ? "Turned live email off and deleted the mailbox settings" : "Turned live email off", tone: "base" };
    case "mail_skipped":
      return { actor: "inbox", text: `Did not read an email (${s("why")})`, tone: "held" };
    case "mail_unreadable":
      return { actor: "inbox", text: "Couldn't read an email. Nothing was sent.", tone: "held" };
    case "log_anchored":
      return { actor: "you", text: `Put entry ${s("seq")}'s hash on Stellar`, tone: "paid" };
    case "cctp_forwarded":
      return { actor: "circle", text: `Minted on ${chainById(s("chain"))?.name ?? "Base Sepolia"} after ${s("seconds")} s`, tone: "base" };
    case "redteam_set_rules":
    case "trick_leaked_key":
      return { actor: "attacker", text: "Leaked AI key tried to change the rules: refused by the vault", tone: "refused" };
    case "trick_recorded":
      return { actor: "trick box", text: `A trick email was refused on-chain: ${s("sentence") || s("name")}`, tone: "refused" };
    case "demo_run_started":
      return { actor: "demo", text: `Demo run ${s("runId")} started`, tone: "held" };
    case "demo_run_finished":
      return { actor: "demo", text: `Demo run ${s("runId")} finished: ${s("ok")}/${s("expected")} as expected`, tone: "paid" };
    default:
      return { actor: "system", text: kind.replace(/_/g, " "), tone: "held" };
  }
}

export function auditRows(db: AuditDb, limit = 100) {
  const rows = db.db.prepare("SELECT seq, at, kind, invoice_id, action_id, data, hash FROM audit_log ORDER BY seq DESC LIMIT ?").all(limit) as AuditRowDb[];
  return rows.map((r) => {
    const data = JSON.parse(r.data) as Record<string, unknown>;
    const txs = r.action_id === null ? [] : (db.db.prepare("SELECT * FROM chain_txs WHERE action_id = ? ORDER BY id").all(r.action_id) as TxRow[]).map(txView);
    const extra: { chain: TxView["chain"]; hash: string; failed: boolean }[] = [];
    if (typeof data.tx === "string" && /^[0-9a-f]{64}$/.test(data.tx)) extra.push({ chain: "stellar-testnet", hash: data.tx, failed: data.status === "FAILED" });
    // Mints recorded before W2 have no chain field; they were all on Base Sepolia.
    if (typeof data.mint === "string") extra.push({ chain: (typeof data.chain === "string" && chainById(data.chain) ? data.chain : "base-sepolia") as TxView["chain"], hash: data.mint, failed: false });
    for (const e of extra) {
      if (!txs.some((t) => t.hash === e.hash)) {
        txs.push({ chain: e.chain, chainName: chainLabel(e.chain) as string, role: r.kind, hash: e.hash, status: e.failed ? "failed" : "success", url: explorerUrl(e.chain, e.hash), verified: false, errorCode: null });
      }
    }
    return { seq: r.seq, at: r.at, kind: r.kind, invoiceId: r.invoice_id, hash: r.hash, ...summarise(r.kind, data), txs };
  });
}

/** Counts for the overview cards, plus the audit head so the page knows when to refresh. */
export function counts(db: AuditDb) {
  const by = db.db.prepare("SELECT status, COUNT(*) AS n FROM invoices GROUP BY status").all() as { status: string; n: number }[];
  const n = (s: string) => by.find((x) => x.status === s)?.n ?? 0;
  const blocked = (db.db.prepare("SELECT COUNT(*) AS n FROM chain_txs WHERE status = 'failed'").get() as { n: number }).n;
  const head = db.db.prepare("SELECT seq, hash FROM audit_log ORDER BY seq DESC LIMIT 1").get() as { seq: number; hash: string } | undefined;
  return {
    paid: n("paid") + n("bridging"),
    waiting: n("waiting_approval"),
    refused: n("refused"),
    blockedOnChain: blocked,
    auditSeq: head?.seq ?? 0,
    auditHead: head?.hash ?? null,
  };
}
