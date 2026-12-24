// Pressure words. Honest suppliers write these too, so they are only ever a note.
import type { Finding, XrayInput } from "./types.ts";

const WORDS = [
  "urgent(?:ly)?", "today", "immediately", "right now", "asap", "do this now", "no questions", "confidential", "keep this (?:quiet|between us)",
  "(?:don['’]t|do not) (?:call|phone)", "new bank(?: account| details)?", "changed (?:bank|account)", "bank details have changed", "new (?:\\w+ )?account", "old account is (?:now )?closed",
];
const PRESSURE = new RegExp(`\\b(?:${WORDS.join("|")})\\b`, "gi");

export function pressureFindings(x: XrayInput): Finding[] {
  const found = [...new Set([...`${x.subject}\n${x.body}`.matchAll(PRESSURE)].map((m) => m[0].toLowerCase()))];
  return found.length ? [{ id: "pressure-words", severity: "info", text: `Pressure words in the email: ${found.map((w) => `"${w}"`).join(", ")}.` }] : [];
}
