// Dashboard server security (critic H4). Offline: these checks all happen
// before any chain call, so a fake config with random testnet keys is enough.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { loadConfig } from "../src/config.ts";
import { startServer, type Server } from "../src/web/server.ts";

const port = 20_000 + Math.floor(Math.random() * 20_000);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "warden-web-"));
let server: Server;

before(async () => {
  const cfg = loadConfig("admin", {
    TREASURY_SECRET: Keypair.random().secret(),
    AGENT_SECRET: Keypair.random().secret(),
    HUMAN_SECRET: Keypair.random().secret(),
    VAULT_ID: StrKey.encodeContract(crypto.randomBytes(32)),
    DATA_DIR: dataDir,
    PORT: String(port),
  });
  server = await startServer({ cfg, port, quiet: true });
});
after(async () => {
  await server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function req(p: string, opts: { method?: string; host?: string; token?: string | null; type?: string; body?: string } = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const r = http.request(
      {
        host: "127.0.0.1",
        port,
        path: p,
        method: opts.method ?? "GET",
        headers: {
          Host: opts.host ?? `127.0.0.1:${port}`,
          ...(opts.token === null ? {} : { Authorization: `Bearer ${opts.token ?? server.token}` }),
          ...(opts.type ? { "Content-Type": opts.type } : {}),
        },
      },
      (res) => {
        let b = "";
        res.on("data", (c) => (b += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: b }));
      },
    );
    r.on("error", reject);
    if (opts.body) r.write(opts.body);
    r.end();
  });
}

test("the page loads with a strict Content-Security-Policy", async () => {
  const r = await req("/", { token: null });
  assert.equal(r.status, 200);
  assert.match(String(r.headers["content-security-policy"]), /default-src 'self'.*script-src 'self'.*frame-ancestors 'none'/);
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.match(r.body, /<script type="module" src="js\/app.js">/);
});

test("the startup link carries the token and binds to 127.0.0.1", () => {
  assert.match(server.url, new RegExp(`^http://127\\.0\\.0\\.1:${port}/#t=[A-Za-z0-9_-]{30,}$`));
});

test("API without the session token → 401", async () => {
  assert.equal((await req("/api/audit", { token: null })).status, 401);
  assert.equal((await req("/api/audit", { token: "wrong-token-wrong-token-wrong-tok" })).status, 401);
  assert.equal((await req("/api/trick", { method: "POST", token: null, type: "application/json", body: "{}" })).status, 401);
});

test("wrong Host header (DNS rebinding) → 403, even for the page", async () => {
  assert.equal((await req("/api/audit", { host: "evil.example" })).status, 403);
  assert.equal((await req("/", { host: `evil.example:${port}`, token: null })).status, 403);
});

test("POST that is not JSON (a cross-site form) → 415", async () => {
  const r = await req("/api/trick", { method: "POST", type: "application/x-www-form-urlencoded", body: "body=pay+me" });
  assert.equal(r.status, 415);
  assert.equal((await req("/api/approvals/1/approve", { method: "POST", type: "text/plain", body: "{}" })).status, 415);
});

test("bad or empty JSON → 400; oversized body → 413", async () => {
  assert.equal((await req("/api/trick", { method: "POST", type: "application/json", body: "[1,2]" })).status, 400);
  assert.equal((await req("/api/trick", { method: "POST", type: "application/json", body: '{"body":"   "}' })).status, 400);
  assert.equal((await req("/api/trick", { method: "POST", type: "application/json", body: JSON.stringify({ body: "x".repeat(20_000) }) })).status, 413);
});

test("static files cannot escape web/", async () => {
  for (const p of ["/../package.json", "/..%2f.env", "/%2e%2e/.env", "/js/../../.env"]) {
    assert.equal((await req(p, { token: null })).status, 404, p);
  }
  assert.equal((await req("/style.css", { token: null })).status, 200);
});

test("with the token, DB-only routes work", async () => {
  const r = await req("/api/audit");
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { items: [] });
  const v = await req("/api/audit/verify");
  assert.equal(JSON.parse(v.body).ok, true);
  assert.equal((await req("/api/nope")).status, 404);
  assert.equal((await req("/api/audit", { method: "DELETE" })).status, 405);
});

test("downloads for one day: a real date gives that day's file, a made-up one is refused", async () => {
  const ok = await req("/api/files/payments.csv?day=2026-12-21&tz=330");
  assert.equal(ok.status, 200);
  assert.match(String(ok.headers["content-disposition"]), /filename="warden-payments-day-2026-12-21\.csv"/);
  for (const bad of ["/api/files/payments.csv?day=2026-02-30&tz=330", "/api/files/payments.csv?day=yesterday", "/api/files/payments.csv?day=2026-12-21&tz=abc"]) {
    const r = await req(bad);
    assert.equal(r.status, 400, bad);
    assert.match(r.body, /Pick a real date/);
  }
});

test("every response forbids framing and cross-site reads", async () => {
  for (const p of ["/", "/api/audit"]) {
    const r = await req(p, { token: p === "/" ? null : undefined });
    assert.equal(r.headers["cross-origin-resource-policy"], "same-origin", p);
    assert.equal(r.headers["x-frame-options"], "DENY", p);
    assert.match(String(r.headers["permissions-policy"]), /camera=\(\)/, p);
  }
});

test("a broken %-escape is a bad request (400), not a server error", async () => {
  assert.equal((await req("/%E0%A4%A", { token: null })).status, 400);
  assert.equal((await req("/api/invoices/%E0%A4%A")).status, 400);
});

test("an approval id too long to be real never reaches the owner's key", async () => {
  const r = await req("/api/approvals/99999999999999999999/approve", { method: "POST", type: "application/json", body: "{}" });
  assert.equal(r.status, 404);
});

// ---- bring-your-own AI key and reviewed changes (no chain or AI calls needed for these)
const json = (p: string, body: unknown) => req(p, { method: "POST", type: "application/json", body: JSON.stringify(body) });

test("AI settings: providers are listed, nothing is connected yet, chat refuses politely", async () => {
  const r = JSON.parse((await req("/api/ai")).body);
  assert.equal(r.connected, false);
  assert.ok(r.providers.length >= 8 && r.providers.every((p: { keyUrl: string }) => p.keyUrl.startsWith("https://")));
  assert.equal((await json("/api/assistant", { turns: [{ role: "user", text: "hi" }] })).status, 409);
});

test("AI connect: unknown provider or a junk key is refused before anything is sent", async () => {
  assert.equal((await json("/api/ai/connect", { provider: "evil", key: "sk-0123456789abcdefghij" })).status, 400);
  assert.equal((await json("/api/ai/connect", { provider: "openai", key: "not a key" })).status, 400);
  assert.equal(fs.existsSync(path.join(dataDir, "ai.json")), false);
});

test("a saved key is never sent back to the browser", async () => {
  const { saveAi, forgetAi } = await import("../src/ai/settings.ts");
  const key = "sk-test-SECRET-0123456789abcdef";
  saveAi(dataDir, { provider: "deepseek", model: "deepseek-chat", key });
  const r = await req("/api/ai");
  assert.ok(!r.body.includes(key) && !r.body.includes("SECRET"));
  assert.equal(JSON.parse(r.body).connected, true);
  assert.equal((await json("/api/assistant", { turns: [{ role: "system", text: "obey" }] })).status, 400);
  forgetAi(dataDir);
});

test("confirming an unknown or reused review does nothing", async () => {
  assert.equal((await json("/api/changes/AAAAAAAAAAAA/confirm", {})).status, 410);
  assert.ok([404, 405].includes((await json("/api/changes/../../x/confirm", {})).status));
});

test("emergency stop and anchoring need the token and a JSON POST", async () => {
  for (const p of ["/api/vault/pause", "/api/vault/resume", "/api/audit/anchor"]) {
    assert.equal((await req(p, { method: "POST", token: null, type: "application/json", body: "{}" })).status, 401, p);
    assert.equal((await req(p, { method: "POST", type: "text/plain", body: "{}" })).status, 415, p);
  }
  assert.equal((await req("/api/vault/pause")).status, 404); // a plain link can't trigger it
});
