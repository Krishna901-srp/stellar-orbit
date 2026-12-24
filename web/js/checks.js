// Which of the vault's checks a payment passed, read from the vault's answer.
// The contract checks in a fixed order and stops at the first failure (check_rules in contracts/vault/src/lib.rs),
// so a refusal code also says what passed before it and what was never reached.

/** The vault's checks in the contract's order, with the error codes each one gives. */
export const CHECKS = [
  { label: "Payments are switched on", codes: [2] },
  { label: "The amount and invoice number are valid", codes: [3, 20] },
  { label: "This invoice was never paid before", codes: [18] },
  { label: "The account is on your approved list", codes: [4, 19] },
  { label: "Within the limit for one payment", codes: [5] },
  { label: "Within the limit for the day", codes: [6] },
  { label: "Leaves your reserve in the vault", codes: [7] },
  { label: "Small enough to pay without asking you", codes: [8] },
];

/**
 * code: null when the vault allowed the payment, else its error number (8: allowed, but only with your OK).
 * Returns null for a code outside this list: then nothing is claimed about the other checks.
 */
export function vaultChecks(code) {
  const stop = code === null ? CHECKS.length : CHECKS.findIndex((c) => c.codes.includes(code));
  if (stop < 0) return null;
  return CHECKS.map((c, i) => ({ label: c.label, state: i < stop ? "pass" : i > stop ? "skipped" : code === 8 ? "ask" : "fail" }));
}

/** The checks for one recorded attempt on a receipt, or null if the vault's answer isn't known. */
export function attemptChecks(a) {
  if (a.role === "pay" && a.status === "success") return vaultChecks(null);
  if (a.role === "propose" && ["awaiting_approval", "approved", "rejected", "success"].includes(a.status)) return vaultChecks(8);
  if (a.role === "pay_refused" && a.status === "failed" && typeof a.checkCode === "number") return vaultChecks(a.checkCode);
  return null;
}
