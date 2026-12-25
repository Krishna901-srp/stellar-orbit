// The desktop app's pieces that run without Electron: sealed secret files,
// the Email settings, and the first-run setup routes.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { ENV_PATH, flushSecretFiles, readSecretFile, removeSecretFile, unlockSecretFiles, useStore, writeSecretFile, type SecretCodec } from "../src/config.ts";
import { checkMailForm, mailOff, mailView, passwordFor, saveMail } from "../src/mail/settings.ts";
import { createFirstRun } from "../src/web/firstrun.ts";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "warden-desktop-test-"));
const dataDir = path.join(home, "data");
fs.mkdirSync(dataDir, { recursive: true });
after(() => {
  useStore({ envFile: ENV_PATH });
  fs.rmSync(home, { recursive: true, force: true });
});

/** A stand-in key store: reversible, and visibly not plain text. */
const fake: SecretCodec = {
  name: "Test key store",
  encrypt: async (s) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 0x5a)),
  decrypt: async (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString("utf8"),
};

test("with a key store, secret files are sealed on disk and readable at once", async () => {
  const file = path.join(home, "sealed.env");
  useStore({ envFile: file, codec: fake, fixed: { DATA_DIR: dataDir } });
  writeSecretFile(file, "AGENT_SECRET=SXYZ\n");
  assert.equal(readSecretFile(file), "AGENT_SECRET=SXYZ\n", "the new text is in force before the disk write ends");
  await flushSecretFiles();
  const raw = fs.readFileSync(file, "utf8");
  assert.ok(raw.startsWith("WARDEN-SEALED-1\n"));
  assert.ok(!raw.includes("SXYZ"), "the secret is not on disk in plain text");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("a sealed file is unlocked once at start, and a plain one is left alone", async () => {
  const sealed = path.join(home, "other.env");
  fs.writeFileSync(sealed, `WARDEN-SEALED-1\n${(await fake.encrypt("K=V\n")).toString("base64")}\n`);
  const plain = path.join(home, "plain.env");
  fs.writeFileSync(plain, "P=1\n");
  useStore({ envFile: sealed, codec: fake });
  await unlockSecretFiles([sealed, plain, path.join(home, "missing.env")]);
  assert.equal(readSecretFile(sealed), "K=V\n");
  assert.equal(readSecretFile(plain), "P=1\n");
  assert.equal(readSecretFile(path.join(home, "missing.env")), "");
});

test("without the key store, a sealed file says to open the Warden app", () => {
  const file = path.join(home, "locked.env");
  fs.writeFileSync(file, "WARDEN-SEALED-1\nAAAA\n");
  useStore({ envFile: file, codec: null });
  assert.throws(() => readSecretFile(file), /Open it with the Warden app/);
});

test("removing a secret file also forgets its decrypted copy", async () => {
  const file = path.join(home, "ai.json");
  useStore({ envFile: path.join(home, "x.env"), codec: fake });
  writeSecretFile(file, '{"key":"sk-test"}');
  await flushSecretFiles();
  removeSecretFile(file);
  await flushSecretFiles();
  assert.equal(readSecretFile(file), "");
  assert.equal(fs.existsSync(file), false);
});

test("the Email form explains each problem in plain words", () => {
  const bad = checkMailForm({ preset: "other", user: "not-an-address", imapHost: "bad host", imapPort: "99999" });
  assert.equal(bad.ok, false);
  if (bad.ok) return;
  assert.ok(bad.errors.some((e) => /full email address/.test(e)));
  assert.ok(bad.errors.some((e) => /incoming \(IMAP\) server's name/.test(e)));
  assert.ok(bad.errors.some((e) => /IMAP port must be a number/.test(e)));

  const gmail = checkMailForm({ preset: "gmail", user: "warden@example.com", pass: "abcd efgh ijkl mnop" });
  assert.equal(gmail.ok, true);
  if (!gmail.ok) return;
  assert.equal(gmail.form.imapHost, "imap.gmail.com");
  assert.equal(gmail.form.pass, "abcdefghijklmnop", "Gmail shows app passwords in groups of four; the spaces are dropped");
});

test("the Email page never receives the password, and turning off can forget it", () => {
  const env = path.join(home, "mail.env");
  fs.writeFileSync(env, "");
  useStore({ envFile: env, codec: null, fixed: { DATA_DIR: dataDir } });
  const c = checkMailForm({ preset: "gmail", user: "warden@example.com", pass: "secretpass1234" });
  assert.ok(c.ok);
  if (!c.ok) return;
  saveMail(c.form, c.form.pass);
  const view = mailView();
  assert.equal(view.on, true);
  assert.equal(view.hasPassword, true);
  assert.ok(!JSON.stringify(view).includes("secretpass1234"));

  // An empty password field keeps the saved one, but only for the same mailbox.
  assert.equal(passwordFor({ ...c.form, pass: "" }), "secretpass1234");
  assert.equal(passwordFor({ ...c.form, pass: "", user: "someone@example.com" }), null);

  mailOff(true);
  assert.ok(!fs.readFileSync(env, "utf8").includes("secretpass1234"));
  assert.equal(mailView().on, false);
});

test("setup refuses bad rules and junk AI keys before doing anything", async () => {
  const env = path.join(home, "setup.env");
  fs.writeFileSync(env, "");
  useStore({ envFile: env, codec: null, fixed: { DATA_DIR: dataDir } });
  const fr = createFirstRun({ onReady: async () => undefined });
  const call = async (method: string, route: string, body: Record<string, unknown> = {}) => {
    const r = await fr.handle(method, new URL(`warden://app${route}`), body);
    return { status: r.status, json: JSON.parse(String(r.body)) };
  };

  const view = await call("GET", "/api/setup");
  assert.equal(view.status, 200);
  assert.equal(view.json.ready, false);
  assert.equal(view.json.job.state, "idle");
  assert.ok(view.json.providers.length >= 4);
  assert.ok(Object.keys(view.json.defaults).length >= 4);

  const rules = await call("POST", "/api/setup/start", { mode: "business", rules: { dailyLimit: "lots" } });
  assert.equal(rules.status, 400);
  assert.ok(rules.json.errors.length >= 1);
  assert.equal((await call("GET", "/api/setup")).json.job.state, "idle", "nothing started");

  assert.equal((await call("POST", "/api/setup/ai", { provider: "nope", key: "x" })).status, 400);
  const junk = await call("POST", "/api/setup/ai", { provider: "anthropic", key: "abc" });
  assert.equal(junk.status, 400);
  assert.match(junk.json.error, /doesn't look like an API key/);

  assert.equal((await call("POST", "/api/setup/finish")).status, 409, "can't finish before setup ran");
  assert.equal((await call("GET", "/api/elsewhere")).status, 404);
});
