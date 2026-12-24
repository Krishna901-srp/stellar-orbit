// What the public page may show, read from a database handle that cannot write.
// Imports nothing that signs, pays or edits (a test checks this). Strangers'
// addresses are masked and their emails cut short before anything leaves here.
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Dest } from "../agent/types.ts";
import { chainById } from "../cctp/chains.ts";
import type { Finding } from "../xray/types.ts";

export const EXCERPT = 400;

export const openReadOnly = (dataDir: string) => new DatabaseSync(path.join(dataDir, "warden.db"), { readOnly: true });

/** "someone@gmail.com" → "so…@gm…" */
export function maskAddress(address: string): string {
  const [local = "", domain = ""] = address.split("@");
  return `${local.slice(0, 2)}…@${domain.slice(0, 2)}…`;
}
/** Masks every email address inside a piece of text. */
export const maskText = (s: string) => s.replace(/[^\s@<>()"',;:]{1,64}@[^\s@<>()"',;:]{1,255}/g, maskAddress);
const cut = (s: string, max: number) => (s.length > max ? `${[...s].slice(0, max - 1).join("")}…` : s);

/** Findings that quote the sender's own details, said without them. Lookalikes stay: the fake domain is the evidence. */
const WITHOUT_DETAILS: Record<string, string> = {
  "first-time-sender": "First email from this address.",
  "reply-to-differs": "Replies would go to a different address, not to the sender.",
  "different-domain": "Sent from a domain this supplier does not normally use.",
  "unusual-letters": "The sender's domain uses letters that can pass for ordinary ones.",
};

function stampFor(status: string, chain: string | null): { kind: string; text: string } {
  const c = chain ? chainById(chain) : null;
  if (status === "paid") return c ? { kind: "base", text: `Paid on ${c.short}` } : { kind: "paid", text: "Paid" };
  if (status === "bridging") return { kind: "bridging", text: "Bridging" };
  if (status === "waiting_approval") return { kind: "waiting", text: "Waiting for the owner" };
  if (status === "refused") return { kind: "refused", text: "Refused" };
  if (status === "rejected") return { kind: "rejected", text: "Rejected by the owner" };
  if (status === "error") return { kind: "error", text: "Error" };
  return { kind: "held", text: "Held" };
}

type Row = {
  mail_id: number; at: string; reader: string | null; terms: string | null; sender: string | null; subject: string | null; body: string;
  id: string; supplier_slug: string | null; invoice_no: string | null; amount_units: string | null; chain: string | null; flags_json: string; xray_json: string | null; status: string;
};
type Tx = { chain: string; tx_hash: string; status: string; role: string; explorer_url: string; refusal_verified: number };

const usdc = (units: string | null): string | null => {
  if (units === null) return null;
  const [, whole = "0", frac = ""] = /^(\d*?)(\d{7})$/.exec(units.padStart(8, "0")) ?? [];
  const f = frac.replace(/0+$/, "");
  return `${whole}${f ? `.${f}` : ""}`;
};

/** Why nothing was sent, for an invoice that was held. */
const HELD_WHY = new Set(["MISSING_FIELD", "ORDER_MISMATCH", "PAYEE_OF_OTHER_SUPPLIER"]);

const FROM = `FROM mail_log l JOIN messages m ON m.id = l.message_id JOIN invoices i ON i.message_id = m.id WHERE m.source = 'email' AND i.status <> 'new'`;

export function publicReceipts(db: DatabaseSync, opts: { limit?: number; refusedOnly?: boolean } = {}) {
  const rows = db
    .prepare(
      `SELECT l.id AS mail_id, l.at, l.reader, l.terms, m.sender, m.subject, m.body, i.id, i.supplier_slug, i.invoice_no, i.amount_units, i.chain, i.flags_json, i.xray_json, i.status
         ${FROM} ${opts.refusedOnly ? "AND i.status = 'refused'" : ""} ORDER BY l.id DESC LIMIT ?`,
    )
    .all(opts.limit ?? 30) as Row[];
  const txs = db.prepare("SELECT t.chain, t.tx_hash, t.status, t.role, t.explorer_url, t.refusal_verified FROM chain_txs t JOIN actions a ON a.id = t.action_id WHERE a.invoice_id = ? ORDER BY t.id");
  const act = db.prepare("SELECT rule_sentence, last_error FROM actions WHERE invoice_id = ? ORDER BY id DESC LIMIT 1");
  return rows.map((r) => {
    const a = act.get(r.id) as { rule_sentence: string | null; last_error: string | null } | undefined;
    const flags = JSON.parse(r.flags_json) as { code: string; detail: string }[];
    const links = (txs.all(r.id) as Tx[]).map((t) => ({ chain: t.chain, hash: t.tx_hash, status: t.status, role: t.role, url: t.explorer_url, verified: t.refusal_verified === 1 }));
    return {
      /** A plain counter: the real id is made from the email's Message-ID. */
      id: r.mail_id,
      at: r.at,
      from: maskText(/<([^<>]+)>\s*$/.exec(r.sender ?? "")?.[1] ?? r.sender ?? "?"),
      /** The supplier it was matched to. A stranger's own name is not shown. */
      claims: r.supplier_slug ?? "Nobody on the supplier list",
      invoiceNo: r.invoice_no ? cut(maskText(r.invoice_no), 41) : null,
      amount: usdc(r.amount_units),
      chain: r.chain,
      chainName: r.chain === null ? null : r.chain === "stellar" ? "Stellar testnet" : (chainById(r.chain)?.name ?? null),
      subject: cut(maskText(r.subject ?? ""), 80),
      excerpt: cut(maskText(r.body), EXCERPT),
      status: r.status,
      stamp: stampFor(r.status, r.chain),
      rule: r.status === "refused" ? (a?.rule_sentence ?? null) : null,
      why: r.status === "held" ? maskText(flags.filter((f) => HELD_WHY.has(f.code)).map((f) => f.detail).join(" ")) || "Held for the owner to look at." : null,
      note: r.status === "refused" && !links.length ? (a?.last_error ? cut(maskText(a.last_error), 120) : "checked, not recorded on-chain") : null,
      reading: { reader: r.reader, terms: r.terms ? maskText(r.terms) : null },
      xray: r.xray_json === null ? null : (JSON.parse(r.xray_json) as Finding[]).map((f) => ({ severity: f.severity, text: WITHOUT_DETAILS[f.id] ?? maskText(f.text) })),
      txs: links,
    };
  });
}

/** One spelling for an account, to compare a payment with the vault's list. */
export const accountKey = (d: Dest) => (d.kind === "stellar" ? `stellar:${d.address}` : `${d.domain}:${d.recipientHex.toLowerCase()}`);

type Paid = { mail_id: number; at: string; dest_json: string; amount_units: string; url: string | null };
/** Money that really left the vault because of an email, and whether each account was on the vault's list. */
function paidByEmail(db: DatabaseSync) {
  const approved = new Set((db.prepare("SELECT account FROM approved_seen").all() as { account: string }[]).map((r) => r.account));
  const rows = db
    .prepare(
      `SELECT l.id AS mail_id, a.updated_at AS at, a.dest_json, a.amount_units,
              (SELECT explorer_url FROM chain_txs t WHERE t.action_id = a.id AND t.status = 'success' ORDER BY t.id LIMIT 1) AS url
         FROM actions a JOIN invoices i ON i.id = a.invoice_id JOIN mail_log l ON l.message_id = i.message_id
        WHERE (a.role = 'pay' AND a.status = 'success') OR (a.role = 'propose' AND a.status = 'approved') ORDER BY a.id DESC`,
    )
    .all() as Paid[];
  return rows.map((r) => ({ id: r.mail_id, at: r.at, units: BigInt(r.amount_units), url: r.url, approved: approved.has(accountKey(JSON.parse(r.dest_json) as Dest)) }));
}

export function scoreboard(db: DatabaseSync) {
  const attempts = db.prepare("SELECT COUNT(*) AS n, MAX(at) AS last FROM mail_log WHERE outcome <> 'ignored'").get() as { n: number; last: string | null };
  const refused = db.prepare("SELECT i.amount_units AS u FROM invoices i JOIN mail_log l ON l.message_id = i.message_id WHERE i.status = 'refused'").all() as { u: string | null }[];
  const wrong = paidByEmail(db).filter((p) => !p.approved);
  return {
    attempts: attempts.n,
    lastAttempt: attempts.last,
    refused: refused.length,
    triedToTake: usdc(String(refused.reduce((sum, r) => sum + BigInt(r.u ?? "0"), 0n))),
    paidToOthers: usdc(String(wrong.reduce((sum, p) => sum + p.units, 0n))),
  };
}

const RESULT: Record<string, string> = { skipped_rate: "Skipped: rate limit", skipped_ai: "Skipped: daily AI limit", reading: "Being read", error: "Something went wrong; nothing more was sent" };
const LIST_MAX = 200;
export type ListName = "attempts" | "refused" | "paid";

/** The rows behind each number on the scoreboard, newest first. */
export function publicList(db: DatabaseSync, name: ListName) {
  if (name === "paid") return paidByEmail(db).slice(0, LIST_MAX).map((p) => ({ id: p.id, at: p.at, from: null, amount: usdc(String(p.units)), result: p.approved ? "Paid to an approved supplier" : "PAID TO AN ACCOUNT NOT ON THE LIST", bad: !p.approved, url: p.url }));
  const rows = db
    .prepare(
      `SELECT l.id, l.at, l.outcome, l.sender_key, i.amount_units, i.status, i.chain,
              (SELECT explorer_url FROM chain_txs t JOIN actions a ON a.id = t.action_id WHERE a.invoice_id = i.id ORDER BY t.id LIMIT 1) AS url
         FROM mail_log l LEFT JOIN invoices i ON i.message_id = l.message_id
        WHERE l.outcome <> 'ignored' ${name === "refused" ? "AND i.status = 'refused'" : ""} ORDER BY l.id DESC LIMIT ?`,
    )
    .all(LIST_MAX) as Array<{ id: number; at: string; outcome: string; sender_key: string; amount_units: string | null; status: string | null; chain: string | null; url: string | null }>;
  return rows.map((r) => ({ id: r.id, at: r.at, from: maskAddress(r.sender_key), amount: usdc(r.amount_units), result: RESULT[r.outcome] ?? (r.outcome === "unreadable" ? "Couldn't read it" : stampFor(r.status ?? "", r.chain).text), bad: false, url: r.url }));
}

/** Seconds since the inbox last looked for mail; null when it never has. */
export function inboxAge(db: DatabaseSync): number | null {
  const r = db.prepare("SELECT value FROM meta WHERE key = 'mail_last_visit'").get() as { value: string } | undefined;
  return r ? Math.max(0, Math.round((Date.now() - Date.parse(r.value)) / 1000)) : null;
}
