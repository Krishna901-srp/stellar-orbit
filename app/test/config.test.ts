import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Keypair, Networks } from "@stellar/stellar-sdk";
import { describeConfig, loadConfig, ROOT } from "../src/config.ts";

const VAULT = "CCIIK6WRWD4VJKRCLCMSEHIMEDN3S3Y63VPGFJEUN4W7GYU7K4KEMECT";

test("refuses any network but testnet", () => {
  assert.throws(() => loadConfig("offline", { NETWORK_PASSPHRASE: Networks.PUBLIC }), /testnet-only/);
  assert.doesNotThrow(() => loadConfig("offline", {}));
});

test("lists every problem at once, each with its fix", () => {
  try {
    loadConfig("agent", { AGENT_SECRET: "", PORT: "x", RPC_URL: "http://example.com", DATA_DIR: "/nonexistent-warden" });
    assert.fail("should throw");
  } catch (e) {
    const m = (e as Error).message;
    assert.match(m, /AGENT_SECRET is missing → run: npm run setup/);
    assert.match(m, /PORT must be a whole number/);
    assert.match(m, /RPC_URL must be an https URL/);
    assert.match(m, /No vault yet/);
  }
});

test("rejects a public key that does not match its secret", () => {
  const a = Keypair.random();
  assert.throws(
    () => loadConfig("agent", { AGENT_SECRET: a.secret(), AGENT_PUBLIC: Keypair.random().publicKey(), VAULT_ID: VAULT }),
    /AGENT_PUBLIC does not match/,
  );
});

test("the printable config never contains a secret", () => {
  const keys = [Keypair.random(), Keypair.random(), Keypair.random()] as const;
  const cfg = loadConfig("admin", {
    TREASURY_SECRET: keys[0].secret(),
    AGENT_SECRET: keys[1].secret(),
    HUMAN_SECRET: keys[2].secret(),
    VAULT_ID: VAULT,
  });
  const printed = JSON.stringify(describeConfig(cfg));
  for (const k of keys) {
    assert.ok(!printed.includes(k.secret()), "secret leaked");
    assert.ok(printed.includes(k.publicKey()));
  }
});

test("only config.ts reads process.env", () => {
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) walk(p);
      else if (p.endsWith(".ts") && !p.endsWith(path.join("src", "config.ts")) && /process\.env\b/.test(fs.readFileSync(p, "utf8"))) offenders.push(path.relative(ROOT, p));
    }
  };
  for (const d of ["app/src", "scripts"]) walk(path.join(ROOT, d));
  assert.deepEqual(offenders, []);
});
