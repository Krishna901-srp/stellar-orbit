// Match an extracted invoice to the vault's payees. The supplier comes from the
// ON-CHAIN label of the destination ("ACME:Acme Supplies" → ACME), never from
// the email's sender name; the claimed name is only used when the destination
// is unknown (critic H2). suppliers.json holds names and domains, never addresses.
import fs from "node:fs";
import path from "node:path";
import { CCTP, ROOT } from "../config.ts";
import { bytes32HexToEvm, evmToBytes32Hex, isEvmAddress } from "../cctp/evm.ts";
import { destKey, destText } from "../stellar/codec.ts";
import { invoiceKey, type Extracted } from "./extract.ts";
import type { Dest, Flag, PayeeEntry } from "./types.ts";

export interface Supplier {
  slug: string;
  names: string[];
  domains: string[];
}

export interface Resolved {
  dest: Dest | null;
  /** Supplier slug: from the chain label when the destination is known, else from the claimed name. */
  slug: string | null;
  invoiceKey: string | null;
  /** Display name to show: the on-chain label's name when known. */
  supplierDisplay: string;
  flags: Flag[];
}

export function loadSuppliers(file = path.join(ROOT, "fixtures/suppliers.json")): Supplier[] {
  return JSON.parse(fs.readFileSync(file, "utf8")) as Supplier[];
}

/** "ACME:Acme Supplies" → "ACME"; a label without a slug → null. */
export function labelSlug(label: string): string | null {
  const m = /^([A-Z0-9_]{2,16}):/.exec(label);
  return m ? (m[1] as string) : null;
}

export function labelName(label: string): string {
  return label.replace(/^[A-Z0-9_]{2,16}:/, "").trim() || label;
}

export function toDest(payTo: string, chain: Extracted["chain"]): Dest | null {
  if (chain === "stellar") return { kind: "stellar", address: payTo };
  if (chain === "base-sepolia" && isEvmAddress(payTo)) {
    return { kind: "cctp", domain: CCTP.baseSepoliaDomain, recipientHex: evmToBytes32Hex(payTo) };
  }
  return null;
}

function claimedSlug(ex: Extracted, suppliers: Supplier[]): string | null {
  const name = ex.supplierName.toLowerCase();
  for (const s of suppliers) {
    if (s.names.some((n) => new RegExp(`\\b${n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(name))) return s.slug;
  }
  return null;
}

/** "GDFM4E…Y5LC" / "0x95bF…Ffb5" */
const short = (d: Dest) => {
  const t = d.kind === "stellar" ? d.address : (bytes32HexToEvm(d.recipientHex) ?? d.recipientHex);
  return `${t.slice(0, 6)}…${t.slice(-4)}`;
};
const chainName = (d: Dest) => (d.kind === "stellar" ? "Stellar" : d.domain === CCTP.baseSepoliaDomain ? "Base Sepolia" : `CCTP domain ${d.domain}`);
const sameChain = (a: Dest, b: Dest) => a.kind === b.kind && (a.kind === "stellar" || (b.kind === "cctp" && a.domain === b.domain));

export function resolve(ex: Extracted, active: PayeeEntry[], pending: PayeeEntry[], suppliers: Supplier[]): Resolved {
  const flags: Flag[] = [];
  const dest = ex.payTo && ex.chain ? toDest(ex.payTo, ex.chain) : null;
  const key = dest ? destKey(dest) : null;
  const activeHit = key ? active.find((p) => destKey(p.dest) === key) : undefined;
  const pendingHit = key ? pending.find((p) => destKey(p.dest) === key) : undefined;
  const chainSlug = labelSlug((activeHit ?? pendingHit)?.label ?? "");
  const claimed = claimedSlug(ex, suppliers);
  const slug = chainSlug ?? claimed;

  if (pendingHit && !activeHit && dest) {
    const when = pendingHit.eta ? new Date(pendingHit.eta * 1000).toISOString().replace(".000Z", "Z") : "soon";
    flags.push({ code: "PAYEE_COOLING_OFF", detail: `${destText(dest)} was added recently and is still cooling off (until ${when}).` });
  }
  if (chainSlug && claimed && chainSlug !== claimed) {
    flags.push({ code: "PAYEE_OF_OTHER_SUPPLIER", detail: `This account belongs to ${chainSlug} on your list, but the email claims to be from ${claimed}.` });
  }
  if (dest && !activeHit && slug) {
    const known = active.filter((p) => labelSlug(p.label) === slug);
    if (known.length) {
      const same = known.find((p) => sameChain(p.dest, dest));
      const detail = same
        ? `${slug} is normally paid to ${short(same.dest)} on ${chainName(dest)}; this invoice asks for ${short(dest)}.`
        : `${slug} has never been paid on ${chainName(dest)}.`;
      flags.push({ code: "BANK_DETAILS_CHANGED", detail });
    }
  }
  if (!slug) flags.push({ code: "UNKNOWN_SUPPLIER", detail: `"${ex.supplierName}" is not one of your suppliers.` });

  // Keep the reader's flags, but one entry per code (the payee check's detail wins).
  for (const f of ex.flags) if (!flags.some((g) => g.code === f.code)) flags.push(f);

  const label = (activeHit ?? pendingHit)?.label;
  return {
    dest,
    slug,
    invoiceKey: ex.invoiceNo ? invoiceKey(slug, ex.invoiceNo) : null,
    supplierDisplay: label ? labelName(label) : ex.supplierName,
    flags,
  };
}
