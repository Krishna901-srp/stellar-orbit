// Sender: who the email says it is from vs who normally writes for this supplier.
// A From line can be forged, so a clean result here proves nothing.
import { domainToUnicode } from "node:url";
import type { Finding, XrayInput } from "./types.ts";

/** Characters that pass for a plain letter at a glance. Small on purpose; written by hand. */
const CONFUSABLE: Record<string, string> = {
  "0": "o", "1": "l", "3": "e", "5": "s", "|": "l", i: "l", ı: "l",
  // Cyrillic
  а: "a", в: "b", с: "c", ԁ: "d", е: "e", һ: "h", і: "l", ј: "j", к: "k", ӏ: "l", м: "m", н: "h", о: "o", р: "p", ԛ: "q", ѕ: "s", т: "t", ѵ: "v", ԝ: "w", х: "x", у: "y",
  // Greek
  α: "a", ε: "e", ι: "l", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u", χ: "x",
};

/** Lower case, punycode decoded ("xn--…" to the letters people see). */
export const readable = (domain: string) => (domainToUnicode(domain.trim()) || domain.trim()).toLowerCase();

/** What a domain looks like: domains that look the same have the same skeleton. */
export function skeleton(domain: string): string {
  const plain = readable(domain).normalize("NFKD").replace(/\p{M}/gu, "");
  return [...plain].map((c) => CONFUSABLE[c] ?? c).join("").replace(/rn/g, "m").replace(/vv/g, "w");
}

export function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min((row[j] as number) + 1, (next[j - 1] as number) + 1, (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length] as number;
}

export const sameOrSubdomain = (domain: string, known: string) => domain === known || domain.endsWith(`.${known}`);

/** The known domain that `domain` imitates, or null. Very short names are too easy to match by chance. */
export function lookalikeOf(domain: string, known: string[]): string | null {
  const d = readable(domain);
  const list = known.map(readable);
  if (list.some((k) => sameOrSubdomain(d, k))) return null;
  return (
    list.find((k) => skeleton(k) === skeleton(d)) ??
    list.find((k) => (k.split(".")[0] as string).length >= 5 && editDistance(d, k) <= 2) ??
    null
  );
}

export function emailAddress(header: string): string {
  return (/<([^<>]+)>\s*$/.exec(header)?.[1] ?? header).trim().toLowerCase();
}

export const domainOf = (header: string): string | null => /@([^@\s>]+)$/.exec(emailAddress(header))?.[1] ?? null;

/** The domain most paid invoices came from (one odd email must not become "usual"). */
function mostUsed(domains: string[]): string | null {
  const n = new Map<string, number>();
  for (const d of domains) n.set(d, (n.get(d) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export function senderFindings(x: XrayInput): Finding[] {
  const out: Finding[] = [];
  const domain = domainOf(x.from);
  const learned = mostUsed(x.paid.flatMap((p) => (p.sender ? (domainOf(p.sender) ?? []) : [])));
  // Domains the owner put on file beat learned ones.
  const usual = x.ownDomains.length ? x.ownDomains : learned ? [learned] : [];

  if (domain) {
    const shown = readable(domain);
    const fake = lookalikeOf(domain, [...new Set([...usual, ...x.allDomains])]);
    if (fake) {
      out.push({ id: "lookalike-domain", severity: "danger", text: `The sender's domain ${shown} imitates ${fake}. They are not the same.` });
    } else {
      if (usual.length && !usual.some((u) => sameOrSubdomain(shown, readable(u)))) {
        out.push({ id: "different-domain", severity: "warn", text: `Sent from ${shown}. This supplier normally writes from ${usual.map(readable).join(" or ")}.` });
      }
      if (/[^\x00-\x7f]/.test(shown) && !usual.some((u) => readable(u) === shown)) {
        out.push({ id: "unusual-letters", severity: "warn", text: `The sender's domain ${shown} uses letters that can pass for ordinary ones.` });
      }
    }
  }
  if (x.replyTo && emailAddress(x.replyTo) !== emailAddress(x.from)) {
    const other = domainOf(x.replyTo) !== domain;
    out.push({ id: "reply-to-differs", severity: other ? "warn" : "info", text: `Replies would go to ${emailAddress(x.replyTo)}, not to the sender.` });
  }
  if (!x.senderSeen) out.push({ id: "first-time-sender", severity: "info", text: `First email from ${emailAddress(x.from)}.` });
  return out;
}
