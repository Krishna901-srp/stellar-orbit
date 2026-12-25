// The owner's AI connection: provider, model and API key, in data/ai.json.
// data/ is in .gitignore and readable only by the owner; the file itself is 0600,
// and the desktop app encrypts it with the operating system's key store.
// The key never leaves this machine except to the chosen provider, and is never
// sent back to the browser: the dashboard only sees its last four characters.
import fs from "node:fs";
import path from "node:path";
import { readSecretFile, removeSecretFile, writeSecretFile } from "../config.ts";
import { MODEL_RE, type ProviderId, providerById } from "./providers.ts";

export interface AiSettings {
  provider: ProviderId;
  model: string;
  key: string;
  savedAt: string;
}

const fileOf = (dataDir: string) => path.join(dataDir, "ai.json");

/** A pasted key: printable, no spaces inside, a sane length. */
export function cleanKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const k = raw.trim();
  return /^[\x21-\x7e]{16,400}$/.test(k) ? k : null;
}

export function loadAi(dataDir: string): AiSettings | null {
  try {
    const s = JSON.parse(readSecretFile(fileOf(dataDir))) as Partial<AiSettings>;
    if (!s.provider || !providerById(s.provider) || !s.model || !MODEL_RE.test(s.model) || !cleanKey(s.key)) return null;
    return s as AiSettings;
  } catch {
    return null;
  }
}

export function saveAi(dataDir: string, s: Omit<AiSettings, "savedAt">): AiSettings {
  const full: AiSettings = { ...s, savedAt: new Date().toISOString() };
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeSecretFile(fileOf(dataDir), JSON.stringify(full, null, 2) + "\n");
  return full;
}

export function forgetAi(dataDir: string): void {
  removeSecretFile(fileOf(dataDir));
}

/** What the dashboard may see. Never the key. */
export function publicAi(s: AiSettings | null) {
  if (!s) return { connected: false as const };
  return { connected: true as const, provider: s.provider, providerName: providerById(s.provider)?.name ?? s.provider, model: s.model, keyEnd: s.key.slice(-4), savedAt: s.savedAt };
}
