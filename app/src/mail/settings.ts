// Live email settings, made easy: pick your mail provider, paste the address and
// an app password, press Test. Warden checks the login before saving anything,
// saves the password only in the settings file (encrypted by the desktop app),
// and never sends it back to the page.
import nodemailer from "nodemailer";
import { ImapFlow } from "imapflow";
import type { AuditDb } from "../audit/db.ts";
import { loadConfig } from "../config.ts";
import { readEnvValue, setEnvValue } from "../ops/state.ts";

export interface MailPreset {
  id: string;
  name: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  /** Where the user makes an app password. */
  passwordUrl: string;
  /** The steps, in the provider's own words where possible. */
  steps: string[];
}

export const MAIL_PRESETS: MailPreset[] = [
  {
    id: "gmail",
    name: "Gmail",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    passwordUrl: "https://myaccount.google.com/apppasswords",
    steps: ["Turn on 2-Step Verification for the Google account, if it isn't on yet.", "Open the app passwords page, type the name “Warden” and press Create.", "Copy the 16-letter password it shows and paste it here."],
  },
  {
    id: "yahoo",
    name: "Yahoo Mail",
    imapHost: "imap.mail.yahoo.com",
    imapPort: 993,
    smtpHost: "smtp.mail.yahoo.com",
    smtpPort: 465,
    passwordUrl: "https://login.yahoo.com/account/security",
    steps: ["Open Account security.", "Choose “Generate app password”, name it “Warden” and press Generate.", "Copy the password and paste it here."],
  },
  {
    id: "icloud",
    name: "iCloud Mail",
    imapHost: "imap.mail.me.com",
    imapPort: 993,
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    passwordUrl: "https://account.apple.com",
    steps: ["Sign in, then open Sign-In and Security → App-Specific Passwords.", "Make a new one named “Warden”.", "Copy the password and paste it here. Use your full iCloud email address above."],
  },
  {
    id: "fastmail",
    name: "Fastmail",
    imapHost: "imap.fastmail.com",
    imapPort: 993,
    smtpHost: "smtp.fastmail.com",
    smtpPort: 465,
    passwordUrl: "https://app.fastmail.com/settings/security",
    steps: ["Open Settings → Privacy & Security → App passwords.", "Make a new one with access to IMAP and SMTP.", "Copy the password and paste it here."],
  },
  {
    id: "zoho",
    name: "Zoho Mail",
    imapHost: "imap.zoho.com",
    imapPort: 993,
    smtpHost: "smtp.zoho.com",
    smtpPort: 465,
    passwordUrl: "https://accounts.zoho.com/home#security/app_password",
    steps: ["Make sure IMAP access is on in Zoho Mail's settings.", "Open Security → App Passwords and generate one named “Warden”.", "Copy the password and paste it here."],
  },
  {
    id: "other",
    name: "Another provider",
    imapHost: "",
    imapPort: 993,
    smtpHost: "",
    smtpPort: 465,
    passwordUrl: "",
    steps: ["Find your provider's IMAP and SMTP server names in its help pages (search for “IMAP settings”).", "Make an app password if your provider offers one; otherwise use the mailbox password.", "Outlook.com and Microsoft 365 mailboxes need a Microsoft sign-in window, which Warden can't do yet."],
  },
];

export interface MailForm {
  preset: string;
  user: string;
  /** Empty: keep the saved one. */
  pass: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
}

const HOST_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const EMAIL_RE = /^[^\s@<>"]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,63}$/i;

/** Check a form from the page. Returns the plain-words problems, or the clean form. */
export function checkMailForm(body: Record<string, unknown>): { ok: true; form: MailForm } | { ok: false; errors: string[] } {
  const str = (k: string) => (typeof body[k] === "string" ? (body[k] as string).trim() : "");
  const preset = MAIL_PRESETS.find((p) => p.id === str("preset")) ?? (MAIL_PRESETS.at(-1) as MailPreset);
  const errors: string[] = [];
  const user = str("user");
  if (!EMAIL_RE.test(user)) errors.push("Type the mailbox's full email address, like warden@example.com.");
  const pass = typeof body.pass === "string" ? body.pass.replace(/\s+/g, preset.id === "gmail" ? "" : " ").trim() : "";
  if (pass.length > 200) errors.push("That password is too long.");
  const host = (k: string, fallback: string, what: string) => {
    const h = (str(k) || fallback).toLowerCase();
    if (!HOST_RE.test(h)) errors.push(`Type the ${what} server's name, like ${what === "incoming (IMAP)" ? "imap" : "smtp"}.example.com.`);
    return h;
  };
  const port = (k: string, fallback: number) => {
    const n = body[k] === undefined || body[k] === "" ? fallback : Number(body[k]);
    if (!Number.isInteger(n) || n < 1 || n > 65_535) errors.push(`${k === "imapPort" ? "IMAP" : "SMTP"} port must be a number like ${fallback}.`);
    return n;
  };
  const form: MailForm = {
    preset: preset.id,
    user,
    pass,
    imapHost: host("imapHost", preset.imapHost, "incoming (IMAP)"),
    imapPort: port("imapPort", preset.imapPort),
    smtpHost: str("smtpHost") || preset.smtpHost ? host("smtpHost", preset.smtpHost, "outgoing (SMTP)") : "",
    smtpPort: port("smtpPort", preset.smtpPort),
  };
  return errors.length ? { ok: false, errors } : { ok: true, form };
}

/** The password to use: the one typed now, or the saved one for the same mailbox. */
export function passwordFor(form: MailForm): string | null {
  if (form.pass) return form.pass;
  const saved = readEnvValue("WARDEN_MAIL_PASS");
  return saved && readEnvValue("WARDEN_MAIL_USER") === form.user ? saved : null;
}

export interface MailTest {
  ok: boolean;
  /** Plain words for the page. */
  message: string;
  imap: "ok" | "failed";
  smtp: "ok" | "failed" | "skipped";
  folders?: number;
}

/** Log in to the mailbox (and the outgoing server) without reading or changing anything. */
export async function testMail(form: MailForm, pass: string): Promise<MailTest> {
  const c = new ImapFlow({
    host: form.imapHost,
    port: form.imapPort,
    secure: true,
    auth: { user: form.user, pass },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  c.on("error", () => undefined);
  let folders = 0;
  try {
    await c.connect();
    folders = (await c.list()).length;
  } catch (e) {
    const login = (e as { authenticationFailed?: boolean }).authenticationFailed === true;
    const code = (e as { code?: string }).code;
    const message = login
      ? "The mail server refused the address or the app password. Check both, and make sure it is an app password, not your normal password."
      : code === "ENOTFOUND"
        ? `Can't find the server ${form.imapHost}. Check its name.`
        : `Couldn't reach ${form.imapHost}:${form.imapPort} (${(e as Error).message}). Check the server name, the port and your internet connection.`;
    return { ok: false, message, imap: "failed", smtp: "skipped" };
  } finally {
    await c.logout().catch(() => c.close());
  }
  if (!form.smtpHost) return { ok: true, message: `Signed in. Warden can read this mailbox (${folders} folders). No outgoing server, so Warden won't email suppliers to confirm bank changes.`, imap: "ok", smtp: "skipped", folders };
  try {
    const t = nodemailer.createTransport({ host: form.smtpHost, port: form.smtpPort, secure: form.smtpPort === 465, requireTLS: true, auth: { user: form.user, pass }, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000 });
    await t.verify();
    t.close();
  } catch (e) {
    return { ok: true, message: `Signed in to read mail, but the outgoing server said no (${(e as Error).message}). Warden can still read invoices; it just won't email suppliers.`, imap: "ok", smtp: "failed", folders };
  }
  return { ok: true, message: `Signed in. Warden can read this mailbox (${folders} folders) and send its confirmation emails.`, imap: "ok", smtp: "ok", folders };
}

/** Save the settings and turn live email on. Only after a test passed. */
export function saveMail(form: MailForm, pass: string): void {
  setEnvValue("WARDEN_MAIL_HOST", form.imapHost);
  setEnvValue("WARDEN_IMAP_PORT", String(form.imapPort));
  setEnvValue("WARDEN_MAIL_USER", form.user);
  setEnvValue("WARDEN_MAIL_PASS", pass);
  setEnvValue("WARDEN_SMTP_HOST", form.smtpHost || null);
  setEnvValue("WARDEN_SMTP_PORT", String(form.smtpPort));
  setEnvValue("WARDEN_MAIL_PRESET", form.preset);
  setEnvValue("LIVE_EMAIL", "on");
}

export function mailOn(): void {
  setEnvValue("LIVE_EMAIL", "on");
}

export function mailOff(forget: boolean): void {
  setEnvValue("LIVE_EMAIL", "off");
  if (forget) for (const k of ["WARDEN_MAIL_HOST", "WARDEN_IMAP_PORT", "WARDEN_MAIL_USER", "WARDEN_MAIL_PASS", "WARDEN_SMTP_HOST", "WARDEN_SMTP_PORT", "WARDEN_MAIL_PRESET"]) setEnvValue(k, null);
}

/** What the page may see. Never the password. */
export function mailView() {
  const m = loadConfig("offline").mail;
  const presetId = readEnvValue("WARDEN_MAIL_PRESET") ?? MAIL_PRESETS.find((p) => p.imapHost === m.imapHost)?.id ?? (m.imapHost ? "other" : "gmail");
  return {
    on: m.on,
    complete: m.missing.length === 0,
    user: m.user || null,
    preset: presetId,
    imapHost: m.imapHost || null,
    imapPort: m.imapPort,
    smtpHost: m.smtpHost || null,
    smtpPort: m.smtpPort,
    hasPassword: Boolean(readEnvValue("WARDEN_MAIL_PASS")),
    limits: { perSenderPerHour: m.perSenderPerHour, globalPerHour: m.globalPerHour, aiPerDay: m.aiPerDay },
    presets: MAIL_PRESETS,
  };
}

const OUTCOME: Record<string, string> = {
  reading: "Reading now",
  done: "Handled",
  unreadable: "Couldn't read it",
  skipped_rate: "Skipped: too many emails",
  skipped_ai: "Skipped: AI limit for today",
  ignored: "Ignored (automatic email)",
  error: "Stopped",
};

/** The latest emails Warden received, newest first, with what became of each. */
export function recentMail(db: AuditDb, limit = 30) {
  const rows = db.db
    .prepare(
      `SELECT l.at, l.outcome, l.reader, l.note, l.message_id AS messageId, m.sender, m.subject, i.id AS invoiceId, i.status
         FROM mail_log l LEFT JOIN messages m ON m.id = l.message_id LEFT JOIN invoices i ON i.message_id = l.message_id
        ORDER BY l.id DESC LIMIT ?`,
    )
    .all(limit) as Array<{ at: string; outcome: string; reader: string | null; note: string | null; messageId: string; sender: string | null; subject: string | null; invoiceId: string | null; status: string | null }>;
  return rows.map((r) => ({ ...r, outcomeText: OUTCOME[r.outcome] ?? r.outcome }));
}
