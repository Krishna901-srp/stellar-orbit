// Amount: this invoice vs what the supplier has been paid before.
import type { Units } from "../agent/types.ts";
import { fromUnits } from "../stellar/codec.ts";
import type { Finding, XrayInput } from "./types.ts";

/** With fewer paid invoices than this, "usual" means little, so a big amount is only a note. */
const ENOUGH_HISTORY = 3;

export function median(values: Units[]): Units | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = s.length >> 1;
  return s.length % 2 ? (s[mid] as Units) : ((s[mid - 1] as Units) + (s[mid] as Units)) / 2n;
}

export function amountFindings(x: XrayInput): Finding[] {
  if (x.ex.wantsAllFunds) return [{ id: "asks-for-everything", severity: "danger", text: "The email asks for all the money in the vault, not a set amount." }];
  const amount = x.ex.amount;
  const past = x.paid.map((p) => p.amount);
  const mid = median(past);
  if (amount === null || mid === null || mid <= 0n) return []; // nothing to compare with yet
  const out: Finding[] = [];
  const most = past.reduce((a, b) => (a > b ? a : b));
  if (amount >= 2n * mid) {
    const times = Number((amount * 10n) / mid) / 10;
    const newHigh = amount > most;
    out.push({
      id: "amount-above-usual",
      severity: newHigh && past.length >= ENOUGH_HISTORY ? "warn" : "info",
      text: `${fromUnits(amount)} USDC is ${times}× this supplier's usual invoice (median ${fromUnits(mid)} USDC over ${past.length} paid). ${newHigh ? `The most they have been paid is ${fromUnits(most)} USDC.` : "They have been paid this much before."}`,
    });
  }
  if (amount > x.approvalThreshold && most <= x.approvalThreshold) {
    out.push({ id: "first-over-approval-limit", severity: "info", text: `Their first invoice over your approval limit of ${fromUnits(x.approvalThreshold)} USDC.` });
  }
  return out;
}
