// One email from a stranger, start to finish: seen before? too many? read it,
// then hand it to the same planner the demo uses. Only the agent's key is here.
import type { InboxMessage } from "../agent/extract.ts";
import { processMessage, type Outcome, type PlannerCtx } from "../agent/planner.ts";
import type { AiCall, Deps } from "../ai/providers.ts";
import { sha256 } from "../audit/db.ts";
import type { MailConfig } from "../config.ts";
import { accountKey } from "../public/data.ts";
import { askSupplier, type SendMail, takeReply } from "./confirm.ts";
import { overAiDay, overProofs, overRate, senderKey } from "./limits.ts";
import { readWithAi } from "./reader.ts";
import { cleanText, oneLine } from "./text.ts";

export interface RawMail {
  /** The Message-ID header, or something else that names this email. */
  headerId: string;
  from: string;
  replyTo: string | null;
  subject: string;
  receivedAt: string;
  /** Plain text (HTML already stripped). */
  text: string;
  /** A bounce or an out-of-office reply. */
  automatic: boolean;
}

export type MailOutcome = "seen" | "ignored" | "skipped_rate" | "skipped_ai" | "unreadable" | "done" | "error";

export interface MailCtx {
  planner: Omit<PlannerCtx, "proveRefusals" | "notProved">;
  proveRefusals: boolean;
  mail: MailConfig;
  /** Null when no AI key is set: the fixed rules read the email instead, and the receipt says so. */
  ai: AiCall | null;
  aiDeps?: Deps;
  /** Sends confirm-by-email messages. Null or missing: that feature is off. */
  send?: SendMail | null;
}

export const UNREADABLE = "Couldn't read this email. Nothing was sent.";

export async function handleEmail(ctx: MailCtx, mail: RawMail): Promise<{ outcome: MailOutcome; result?: Outcome; why?: string }> {
  const { db } = ctx.planner;
  const headerId = sha256(mail.headerId);
  const id = `mail-${headerId.slice(0, 16)}`;
  if (db.db.prepare("SELECT 1 FROM mail_log WHERE header_id = ?").get(headerId)) return { outcome: "seen" };
  const sender = senderKey(mail.from);
  const log = (outcome: MailOutcome | "reading") => db.db.prepare("INSERT INTO mail_log(header_id, message_id, at, sender_key, outcome) VALUES (?, ?, ?, ?, ?)").run(headerId, id, new Date().toISOString(), sender, outcome);
  const set = (outcome: MailOutcome, note: string | null = null) => db.db.prepare("UPDATE mail_log SET outcome = ?, note = ? WHERE message_id = ?").run(outcome, note, id);
  const skip = (outcome: "skipped_rate" | "skipped_ai", why: string) => {
    db.audit("mail_skipped", { messageId: id, why });
    return { outcome, why };
  };

  // An answer to "was this you?" is not an invoice, whoever sent it: it is never read by the AI or shown publicly.
  const reply = mail.automatic ? null : takeReply(db, mail.from, cleanText(mail.text));
  if (reply) {
    log("ignored");
    return { outcome: "ignored", why: `confirmation reply: ${reply}` };
  }
  // Never answer or act on our own mail, or on robots: that is how mail loops start.
  if (mail.automatic || !/@/.test(sender) || sender === senderKey(ctx.mail.user)) {
    log("ignored");
    return { outcome: "ignored" };
  }
  if (overRate(db, sender, ctx.mail)) {
    log("skipped_rate");
    return skip("skipped_rate", "skipped: rate limit");
  }
  if (ctx.ai && overAiDay(db, ctx.mail)) {
    log("skipped_ai");
    return skip("skipped_ai", "skipped: daily AI limit");
  }
  log("reading"); // from here this email is never handled again, even after a crash

  const msg: InboxMessage = {
    id,
    from: oneLine(mail.from, 200),
    replyTo: mail.replyTo ? oneLine(mail.replyTo, 200) : null,
    subject: oneLine(mail.subject, 200),
    receivedAt: mail.receivedAt,
    body: cleanText(mail.text),
  };
  const unreadable = (why: string) => {
    db.addMessage({ ...msg, source: "email", runId: null });
    db.upsertInvoice({
      id: `${id}#1`, messageId: id, supplierName: "Unknown", supplierSlug: null, invoiceNo: null, invoiceKey: null, amount: null, payTo: null, chain: null, dueDate: null,
      flags: [{ code: "MISSING_FIELD", detail: UNREADABLE }], status: "held",
    });
    db.audit("mail_unreadable", { messageId: id, why, body_sha256: sha256(msg.body) }, `${id}#1`);
    set("unreadable", why);
    return { outcome: "unreadable" as const, why };
  };
  try {
    if (!msg.body) return unreadable("the email has no text");
    let extracted;
    let terms: string | null = null;
    if (ctx.ai) {
      db.db.prepare("UPDATE mail_log SET ai = 1, reader = 'ai' WHERE message_id = ?").run(id); // counted before the call, even if it fails
      try {
        const r = await readWithAi(ctx.ai, msg, ctx.aiDeps);
        if (!r.ok) return unreadable("the AI's answer did not have the expected form");
        ({ extracted, terms } = r);
      } catch (e) {
        return unreadable((e as Error).message);
      }
      if (terms) db.db.prepare("UPDATE mail_log SET terms = ? WHERE message_id = ?").run(terms, id);
    } else db.db.prepare("UPDATE mail_log SET reader = 'rules' WHERE message_id = ?").run(id);

    const active = await ctx.planner.vault.allowlist();
    for (const p of active) {
      db.db.prepare("INSERT OR IGNORE INTO approved_seen(account, label, first_seen) VALUES (?, ?, ?)").run(accountKey(p.dest), p.label, new Date().toISOString());
    }
    const capped = ctx.proveRefusals && overProofs(db, ctx.mail);
    const planner: PlannerCtx = { ...ctx.planner, proveRefusals: ctx.proveRefusals && !capped, ...(capped ? { notProved: "checked, not recorded on-chain (hourly limit)" } : {}) };
    const result = await processMessage(planner, msg, { source: "email", runId: null, ...(extracted ? { extracted } : {}) });
    set(result.status === "error" ? "error" : "done");
    await askSupplier(db, result, { sender: msg.from, replyTo: msg.replyTo ?? null }, active, ctx.send ?? null);
    return { outcome: result.status === "error" ? "error" : "done", result };
  } catch (e) {
    set("error", (e as Error).message.slice(0, 300));
    return { outcome: "error", why: (e as Error).message };
  }
}

