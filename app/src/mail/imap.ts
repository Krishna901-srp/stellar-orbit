// Reads Warden's mailbox over IMAP. Read-only: nothing is moved, deleted or
// marked. Looks in the inbox and in Spam, because that is where scams land.
import { ImapFlow, type FetchMessageObject, type MessageAddressObject, type MessageStructureObject } from "imapflow";
import type { AuditDb } from "../audit/db.ts";
import type { MailConfig } from "../config.ts";
import type { RawMail } from "./handle.ts";
import { htmlToText } from "./text.ts";

/** Nobody's invoice needs more; the rest is never downloaded. */
const MAX_BYTES = 200_000;
/** Per folder and visit. The rest waits for the next one. */
const BATCH = 20;

const address = (a: MessageAddressObject | undefined): string | null => (a?.address ? (a.name ? `${a.name.replace(/[<>"]/g, "")} <${a.address}>` : a.address) : null);

/** The first text part that is not an attachment: plain if there is one, else HTML. */
export function textPart(root: MessageStructureObject | undefined): { part: string; html: boolean } | null {
  let html: string | null = null;
  const visit = (n: MessageStructureObject): string | null => {
    if (n.disposition?.toLowerCase() !== "attachment") {
      if (n.type === "text/plain") return n.part ?? "1";
      if (n.type === "text/html") html ??= n.part ?? "1";
    }
    if (n.type !== "message/rfc822") for (const c of n.childNodes ?? []) {
      const hit = visit(c);
      if (hit) return hit;
    }
    return null;
  };
  const plain = root ? visit(root) : null;
  return plain ? { part: plain, html: false } : html ? { part: html, html: true } : null;
}

/** Bounces and out-of-office replies. Billing systems also send by machine, so those still count as mail. */
export function isAutomatic(headers: string, from: string): boolean {
  return /^auto-submitted:[ \t]*auto-replied/im.test(headers) || /^precedence:[ \t]*auto_reply/im.test(headers) || /\b(?:mailer-daemon|postmaster)@/i.test(from);
}

async function readPart(client: ImapFlow, uid: number, part: string): Promise<string> {
  const d = await client.download(String(uid), part, { uid: true, maxBytes: MAX_BYTES });
  if (!("content" in d) || !d.content) return "";
  const chunks: Buffer[] = [];
  for await (const c of d.content) chunks.push(Buffer.from(c as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

export class Inbox {
  private readonly cfg: MailConfig;
  private readonly pass: string;
  private readonly db: AuditDb;
  private client: ImapFlow | null = null;
  private folders: string[] = [];

  constructor(cfg: MailConfig, pass: string, db: AuditDb) {
    this.cfg = cfg;
    this.pass = pass;
    this.db = db;
  }

  private async open(): Promise<ImapFlow> {
    if (this.client?.usable) return this.client;
    const c = new ImapFlow({ host: this.cfg.imapHost, port: this.cfg.imapPort, secure: true, auth: { user: this.cfg.user, pass: this.pass }, logger: false });
    c.on("error", () => undefined); // the next visit reconnects
    await c.connect();
    const junk = (await c.list()).find((f) => f.specialUse === "\\Junk")?.path;
    this.folders = ["INBOX", ...(junk ? [junk] : [])];
    this.client = c;
    return c;
  }

  /** Emails that arrived since the last visit, oldest first. Mail from before the first ever visit is left alone. */
  async visit(handle: (m: RawMail) => Promise<void>): Promise<void> {
    const c = await this.open();
    for (const folder of this.folders) {
      const key = `mail_cursor:${folder}`;
      const lock = await c.getMailboxLock(folder, { readOnly: true });
      const mails: Array<{ uid: number; mail: RawMail }> = [];
      let cursor: number;
      let validity: string;
      try {
        const box = c.mailbox;
        if (!box) continue;
        validity = String(box.uidValidity);
        const [seenValidity, seenUid] = (this.db.getMeta(key) ?? "").split(":");
        if (seenValidity !== validity) {
          this.db.setMeta(key, `${validity}:${box.uidNext - 1}`);
          continue;
        }
        cursor = Number(seenUid);
        const found: FetchMessageObject[] = [];
        // "N:*" always returns the newest message, even one already handled.
        for await (const m of c.fetch(`${cursor + 1}:*`, { uid: true, envelope: true, bodyStructure: true, internalDate: true, headers: ["auto-submitted", "precedence"] }, { uid: true })) if (m.uid > cursor) found.push(m);
        found.sort((a, b) => a.uid - b.uid);
        for (const m of found.slice(0, BATCH)) {
          const from = address(m.envelope?.from?.[0]) ?? "";
          const part = textPart(m.bodyStructure);
          const raw = part ? await readPart(c, m.uid, part.part) : "";
          mails.push({
            uid: m.uid,
            mail: {
              headerId: m.envelope?.messageId || `${folder}:${validity}:${m.uid}`,
              from,
              replyTo: address(m.envelope?.replyTo?.[0]),
              subject: m.envelope?.subject ?? "",
              receivedAt: new Date(m.internalDate ?? Date.now()).toISOString(),
              text: part?.html ? htmlToText(raw) : raw,
              automatic: isAutomatic(m.headers?.toString("utf8") ?? "", from),
            },
          });
        }
      } finally {
        lock.release();
      }
      for (const { uid, mail } of mails) {
        await handle(mail);
        this.db.setMeta(key, `${validity}:${uid}`);
      }
    }
  }

  async close(): Promise<void> {
    const c = this.client;
    this.client = null;
    if (c?.usable) await c.logout().catch(() => c.close());
  }
}
