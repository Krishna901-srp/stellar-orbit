// Invoice X-ray: what is different about this invoice compared with what Warden
// already knows about the supplier. Findings explain; they never decide. The
// vault decides, whatever is written here.
import type { Extracted } from "../agent/extract.ts";
import type { Dest, PayeeEntry, Units } from "../agent/types.ts";

export type Severity = "info" | "warn" | "danger";

export interface Finding {
  id: string;
  severity: Severity;
  text: string;
}

/** One invoice Warden has already paid this supplier. */
export interface PastInvoice {
  amount: Units;
  invoiceNo: string | null;
  sender: string | null;
}

export interface XrayInput {
  ex: Extracted;
  from: string;
  replyTo: string | null;
  subject: string;
  body: string;
  /** The supplier this invoice was matched to, or null when it matches none. */
  slug: string | null;
  dest: Dest | null;
  active: PayeeEntry[];
  pending: PayeeEntry[];
  approvalThreshold: Units;
  /** This invoice number was already paid (from the vault, or Warden's own records). */
  alreadyPaid: boolean;
  /** Newest first. Paid invoices only: a refused scam must never teach Warden what is normal. */
  paid: PastInvoice[];
  /** Any earlier email from this exact address. */
  senderSeen: boolean;
  /** Domains on file for this supplier. */
  ownDomains: string[];
  /** Domains on file for every supplier (lookalikes are checked against all of them). */
  allDomains: string[];
}
