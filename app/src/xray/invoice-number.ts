// Invoice number: paid already, or far away from the supplier's other numbers.
import type { Finding, XrayInput } from "./types.ts";

const ENOUGH_HISTORY = 3;
const BIG_GAP = 1000;

/** The first run of digits: "INV-1001-R3" → 1001. */
export function invoiceSerial(no: string | null): number | null {
  const m = /\d+/.exec(no ?? "");
  return m && m[0].length <= 15 ? Number(m[0]) : null;
}

export function invoiceNumberFindings(x: XrayInput): Finding[] {
  const no = x.ex.invoiceNo;
  if (!no) return [];
  if (x.alreadyPaid) return [{ id: "already-paid", severity: "danger", text: `Invoice ${no} has already been paid.` }];
  const n = invoiceSerial(no);
  const past = x.paid.map((p) => invoiceSerial(p.invoiceNo)).filter((v): v is number => v !== null);
  if (n === null || past.length < ENOUGH_HISTORY) return [];
  const low = Math.min(...past);
  const high = Math.max(...past);
  const allowed = Math.max(BIG_GAP, 20 * (high - low));
  if (n <= high + allowed && n >= low - allowed) return [];
  return [{ id: "number-out-of-sequence", severity: "warn", text: `Invoice number ${n} is far from this supplier's others (${low === high ? low : `${low} to ${high}`}).` }];
}
