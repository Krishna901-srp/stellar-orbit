// Abuse limits. Counted from the database, so a restart does not reset them.
import type { AuditDb } from "../audit/db.ts";
import type { MailConfig } from "../config.ts";
import { emailAddress } from "../xray/sender.ts";

/** One person, however they write their address: "Me+tag@X.com" and "me@x.com" are the same sender. */
export function senderKey(from: string): string {
  const [local = "", domain = ""] = emailAddress(from).split("@");
  return `${local.split("+")[0]}@${domain}`;
}

const HOUR = 3_600_000;
const since = (ms: number) => new Date(Date.now() - ms).toISOString();
const count = (db: AuditDb, sql: string, ...args: string[]) => (db.db.prepare(sql).get(...args) as { n: number }).n;
const HANDLED = "outcome IN ('reading','done','unreadable','error')";

export function overRate(db: AuditDb, sender: string, c: MailConfig): boolean {
  const from = since(HOUR);
  return (
    count(db, `SELECT COUNT(*) AS n FROM mail_log WHERE at > ? AND sender_key = ? AND ${HANDLED}`, from, sender) >= c.perSenderPerHour ||
    count(db, `SELECT COUNT(*) AS n FROM mail_log WHERE at > ? AND ${HANDLED}`, from) >= c.globalPerHour
  );
}

/** AI calls are counted per UTC day. */
export const overAiDay = (db: AuditDb, c: MailConfig) => count(db, "SELECT COUNT(*) AS n FROM mail_log WHERE ai = 1 AND at >= ?", new Date().toISOString().slice(0, 10)) >= c.aiPerDay;

export const overProofs = (db: AuditDb, c: MailConfig) =>
  count(
    db,
    `SELECT COUNT(*) AS n FROM chain_txs t JOIN actions a ON a.id = t.action_id JOIN invoices i ON i.id = a.invoice_id JOIN messages m ON m.id = i.message_id
      WHERE t.role = 'pay_refused' AND m.source = 'email' AND t.at > ?`,
    since(HOUR),
  ) >= c.proofsPerHour;
