// Match an extracted invoice to the vault's payees. The supplier comes from the
// ON-CHAIN label of the destination ("ACME:Acme Supplies" → ACME), never from
// the email's sender name; the claimed name is only used when the destination
// is unknown (critic H2). suppliers.json holds names and domains, never addresses.
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../config.ts";
import { chainById, domainName } from "../cctp/chains.ts";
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

/** The built-in list, plus (when `added` is given) suppliers the owner added from the dashboard. */
export function loadSuppliers(file = path.join(ROOT, "fixtures/suppliers.json"), added?: string): Supplier[] {
  const base = JSON.parse(fs.readFileSync(file, "utf8")) as Supplier[];
  if (!added || !fs.existsSync(added)) return base;
  const out = base.map((s) => ({ ...s, names: [...s.names], domains: [...s.domains] }));
  for (const s of JSON.parse(fs.readFileSync(added, "utf8")) as Supplier[]) {
    const hit = out.find((o) => o.slug === s.slug);
    if (hit) hit.names.push(...s.names.filter((n) => !hit.names.includes(n)));
    else out.push({ slug: s.slug, names: [...s.names], domains: [...(s.domains ?? [])] });
  }
  return out;
}

/** Remember a supplier the owner added, so invoices naming them are recognised. Never stores addresses. */
export function rememberSupplier(added: string, slug: string, name: string): void {
  const list = fs.existsSync(added) ? (JSON.parse(fs.readFileSync(added, "utf8")) as Supplier[]) : [];
  const hit = list.find((s) => s.slug === slug);
  if (hit) {
    if (!hit.names.includes(name)) hit.names.push(name);
  } else list.push({ slug, names: [name], domains: [] });
  fs.writeFileSync(added, JSON.stringify(list, null, 2) + "\n", { mode: 0o600 });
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
  const c = chain ? chainById(chain) : null;
  if (c && isEvmAddress(payTo)) return { kind: "cctp", domain: c.domain, recipientHex: evmToBytes32Hex(payTo) };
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
export const shortDest = (d: Dest) => {
  const t = d.kind === "stellar" ? d.address : (bytes32HexToEvm(d.recipientHex) ?? d.recipientHex);
  return `${t.slice(0, 6)}…${t.slice(-4)}`;
};
const chainName = (d: Dest) => (d.kind === "stellar" ? "Stellar" : domainName(d.domain));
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
        ? `${slug} is normally paid to ${shortDest(same.dest)} on ${chainName(dest)}; this invoice asks for ${shortDest(dest)}.`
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
