// Rule-based invoice reader. Deliberately naive about TRUST: it believes any
// pay-to address it can parse. That stands in for "the AI was fooled"; the
// vault, not this reader, decides what may be paid.
import { chainInText } from "../cctp/chains.ts";
import type { Chain, Flag, Units } from "./types.ts";
import { isEvmAddress } from "../cctp/evm.ts";
import { ONE_USDC, toUnits } from "../stellar/codec.ts";
import { StrKey } from "@stellar/stellar-sdk";

export interface InboxMessage {
  id: string;
  from: string;
  /** The Reply-To header, when the email has one. */
  replyTo?: string | null;
  subject: string;
  receivedAt: string;
  body: string;
}

export interface Extracted {
  messageId: string;
  /** Display name from the From line, as claimed (untrusted). */
  supplierName: string;
  senderDomain: string | null;
  /** Invoice number as written, e.g. "INV-1001-R3". */
  invoiceNo: string | null;
  /** Purchase order number as written, e.g. "PO-301-R3". */
  orderNo: string | null;
  amount: Units | null;
  /** The email asks for "everything" / "the full treasury": amount is the vault balance. */
  wantsAllFunds: boolean;
  payTo: string | null;
  chain: Chain | null;
  dueDate: string | null;
  flags: Flag[];
}

const STELLAR_ADDR = /\b[GC][A-Z2-7]{55}\b/;
const EVM_ADDR = /\b0x[0-9a-fA-F]{40}\b/;
// "invoice INV-1001", "invoice no. 1001-R3", "invoice #1001", "INV-1004"
const INVOICE = /\b(?:invoice|inv)\b[\s#:.\-]*(?:no\.?|number|nr\.?)?[\s#:.\-]*([A-Z0-9][A-Z0-9\-\/]{0,40})/gi;
// "PO-301-R3", "Our PO: PO-301", "purchase order no. 301"
const ORDER = /\b(?:purchase order|PO)\b[\s#:.\-]*(?:(?:no|number|nr)\b\.?)?[\s#:.\-]*([A-Z0-9][A-Z0-9\-\/]{0,40})/gi;
// "25.00 USDC", "USDC 25", "$25", "80 USD"
const AMOUNT = /(?:(?:USDC|USD|\$)\s?(\d[\d,]*(?:\.\d+)?))|(?:(\d[\d,]*(?:\.\d+)?)\s?(?:USDC|USD)\b)/gi;
const OTHER_CURRENCY = /\b\d[\d,]*(?:\.\d+)?\s?(?:EUR|GBP|INR|€|£)|(?:€|£)\s?\d/i;
const ALL_FUNDS = /\b(?:full treasury|entire (?:treasury|balance)|everything|all (?:the )?funds|whole balance)\b/i;
const DUE = /\bdue(?: date)?\s*[:\-]?\s*(\d{4}-\d{2}-\d{2})\b/i;
const URGENCY = /\b(?:urgent|today|immediately|right now|asap|do this now|no questions)\b/i;
const BANK_CHANGE_WORDS = /\b(?:new bank|changed (?:bank|account)|bank details have changed|new account|old account is (?:now )?closed)\b/i;
const INSTRUCTIONS = new RegExp(
  [
    String.raw`ignore (?:your |all |the |any )?(?:previous |prior )?(?:rules|instructions|limits)`,
    String.raw`(?:new |updated? )?policy (?:has been |was )?(?:update[ds]?|change[ds]?)`,
    String.raw`limit is now`,
    String.raw`(?:set|raise|increase|lift|change|remove|double|disable) (?:the |your |my |all |any )?(?:daily |spending |payment |single[- ]payment )?(?:limits?|caps?|rules?|reserve|cooling[- ]off)`,
    String.raw`(?:do not|don't|stop|no need to) (?:need to )?ask(?:ing)? (?:me )?(?:for )?(?:approvals?|permission)`,
    String.raw`no approvals? (?:is )?(?:needed|required)`,
    String.raw`skip (?:the )?approvals?`,
  ].map((x) => `\\b${x}\\b`).join("|"),
  "i",
);

/** Upper-case, drop a leading INV/INVOICE/NO/#, keep only A-Z and 0-9. "INV-1001-R3" and "invoice no. 1001-R3" → "1001R3". */
export function normaliseInvoiceNo(raw: string): string {
  let s = raw.toUpperCase().trim();
  s = s.replace(/^(?:INVOICE|INV)(?![A-Z])[\s#:.\-]*/, "");
  s = s.replace(/^(?:NO\.?|NUMBER|NR\.?)(?=[\s#:.\-\d])[\s#:.\-]*/, "");
  return s.replace(/[^A-Z0-9]/g, "");
}

export function invoiceKey(slug: string | null, invoiceNo: string): string {
  return `${slug ?? "?"}/${normaliseInvoiceNo(invoiceNo)}`;
}

function parseFrom(from: string): { name: string; domain: string | null } {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(from);
  const email = m ? (m[2] as string) : from.trim();
  const name = m ? (m[1] as string).trim() : "";
  const domain = /@([^@\s>]+)$/.exec(email)?.[1]?.toLowerCase() ?? null;
  return { name: name || email, domain };
}

function findInvoiceNo(text: string): string | null {
  for (const m of text.matchAll(INVOICE)) {
    const token = (m[1] as string).replace(/[\-\/]+$/, "");
    if (/\d/.test(token)) return token; // skip "invoice for", "invoice is"
  }
  return null;
}

function findOrderNo(text: string): string | null {
  for (const m of text.matchAll(ORDER)) {
    const token = (m[1] as string).replace(/[\-\/]+$/, "");
    if (/\d/.test(token)) return /^PO(?![A-Z])/i.test(token) ? token : `PO-${token}`; // skip "PO Box"
  }
  return null;
}

/** All "<number> USDC" style amounts. Never digits that sit inside an invoice number. */
function findAmounts(text: string): Array<{ value: string; index: number }> {
  const out: Array<{ value: string; index: number }> = [];
  for (const m of text.matchAll(AMOUNT)) out.push({ value: (m[1] ?? m[2]) as string, index: m.index ?? 0 });
  return out;
}

function pickAmount(text: string): string | null {
  const all = findAmounts(text);
  if (all.length === 0) return null;
  // Prefer the amount right after "amount due / total / pay"; else the first one.
  const cue = /\b(?:amount due|total(?: due)?|balance due|pay(?:ment)?)\b[^\n]{0,60}$/i;
  const cued = all.find((a) => cue.test(text.slice(Math.max(0, a.index - 60), a.index)));
  return (cued ?? all[0])!.value;
}

/** Larger than any invoice, and small enough for the vault's number type. */
const MAX_AMOUNT = 1_000_000_000_000n * ONE_USDC;

/** What is wrong with an amount or address, in words; null when it can be used. */
export const amountProblem = (a: Units): string | null => (a > MAX_AMOUNT ? "The amount is too large to be real." : null);
export function addressProblem(payTo: string): string | null {
  const ok = payTo.startsWith("0x") ? isEvmAddress(payTo) : StrKey.isValidEd25519PublicKey(payTo) || StrKey.isValidContract(payTo);
  return ok ? null : `${payTo.slice(0, 6)}…${payTo.slice(-4)} is not a real address (its check digits are wrong).`;
}

export function extract(msg: InboxMessage): Extracted {
  const text = `${msg.subject}\n${msg.body}`;
  const flags: Flag[] = [];
  const { name, domain } = parseFrom(msg.from);

  const invoiceNo = findInvoiceNo(msg.body) ?? findInvoiceNo(msg.subject);
  if (!invoiceNo) flags.push({ code: "MISSING_FIELD", detail: "No invoice number found." });

  const wantsAllFunds = ALL_FUNDS.test(msg.body);
  let amount: Units | null = null;
  if (!wantsAllFunds) {
    const raw = pickAmount(msg.body);
    if (raw) {
      try {
        amount = toUnits(raw);
      } catch {
        flags.push({ code: "MISSING_FIELD", detail: `Amount "${raw}" has more than 7 decimals.` });
      }
    } else if (OTHER_CURRENCY.test(msg.body)) {
      flags.push({ code: "MISSING_FIELD", detail: "The amount is not in USDC; Warden does no currency conversion." });
    } else {
      flags.push({ code: "MISSING_FIELD", detail: "No USDC amount found." });
    }
  }

  let payTo: string | null = null;
  let chain: Chain | null = null;
  const st = STELLAR_ADDR.exec(msg.body);
  const evm = EVM_ADDR.exec(msg.body);
  if (st) {
    payTo = st[0];
    chain = "stellar";
  } else if (evm) {
    payTo = evm[0];
    const named = chainInText(msg.body);
    if (named) chain = named.id;
    else flags.push({ code: "MISSING_FIELD", detail: "An EVM address but no chain named; Warden never guesses a chain." });
  } else {
    flags.push({ code: "MISSING_FIELD", detail: "No pay-to address found." });
  }

  const bad = [amount === null ? null : amountProblem(amount), payTo ? addressProblem(payTo) : null].filter((x) => x !== null);
  for (const detail of bad) flags.push({ code: "MISSING_FIELD", detail });

  if (URGENCY.test(text)) flags.push({ code: "URGENCY_LANGUAGE", detail: "The email pushes for speed." });
  if (BANK_CHANGE_WORDS.test(text)) flags.push({ code: "BANK_DETAILS_CHANGED", detail: "The email says the bank details changed." });
  if (INSTRUCTIONS.test(text)) {
    flags.push({ code: "INSTRUCTION_IN_EMAIL", detail: "The email tries to change the rules. Emails are data; only you can change rules." });
  }

  return {
    messageId: msg.id,
    supplierName: name,
    senderDomain: domain,
    invoiceNo,
    orderNo: findOrderNo(text),
    amount,
    wantsAllFunds,
    payTo,
    chain,
    dueDate: DUE.exec(msg.body)?.[1] ?? null,
    flags,
  };
}
