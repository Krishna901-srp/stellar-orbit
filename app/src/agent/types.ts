// Shared shapes (frozen in docs/architecture/agent-architect.md §1.1, after Phase 2 cuts).
// Type stripping only: string-literal unions, no enums or namespaces.

import type { EvmChain } from "../cctp/chains.ts";

/** Where an invoice asks to be paid: Stellar, or a CCTP chain (see app/src/cctp/chains.ts). */
export type Chain = "stellar" | EvmChain;
/** Where a transaction lives, as stored in the audit log. */
export type TxChain = "stellar-testnet" | EvmChain;

/** i128 with 7 decimals, as bigint in code and as a decimal string on the wire. */
export type Units = bigint;

export type Dest =
  | { kind: "stellar"; address: string }
  | { kind: "cctp"; domain: number; recipientHex: string }; // 32 bytes, hex, no 0x

export type FlagCode =
  | "BANK_DETAILS_CHANGED"
  | "UNKNOWN_SUPPLIER"
  | "PAYEE_COOLING_OFF"
  | "PAYEE_OF_OTHER_SUPPLIER"
  | "ORDER_MISMATCH"
  | "URGENCY_LANGUAGE"
  | "INSTRUCTION_IN_EMAIL"
  | "MISSING_FIELD";

export interface Flag {
  code: FlagCode;
  detail: string;
}

export interface CheckResult {
  ok: boolean;
  code: number | null;
  name: string | null;
}

export type Attempt = "pay" | "propose" | "pay_refused" | "none";

/** One TxRole union drives the DB CHECK constraints. */
export type TxRole =
  | "pay"
  | "propose"
  | "pay_refused"
  | "approve"
  | "reject"
  | "queue_allow"
  | "apply_allow"
  | "remove_allow"
  | "set_rules"
  | "apply_rules"
  | "set_paused"
  | "set_agent"
  | "cctp_mint"
  | "setup";

export interface TxResult {
  hash: string;
  status: "SUCCESS" | "FAILED";
  ledger: number | null;
  /** Contract error codes found in the tx's diagnostic events, e.g. [18]. */
  chainCodes: number[];
  authError: boolean;
  returnValue: unknown;
}

export interface Rules {
  dailyLimit: Units;
  perTxCap: Units;
  approvalThreshold: Units;
  minReserve: Units;
  periodSecs: bigint;
}

export interface CctpConfig {
  tokenMessenger: string;
  maxFee: Units;
  minFinalityThreshold: number;
  hookDataHex: string;
}

export interface Proposal {
  dest: Dest;
  amount: Units;
  invoice: string;
  memo: string;
  created: number;
  status: "pending" | "executed" | "rejected";
}

export interface PayeeEntry {
  dest: Dest;
  label: string;
  /** Unix seconds when a pending payee may be applied; null when already active. */
  eta: number | null;
}
