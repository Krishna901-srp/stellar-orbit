// EVM address helpers for CCTP payees (Base Sepolia). No EVM key is ever stored.
import crypto from "node:crypto";
import { keccak_256 } from "@noble/hashes/sha3.js";

/** EIP-55 checksum form of a 20-byte hex address. */
export function toChecksumAddress(addr: string): string {
  const hex = addr.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(hex)) throw new Error(`not a 20-byte hex address: ${addr}`);
  const hash = Buffer.from(keccak_256(new TextEncoder().encode(hex))).toString("hex");
  let out = "0x";
  for (let i = 0; i < 40; i++) {
    const c = hex[i] as string;
    out += parseInt(hash[i] as string, 16) >= 8 ? c.toUpperCase() : c;
  }
  return out;
}

/** True for a 0x address whose mixed case is a valid EIP-55 checksum (all-lower/all-upper also accepted). */
export function isEvmAddress(addr: string): boolean {
  if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) return false;
  const body = addr.slice(2);
  if (body === body.toLowerCase() || body === body.toUpperCase()) return true;
  return toChecksumAddress(addr) === addr;
}

/** CCTP mint recipient: 12 zero bytes + the 20-byte address, as 64 hex chars. */
export function evmToBytes32Hex(addr: string): string {
  if (!isEvmAddress(addr)) throw new Error(`invalid EVM address: ${addr}`);
  return "0".repeat(24) + addr.slice(2).toLowerCase();
}

/** Back from a 32-byte recipient to a checksummed address (null if not a left-padded EVM address). */
export function bytes32HexToEvm(hex: string): string | null {
  const h = hex.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(h) || !h.startsWith("0".repeat(24))) return null;
  return toChecksumAddress(h.slice(24));
}

/** A fresh receive-only address for the demo supplier; its private key is never kept. */
export function randomEvmAddress(): string {
  return toChecksumAddress(crypto.randomBytes(20).toString("hex"));
}

/**
 * Amount to burn so the supplier receives `net` in full: add Circle's max_fee,
 * then round up to a multiple of 10 units (CCTP burns 6-decimal amounts).
 */
export function grossUpForCctp(net: bigint, maxFee: bigint): bigint {
  const gross = net + maxFee;
  return ((gross + 9n) / 10n) * 10n;
}
