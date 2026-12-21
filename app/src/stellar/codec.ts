// Soroban ScVal <-> TypeScript for the vault's types (contracts/vault/src/lib.rs).
// Structs are ScMaps with symbol keys in sorted order; enums are Vec[Symbol, ...fields].
import { Address, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { CctpConfig, Dest, PayeeEntry, Proposal, Rules, Units } from "../agent/types.ts";
import { domainName } from "../cctp/chains.ts";
import { bytes32HexToEvm } from "../cctp/evm.ts";

export const DECIMALS = 7;
export const ONE_USDC: Units = 10_000_000n;

// ---------------------------------------------------------------- amounts

/** "25", "4.94", "0.0000001" → units (7 decimals). Throws on more than 7 decimals or junk. */
export function toUnits(usdc: string): Units {
  const s = usdc.trim().replace(/,/g, "");
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(s);
  if (!m) throw new Error(`not a USDC amount: ${usdc}`);
  return BigInt(m[1] as string) * ONE_USDC + BigInt(((m[2] ?? "") + "0000000").slice(0, DECIMALS));
}

/** units → "25", "4.94" (no trailing zeros). */
export function fromUnits(units: Units): string {
  const neg = units < 0n;
  const u = neg ? -units : units;
  const whole = u / ONE_USDC;
  const frac = (u % ONE_USDC).toString().padStart(DECIMALS, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

// ---------------------------------------------------------------- primitives

export const str = (s: string): xdr.ScVal => nativeToScVal(s, { type: "string" });
export const i128 = (n: bigint): xdr.ScVal => nativeToScVal(n, { type: "i128" });
export const u32 = (n: number): xdr.ScVal => nativeToScVal(n, { type: "u32" });
export const u64 = (n: bigint | number): xdr.ScVal => nativeToScVal(BigInt(n), { type: "u64" });
export const bool = (b: boolean): xdr.ScVal => xdr.ScVal.scvBool(b);
export const addr = (a: string): xdr.ScVal => new Address(a).toScVal();
export const bytes = (hex: string): xdr.ScVal => xdr.ScVal.scvBytes(Buffer.from(hex, "hex"));
const sym = (s: string): xdr.ScVal => xdr.ScVal.scvSymbol(s);

/** A #[contracttype] struct: map entries sorted by field name. */
function struct(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  const keys = Object.keys(fields).sort();
  return xdr.ScVal.scvMap(keys.map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k] as xdr.ScVal })));
}

// SDK 17 decodes XDR into plain tagged objects: {type: "scvVec", vec: [...]},
// {type: "scvMap", map: [{key, val}]}, {type: "scvVoid"}. Structure is read
// through these helpers; leaf values go through scValToNative.
type Tagged = { type: string; vec?: xdr.ScVal[] | null; map?: Array<{ key: xdr.ScVal; val: xdr.ScVal }> | null };

export function isVoid(v: xdr.ScVal): boolean {
  return (v as unknown as Tagged).type === "scvVoid";
}

export function vecOf(v: xdr.ScVal): xdr.ScVal[] {
  const t = v as unknown as Tagged;
  if (t.type !== "scvVec") throw new Error(`expected a Vec, got ${t.type}`);
  return t.vec ?? [];
}

export function mapOf(v: xdr.ScVal): Array<{ key: xdr.ScVal; val: xdr.ScVal }> {
  const t = v as unknown as Tagged;
  if (t.type !== "scvMap") throw new Error(`expected a Map, got ${t.type}`);
  return t.map ?? [];
}

export function fieldsOf(v: xdr.ScVal): Map<string, xdr.ScVal> {
  const m = new Map<string, xdr.ScVal>();
  for (const e of mapOf(v)) m.set(String(scValToNative(e.key)), e.val);
  return m;
}

const hexOf = (v: xdr.ScVal): string => Buffer.from(scValToNative(v) as Uint8Array).toString("hex");

function need(m: Map<string, xdr.ScVal>, k: string): xdr.ScVal {
  const v = m.get(k);
  if (!v) throw new Error(`missing field ${k}`);
  return v;
}

export const native = <T = unknown>(v: xdr.ScVal): T => scValToNative(v) as T;

// ---------------------------------------------------------------- Destination

export function destToScVal(d: Dest): xdr.ScVal {
  if (d.kind === "stellar") return xdr.ScVal.scvVec([sym("Stellar"), addr(d.address)]);
  if (!/^[0-9a-f]{64}$/.test(d.recipientHex)) throw new Error("CCTP recipient must be 32 bytes of lower-case hex");
  return xdr.ScVal.scvVec([sym("Cctp"), u32(d.domain), bytes(d.recipientHex)]);
}

export function destFromScVal(v: xdr.ScVal): Dest {
  const [tagV, a, b] = vecOf(v);
  if (!tagV || !a) throw new Error("Destination is too short");
  const tag = String(scValToNative(tagV));
  if (tag === "Stellar") return { kind: "stellar", address: String(scValToNative(a)) };
  if (tag === "Cctp" && b) return { kind: "cctp", domain: Number(scValToNative(a)), recipientHex: hexOf(b) };
  throw new Error(`unknown Destination variant ${tag}`);
}

/** Stable text key for a destination (DB keys, maps): "stellar:G…" / "cctp:6:<hex>". */
export function destKey(d: Dest): string {
  return d.kind === "stellar" ? `stellar:${d.address}` : `cctp:${d.domain}:${d.recipientHex}`;
}

/** Human form: the G… address, or "0x… on Base Sepolia" (any CCTP chain). */
export function destText(d: Dest): string {
  if (d.kind === "stellar") return d.address;
  const evm = bytes32HexToEvm(d.recipientHex);
  const chain = domainName(d.domain);
  return `${evm ?? "0x" + d.recipientHex} on ${chain}`;
}

// ---------------------------------------------------------------- Rules / CctpConfig

export function rulesToScVal(r: Rules): xdr.ScVal {
  return struct({
    approval_threshold: i128(r.approvalThreshold),
    daily_limit: i128(r.dailyLimit),
    min_reserve: i128(r.minReserve),
    per_tx_cap: i128(r.perTxCap),
    period_secs: u64(r.periodSecs),
  });
}

export function rulesFromScVal(v: xdr.ScVal): Rules {
  const f = fieldsOf(v);
  return {
    approvalThreshold: native<bigint>(need(f, "approval_threshold")),
    dailyLimit: native<bigint>(need(f, "daily_limit")),
    minReserve: native<bigint>(need(f, "min_reserve")),
    perTxCap: native<bigint>(need(f, "per_tx_cap")),
    periodSecs: native<bigint>(need(f, "period_secs")),
  };
}

export function cctpToScVal(c: CctpConfig): xdr.ScVal {
  return struct({
    hook_data: bytes(c.hookDataHex),
    max_fee: i128(c.maxFee),
    min_finality_threshold: u32(c.minFinalityThreshold),
    token_messenger: addr(c.tokenMessenger),
  });
}

export function cctpFromScVal(v: xdr.ScVal): CctpConfig {
  const f = fieldsOf(v);
  return {
    hookDataHex: hexOf(need(f, "hook_data")),
    maxFee: native<bigint>(need(f, "max_fee")),
    minFinalityThreshold: Number(native(need(f, "min_finality_threshold"))),
    tokenMessenger: String(native(need(f, "token_messenger"))),
  };
}

// ---------------------------------------------------------------- Proposal / allow-list

const STATUS = ["pending", "executed", "rejected"] as const;

export function proposalFromScVal(v: xdr.ScVal): Proposal {
  const f = fieldsOf(v);
  // Status is a #[repr(u32)] contracttype enum: encoded as a u32.
  const status = STATUS[Number(native(need(f, "status")))];
  if (!status) throw new Error("unknown proposal status");
  return {
    dest: destFromScVal(need(f, "dest")),
    amount: native<bigint>(need(f, "amount")),
    invoice: native<string>(need(f, "invoice")),
    memo: native<string>(need(f, "memo")),
    created: Number(native<bigint>(need(f, "created"))),
    status,
  };
}

/** get_allowlist → Map<Destination, String>. */
export function allowlistFromScVal(v: xdr.ScVal): PayeeEntry[] {
  return mapOf(v).map((e) => ({ dest: destFromScVal(e.key), label: native<string>(e.val), eta: null }));
}

/** get_pending_allow → Map<Destination, (String, u64)>. */
export function pendingAllowFromScVal(v: xdr.ScVal): PayeeEntry[] {
  return mapOf(v).map((e) => {
    const [label, eta] = vecOf(e.val);
    if (!label || !eta) throw new Error("bad pending-allow entry");
    return { dest: destFromScVal(e.key), label: native<string>(label), eta: Number(native<bigint>(eta)) };
  });
}
