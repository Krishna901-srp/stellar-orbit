// Runs every check and reads the supplier's history from Warden's own records.
import type { AuditDb } from "../audit/db.ts";
import type { Supplier } from "../agent/payees.ts";
import { amountFindings } from "./amount.ts";
import { bankFindings } from "./bank.ts";
import { invoiceNumberFindings } from "./invoice-number.ts";
import { pressureFindings } from "./pressure.ts";
import { emailAddress, senderFindings } from "./sender.ts";
import type { Finding, PastInvoice, Severity, XrayInput } from "./types.ts";

export type { Finding, Severity, XrayInput } from "./types.ts";

const ORDER: Record<Severity, number> = { danger: 0, warn: 1, info: 2 };

/** Every finding, most serious first. An empty list means nothing stood out. */
export function xray(x: XrayInput): Finding[] {
  return [...bankFindings(x), ...senderFindings(x), ...amountFindings(x), ...invoiceNumberFindings(x), ...pressureFindings(x)].sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
}

/** The part of the X-ray input that comes from the database and the supplier list. */
export function supplierHistory(
  db: AuditDb,
  suppliers: Supplier[],
  q: { slug: string | null; invoiceKey: string | null; from: string; messageId: string },
): Pick<XrayInput, "paid" | "senderSeen" | "ownDomains" | "allDomains"> & { paidBefore: boolean } {
  const rows = q.slug
    ? (db.db
        .prepare(
          `SELECT i.amount_units, i.invoice_no, m.sender FROM invoices i JOIN messages m ON m.id = i.message_id
            WHERE i.supplier_slug = ? AND i.status IN ('paid','bridging') AND i.amount_units IS NOT NULL AND i.message_id <> ?
            ORDER BY i.updated_at DESC LIMIT 50`,
        )
        .all(q.slug, q.messageId) as Array<{ amount_units: string; invoice_no: string | null; sender: string | null }>)
    : [];
  const senders = db.db.prepare("SELECT DISTINCT sender FROM messages WHERE id <> ? AND source <> 'trick' AND sender IS NOT NULL").all(q.messageId) as Array<{ sender: string }>;
  const dup = q.invoiceKey
    ? db.db.prepare("SELECT 1 FROM invoices WHERE invoice_key = ? AND status IN ('paid','bridging') AND message_id <> ? LIMIT 1").get(q.invoiceKey, q.messageId)
    : undefined;
  const me = emailAddress(q.from);
  return {
    paid: rows.map((r): PastInvoice => ({ amount: BigInt(r.amount_units), invoiceNo: r.invoice_no, sender: r.sender })),
    senderSeen: senders.some((s) => emailAddress(s.sender) === me),
    ownDomains: suppliers.find((s) => s.slug === q.slug)?.domains ?? [],
    allDomains: suppliers.flatMap((s) => s.domains),
    paidBefore: dup !== undefined,
  };
}
