// Plain-English spending rules → the vault's Rules. No AI: every clause must be
// understood, or parsing fails (fail closed). Numbers and addresses come only
// from the text itself. Ported from spikes/agent-safety/src/rule-parser.js with
// the critic's fixes: wallets optional (H5), approval threshold never 0, only
// the chains Warden supports, and the app's own rendered sentences parse back.
import { StrKey } from "@stellar/stellar-sdk";
import type { Chain, Rules, Units } from "../agent/types.ts";
import { CCTP_CHAINS, chainById, chainInText } from "../cctp/chains.ts";
import { isEvmAddress } from "../cctp/evm.ts";
import { toUnits } from "../stellar/codec.ts";

export type RuleField = "dailyLimit" | "perTxCap" | "approvalThreshold" | "minReserve";

export interface PayeeLine {
  name: string;
  chain: Chain;
  address: string;
  from: string;
}

export interface ParsedRules {
  ok: boolean;
  rules: Rules | null;
  /** The clause each value came from, to quote back in refusals. */
  from: Partial<Record<RuleField, string>>;
  payees: PayeeLine[];
  /** "New payees wait N …" written by the user: checked against the vault, never set. */
  coolingOffClaimSecs: number | null;
  errors: string[];
  notes: string[];
}

const DAY = 86_400n;
const AMT = String.raw`\$?\s?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,7})?)\s*(k|thousand)?\s*(?:usdc|usd|dollars|bucks)?`;
const ADDR_RE = /\b(G[A-Z2-7]{55}|C[A-Z2-7]{55}|0x[0-9a-fA-F]{40})\b/g;
const APPROVAL = /\b(ok|okay|approv\w*|sign[- ]?off|my signature|confirm\w*|permission|ask(?:s)? me|check with me)\b/i;
const EVEN_WITH = /\beven\s+(with|if)\b/i;
const DAILY = /(\bper\s+day\b|\ba\s+day\b|\beach\s+day\b|\bevery\s+day\b|\/\s*day\b|\bdaily\b|\bin\s+24\s*h(?:ours?)?\b|\bper\s+24\s*h)/i;
const PER_TX = /\b(per|each|single|any one|one)\s+(payment|transfer|transaction|tx|bill|invoice|send)\b|\bper[- ]payment\b|\b(payments?|transfers?)\s+(can(?:not|'t)?|may not|must not|should not)\b/i;
const RESERVE = /\b(keep|leave|maintain|hold|reserve|never\s+(?:go|drop|fall|dip)\s+below|minimum\s+balance|at\s+least|floor)\b/i;
const ONLY = /\b(only|just|exclusively)\b.*\b(wallets?|addresses|address|recipients?|payees?|destinations?|accounts?|suppliers?|vendors?|list)\b|\bonly\s+(?:pay|send)\b/i;
const COOLING = /\b(new|changed|added)\b.*\b(payees?|suppliers?|wallets?|accounts?|addresses|bank details)\b.*\b(wait|cool(?:ing)?[- ]?off|delay|hold)\b/i;
const DURATION = /\b(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)\b/i;
const DUPLICATE = /\b(same|duplicate)\b.*\binvoices?\b|\binvoices?\b.*\b(twice|more than once|again)\b/i;
const EVERY_PAYMENT = /\b(every|all|each|any)\s+payments?\b/i;
const WORDNUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

function amount(str: string): string | null {
  const m = str.replace(ADDR_RE, " ").match(new RegExp(AMT, "i"));
  if (!m) return null;
  let n = (m[1] as string).replace(/,/g, "");
  if (m[2]) {
    // "2k" → 2000, exact integer math on the string
    const [w, f = ""] = n.split(".");
    n = String(BigInt(w as string) * 1000n + BigInt((f + "000").slice(0, 3)));
  }
  return n;
}

/** Split rules text into clauses. Never splits "…, even with your OK" off its rule. */
export function clauses(text: string): string[] {
  return text
    .split(/\n+|;|\.(?=\s|$)|,\s+(?:and\s+)?(?=[a-z])(?!even\b)|\s+and\s+(?=(?:only|always|never|anything|any|keep|max|no|payments?)\b)|\s+but\s+/i)
    .map((s) => s.trim().replace(/^[-*•]\s*/, ""))
    .filter(Boolean);
}

function durationSecs(c: string): number | null {
  const m = c.match(DURATION);
  if (!m) return null;
  const n = Number(m[1]);
  const u = (m[2] as string).toLowerCase();
  return u.startsWith("s") ? n : u.startsWith("m") ? n * 60 : u.startsWith("h") ? n * 3600 : n * 86_400;
}

function chainFor(address: string, clause: string): Chain | "unsupported" | null {
  if (/^[GC]/.test(address)) return "stellar";
  const named = chainInText(clause);
  if (named) return named.id;
  if (/\b(arbitrum|solana|bnb|bsc|tron)\b/i.test(clause)) return "unsupported";
  return null; // an EVM address with no chain named: ask, never guess
}

export function parseRules(text: string): ParsedRules {
  const found: Partial<Record<RuleField, { value: string; from: string }>> = {};
  const errors: string[] = [];
  const notes: string[] = [];
  const payees: PayeeLine[] = [];
  let expectWallets: number | null = null;
  let coolingOffClaimSecs: number | null = null;
  const set = (field: RuleField, value: string, from: string) => {
    const prev = found[field];
    if (prev && toUnits(prev.value) !== toUnits(value)) errors.push(`"${from}" and "${prev.from}" set the same rule to different amounts; please say it once.`);
    else found[field] = { value, from };
  };

  for (const c of clauses(text)) {
    const addrs = c.match(ADDR_RE);
    if (addrs) {
      for (const a of addrs) {
        const chain = chainFor(a, c);
        if (chain === null) {
          errors.push(`Wallet ${a.slice(0, 10)}…: which chain? Write e.g. "Acme on Base ${a.slice(0, 6)}…".`);
          continue;
        }
        if (chain === "unsupported") {
          errors.push(`Wallet ${a.slice(0, 10)}…: Warden pays on Stellar and on ${CCTP_CHAINS.map((x) => x.short).join(", ")} only.`);
          continue;
        }
        if (chain === "stellar" ? !StrKey.isValidEd25519PublicKey(a) && !StrKey.isValidContract(a) : !isEvmAddress(a)) {
          errors.push(`Wallet ${a.slice(0, 10)}… is not a valid ${chain === "stellar" ? "Stellar" : (chainById(chain)?.name ?? chain)} address (check for a typo).`);
          continue;
        }
        const name = c
          .replace(ADDR_RE, "")
          .replace(/\b(on|base|stellar|chain|wallet|address|account)\b|[:()\-–]/gi, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 40);
        if (!name) {
          errors.push(`Wallet ${a.slice(0, 10)}…: whose is it? Write the supplier's name before the address.`);
          continue;
        }
        payees.push({ name, chain, address: a, from: c });
      }
      continue;
    }
    if (COOLING.test(c)) {
      coolingOffClaimSecs = durationSecs(c);
      notes.push(`"${c}": the cooling-off is fixed when the vault is deployed; checked, not changed.`);
      continue;
    }
    if (DUPLICATE.test(c)) {
      notes.push(`"${c}": the vault always refuses a repeated invoice; nothing to set.`);
      continue;
    }
    const amt = amount(c);
    if (ONLY.test(c) && !/\$|usdc|usd|dollars|bucks/i.test(c)) {
      const m = c.match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i);
      if (m) expectWallets = WORDNUM[(m[1] as string).toLowerCase()] ?? Number(m[1]);
      notes.push(`"${c}": the vault only ever pays approved payees.`);
      continue;
    }
    if (amt === null) {
      if (APPROVAL.test(c) && EVERY_PAYMENT.test(c)) {
        set("approvalThreshold", "0.0000001", c); // the vault needs > 0; 1 unit = every payment
        continue;
      }
      errors.push(`I did not understand: "${c}"`);
      continue;
    }
    if (APPROVAL.test(c) && !EVEN_WITH.test(c)) set("approvalThreshold", amt, c);
    else if (DAILY.test(c)) set("dailyLimit", amt, c);
    else if (PER_TX.test(c) || EVEN_WITH.test(c)) set("perTxCap", amt, c);
    else if (RESERVE.test(c)) set("minReserve", amt, c);
    else errors.push(`I found an amount but not what it limits: "${c}"`);
  }

  if (expectWallets !== null && payees.length > 0 && expectWallets !== payees.length) {
    errors.push(`You said ${expectWallets} wallet(s) but I found ${payees.length} address(es).`);
  }
  if (!found.dailyLimit) errors.push('Missing a daily limit (e.g. "At most 500 USDC a day").');

  let rules: Rules | null = null;
  if (found.dailyLimit) {
    const daily = toUnits(found.dailyLimit.value);
    const cap: Units = found.perTxCap ? toUnits(found.perTxCap.value) : daily;
    const threshold: Units = found.approvalThreshold ? toUnits(found.approvalThreshold.value) : 1n;
    const reserve: Units = found.minReserve ? toUnits(found.minReserve.value) : 0n;
    if (!found.perTxCap) notes.push("DEFAULTED: no single-payment cap given, so it equals the daily limit.");
    if (!found.approvalThreshold) notes.push("DEFAULTED: no approval amount given, so EVERY payment needs your OK (strictest).");
    if (!found.minReserve) notes.push("DEFAULTED: no reserve given, so the vault may be emptied (WARNING).");
    if (daily <= 0n) errors.push("The daily limit must be more than 0.");
    if (cap > daily) errors.push(`A single payment (${found.perTxCap?.value}) cannot be more than the daily limit (${found.dailyLimit.value}).`);
    if (threshold <= 0n) errors.push("The approval amount must be more than 0 (say \"every payment needs my OK\" instead).");
    if (threshold > cap) errors.push(`The approval amount (${found.approvalThreshold?.value}) cannot be more than the single-payment cap; above the cap nothing can be paid at all.`);
    rules = { dailyLimit: daily, perTxCap: cap, approvalThreshold: threshold, minReserve: reserve, periodSecs: DAY };
  }
  const from = Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v.from])) as ParsedRules["from"];
  return { ok: errors.length === 0, rules: errors.length ? null : rules, from, payees, coolingOffClaimSecs, errors, notes };
}

export type Change = { field: RuleField; from: Units; to: Units; kind: "TIGHTEN" | "LOOSEN" };

/** Field-by-field difference. Any LOOSEN means the vault queues the change behind the cooling-off. */
export function diffRules(current: Rules, next: Rules): Change[] {
  const out: Change[] = [];
  const cmp = (field: RuleField, stricterWhenLower: boolean) => {
    const a = current[field];
    const b = next[field];
    if (a === b) return;
    const tighter = stricterWhenLower ? b < a : b > a;
    out.push({ field, from: a, to: b, kind: tighter ? "TIGHTEN" : "LOOSEN" });
  };
  cmp("dailyLimit", true);
  cmp("perTxCap", true);
  cmp("approvalThreshold", true);
  cmp("minReserve", false);
  return out;
}
