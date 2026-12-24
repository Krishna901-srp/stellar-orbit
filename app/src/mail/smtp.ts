// Sends Warden's own emails. Plain text, one recipient, always encrypted.
import nodemailer from "nodemailer";
import type { MailConfig } from "../config.ts";
import type { SendMail } from "./confirm.ts";

/** Null when no SMTP server is set: confirm-by-email is then simply off. */
export function mailer(c: MailConfig, pass: string): SendMail | null {
  if (!c.on || c.missing.length || !c.smtpHost) return null;
  const t = nodemailer.createTransport({
    host: c.smtpHost, port: c.smtpPort, secure: c.smtpPort === 465, requireTLS: true, auth: { user: c.user, pass },
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000, disableFileAccess: true, disableUrlAccess: true,
  });
  return async (m) => {
    await t.sendMail({ from: { name: "Warden accounts payable", address: c.user }, to: { name: "", address: m.to }, subject: m.subject, text: m.text, headers: { "Auto-Submitted": "auto-generated" } });
  };
}
