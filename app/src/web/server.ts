// Warden dashboard. createDashboard() is the API itself, with no network in it:
// the desktop app calls it directly through its own warden:// scheme, so it opens
// no port at all. startServer() puts the same API on node:http for `npm start`.
// Security of the HTTP form (critic H4): 127.0.0.1 only; every /api request needs
// the session token printed at startup; every request must name this host (stops
// DNS rebinding); every POST must be JSON (stops plain cross-site form posts).
// Strict CSP on every page, in both forms.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { loadOrders } from "../agent/orders.ts";
import { labelName, labelSlug, loadSuppliers, rememberSupplier } from "../agent/payees.ts";
import { type AssistantCtx, cleanTurns, converse, MAX_TEXT, MAX_TURNS } from "../ai/assistant.ts";
import { AiError, listModels, pickModel, providerById, PROVIDERS } from "../ai/providers.ts";
import { cleanKey, forgetAi, loadAi, publicAi, saveAi } from "../ai/settings.ts";
import { type Checked, describe, type Draft, FIELD_ORDER, RULE_FIELDS, rulesDraft, SUPPLIER_CHAINS, removeDraft, supplierDraft, supplierEmailDraft } from "../human/changes.ts";
import { confirmations, contactOf, setContact } from "../mail/confirm.ts";
import type { InboxStatus } from "../mail/runner.ts";
import { checkMailForm, mailOff, mailOn as saveMailOn, mailView, passwordFor, recentMail, saveMail, testMail } from "../mail/settings.ts";
import { diffRules } from "../rules/parse.ts";
import { formatDuration } from "../stellar/errors.ts";
import type { Dest, PayeeEntry, Rules } from "../agent/types.ts";
import { AuditDb } from "../audit/db.ts";
import { bytes32HexToEvm } from "../cctp/evm.ts";
import { type Config, ROOT, loadConfig } from "../config.ts";
import { Owner } from "../human/owner.ts";
import { readState } from "../ops/state.ts";
import { renderRules } from "../rules/render.ts";
import { destKey, fromUnits } from "../stellar/codec.ts";
import { explain, friendlyError } from "../stellar/errors.ts";
import { SimulationRefused, StellarClient } from "../stellar/tx.ts";
import { Vault } from "../stellar/vault.ts";
import { type CctpChain, chainByDomain, domainName, evmAddressUrl } from "../cctp/chains.ts";
import { EVERYTHING, FileOut, type Period, auditJsonl, exportCounts, lastDays, oneDay, paymentsCsv, proofHtml, proofJson, reportHtml, suppliersCsv } from "./exports.ts";
import { assess, presets, record } from "./trick.ts";
import { auditRows, counts, decidedApprovals, invoiceDetail, listInvoices, pendingApprovals } from "./views.ts";

export const WEB_DIR = path.join(ROOT, "web");
export const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};
export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; connect-src 'self'; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  // Other sites may not embed or read our files, even ones that need no token.
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "Cache-Control": "no-store",
};
/** Each "Check it" asks the live vault (a free dry run on a public testnet RPC): cap it. */
const TRICK_CHECKS_PER_MINUTE = 20;
export const MAX_BODY = 16 * 1024;

export class HttpError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.status = status;
    this.body = body ?? { error: message };
  }
}

export interface Server {
  url: string;
  token: string;
  close(): Promise<void>;
}

/** One answer from the API or a static file, whatever carries it. */
export interface Reply {
  status: number;
  headers: Record<string, string>;
  body: string | Buffer;
}

export type Handler = (m: RegExpMatchArray, body: Record<string, unknown>, url: URL) => Promise<unknown>;
export type Route = [string, RegExp, Handler];

export interface Dashboard {
  /** Run one API request. Never throws: errors come back as a Reply. */
  handle(method: string, url: URL, body: Record<string, unknown>): Promise<Reply>;
  close(): void;
}

export function reply(status: number, body: unknown, type = "application/json; charset=utf-8"): Reply {
  return { status, headers: { ...SECURITY_HEADERS, "Content-Type": type }, body: typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body) };
}

function fileReply(f: FileOut): Reply {
  return {
    status: 200,
    headers: { ...SECURITY_HEADERS, "Content-Type": f.type, "Content-Disposition": `attachment; filename="${f.name.replace(/[^A-Za-z0-9._-]/g, "_")}"`, "Cache-Control": "no-store" },
    body: f.body,
  };
}

/** A page, script or picture from web/ (or another folder of the app's own files). Never a file outside it. */
export function staticFile(urlPath: string, dir = WEB_DIR): Reply {
  const rel = urlPath === "/" ? "index.html" : decodeURIComponent(urlPath).replace(/^\/+/, "");
  const file = path.resolve(dir, rel);
  const type = MIME[path.extname(file)];
  if (!file.startsWith(dir + path.sep) || !type || !fs.existsSync(file) || !fs.statSync(file).isFile()) return reply(404, "Not found", "text/plain");
  return reply(200, fs.readFileSync(file), type);
}

/** A request body: a JSON object of at most MAX_BODY bytes. */
export function parseBody(buf: Buffer): Record<string, unknown> {
  if (buf.length > MAX_BODY) throw new HttpError(413, "Request too large");
  if (!buf.length) return {};
  try {
    const v = JSON.parse(buf.toString("utf8")) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Body must be a JSON object");
  }
}

const chainName = (d: Dest) => (d.kind === "stellar" ? "Stellar" : domainName(d.domain));
const address = (d: Dest) => (d.kind === "stellar" ? d.address : (bytes32HexToEvm(d.recipientHex) ?? d.recipientHex));
const addressUrl = (d: Dest) =>
  d.kind === "stellar"
    ? `https://stellar.expert/explorer/testnet/account/${d.address}`
    : chainByDomain(d.domain)
      ? evmAddressUrl(chainByDomain(d.domain) as CctpChain, address(d))
      : "";
const rulesWire = (r: Rules) => ({
  dailyLimit: fromUnits(r.dailyLimit),
  perTxCap: fromUnits(r.perTxCap),
  approvalThreshold: fromUnits(r.approvalThreshold),
  minReserve: fromUnits(r.minReserve),
  periodSecs: Number(r.periodSecs),
});

export interface DashboardOptions {
  cfg?: Config;
  quiet?: boolean;
  /** More routes from the host (the desktop app's demo button). Checked after the built-in ones. */
  extraRoutes?: Route[];
  /** The desktop app runs the mailbox reader itself; `npm run dashboard` leaves it to `npm run inbox`. */
  inbox?: InboxControl;
}

export interface InboxControl {
  status(): InboxStatus;
  /** (Re)start with the saved settings. Returns why it can't, or null. */
  restart(): Promise<string | null>;
  stop(): Promise<void>;
}

/** Each test logs in to a real mailbox; too many failed logins can lock it. */
const MAIL_TESTS_PER_MINUTE = 6;

export async function createDashboard(opts: DashboardOptions = {}): Promise<Dashboard> {
  const cfg = opts.cfg ?? loadConfig("admin");
  const agentKey = Keypair.fromSecret(cfg.secrets.agent);
  const client = new StellarClient(cfg);
  const vault = new Vault(client, cfg.vaultId as string, agentKey.publicKey(), cfg.usdcSac);
  const db = AuditDb.open(cfg.dataDir);
  const owner = new Owner(vault, Keypair.fromSecret(cfg.secrets.human), db);
  const addedSuppliers = path.join(cfg.dataDir, "suppliers.json");
  const suppliers = loadSuppliers(undefined, addedSuppliers);
  const trickLog: number[] = [];
  const mailTests: number[] = [];
  const checkLog: number[] = [];

  // ---- chain state, cached briefly so polling tabs do not hammer the RPC
  let cache: { at: number; value: unknown } | null = null;
  const invalidate = () => {
    cache = null;
  };
  async function chainState() {
    if (cache && Date.now() - cache.at < 4000) return cache.value;
    const [balance, spent, rules, pending, timelock, paused, active, cooling] = await Promise.all([
      vault.balance(),
      vault.spentInPeriod(),
      vault.rules(),
      vault.pendingRules(),
      vault.timelockSecs(),
      vault.isPaused(),
      vault.allowlist(),
      vault.pendingAllow(),
    ]);
    const free = (() => {
      const a = rules.dailyLimit - spent;
      const b = balance - rules.minReserve;
      const m = a < b ? a : b;
      return m > 0n ? m : 0n;
    })();
    const value = {
      network: "testnet",
      vault: { id: vault.id, url: `https://stellar.expert/explorer/testnet/contract/${vault.id}` },
      balance: fromUnits(balance),
      spentToday: fromUnits(spent),
      freeToSpend: fromUnits(free),
      spentPct: rules.dailyLimit > 0n ? Number((spent * 100n) / rules.dailyLimit) : 0,
      rules: rulesWire(rules),
      ruleLines: renderRules(rules, timelock, { paused }).map((l) => l.text),
      pendingRules: pending ? { rules: rulesWire(pending.rules), eta: pending.eta } : null,
      timelockSecs: timelock,
      paused,
      suppliers: active.length,
      coolingOff: cooling.length,
      _raw: { active, cooling },
    };
    cache = { at: Date.now(), value };
    return value;
  }

  function payeeView(p: PayeeEntry, active: PayeeEntry[]) {
    const slug = labelSlug(p.label);
    const change = p.eta !== null ? active.find((a) => labelSlug(a.label) === slug && a.dest.kind === p.dest.kind) : undefined;
    return {
      name: labelName(p.label),
      slug,
      label: p.label,
      chain: chainName(p.dest),
      address: address(p.dest),
      url: addressUrl(p.dest),
      dest: p.dest,
      eta: p.eta,
      changeOf: change ? labelName(change.label) : null,
    };
  }

  /** One line per supplier: the email address on file, if any. */
  function contactList(all: PayeeEntry[]) {
    const bySlug = new Map(all.flatMap((p) => (labelSlug(p.label) ? [[labelSlug(p.label) as string, labelName(p.label)] as const] : [])).reverse());
    return [...bySlug].map(([slug, name]) => ({ slug, name, email: contactOf(db, slug) }));
  }

  async function findPayee(dest: unknown): Promise<PayeeEntry> {
    if (!dest || typeof dest !== "object") throw new HttpError(400, "dest is required");
    const key = (() => {
      try {
        return destKey(dest as Dest);
      } catch {
        throw new HttpError(400, "dest is not a valid destination");
      }
    })();
    const [active, cooling] = await Promise.all([vault.allowlist(), vault.pendingAllow()]);
    const hit = [...active, ...cooling].find((p) => destKey(p.dest) === key);
    if (!hit) throw new HttpError(404, "No such supplier account in the vault");
    return hit;
  }

  async function ownerAction<T>(fn: () => Promise<T>): Promise<T> {
    try {
      const out = await fn();
      invalidate();
      return out;
    } catch (e) {
      invalidate();
      if (e instanceof SimulationRefused) {
        const rules = await vault.rules();
        const info = explain(e.code, rules, await vault.timelockSecs());
        throw new HttpError(409, info.sentence, { error: info.sentence, refusal: info });
      }
      throw e;
    }
  }

  // ---- changes the owner reviews, then confirms (the forms and the AI assistant)
  type Kept = { draft: Draft; at: number; text: string };
  type VaultNow = AssistantCtx & { rulesWaiting: boolean };
  const drafts = new Map<string, Kept>();
  const DRAFT_TTL = 15 * 60_000;
  const aiLog: number[] = [];
  function keepDraft(draft: Draft, text: string, ctx: VaultNow) {
    const now = Date.now();
    for (const [k, v] of drafts) if (now - v.at > DRAFT_TTL) drafts.delete(k);
    while (drafts.size >= 50) drafts.delete(drafts.keys().next().value as string);
    const id = crypto.randomBytes(9).toString("base64url");
    drafts.set(id, { draft, at: now, text: text.slice(0, 500) });
    return { id, ...describe(draft, ctx.timelockSecs, ctx.rulesWaiting) };
  }
  function checked<T>(c: Checked<T>): T {
    if (!c.ok) throw new HttpError(400, c.errors.join(" "), { error: c.errors.join(" "), errors: c.errors });
    return c.draft;
  }
  async function vaultNow(): Promise<VaultNow> {
    const [rules, timelockSecs, active, cooling, waiting] = await Promise.all([vault.rules(), vault.timelockSecs(), vault.allowlist(), vault.pendingAllow(), vault.pendingRules()]);
    return { rules, timelockSecs, active, cooling, rulesWaiting: waiting !== null };
  }
  /** Each AI request costs the owner money: cap them. */
  function aiBudget() {
    const now = Date.now();
    while (aiLog.length && now - (aiLog[0] as number) > 60_000) aiLog.shift();
    if (aiLog.length >= 12) throw new HttpError(429, "That's 12 AI requests this minute. Wait a moment and try again.");
    aiLog.push(now);
  }
  const aiFail = (e: unknown): never => {
    if (e instanceof AiError) throw new HttpError(502, e.message);
    throw e;
  };
  const aiView = () => ({
    ...publicAi(loadAi(cfg.dataDir)),
    providers: PROVIDERS.map(({ id, name, keyUrl, keyHint, note }) => ({ id, name, keyUrl, keyHint, note: note ?? null })),
  });

  // ---- routes
  /**
   * ?day=YYYY-MM-DD&tz=330 is one calendar day in the reader's time zone (tz = minutes ahead
   * of UTC); ?days=7|30|90|365 is the last so many days; anything else means everything.
   */
  const periodOf = (url: URL): Period => {
    const day = url.searchParams.get("day");
    if (day !== null) {
      const p = oneDay(day, Number(url.searchParams.get("tz") ?? "0"));
      if (!p) throw new HttpError(400, "Pick a real date, like 2026-12-21.");
      return p;
    }
    const d = Number(url.searchParams.get("days"));
    return [7, 30, 90, 365].includes(d) ? lastDays(d) : EVERYTHING;
  };
  const routes: Route[] = [
    [
      "GET",
      /^\/api\/state$/,
      async () => {
        const s = (await chainState()) as Record<string, unknown>;
        const { _raw, ...rest } = s;
        const st = readState(cfg.dataDir, cfg.networkPassphrase);
        return { ...rest, serverTime: new Date().toISOString(), counts: counts(db), demoRuns: st.demoRuns, waiting: pendingApprovals(db).length };
      },
    ],
    ["GET", /^\/api\/invoices$/, async () => ({ items: listInvoices(db) })],
    [
      "GET",
      /^\/api\/invoices\/([^/]+)$/,
      async (m) => {
        const d = invoiceDetail(db, decodeURIComponent(m[1] as string));
        if (!d) throw new HttpError(404, "No such invoice");
        return d;
      },
    ],
    [
      "GET",
      /^\/api\/approvals$/,
      async () => {
        const waiting = pendingApprovals(db);
        const confirmed = confirmations(db);
        const cooling = confirmed.length ? await vault.pendingAllow() : [];
        const bankChanges = confirmed.map((c) => ({ ...c, coolingOff: cooling.some((p) => destKey(p.dest) === c.destKey) }));
        // Name the supplier as the VAULT knows the account. The email's own name is only a claim.
        const active = waiting.length ? await vault.allowlist() : [];
        const pending = waiting.map(({ dest, ...p }) => {
          const hit = dest ? active.find((a) => destKey(a.dest) === destKey(dest)) : undefined;
          const asked = dest ? confirmed.find((c) => c.destKey === destKey(dest)) : undefined;
          return { ...p, confirmation: asked ? { tone: asked.tone, text: asked.text } : null, supplier: hit ? labelName(hit.label) : null, payTo: dest ? address(dest) : null, payToUrl: dest ? addressUrl(dest) : null };
        });
        return { pending, bankChanges, history: decidedApprovals(db) };
      },
    ],
    [
      "POST",
      /^\/api\/vault\/(pause|resume)$/,
      async (m) => {
        const stop = m[1] === "pause";
        const r = await ownerAction(() => owner.setPaused(stop, "dashboard"));
        return { ok: true, tx: r, message: stop ? "Stopped. The vault refuses every payment until you allow them again." : "Payments are allowed again, within your rules." };
      },
    ],
    [
      "POST",
      /^\/api\/approvals\/(\d{1,12})\/(approve|reject)$/,
      async (m) => {
        const id = Number(m[1]);
        const r = await ownerAction(() => (m[2] === "approve" ? owner.approve(id, "dashboard") : owner.reject(id, "dashboard")));
        return { ok: true, tx: r };
      },
    ],
    [
      "GET",
      /^\/api\/payees$/,
      async () => {
        const [active, cooling] = await Promise.all([vault.allowlist(), vault.pendingAllow()]);
        return { active: active.map((p) => payeeView(p, active)), coolingOff: cooling.map((p) => payeeView(p, active)), serverTime: Math.floor(Date.now() / 1000), chains: SUPPLIER_CHAINS, contacts: contactList([...active, ...cooling]) };
      },
    ],
    [
      "POST",
      /^\/api\/payees\/(apply|remove)$/,
      async (m, body) => {
        const p = await findPayee(body.dest);
        const r = await ownerAction(() => (m[1] === "apply" ? owner.applyPayee(p.dest, "dashboard") : owner.removePayee(p.dest, "dashboard")));
        return { ok: true, tx: r };
      },
    ],
    [
      "GET",
      /^\/api\/rules$/,
      async () => {
        const [rules, pending, timelock, paused] = await Promise.all([vault.rules(), vault.pendingRules(), vault.timelockSecs(), vault.isPaused()]);
        return {
          lines: renderRules(rules, timelock, { paused }).map((l) => l.text),
          rules: rulesWire(rules),
          pending: pending ? { lines: renderRules(pending.rules, timelock).map((l) => l.text), eta: pending.eta } : null,
          timelockSecs: timelock,
          paused,
          fields: FIELD_ORDER.map((f) => ({ id: f, ...RULE_FIELDS[f], value: fromUnits(rules[f]) })),
          serverTime: Math.floor(Date.now() / 1000),
          vault: { id: vault.id, url: `https://stellar.expert/explorer/testnet/contract/${vault.id}` },
        };
      },
    ],
    ["GET", /^\/api\/audit$/, async () => ({ items: auditRows(db) })],
    // ---- downloads (real files from the audit DB and the vault)
    ["GET", /^\/api\/files$/, async () => ({ ...exportCounts(db), chain: db.verifyChain() })],
    ["GET", /^\/api\/files\/payments\.csv$/, async (_m, _b, url) => paymentsCsv(db, periodOf(url))],
    ["GET", /^\/api\/files\/audit\.jsonl$/, async () => auditJsonl(db)],
    [
      "GET",
      /^\/api\/files\/suppliers\.csv$/,
      async () => {
        const [active, cooling] = await Promise.all([vault.allowlist(), vault.pendingAllow()]);
        const row = (p: PayeeEntry) => ({ ...payeeView(p, active), url: addressUrl(p.dest) });
        return suppliersCsv(active.map(row), cooling.map(row));
      },
    ],
    [
      "GET",
      /^\/api\/files\/report\.html$/,
      async (_m, _b, url) => {
        const [rules, timelock, paused] = await Promise.all([vault.rules(), vault.timelockSecs(), vault.isPaused()]);
        return reportHtml(
          db,
          { vaultId: vault.id, vaultUrl: `https://stellar.expert/explorer/testnet/contract/${vault.id}`, rules: renderRules(rules, timelock, { paused }).map((l) => l.text), chain: db.verifyChain() },
          periodOf(url),
        );
      },
    ],
    [
      "GET",
      /^\/api\/files\/proof\/([^/]+)\.html$/,
      async (m) => {
        const f = proofHtml(db, decodeURIComponent(m[1] as string));
        if (!f) throw new HttpError(404, "No such invoice");
        return f;
      },
    ],
    [
      "GET",
      /^\/api\/files\/proof\/([^/]+)$/,
      async (m) => {
        const f = proofJson(db, decodeURIComponent(m[1] as string));
        if (!f) throw new HttpError(404, "No such invoice");
        return f;
      },
    ],
    ["GET", /^\/api\/audit\/verify$/, async () => db.verifyChain()],
    ["GET", /^\/api\/audit\/anchor$/, async () => ({ ...(await owner.checkAnchor()), accountUrl: `https://stellar.expert/explorer/testnet/account/${owner.address}` })],
    [
      "POST",
      /^\/api\/audit\/anchor$/,
      async () => {
        const r = await owner.anchorLog("dashboard");
        return { ok: true, tx: r, message: `Entry ${r.seq}'s hash is on Stellar now. Rewriting anything up to it will show.` };
      },
    ],
    [
      "GET",
      /^\/api\/trick\/presets$/,
      async () => {
        const st = readState(cfg.dataDir, cfg.networkPassphrase);
        return { items: presets(st.accounts.acme ?? "", st.accounts.attacker ?? Keypair.random().publicKey(), st.demoRuns) };
      },
    ],
    [
      "POST",
      /^\/api\/trick$/,
      async (_m, body) => {
        const text = typeof body.body === "string" ? body.body : "";
        const from = typeof body.from === "string" ? body.from.slice(0, 200) : "";
        if (!text.trim()) throw new HttpError(400, "Write an email first.");
        if (text.length > 10_000) throw new HttpError(400, "That email is too long (10,000 characters max).");
        const now = Date.now();
        while (checkLog.length && now - (checkLog[0] as number) > 60_000) checkLog.shift();
        if (checkLog.length >= TRICK_CHECKS_PER_MINUTE) throw new HttpError(429, `That's ${TRICK_CHECKS_PER_MINUTE} checks this minute. Wait a moment and try again.`);
        checkLog.push(now);
        const orders = loadOrders(Math.max(1, readState(cfg.dataDir, cfg.networkPassphrase).demoRuns));
        return assess({ vault, suppliers, orders, db }, from, text);
      },
    ],
    [
      "POST",
      /^\/api\/trick\/([0-9a-f]{12})\/record$/,
      async (m) => {
        const now = Date.now();
        while (trickLog.length && now - (trickLog[0] as number) > 3_600_000) trickLog.shift();
        if (trickLog.length && now - (trickLog[trickLog.length - 1] as number) < 10_000) throw new HttpError(429, "One recording every 10 seconds, please.");
        if (trickLog.length >= 30) throw new HttpError(429, "That's 30 recordings this hour; testnet fees come from the AI's account. Try again later.");
        trickLog.push(now);
        const r = await record(m[1] as string, { vault, client, agent: agentKey, db });
        invalidate();
        if ("error" in r) throw new HttpError(409, r.error);
        return r;
      },
    ],
    // ---- live email (optional). The password is stored on this machine and never sent back.
    [
      "GET",
      /^\/api\/email$/,
      async () => {
        const inbox = opts.inbox;
        return {
          ...mailView(),
          reader: inbox ? { managed: true, ...inbox.status() } : { managed: false, running: null, since: null, lastVisit: db.getMeta("mail_last_visit"), problem: null },
          aiConnected: loadAi(cfg.dataDir) !== null,
          recent: recentMail(db),
        };
      },
    ],
    [
      "POST",
      /^\/api\/email\/(test|save)$/,
      async (m, body) => {
        const c = checkMailForm(body);
        if (!c.ok) throw new HttpError(400, c.errors.join(" "), { error: c.errors.join(" "), errors: c.errors });
        const pass = passwordFor(c.form);
        if (!pass) throw new HttpError(400, "Paste the mailbox's app password.");
        const now = Date.now();
        while (mailTests.length && now - (mailTests[0] as number) > 60_000) mailTests.shift();
        if (mailTests.length >= MAIL_TESTS_PER_MINUTE) throw new HttpError(429, "That's several sign-in tries in a minute. Wait a minute so the mail server doesn't lock the mailbox.");
        mailTests.push(now);
        const test = await testMail(c.form, pass);
        if (m[1] === "test" || !test.ok) return { ...test, saved: false };
        saveMail(c.form, pass);
        db.audit("mail_connected", { user: c.form.user, imap: c.form.imapHost, smtp: c.form.smtpHost || null, channel: "dashboard" });
        const why = opts.inbox ? await opts.inbox.restart() : null;
        return {
          ...test,
          saved: true,
          message: opts.inbox
            ? why ?? `Live email is on. Warden checks ${c.form.user} every 20 seconds while this app is open.`
            : "Saved, and live email is on. Start the reader in a terminal with: npm run inbox",
        };
      },
    ],
    [
      "POST",
      /^\/api\/email\/off$/,
      async (_m, body) => {
        const forget = body.forget === true;
        await opts.inbox?.stop();
        mailOff(forget);
        db.audit("mail_off", { forgot: forget, channel: "dashboard" });
        return { ok: true, message: forget ? "Live email is off and the mailbox settings are deleted from this computer." : "Live email is off. Your settings are kept, so you can turn it back on." };
      },
    ],
    [
      "POST",
      /^\/api\/email\/on$/,
      async () => {
        const v = mailView();
        if (!v.complete) throw new HttpError(409, "Connect a mailbox first.");
        saveMailOn();
        db.audit("mail_on", { channel: "dashboard" });
        const why = opts.inbox ? await opts.inbox.restart() : null;
        if (why) throw new HttpError(409, why);
        return { ok: true, message: opts.inbox ? "Live email is on." : "Live email is on. Start the reader in a terminal with: npm run inbox" };
      },
    ],
    // ---- AI connection (bring your own key). The key is stored on this machine and never sent back.
    ["GET", /^\/api\/ai$/, async () => aiView()],
    [
      "POST",
      /^\/api\/ai\/connect$/,
      async (_m, body) => {
        const p = typeof body.provider === "string" ? providerById(body.provider) : undefined;
        if (!p) throw new HttpError(400, "Pick an AI provider.");
        const key = cleanKey(body.key);
        if (!key) throw new HttpError(400, "That doesn't look like an API key. Paste the whole key, with no spaces in it.");
        aiBudget();
        const models = await listModels(p.id, key).catch(aiFail);
        if (!models.length) throw new HttpError(400, `${p.name} accepted the key, but it offers no chat models Warden can use.`);
        const model = typeof body.model === "string" && models.includes(body.model) ? body.model : (pickModel(p.id, models) as string);
        saveAi(cfg.dataDir, { provider: p.id, model, key });
        db.audit("ai_connected", { provider: p.id, model, channel: "dashboard" });
        return { ...aiView(), models };
      },
    ],
    [
      "GET",
      /^\/api\/ai\/models$/,
      async () => {
        const s = loadAi(cfg.dataDir);
        if (!s) throw new HttpError(409, "Connect an AI provider first.");
        return { models: await listModels(s.provider, s.key).catch(aiFail), model: s.model };
      },
    ],
    [
      "POST",
      /^\/api\/ai\/model$/,
      async (_m, body) => {
        const s = loadAi(cfg.dataDir);
        if (!s) throw new HttpError(409, "Connect an AI provider first.");
        const model = typeof body.model === "string" ? body.model : "";
        if (!(await listModels(s.provider, s.key).catch(aiFail)).includes(model)) throw new HttpError(400, "That model isn't available with this key.");
        saveAi(cfg.dataDir, { provider: s.provider, model, key: s.key });
        db.audit("ai_model_changed", { provider: s.provider, model, channel: "dashboard" });
        return aiView();
      },
    ],
    [
      "POST",
      /^\/api\/ai\/forget$/,
      async () => {
        const had = loadAi(cfg.dataDir);
        forgetAi(cfg.dataDir);
        if (had) db.audit("ai_disconnected", { provider: had.provider, channel: "dashboard" });
        return aiView();
      },
    ],
    [
      "POST",
      /^\/api\/assistant$/,
      async (_m, body) => {
        const s = loadAi(cfg.dataDir);
        if (!s) throw new HttpError(409, "Connect an AI provider first, in Settings.");
        const turns = cleanTurns(body.turns);
        if (!turns) throw new HttpError(400, `Keep each message under ${MAX_TEXT} characters and the chat under ${MAX_TURNS} messages. Start a new chat if it gets long.`);
        aiBudget();
        const ctx = await vaultNow();
        const a = await converse(s, turns, ctx).catch(aiFail);
        if (a.held.length) db.audit("assistant_held", { held: a.held, channel: "dashboard" });
        const said = turns.filter((t) => t.role === "user").map((t) => t.text);
        return { reply: a.reply, questions: a.questions, review: a.draft ? keepDraft(a.draft, `Asked Warden: ${said[said.length - 1] ?? ""}`, ctx) : null };
      },
    ],
    // ---- reviewed changes: the forms make a draft, the owner confirms it, only then is anything signed
    [
      "POST",
      /^\/api\/changes\/rules$/,
      async (_m, body) => {
        const ctx = await vaultNow();
        const input = Object.fromEntries(FIELD_ORDER.map((f) => [f, typeof body[f] === "string" ? (body[f] as string) : null]));
        return keepDraft(checked(rulesDraft(ctx.rules, input)), "Rules form on the dashboard", ctx);
      },
    ],
    [
      "POST",
      /^\/api\/changes\/supplier$/,
      async (_m, body) => {
        const ctx = await vaultNow();
        const draft = checked(supplierDraft(body, ctx.active, ctx.cooling));
        // A second account for a known supplier must not quietly replace who we ask about it.
        if (draft.email && contactOf(db, draft.slug)) throw new HttpError(400, `${draft.name} already has an email on file. Leave it empty here, or change it under "Email on file".`);
        return keepDraft(draft, "Supplier form on the dashboard", ctx);
      },
    ],
    [
      "POST",
      /^\/api\/changes\/supplier-email$/,
      async (_m, body) => {
        const ctx = await vaultNow();
        return keepDraft(checked(supplierEmailDraft(body, typeof body.slug === "string" ? contactOf(db, body.slug) : null, ctx.active, ctx.cooling)), "Email on file, dashboard", ctx);
      },
    ],
    [
      "POST",
      /^\/api\/changes\/remove-account$/,
      async (_m, body) => {
        const [p, ctx] = await Promise.all([findPayee(body.dest), vaultNow()]);
        return keepDraft(checked(removeDraft(p.dest, ctx.active, ctx.cooling)), "Bank change on the Approvals page", ctx);
      },
    ],
    [
      "POST",
      /^\/api\/changes\/([A-Za-z0-9_-]{12})\/(confirm|cancel)$/,
      async (m) => {
        const kept = drafts.get(m[1] as string);
        drafts.delete(m[1] as string); // one use, either way
        if (m[2] === "cancel") return { ok: true };
        if (!kept || Date.now() - kept.at > DRAFT_TTL) throw new HttpError(410, "This review has expired. Make the change again.");
        const ctx = await vaultNow();
        const d = kept.draft;
        if (d.kind === "rules") {
          if (diffRules(ctx.rules, d.base).length) throw new HttpError(409, "The rules changed since you reviewed this. Review the change again.");
          const r = await ownerAction(() => owner.setRules(d.next, kept.text, "dashboard"));
          return { ok: true, tx: r, message: r.eta ? `Saved. Today's rules stay in force until you apply this on the Rules page, after the ${formatDuration(ctx.timelockSecs)} cooling-off.` : "Done. The vault enforces the new rules now." };
        }
        if (d.kind === "supplier_email") {
          if (contactOf(db, d.slug) !== d.from) throw new HttpError(409, "The email on file changed since you reviewed this. Review it again.");
          setContact(db, d.slug, d.to);
          db.audit("supplier_email_set", { slug: d.slug, email: d.to, channel: "dashboard" });
          return { ok: true, message: d.to ? `Saved. Warden will ask ${d.name} at ${d.to} when an email wants new bank details.` : `Removed. Warden can't ask ${d.name} by email any more.` };
        }
        const known = [...ctx.active, ...ctx.cooling].some((p) => destKey(p.dest) === destKey(d.dest));
        if (d.kind === "add_supplier") {
          if (known) throw new HttpError(409, "That account is already on your list.");
          const r = await ownerAction(() => owner.queuePayee(d.dest, d.label, "dashboard"));
          if (d.email && !contactOf(db, d.slug)) {
            setContact(db, d.slug, d.email);
            db.audit("supplier_email_set", { slug: d.slug, email: d.email, channel: "dashboard" });
          }
          rememberSupplier(addedSuppliers, d.slug, d.name);
          const hit = suppliers.find((x) => x.slug === d.slug);
          if (hit) {
            if (!hit.names.includes(d.name)) hit.names.push(d.name);
          } else suppliers.push({ slug: d.slug, names: [d.name], domains: [] });
          return { ok: true, tx: r, message: `Added. ${d.name} can be paid after the ${formatDuration(ctx.timelockSecs)} cooling-off, once you press Activate on the Suppliers page.` };
        }
        if (!known) throw new HttpError(409, "That account isn't on your list any more.");
        const r = await ownerAction(() => owner.removePayee(d.dest, "dashboard"));
        return { ok: true, tx: r, message: `Removed. The vault will refuse payments to that ${d.name} account.` };
      },
    ],
    [
      "POST",
      /^\/api\/rules\/apply$/,
      async () => {
        const pending = await vault.pendingRules();
        if (!pending) throw new HttpError(409, "No rule change is waiting.");
        const left = pending.eta - Math.floor(Date.now() / 1000);
        if (left > 0) throw new HttpError(409, `Still cooling off: ${formatDuration(left)} to go.`);
        const r = await ownerAction(() => owner.applyRules("dashboard"));
        return { ok: true, tx: r, message: "Applied. The vault enforces the new rules now." };
      },
    ],
  ];

  routes.push(...(opts.extraRoutes ?? []));

  async function handle(method: string, url: URL, body: Record<string, unknown>): Promise<Reply> {
    try {
      for (const [m, re, handler] of routes) {
        const hit = url.pathname.match(re);
        if (hit && m === method) {
          const out = await handler(hit, body, url);
          return out instanceof FileOut ? fileReply(out) : reply(200, out);
        }
      }
      throw new HttpError(404, "No such API route");
    } catch (e) {
      return errorReply(e, opts.quiet);
    }
  }

  return { handle, close: () => db.close() };
}

export function errorReply(e: unknown, quiet?: boolean): Reply {
  if (e instanceof HttpError) return reply(e.status, e.body);
  // A broken %-escape in the address (decodeURIComponent): the request is bad, not the server.
  if (e instanceof URIError) return reply(400, { error: "That address is not valid." });
  if (!quiet) console.error(`dashboard: ${friendlyError(e)}`);
  return reply(502, { error: friendlyError(e) });
}

/** The dashboard on http://127.0.0.1 for `npm start` and `npm run dashboard`. */
export async function startServer(opts: { cfg?: Config; port?: number; quiet?: boolean } = {}): Promise<Server> {
  const cfg = opts.cfg ?? loadConfig("admin");
  const port = opts.port ?? cfg.port;
  const api = await createDashboard({ cfg, quiet: opts.quiet });
  const token = crypto.randomBytes(24).toString("base64url");
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  function send(res: http.ServerResponse, r: Reply) {
    res.writeHead(r.status, r.headers);
    res.end(r.body);
  }

  function tokenOk(req: http.IncomingMessage): boolean {
    const h = req.headers.authorization ?? "";
    const got = Buffer.from(h.startsWith("Bearer ") ? h.slice(7) : "");
    const want = Buffer.from(token);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }

  async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > MAX_BODY) throw new HttpError(413, "Request too large");
      chunks.push(c as Buffer);
    }
    return parseBody(Buffer.concat(chunks));
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!allowedHosts.has(req.headers.host ?? "")) throw new HttpError(403, "Wrong host");
      const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
      if (!url.pathname.startsWith("/api/")) {
        if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");
        return send(res, staticFile(url.pathname));
      }
      if (!tokenOk(req)) throw new HttpError(401, "Missing or wrong session token. Open the link printed when the dashboard started.");
      let body: Record<string, unknown> = {};
      if (req.method === "POST") {
        if (!(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) throw new HttpError(415, "POST bodies must be JSON");
        body = await readBody(req);
      } else if (req.method !== "GET") throw new HttpError(405, "Method not allowed");
      send(res, await api.handle(req.method, url, body));
    } catch (e) {
      send(res, errorReply(e, opts.quiet));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", (e: NodeJS.ErrnoException) =>
      reject(e.code === "EADDRINUSE" ? new Error(`Port ${port} is already in use. Is the dashboard already running? Stop it or set PORT in .env.`) : e),
    );
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const url = `http://127.0.0.1:${port}/#t=${token}`;
  return {
    url,
    token,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          api.close();
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}

if (import.meta.main) {
  const s = await startServer().catch((e: unknown) => {
    console.error(`Dashboard could not start: ${friendlyError(e)}`);
    process.exit(1);
  });
  console.log(`\nWarden dashboard (Stellar TESTNET): ${s.url}\nOpen that link in your browser. It only works on this computer. Press Ctrl+C to stop.\n`);
}
