// Reviewing a change before the owner signs it. The dashboard's forms and the AI
// assistant both end here, so both get exactly the same checks: amounts must be
// real numbers, the rules must fit together, and a supplier account must be a
// real address on a chain Warden can pay. Nothing here signs anything; the
// owner confirms a reviewed draft, and only then does Owner (owner.ts) sign.
import { StrKey } from "@stellar/stellar-sdk";
import { labelName, labelSlug, toDest } from "../agent/payees.ts";
import type { Chain, Dest, PayeeEntry, Rules, Units } from "../agent/types.ts";
import { CCTP_CHAINS, chainById, domainName } from "../cctp/chains.ts";
import { cleanEmail } from "../mail/confirm.ts";
import { bytes32HexToEvm, isEvmAddress } from "../cctp/evm.ts";
import { type Change, diffRules, type RuleField } from "../rules/parse.ts";
import { renderRules } from "../rules/render.ts";
import { destKey, fromUnits, toUnits } from "../stellar/codec.ts";
import { formatDuration } from "../stellar/errors.ts";

export const RULE_FIELDS: Record<RuleField, { label: string; help: string }> = {
  dailyLimit: { label: "Daily limit", help: "The most the vault pays out in one day, all payments together." },
  perTxCap: { label: "Largest single payment", help: "No one payment can be bigger than this, even with your OK." },
  approvalThreshold: { label: "Ask me above", help: "Payments above this wait for your OK on the Approvals page." },
  minReserve: { label: "Always keep", help: "The vault never lets its balance drop below this." },
};
export const FIELD_ORDER: RuleField[] = ["dailyLimit", "perTxCap", "approvalThreshold", "minReserve"];

export const SUPPLIER_CHAINS: ReadonlyArray<{ id: Chain; name: string }> = [{ id: "stellar", name: "Stellar" }, ...CCTP_CHAINS.map((c) => ({ id: c.id, name: c.name }))];

/** More than this is almost certainly a typo (an extra zero or three). */
const SANE_MAX = toUnits("1000000000");

export type RulesInput = Partial<Record<RuleField, string | null>>;

export interface RulesDraft {
  kind: "rules";
  base: Rules;
  next: Rules;
  changes: Change[];
  looser: boolean;
}
export interface AddSupplierDraft {
  kind: "add_supplier";
  name: string;
  slug: string;
  label: string;
  dest: Dest;
  chainName: string;
  address: string;
  /** Accounts this supplier already has: adding another is how "new bank details" fraud works. */
  existing: string[];
  /** Optional address on file, for confirming bank changes. */
  email: string | null;
}
export interface RemoveSupplierDraft {
  kind: "remove_supplier";
  name: string;
  dest: Dest;
  chainName: string;
  address: string;
  coolingOff: boolean;
}
/** Kept by Warden, not by the vault: where to ask "was this you?". */
export interface SupplierEmailDraft {
  kind: "supplier_email";
  slug: string;
  name: string;
  from: string | null;
  to: string | null;
}
export type Draft = RulesDraft | AddSupplierDraft | RemoveSupplierDraft | SupplierEmailDraft;
export type Checked<T> = { ok: true; draft: T } | { ok: false; errors: string[] };

const usdc = (f: RuleField, u: Units) => (f === "approvalThreshold" && u <= 1n ? "every payment" : `${fromUnits(u)} USDC`);

/** "$1,250.50 USDC" → units; null when it isn't an amount. */
export function parseAmount(raw: string): Units | null {
  const s = raw.trim().replace(/^\$\s*/, "").replace(/\s*(usdc|usd|dollars?)$/i, "").trim();
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,7})?$/.test(s)) return null;
  try {
    return toUnits(s);
  } catch {
    return null;
  }
}

export function rulesDraft(base: Rules, input: RulesInput): Checked<RulesDraft> {
  const c = checkRules(base, input);
  if (!c.ok) return c;
  const next = c.draft;
  const changes = diffRules(base, next);
  if (!changes.length) return { ok: false, errors: ["Nothing would change: the vault already enforces exactly these amounts."] };
  return { ok: true, draft: { kind: "rules", base, next, changes, looser: changes.some((c) => c.kind === "LOOSEN") } };
}

/** The amounts from a form, on top of `base`, checked the way the vault will check them. Used by the rules form and first-run setup. */
export function checkRules(base: Rules, input: RulesInput): Checked<Rules> {
  const errors: string[] = [];
  const next: Rules = { ...base };
  for (const f of FIELD_ORDER) {
    const v = input[f];
    if (v === undefined || v === null || String(v).trim() === "") continue;
    const u = parseAmount(String(v));
    if (u === null) errors.push(`${RULE_FIELDS[f].label}: "${String(v).slice(0, 40)}" isn't an amount. Write a number like 300 or 12.50.`);
    else if (u > SANE_MAX) errors.push(`${RULE_FIELDS[f].label}: ${fromUnits(u)} USDC is more than a billion. Check for an extra zero.`);
    else next[f] = u;
  }
  if (errors.length) return { ok: false, errors };
  if (next.dailyLimit <= 0n) errors.push("The daily limit must be more than 0.");
  if (next.perTxCap <= 0n) errors.push("The largest single payment must be more than 0.");
  if (next.approvalThreshold <= 0n) errors.push(`"Ask me above" must be more than 0.`);
  if (next.minReserve < 0n) errors.push(`"Always keep" can't be below 0.`);
  if (next.approvalThreshold > next.perTxCap) errors.push(`"Ask me above" (${fromUnits(next.approvalThreshold)}) can't be more than the largest single payment (${fromUnits(next.perTxCap)}), or nothing would ever ask you.`);
  if (next.perTxCap > next.dailyLimit) errors.push(`The largest single payment (${fromUnits(next.perTxCap)}) can't be more than the daily limit (${fromUnits(next.dailyLimit)}).`);
  if (errors.length) return { ok: false, errors };
  return { ok: true, draft: next };
}

function cleanName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const n = raw.replace(/\s+/g, " ").trim();
  return n.length >= 2 && n.length <= 60 && /^[\p{L}\p{N} &.,'()/-]+$/u.test(n) ? n : null;
}

function addressOk(chain: Chain, address: string): string | null {
  if (chain === "stellar") {
    if (StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address)) return null;
    return "That isn't a Stellar account address. It starts with G and is 56 characters long.";
  }
  if (!isEvmAddress(address)) return "That isn't an address on that chain. It starts with 0x and has 40 more letters and numbers.";
  if (/^0x0{40}$/i.test(address)) return "That is the empty (zero) address. Money sent there is lost.";
  return null;
}

const chainOfDest = (d: Dest) => (d.kind === "stellar" ? "Stellar" : domainName(d.domain));
const addressOfDest = (d: Dest) => (d.kind === "stellar" ? d.address : (bytes32HexToEvm(d.recipientHex) ?? d.recipientHex));

export function supplierDraft(input: { name?: unknown; chain?: unknown; address?: unknown; email?: unknown }, active: PayeeEntry[], cooling: PayeeEntry[]): Checked<AddSupplierDraft> {
  const errors: string[] = [];
  const name = cleanName(input.name);
  if (!name) errors.push("Give the supplier a name of 2 to 60 letters or numbers, like Acme Supplies.");
  const chain = typeof input.chain === "string" ? SUPPLIER_CHAINS.find((c) => c.id === input.chain)?.id : undefined;
  if (!chain) errors.push(`Pick the chain they are paid on: ${SUPPLIER_CHAINS.map((c) => c.name).join(", ")}.`);
  const address = typeof input.address === "string" ? input.address.trim() : "";
  if (!address) errors.push("Paste the account address the supplier gave you.");
  if (chain && address) {
    const bad = addressOk(chain, address);
    if (bad) errors.push(bad);
  }
  const wantsEmail = typeof input.email === "string" && input.email.trim() !== "";
  const email = wantsEmail ? cleanEmail(input.email) : null;
  if (wantsEmail && !email) errors.push("That isn't an email address. Write one like billing@supplier.com, or leave it empty.");
  if (errors.length || !name || !chain) return { ok: false, errors };
  const dest = toDest(address, chain);
  if (!dest) return { ok: false, errors: ["That address can't be paid on that chain."] };
  const key = destKey(dest);
  const onList = active.find((p) => destKey(p.dest) === key);
  if (onList) return { ok: false, errors: [`That account is already on your list, as ${labelName(onList.label)}.`] };
  const waiting = cooling.find((p) => destKey(p.dest) === key);
  if (waiting) return { ok: false, errors: [`That account was already added, as ${labelName(waiting.label)}, and is cooling off.`] };

  const all = [...active, ...cooling];
  const same = all.filter((p) => labelName(p.label).toLowerCase() === name.toLowerCase());
  let slug = (same[0] && labelSlug(same[0].label)) || name.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
  if (slug.length < 2) slug = "SUPPLIER";
  if (!same.length) {
    const taken = new Set(all.map((p) => labelSlug(p.label)));
    const root = slug.slice(0, 13);
    for (let i = 2; taken.has(slug); i++) slug = `${root}${i}`;
  }
  return {
    ok: true,
    draft: {
      kind: "add_supplier",
      name,
      slug,
      label: `${slug}:${name}`,
      dest,
      chainName: chain === "stellar" ? "Stellar" : (chainById(chain)?.name ?? chain),
      address,
      email,
      existing: same.map((p) => `${chainOfDest(p.dest)} ${addressOfDest(p.dest)}`),
    },
  };
}

export function supplierEmailDraft(input: { slug?: unknown; email?: unknown }, onFile: string | null, active: PayeeEntry[], cooling: PayeeEntry[]): Checked<SupplierEmailDraft> {
  const hit = [...active, ...cooling].find((p) => labelSlug(p.label) !== null && labelSlug(p.label) === input.slug);
  if (!hit) return { ok: false, errors: ["That supplier isn't on your list."] };
  const text = typeof input.email === "string" ? input.email.trim() : "";
  const to = text ? cleanEmail(text) : null;
  if (text && !to) return { ok: false, errors: ["That isn't an email address. Write one like billing@supplier.com, or leave it empty to remove it."] };
  if (to === onFile) return { ok: false, errors: ["Nothing would change."] };
  return { ok: true, draft: { kind: "supplier_email", slug: labelSlug(hit.label) as string, name: labelName(hit.label), from: onFile, to } };
}

export function removeDraft(dest: Dest, active: PayeeEntry[], cooling: PayeeEntry[]): Checked<RemoveSupplierDraft> {
  const key = destKey(dest);
  const a = active.find((p) => destKey(p.dest) === key);
  const c = cooling.find((p) => destKey(p.dest) === key);
  const hit = a ?? c;
  if (!hit) return { ok: false, errors: ["That account isn't on your list."] };
  return { ok: true, draft: { kind: "remove_supplier", name: labelName(hit.label), dest: hit.dest, chainName: chainOfDest(hit.dest), address: addressOfDest(hit.dest), coolingOff: !a } };
}

/**
 * What the owner reads before confirming: every line is plain words, nothing hidden.
 * `waiting`: another rule change is already cooling off. The vault keeps only one, so this one cancels it.
 */
export function describe(d: Draft, timelockSecs: number, waiting = false) {
  const wait = formatDuration(timelockSecs);
  if (d.kind === "rules") {
    // The contract takes the four rules as one change: anything looser holds back all of it.
    const mixed = d.looser && d.changes.some((c) => c.kind === "TIGHTEN");
    const warnings: string[] = [];
    if (d.looser) warnings.push("This loosens your rules. If you didn't mean to, don't confirm.");
    if (mixed) warnings.push("The stricter part waits too, because the vault takes this as one change. To make it stricter right away, do that on its own first.");
    if (waiting) warnings.push("Another rule change is already cooling off. Confirming this one cancels it.");
    return {
      kind: d.kind,
      title: "Change the spending rules",
      items: d.changes.map((c) => ({ label: RULE_FIELDS[c.field].label, from: usdc(c.field, c.from), to: usdc(c.field, c.to), effect: c.kind === "TIGHTEN" ? "stricter" : "looser" })),
      when: d.looser ? `Nothing changes yet. After a ${wait} cooling-off, you apply it on the Rules page.` : "Takes effect as soon as you confirm.",
      warnings,
      after: renderRules(d.next, timelockSecs).filter((l) => ["per_tx_cap", "daily_limit", "min_reserve", "approval"].includes(l.id)).map((l) => l.text),
      looser: d.looser,
    };
  }
  if (d.kind === "add_supplier") {
    return {
      kind: d.kind,
      title: `Add ${d.name} as a supplier`,
      items: [
        { label: "Name", from: null, to: d.name, effect: "new" },
        { label: "Chain", from: null, to: d.chainName, effect: "new" },
        { label: "Account", from: null, to: d.address, effect: "new" },
        ...(d.email ? [{ label: "Email on file", from: null, to: d.email, effect: "new" }] : []),
      ],
      when: `They can be paid after a ${wait} cooling-off. You can cancel any time before that.`,
      warnings: d.existing.length
        ? [`${d.name} already has an account on your list (${d.existing.join("; ")}). Adding another is exactly what a "our bank details changed" scam asks for. Check with them by phone first.`]
        : ["Check the address with the supplier through a channel you already trust, not just the email that sent it."],
      after: [],
      looser: true,
    };
  }
  if (d.kind === "supplier_email") {
    return {
      kind: d.kind,
      title: d.to ? `Email on file for ${d.name}` : `Remove the email on file for ${d.name}`,
      items: [{ label: "Email on file", from: d.from, to: d.to, effect: d.to ? "new" : "remove" }],
      when: "Takes effect as soon as you confirm. This is Warden's own record; nothing changes in the vault.",
      warnings: d.to ? ["Use an address from a contract or a phone call, never one from an email asking for a change. Whoever reads this mailbox can answer for the supplier.", "This is a test system: only use an address you control, never a real company's."] : [],
      after: [],
      looser: d.to !== null,
    };
  }
  return {
    kind: d.kind,
    title: d.coolingOff ? `Cancel the new account for ${d.name}` : `Remove ${d.name}'s account`,
    items: [
      { label: "Name", from: d.name, to: null, effect: "remove" },
      { label: "Account", from: `${d.chainName} ${d.address}`, to: null, effect: "remove" },
    ],
    when: "Takes effect as soon as you confirm. Invoices to this account will be refused.",
    warnings: [],
    after: [],
    looser: false,
  };
}
