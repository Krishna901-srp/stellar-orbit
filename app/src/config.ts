// The only file that reads process.env (a test checks this).
// Loads .env with Node's built-in loader, merges data/state.json, validates
// everything at once and refuses any network but the Stellar testnet.
import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { Keypair, Networks, StrKey } from "@stellar/stellar-sdk";
import { isEvmAddress } from "./cctp/evm.ts";

export const ROOT = path.resolve(import.meta.dirname, "../..");

/** Circle CCTP V2 on Stellar testnet. Constants, not env: they change only on a testnet reset. */
export const CCTP = {
  tokenMessengerMinter: "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP",
  messageTransmitter: "CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY",
  stellarDomain: 27,
  /** Circle Forwarding Service hook: Circle mints on the destination chain for us, so we need no EVM gas. */
  forwardHookHex: "636374702d666f72776172640000000000000000000000000000000000000000",
  /** 0.06 USDC: Circle keeps the whole max_fee on forwarded transfers. */
  maxFee: 600_000n,
  /** 1000 = fast transfer (≈12 s seen on testnet). */
  minFinality: 1000,
} as const;

export type Need = "offline" | "read" | "agent" | "admin" | "setup";

export interface Config {
  rpcUrl: string;
  horizonUrl: string;
  friendbotUrl: string;
  networkPassphrase: string;
  usdcIssuer: string;
  usdcSac: string;
  irisUrl: string;
  dataDir: string;
  port: number;
  timelockSecs: number;
  proveRefusals: boolean;
  logLevel: "debug" | "info" | "warn";
  vaultId: string | null;
  /** Live email. Off unless LIVE_EMAIL=on; `missing` lists the settings still to fill in. */
  mail: MailConfig;
  /** Secrets: never log these. Empty string when not set. */
  secrets: { treasury: string; agent: string; human: string; acme: string; mailPass: string };
  acmeEvmAddress: string;
  attackerPublic: string;
}

export interface MailConfig {
  on: boolean;
  missing: string[];
  user: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  perSenderPerHour: number;
  globalPerHour: number;
  aiPerDay: number;
  proofsPerHour: number;
}

const DEFAULTS: Record<string, string> = {
  LIVE_EMAIL: "off",
  WARDEN_IMAP_PORT: "993",
  WARDEN_SMTP_PORT: "465",
  LIVE_EMAIL_PER_SENDER_PER_HOUR: "5",
  LIVE_EMAIL_GLOBAL_PER_HOUR: "120",
  LIVE_EMAIL_AI_MAX_PER_DAY: "200",
  LIVE_EMAIL_PROOFS_PER_HOUR: "30",
  PUBLIC_PORT: "4403",
  RPC_URL: "https://soroban-testnet.stellar.org",
  HORIZON_URL: "https://horizon-testnet.stellar.org",
  FRIENDBOT_URL: "https://friendbot.stellar.org",
  NETWORK_PASSPHRASE: Networks.TESTNET,
  USDC_ISSUER: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  USDC_SAC: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
  IRIS_URL: "https://iris-api-sandbox.circle.com",
  DATA_DIR: "./data",
  PORT: "4402",
  TIMELOCK_SECS: "60",
  PROVE_REFUSALS: "1",
  LOG_LEVEL: "info",
};

export const ENV_PATH = path.join(ROOT, ".env");

/**
 * How secret files are stored at rest. The command line uses plain text in a
 * mode-600 file; the desktop app plugs in the operating system's key store
 * (Electron safeStorage), so keys are encrypted for this user on this computer.
 */
export interface SecretCodec {
  /** Shown in Settings, e.g. "macOS Keychain". */
  name: string;
  encrypt(text: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
}
/** Encrypted files start with this line, so plain files from older versions still load. */
const SEALED = Buffer.from("WARDEN-SEALED-1\n");

let envFile = ENV_PATH;
let codec: SecretCodec | null = null;
/** Values the host app fixes (the desktop app's DATA_DIR). They win over everything. */
let fixed: Record<string, string> = {};
/** Names loadDotEnv put into process.env, so a later load may refresh them. */
const fromFile = new Set<string>();
/** Sealed files, decrypted once (unlockSecretFiles) and kept in memory; writes update this first. */
const opened = new Map<string, string>();
/** Each sealed file's writes, in order. */
const writing = new Map<string, Promise<void>>();

/** Point Warden at another settings file, store and data folder (the desktop app). */
export function useStore(opts: { envFile: string; codec?: SecretCodec | null; fixed?: Record<string, string> }): void {
  envFile = opts.envFile;
  codec = opts.codec ?? null;
  fixed = { ...(opts.fixed ?? {}) };
}

export function envFilePath(): string {
  return envFile;
}

/** "plain file" or the key store's name. */
export function storeName(): string {
  return codec ? codec.name : "plain file, readable only by you";
}

/** True when secret files are encrypted by a key store (the desktop app on most computers). */
export function storeEncrypted(): boolean {
  return codec !== null;
}

const isSealed = (data: Buffer) => data.subarray(0, SEALED.length).equals(SEALED);

/** Decrypt sealed files into memory once, at start (the key store's API is asynchronous). Plain files are left as they are. */
export async function unlockSecretFiles(files: string[]): Promise<void> {
  for (const file of files) {
    if (opened.has(file) || !fs.existsSync(file)) continue;
    const data = fs.readFileSync(file);
    if (!isSealed(data)) continue;
    if (!codec) throw new Error(`${path.basename(file)} is encrypted by the Warden app's key store, which isn't available.`);
    opened.set(file, await codec.decrypt(Buffer.from(data.subarray(SEALED.length).toString("utf8").trim(), "base64")));
  }
}

/** Read a secret file. "" if it does not exist. A sealed file must have been unlocked first. */
export function readSecretFile(file: string): string {
  const open = opened.get(file);
  if (open !== undefined) return open;
  if (!fs.existsSync(file)) return "";
  const data = fs.readFileSync(file);
  if (isSealed(data)) throw new Error(`${path.basename(file)} is encrypted by the Warden app's key store. Open it with the Warden app.`);
  return data.toString("utf8");
}

function writeAtomic(file: string, body: Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, body, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

/**
 * Write a secret file, mode 600. With a key store it is sealed: the new text is
 * in force at once, and the encrypted file follows a moment later (in order;
 * flushSecretFiles waits for it).
 */
export function writeSecretFile(file: string, text: string): void {
  const c = codec;
  if (!c) return writeAtomic(file, Buffer.from(text));
  opened.set(file, text);
  const next = (writing.get(file) ?? Promise.resolve()).then(async () => writeAtomic(file, Buffer.concat([SEALED, Buffer.from((await c.encrypt(text)).toString("base64") + "\n")])));
  writing.set(file, next.catch(() => undefined));
}

/** Delete a secret file, and its decrypted copy in memory. */
export function removeSecretFile(file: string): void {
  opened.delete(file);
  const after = (writing.get(file) ?? Promise.resolve()).then(() => fs.rmSync(file, { force: true }));
  writing.set(file, after.catch(() => undefined));
  fs.rmSync(file, { force: true });
}

/** Wait until every sealed write has reached the disk. */
export async function flushSecretFiles(): Promise<void> {
  await Promise.all([...writing.values()]);
}

/** Reads the settings file into process.env (real environment variables win). Safe to call twice. */
export function loadDotEnv(file = envFile): void {
  const values = parseEnv(readSecretFile(file));
  // A value removed from the file (say, a replaced key) must not live on in this process.
  for (const k of fromFile) if (!(k in values)) {
    delete process.env[k];
    fromFile.delete(k);
  }
  for (const [k, v] of Object.entries(values)) {
    if (process.env[k] === undefined || fromFile.has(k)) {
      process.env[k] = v;
      fromFile.add(k);
    }
  }
}

function stateVaultId(dataDir: string): string | null {
  const p = path.join(dataDir, "state.json");
  if (!fs.existsSync(p)) return null;
  const s = JSON.parse(fs.readFileSync(p, "utf8")) as { vault?: { id?: string } };
  return s.vault?.id ?? null;
}

/**
 * Build the config from an env map (process.env by default). Collects every
 * problem and throws one message that lists them, each with its fix.
 */
export function loadConfig(need: Need, env: Record<string, string | undefined> = readEnv()): Config {
  const v = (k: string): string => (env[k] ?? "").trim() || DEFAULTS[k] || "";
  const problems: string[] = [];

  const passphrase = v("NETWORK_PASSPHRASE");
  if (passphrase !== Networks.TESTNET) {
    throw new Error(`Warden is testnet-only. NETWORK_PASSPHRASE must be "${Networks.TESTNET}".`);
  }

  for (const k of ["RPC_URL", "HORIZON_URL", "FRIENDBOT_URL", "IRIS_URL"]) {
    try {
      const u = new URL(v(k));
      const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
      if (u.protocol !== "https:" && !(local && u.protocol === "http:")) problems.push(`${k} must be an https URL`);
    } catch {
      problems.push(`${k} is not a valid URL`);
    }
  }

  const int = (k: string, min: number): number => {
    const n = Number(v(k));
    if (!Number.isInteger(n) || n < min) problems.push(`${k} must be a whole number ≥ ${min}`);
    return n;
  };
  const port = int("PORT", 1);
  const timelockSecs = int("TIMELOCK_SECS", 1);

  const mail: MailConfig = {
    on: v("LIVE_EMAIL").toLowerCase() === "on",
    missing: ["WARDEN_MAIL_HOST", "WARDEN_MAIL_USER", "WARDEN_MAIL_PASS"].filter((k) => !v(k)),
    user: v("WARDEN_MAIL_USER"),
    imapHost: v("WARDEN_MAIL_HOST"),
    imapPort: int("WARDEN_IMAP_PORT", 1),
    smtpHost: v("WARDEN_SMTP_HOST"),
    smtpPort: int("WARDEN_SMTP_PORT", 1),
    perSenderPerHour: int("LIVE_EMAIL_PER_SENDER_PER_HOUR", 0),
    globalPerHour: int("LIVE_EMAIL_GLOBAL_PER_HOUR", 0),
    aiPerDay: int("LIVE_EMAIL_AI_MAX_PER_DAY", 0),
    proofsPerHour: int("LIVE_EMAIL_PROOFS_PER_HOUR", 0),
  };

  const logLevel = v("LOG_LEVEL");
  if (!["debug", "info", "warn"].includes(logLevel)) problems.push("LOG_LEVEL must be debug, info or warn");

  if (!StrKey.isValidEd25519PublicKey(v("USDC_ISSUER"))) problems.push("USDC_ISSUER is not a G… address");
  if (!StrKey.isValidContract(v("USDC_SAC"))) problems.push("USDC_SAC is not a C… contract id");

  const dataDir = path.resolve(ROOT, v("DATA_DIR"));
  const vaultId = v("VAULT_ID") || stateVaultId(dataDir);
  if (vaultId && !StrKey.isValidContract(vaultId)) problems.push("VAULT_ID is not a C… contract id");

  const secret = (name: string, required: boolean): string => {
    const k = `${name}_SECRET`;
    const s = v(k);
    if (!s) {
      if (required) problems.push(`${k} is missing → run: npm run setup`);
      return "";
    }
    if (!StrKey.isValidEd25519SecretSeed(s)) {
      problems.push(`${k} is not a valid Stellar secret key`);
      return "";
    }
    const pub = v(`${name}_PUBLIC`);
    if (pub && Keypair.fromSecret(s).publicKey() !== pub) problems.push(`${name}_PUBLIC does not match ${k}`);
    return s;
  };
  const secrets = {
    treasury: secret("TREASURY", false),
    agent: secret("AGENT", need === "agent"),
    human: secret("HUMAN", need === "admin"),
    acme: secret("ACME", false),
    mailPass: v("WARDEN_MAIL_PASS"),
  };

  // EVM_ADDRESS is the spike's name for Acme's Base address.
  const acmeEvmAddress = v("ACME_EVM_ADDRESS") || v("EVM_ADDRESS");
  if (acmeEvmAddress && !isEvmAddress(acmeEvmAddress)) problems.push("ACME_EVM_ADDRESS is not a valid checksummed 0x address");
  const attackerPublic = v("ATTACKER_PUBLIC");
  if (attackerPublic && !StrKey.isValidEd25519PublicKey(attackerPublic)) problems.push("ATTACKER_PUBLIC is not a G… address");

  if ((need === "read" || need === "agent" || need === "admin") && !vaultId) {
    problems.push("No vault yet → run: npm run setup");
  }

  if (problems.length) throw new Error(`Configuration problems:\n  - ${problems.join("\n  - ")}`);

  return Object.freeze({
    rpcUrl: v("RPC_URL"),
    horizonUrl: v("HORIZON_URL"),
    friendbotUrl: v("FRIENDBOT_URL"),
    networkPassphrase: passphrase,
    usdcIssuer: v("USDC_ISSUER"),
    usdcSac: v("USDC_SAC"),
    irisUrl: v("IRIS_URL"),
    dataDir,
    port,
    timelockSecs,
    proveRefusals: v("PROVE_REFUSALS") !== "0",
    logLevel: logLevel as Config["logLevel"],
    vaultId,
    mail: Object.freeze(mail),
    secrets: Object.freeze(secrets),
    acmeEvmAddress,
    attackerPublic,
  });
}

function readEnv(): Record<string, string | undefined> {
  loadDotEnv();
  return { ...process.env, ...fixed };
}

export interface PublicConfig {
  port: number;
  dataDir: string;
  /** Warden's own address, to show visitors. Null while live email is off. */
  mailbox: string | null;
}

/**
 * Settings for the public page. It reads .env itself and keeps only these few
 * values, so no key or password is ever loaded into the process the internet can reach.
 */
export function loadPublicConfig(env?: Record<string, string | undefined>): PublicConfig {
  const file = env ?? { ...parseEnv(readSecretFile(envFile)), ...process.env, ...fixed };
  const v = (k: string): string => (file[k] ?? "").trim() || DEFAULTS[k] || "";
  const port = Number(v("PUBLIC_PORT"));
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("PUBLIC_PORT must be a port number, like 4403.");
  if (port === Number(v("PORT"))) throw new Error("PUBLIC_PORT is the same as the owner dashboard's PORT. The dashboard must never be public: pick another PUBLIC_PORT in .env.");
  return { port, dataDir: path.resolve(ROOT, v("DATA_DIR")), mailbox: v("LIVE_EMAIL").toLowerCase() === "on" ? v("WARDEN_MAIL_USER") || null : null };
}

/** A config safe to print: secrets replaced by their public keys. */
export function describeConfig(c: Config): Record<string, unknown> {
  const pub = (s: string) => (s ? Keypair.fromSecret(s).publicKey() : "(not set)");
  return {
    ...c,
    secrets: undefined,
    accounts: {
      treasury: pub(c.secrets.treasury),
      agent: pub(c.secrets.agent),
      human: pub(c.secrets.human),
      acme: pub(c.secrets.acme),
    },
  };
}
