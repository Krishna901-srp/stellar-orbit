// The audit log's outside witness. The hash chain shows edits, but someone with
// the file could rewrite the whole log and recompute every hash. So the owner can
// put the latest entry's hash on Stellar, in a data entry on the owner's account:
// changing it needs the owner's key, and anyone can read it.
import type { AuditDb } from "../audit/db.ts";
import type { StellarClient } from "../stellar/tx.ts";

/** Name of the data entry on the owner's Stellar account. */
export const ANCHOR_NAME = "warden.audit";

export interface Anchor {
  seq: number;
  hash: string;
}

/** "v1:57:<hash, base64url>": fits the 64 bytes a Stellar data entry holds. */
export const encodeAnchor = (a: Anchor): string => `v1:${a.seq}:${Buffer.from(a.hash, "hex").toString("base64url")}`;

export function decodeAnchor(s: string): Anchor | null {
  const m = /^v1:([1-9]\d{0,14}):([A-Za-z0-9_-]{43})$/.exec(s);
  return m ? { seq: Number(m[1]), hash: Buffer.from(m[2] as string, "base64url").toString("hex") } : null;
}

/** The anchor on the owner's account; null when there is none. */
export async function readAnchor(client: StellarClient, account: string): Promise<Anchor | null> {
  const acct = await client.horizon.loadAccount(account).catch((e: unknown) => {
    if ((e as { response?: { status?: number } }).response?.status === 404) return null;
    throw e;
  });
  const raw = acct?.data_attr[ANCHOR_NAME];
  if (!raw) return null;
  const a = decodeAnchor(Buffer.from(raw, "base64").toString("utf8"));
  if (!a) throw new Error(`The "${ANCHOR_NAME}" entry on the owner's account is not one Warden wrote.`);
  return a;
}

export type AnchorStatus = "none" | "match" | "rewritten" | "shortened";

/** Does the log still contain the anchored entry, unchanged? */
export function compareAnchor(db: AuditDb, a: Anchor | null): AnchorStatus {
  if (!a) return "none";
  const r = db.db.prepare("SELECT hash FROM audit_log WHERE seq = ?").get(a.seq) as { hash: string } | undefined;
  return !r ? "shortened" : r.hash === a.hash ? "match" : "rewritten";
}
