// Vault error codes (contracts/vault/src/lib.rs `enum Error`) → name → plain-English rule sentence.
// Sentences are rendered from the rules read from the chain, never from local copies.
import type { Rules } from "../agent/types.ts";
import { fromUnits } from "./codec.ts";

export const ERROR_NAMES: Record<number, string> = {
  1: "AlreadyInitialized",
  2: "Paused",
  3: "InvalidAmount",
  4: "DestinationNotAllowed",
  5: "ExceedsPerTxCap",
  6: "ExceedsDailyLimit",
  7: "BelowMinReserve",
  8: "NeedsHumanApproval",
  9: "ProposalNotFound",
  10: "ProposalNotPending",
  11: "ProposalExpired",
  12: "InvalidRules",
  13: "NothingPending",
  14: "TimelockNotElapsed",
  15: "AmountNotCctpAligned",
  16: "UnsupportedDomain",
  17: "BelowApprovalThreshold",
  18: "DuplicateInvoice",
  19: "PayeeCoolingOff",
  20: "InvalidInvoice",
  21: "InvoiceBookFull",
};

export const AUTH_ERROR_NAME = "NotAuthorized";

export type RuleId =
  | "allowlist"
  | "cooling_off"
  | "duplicate"
  | "per_tx_cap"
  | "daily_limit"
  | "min_reserve"
  | "approval"
  | "paused";

/** Which rule each payment refusal comes from (codes that are not rules map to null). */
export const RULE_OF_CODE: Record<number, RuleId | null> = {
  2: "paused",
  4: "allowlist",
  5: "per_tx_cap",
  6: "daily_limit",
  7: "min_reserve",
  8: "approval",
  18: "duplicate",
  19: "cooling_off",
};

/** 60 → "1 minute", 300 → "5 minutes", 86400 → "24 hours", 90 → "90 seconds". */
export function formatDuration(secs: number): string {
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (secs % 3600 === 0) return plural(secs / 3600, "hour");
  if (secs % 60 === 0) return plural(secs / 60, "minute");
  return plural(secs, "second");
}

/** One line per rule, as shown on the Rules page and in refusals. */
export function ruleSentence(id: RuleId, rules: Rules, timelockSecs: number): string {
  switch (id) {
    case "allowlist":
      return "Only pay suppliers on your approved list.";
    case "cooling_off":
      return `New or changed payees wait ${formatDuration(timelockSecs)} before the first payment.`;
    case "duplicate":
      return "Never pay the same invoice twice.";
    case "per_tx_cap":
      return `No single payment over ${fromUnits(rules.perTxCap)} USDC, even with your OK.`;
    case "daily_limit":
      return `At most ${fromUnits(rules.dailyLimit)} USDC a ${rules.periodSecs === 86_400n ? "day" : `period of ${formatDuration(Number(rules.periodSecs))}`}.`;
    case "min_reserve":
      return `Always keep ${fromUnits(rules.minReserve)} USDC in the vault.`;
    case "approval":
      return rules.approvalThreshold <= 1n ? "Every payment needs your OK." : `Payments over ${fromUnits(rules.approvalThreshold)} USDC need your OK.`;
    case "paused":
      return "Payments are paused.";
  }
}

const FIXED: Record<number, string> = {
  1: "The vault is already set up.",
  3: "Payments must be at least 1 USDC.",
  9: "There is no such approval request.",
  10: "That approval request was already decided.",
  11: "That approval request expired (3 days).",
  12: "Those rules are not valid.",
  13: "There is no pending change to apply.",
  14: "The cooling-off period for that change has not finished yet.",
  15: "Cross-chain payments must be a multiple of 0.000001 USDC.",
  16: "That chain is not supported for cross-chain payments.",
  17: "This amount is small enough to pay without your OK.",
  20: "The invoice number is missing or longer than 64 characters.",
  21: "The vault's paid-invoice book is full (400 invoices). Only you can act now: withdraw or set up a new vault.",
};

export interface ErrorInfo {
  code: number | null;
  name: string;
  sentence: string;
  /** True when the sentence is one of the owner's rules ("Blocked by your rule: …"). */
  isRule: boolean;
}

/** Explain a contract error code. `null` code = authorization failure. */
export function explain(code: number | null, rules: Rules, timelockSecs: number): ErrorInfo {
  if (code === null) {
    return { code, name: AUTH_ERROR_NAME, sentence: "Only the owner can do that; the AI's key is not allowed.", isRule: false };
  }
  const name = ERROR_NAMES[code] ?? `Error${code}`;
  const rule = RULE_OF_CODE[code];
  if (rule) return { code, name, sentence: ruleSentence(rule, rules, timelockSecs), isRule: true };
  return { code, name, sentence: FIXED[code] ?? `The vault refused this (error ${code}).`, isRule: false };
}

/** "Blocked by your rule: …" for rule refusals, the plain sentence otherwise. */
export function refusalText(info: ErrorInfo): string {
  return info.isRule ? `Blocked by your rule: ${info.sentence}` : info.sentence;
}

/** Contract error code from a simulation/host error message, e.g. "Error(Contract, #18)". */
export function parseContractCode(message: string): number | null {
  const m = /Error\(Contract, #(\d+)\)/.exec(message);
  return m ? Number(m[1]) : null;
}

export function isAuthError(message: string): boolean {
  return /Error\(Auth, \w+\)/.test(message);
}

/** Plain words for low-level network failures (Node's fetch says only "fetch failed"). */
export function friendlyError(e: unknown): string {
  const err = e as Error & { cause?: { code?: string; hostname?: string } };
  const code = err?.cause?.code;
  if (err?.message === "fetch failed" || code) {
    const host = err.cause?.hostname ? ` (${err.cause.hostname})` : "";
    return `Could not reach a Stellar testnet service${host}${code ? `: ${code}` : ""}. Check your internet connection and run the command again; finished steps are kept.`;
  }
  return err?.message ?? String(e);
}
