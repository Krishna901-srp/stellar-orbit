// Warden dashboard server: node:http, 127.0.0.1 only, no framework.
// Security (critic H4): every /api request needs the session token printed at
// startup; every request must name this host (stops DNS rebinding); every POST
// must be JSON (stops plain cross-site form posts). Strict CSP on every page.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { labelName, labelSlug, loadSuppliers } from "../agent/payees.ts";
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
import { FileOut, auditJsonl, exportCounts, paymentsCsv, proofHtml, proofJson, reportHtml, suppliersCsv } from "./exports.ts";
import { assess, presets, record } from "./trick.ts";
import { auditRows, counts, decidedApprovals, invoiceDetail, listInvoices, pendingApprovals } from "./views.ts";

const WEB_DIR = path.join(ROOT, "web");
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};
const SECURITY_HEADERS = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; connect-src 'self'; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cache-Control": "no-store",
};
const MAX_BODY = 16 * 1024;

class HttpError extends Error {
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

export async function startServer(opts: { cfg?: Config; port?: number; quiet?: boolean } = {}): Promise<Server> {
  const cfg = opts.cfg ?? loadConfig("admin");
  const port = opts.port ?? cfg.port;
  const agentKey = Keypair.fromSecret(cfg.secrets.agent);
  const client = new StellarClient(cfg);
  const vault = new Vault(client, cfg.vaultId as string, agentKey.publicKey(), cfg.usdcSac);
  const db = AuditDb.open(cfg.dataDir);
  const owner = new Owner(vault, Keypair.fromSecret(cfg.secrets.human), db);
  const suppliers = loadSuppliers();
  const token = crypto.randomBytes(24).toString("base64url");
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const trickLog: number[] = [];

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

  // ---- routes
  type Handler = (m: RegExpMatchArray, body: Record<string, unknown>, url: URL) => Promise<unknown>;
  /** ?days=7|30|90|365, anything else means everything. */
  const daysOf = (url: URL) => {
    const d = Number(url.searchParams.get("days"));
    return [7, 30, 90, 365].includes(d) ? d : null;
  };
  const routes: Array<[string, RegExp, Handler]> = [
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
    ["GET", /^\/api\/approvals$/, async () => ({ pending: pendingApprovals(db), history: decidedApprovals(db) })],
    [
      "POST",
      /^\/api\/approvals\/(\d+)\/(approve|reject)$/,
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
        return { active: active.map((p) => payeeView(p, active)), coolingOff: cooling.map((p) => payeeView(p, active)), serverTime: Math.floor(Date.now() / 1000) };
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
          serverTime: Math.floor(Date.now() / 1000),
          vault: { id: vault.id, url: `https://stellar.expert/explorer/testnet/contract/${vault.id}` },
        };
      },
    ],
    ["GET", /^\/api\/audit$/, async () => ({ items: auditRows(db) })],
    // ---- downloads (real files from the audit DB and the vault)
    ["GET", /^\/api\/files$/, async () => ({ ...exportCounts(db), chain: db.verifyChain() })],
    ["GET", /^\/api\/files\/payments\.csv$/, async (_m, _b, url) => paymentsCsv(db, daysOf(url))],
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
          daysOf(url),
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
        return assess(vault, suppliers, from, text);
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
  ];

  // ---- HTTP plumbing
  function send(res: http.ServerResponse, status: number, body: unknown, type = "application/json; charset=utf-8") {
    res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": type });
    res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  }

  function sendFile(res: http.ServerResponse, f: FileOut) {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": f.type,
      "Content-Disposition": `attachment; filename="${f.name.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
      "Cache-Control": "no-store",
    });
    res.end(f.body);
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
    if (!size) return {};
    try {
      const v = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
      return v as Record<string, unknown>;
    } catch {
      throw new HttpError(400, "Body must be a JSON object");
    }
  }

  function serveStatic(urlPath: string, res: http.ServerResponse) {
    const rel = urlPath === "/" ? "index.html" : decodeURIComponent(urlPath).replace(/^\/+/, "");
    const file = path.resolve(WEB_DIR, rel);
    const type = MIME[path.extname(file)];
    if (!file.startsWith(WEB_DIR + path.sep) || !type || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, "Not found", "text/plain");
    send(res, 200, fs.readFileSync(file), type);
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!allowedHosts.has(req.headers.host ?? "")) throw new HttpError(403, "Wrong host");
      const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
      if (!url.pathname.startsWith("/api/")) {
        if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");
        return serveStatic(url.pathname, res);
      }
      if (!tokenOk(req)) throw new HttpError(401, "Missing or wrong session token. Open the link printed when the dashboard started.");
      let body: Record<string, unknown> = {};
      if (req.method === "POST") {
        if (!(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) throw new HttpError(415, "POST bodies must be JSON");
        body = await readBody(req);
      } else if (req.method !== "GET") throw new HttpError(405, "Method not allowed");
      for (const [method, re, handler] of routes) {
        const m = url.pathname.match(re);
        if (m && method === req.method) {
          const out = await handler(m, body, url);
          if (out instanceof FileOut) return sendFile(res, out);
          return send(res, 200, out);
        }
      }
      throw new HttpError(404, "No such API route");
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, e.body);
      if (!opts.quiet) console.error(`dashboard: ${friendlyError(e)}`);
      send(res, 502, { error: friendlyError(e) });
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
          db.close();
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
