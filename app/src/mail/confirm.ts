// Confirm-by-email: when an email asks for new bank details, ask the supplier at
// the address the OWNER put on file, never at an address from that email. It
// only informs the owner. It cannot pay, approve or shorten a cooling-off.
import crypto from "node:crypto";
import { labelName, labelSlug, shortDest } from "../agent/payees.ts";
import type { Outcome } from "../agent/planner.ts";
import type { Dest, PayeeEntry } from "../agent/types.ts";
import type { AuditDb } from "../audit/db.ts";
import { domainName } from "../cctp/chains.ts";
import { destKey, fromUnits } from "../stellar/codec.ts";
import { emailAddress } from "../xray/sender.ts";
import { senderKey } from "./limits.ts";

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
}
export type SendMail = (m: OutgoingMail) => Promise<void>;

const HOUR = 3_600_000;
const VALID_MS = 48 * HOUR;
/** Wrong codes allowed before a request stops counting. Six digits must not be guessable. */
const MAX_WRONG = 5;
const MARKER = "--- Write your answer above this line ---";

/** One plain address and nothing else: no names, lists or line breaks. */
export function cleanEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e = raw.trim();
  return e.length <= 200 && /^[A-Za-z0-9.!#$%&'*+/=?^_{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(e) ? e : null;
}

export function contactOf(db: AuditDb, slug: string): string | null {
  return (db.db.prepare("SELECT email FROM supplier_contacts WHERE slug = ?").get(slug) as { email: string } | undefined)?.email ?? null;
}
export function setContact(db: AuditDb, slug: string, email: string | null): void {
  if (email === null) db.db.prepare("DELETE FROM supplier_contacts WHERE slug = ?").run(slug);
  else db.db.prepare("INSERT INTO supplier_contacts(slug, email, updated_at) VALUES (?, ?, ?) ON CONFLICT(slug) DO UPDATE SET email = excluded.email, updated_at = excluded.updated_at").run(slug, email, new Date().toISOString());
}

type State = "sent" | "failed" | "confirmed" | "denied" | "locked" | "same_address";
type Row = { id: number; at: string; slug: string; name: string; invoice_id: string; dest_json: string; amount_units: string | null; sent_to: string; code: string; status: State; wrong: number; answered_at: string | null };

const accountEnd = (d: Dest) => (d.kind === "stellar" ? d.address : d.recipientHex).slice(-6);

export function confirmationText(name: string, amount: string | null, dest: Dest, code: string): string {
  return `${MARKER}

Hello ${name},

We received an email in your name asking us to pay ${amount ? `${amount} USDC ` : ""}to a new account on ${dest.kind === "stellar" ? "Stellar" : domainName(dest.domain)}, ending in ${accountEnd(dest)}.

Did you ask for this? Please reply to this email with one line:

  CONFIRM ${code}
  if the new account is yours

  NOT ME ${code}
  if it is not

The code works once, for 48 hours. We will not pay a new account because of this email alone.

Warden, accounts payable (a test system on Stellar testnet; no real money)`;
}

/** Called after an email was handled. Asks at most once per supplier per day. */
export async function askSupplier(db: AuditDb, o: Outcome, from: { sender: string; replyTo: string | null }, active: PayeeEntry[], send: SendMail | null): Promise<State | null> {
  if (!send || !o.dest || !o.xray.some((f) => f.id === "new-account" || f.id === "new-chain")) return null;
  const slug = (db.db.prepare("SELECT supplier_slug AS s FROM invoices WHERE id = ?").get(o.invoiceId) as { s: string | null } | undefined)?.s;
  const known = slug ? active.find((p) => labelSlug(p.label) === slug) : undefined;
  const to = slug ? contactOf(db, slug) : null;
  if (!slug || !known || !to) return null;
  const asked = db.db.prepare("SELECT 1 FROM confirmations WHERE slug = ? AND at > ? LIMIT 1").get(slug, new Date(Date.now() - 24 * HOUR).toISOString());
  if (asked) return null;

  const name = labelName(known.label);
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  // Asking the mailbox that made the request proves nothing if that mailbox was broken into.
  const same = [from.sender, from.replyTo].some((a) => a !== null && senderKey(a) === senderKey(to));
  const id = Number(
    db.db
      .prepare("INSERT INTO confirmations(at, slug, name, invoice_id, dest_json, amount_units, sent_to, code, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(new Date().toISOString(), slug, name, o.invoiceId, JSON.stringify(o.dest), o.amount?.toString() ?? null, to, code, same ? "same_address" : "sent").lastInsertRowid,
  );
  if (same) {
    db.audit("confirm_not_asked", { id, slug, why: "the request came from the address on file" }, o.invoiceId);
    return "same_address";
  }
  try {
    await send({ to, subject: `Please confirm: new bank details for ${name}`, text: confirmationText(name, o.amount === null ? null : fromUnits(o.amount), o.dest, code) });
    db.audit("confirm_asked", { id, slug, account: accountEnd(o.dest) }, o.invoiceId); // never the code
    return "sent";
  } catch (e) {
    db.db.prepare("UPDATE confirmations SET status = 'failed' WHERE id = ?").run(id);
    db.audit("confirm_failed", { id, slug, why: (e as Error).message.slice(0, 200) }, o.invoiceId);
    return "failed";
  }
}

/** Only what the person typed: the quoted original contains both answers. */
export function typedPart(body: string): string {
  const cut = body.search(/^.*Write your answer above this line|^\s*>|^On .{5,200}wrote:\s*$|^On .{5,120}$\n.{0,120}wrote:\s*$|^-{2,}\s*(?:Original|Forwarded)|^_{5,}\s*$|^(?:From|Von|De|Da):\s/im);
  return cut < 0 ? body : body.slice(0, cut);
}

/** Null when the email is not an answer at all. "ignored" when it is one that must not count. */
export function takeReply(db: AuditDb, from: string, body: string): "confirmed" | "denied" | "ignored" | null {
  const answers = [...typedPart(body).matchAll(/\b(CONFIRM|NOT\s+ME)\s*:?\s+(\d{6})\b/gi)];
  if (!answers.length) return null;
  const said = new Set(answers.map((m) => `${(m[1] as string).toUpperCase().startsWith("C") ? "confirmed" : "denied"} ${m[2]}`));
  const open = (db.db.prepare("SELECT * FROM confirmations WHERE status = 'sent' AND at > ?").all(new Date(Date.now() - VALID_MS).toISOString()) as Row[]).filter((r) => emailAddress(r.sent_to) === emailAddress(from)); // the whole address: someone+other@ must not answer for someone+acme@
  if (said.size !== 1 || !open.length) return "ignored";
  const [verdict, code] = [...said][0]?.split(" ") as ["confirmed" | "denied", string];
  const hit = open.find((r) => r.code === code);
  if (!hit) {
    for (const r of open) {
      db.db.prepare("UPDATE confirmations SET wrong = wrong + 1, status = CASE WHEN wrong + 1 >= ? THEN 'locked' ELSE status END WHERE id = ?").run(MAX_WRONG, r.id);
      if (r.wrong + 1 >= MAX_WRONG) db.audit("confirm_locked", { id: r.id, slug: r.slug }, r.invoice_id);
    }
    return "ignored";
  }
  const done = db.db.prepare("UPDATE confirmations SET status = ?, answered_at = ? WHERE id = ? AND status = 'sent'").run(verdict, new Date().toISOString(), hit.id);
  if (!done.changes) return "ignored";
  db.audit(verdict === "confirmed" ? "confirm_yes" : "confirm_no", { id: hit.id, slug: hit.slug, account: accountEnd(JSON.parse(hit.dest_json) as Dest) }, hit.invoice_id);
  return verdict;
}

const SAYS: Record<State | "expired", { tone: "good" | "bad" | "wait"; text: string }> = {
  confirmed: { tone: "good", text: "Confirmed by supplier at their address on file" },
  denied: { tone: "bad", text: "Supplier says this wasn't them" },
  sent: { tone: "wait", text: "No reply yet" },
  expired: { tone: "wait", text: "No reply within 48 hours. Call them on a number you already have." },
  locked: { tone: "bad", text: "Too many wrong codes came in, so answers by email no longer count. Call them on a number you already have." },
  failed: { tone: "wait", text: "The confirmation email could not be sent. Call them on a number you already have." },
  same_address: { tone: "bad", text: "The request came from their own address on file. That mailbox may be broken into, so asking it proves nothing. Call them." },
};

/** For the owner's dashboard. Never includes the code. */
export function confirmations(db: AuditDb, limit = 10) {
  return (db.db.prepare("SELECT * FROM confirmations ORDER BY id DESC LIMIT ?").all(limit) as Row[]).map((r) => {
    const dest = JSON.parse(r.dest_json) as Dest;
    const state = r.status === "sent" && Date.now() - Date.parse(r.at) > VALID_MS ? "expired" : r.status;
    return { id: r.id, at: r.at, name: r.name, invoiceId: r.invoice_id, dest, destKey: destKey(dest), account: shortDest(dest), chain: dest.kind === "stellar" ? "Stellar" : domainName(dest.domain), amount: r.amount_units === null ? null : fromUnits(BigInt(r.amount_units)), sentTo: r.sent_to, answeredAt: r.answered_at, state, ...SAYS[state] };
  });
}
