// Live tests against the vault from `npm run setup` (Stellar testnet; needs a funded .env).
// Run: npm run test:live
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { loadConfig } from "../src/config.ts";
import { readState } from "../src/ops/state.ts";
import { ONE_USDC } from "../src/stellar/codec.ts";
import { submitRefusedPay } from "../src/stellar/refused.ts";
import { StellarClient } from "../src/stellar/tx.ts";
import { Vault } from "../src/stellar/vault.ts";

const cfg = loadConfig("agent");
const state = readState(cfg.dataDir, cfg.networkPassphrase);
const agent = Keypair.fromSecret(cfg.secrets.agent);
const vault = new Vault(new StellarClient(cfg), cfg.vaultId as string, agent.publicKey(), cfg.usdcSac);
const tag = crypto.randomBytes(4).toString("hex").toUpperCase();
const acme = { kind: "stellar" as const, address: state.accounts.acme as string };
const attacker = { kind: "stellar" as const, address: state.accounts.attacker as string };

test("views read the frozen demo setup from the chain", async () => {
  const [rules, timelock, cctp] = await Promise.all([vault.rules(), vault.timelockSecs(), vault.cctp()]);
  assert.equal(rules.approvalThreshold, 100n * ONE_USDC);
  assert.equal(rules.perTxCap, 400n * ONE_USDC);
  assert.equal(timelock, cfg.timelockSecs);
  assert.equal(cctp.maxFee, 600_000n);
});

test("agent pays Acme 1 USDC, and the invoice is then marked paid", async () => {
  const invoice = `LIVE/${tag}-PAY`;
  const before = await vault.balance(acme.address);
  const { tx, id } = await vault.pay(agent, acme, ONE_USDC, invoice, "warden:live-test");
  assert.equal(tx.status, "SUCCESS");
  assert.equal(await vault.balance(acme.address), before + ONE_USDC);
  assert.equal(await vault.invoicePaid(invoice), id);
  const dup = await vault.check(acme, ONE_USDC, invoice);
  assert.deepEqual(dup, { ok: false, code: 18, name: "DuplicateInvoice" });
});

test("a refused payment lands on-chain as FAILED with the vault's own code", async () => {
  const r = await submitRefusedPay(vault, agent, attacker, 5n * ONE_USDC, `LIVE/${tag}-FRAUD`, "warden:live-test");
  assert.equal(r.kind, "recorded");
  if (r.kind !== "recorded") return;
  assert.equal(r.status, "FAILED");
  assert.equal(r.code, 4);
  assert.ok(r.chainCodes.includes(4), `chain codes: ${r.chainCodes}`);
  assert.equal(r.codeSource, "chain");
  console.log(`    FAILED tx with Error(Contract, #4): https://stellar.expert/explorer/testnet/tx/${r.hash}`);
});
