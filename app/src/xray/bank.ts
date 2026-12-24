// Bank details: the account the email asks for vs the supplier's accounts in the vault.
import { domainName } from "../cctp/chains.ts";
import { labelName, labelSlug, shortDest } from "../agent/payees.ts";
import type { Dest } from "../agent/types.ts";
import { destKey } from "../stellar/codec.ts";
import type { Finding, XrayInput } from "./types.ts";

const chainOf = (d: Dest) => (d.kind === "stellar" ? "Stellar" : domainName(d.domain));

export function bankFindings(x: XrayInput): Finding[] {
  const { dest, slug } = x;
  if (!dest) return [];
  const key = destKey(dest);
  const hit = x.active.find((p) => destKey(p.dest) === key);
  if (hit) {
    const owner = labelSlug(hit.label);
    return slug && owner && owner !== slug
      ? [{ id: "account-of-other-supplier", severity: "danger", text: `This account belongs to ${labelName(hit.label)}, not to the supplier named in the email.` }]
      : [];
  }
  const asked = `${shortDest(dest)} on ${chainOf(dest)}`;
  const out: Finding[] = [];
  const known = slug ? x.active.filter((p) => labelSlug(p.label) === slug) : [];
  const same = known.find((p) => chainOf(p.dest) === chainOf(dest));
  if (same) {
    out.push({ id: "new-account", severity: "danger", text: `New bank details. The vault has ${shortDest(same.dest)} for this supplier on ${chainOf(dest)}; the email asks to pay ${shortDest(dest)}.` });
  } else if (known.length) {
    const chains = [...new Set(known.map((p) => chainOf(p.dest)))].join(", ");
    out.push({ id: "new-chain", severity: "danger", text: `New bank details on a different chain. The email asks for ${asked}; the vault has this supplier on ${chains}.` });
  } else {
    out.push({ id: "account-not-on-list", severity: "warn", text: `The email asks to pay ${asked}. That account is not on your supplier list.` });
  }
  if (x.pending.some((p) => destKey(p.dest) === key)) {
    out.push({ id: "account-cooling-off", severity: "warn", text: "That account was added recently and is still cooling off." });
  }
  return out;
}
