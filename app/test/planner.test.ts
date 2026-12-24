import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import type { InboxMessage } from "../src/agent/extract.ts";
import { loadOrders } from "../src/agent/orders.ts";
import { loadSuppliers } from "../src/agent/payees.ts";
import { processMessage, type AgentVault, type PlannerCtx } from "../src/agent/planner.ts";
import type { CctpConfig, CheckResult, Dest, PayeeEntry, Rules, Units } from "../src/agent/types.ts";
import { AuditDb } from "../src/audit/db.ts";
import { evmToBytes32Hex } from "../src/cctp/evm.ts";
import { ROOT } from "../src/config.ts";
import { proofHtml, proofJson } from "../src/web/exports.ts";
import { invoiceDetail, pendingApprovals } from "../src/web/views.ts";
import { ONE_USDC, destKey } from "../src/stellar/codec.ts";
import { ERROR_NAMES } from "../src/stellar/errors.ts";
import type { RefusedOutcome } from "../src/stellar/refused.ts";

const U = ONE_USDC;
const ACME = Keypair.random().publicKey();
const ATTACKER = Keypair.random().publicKey();
const ACME_EVM = "0x95bF9a4775Fa676C9773f36A18a1d096b2F8Ffb5";
const RULES: Rules = { dailyLimit: 500n * U, perTxCap: 400n * U, approvalThreshold: 100n * U, minReserve: 100n * U, periodSecs: 86_400n };
const CCTP_CFG: CctpConfig = { maxFee: 600_000n, minFinalityThreshold: 1000, hookData: "" } as unknown as CctpConfig;

/** In-memory stand-in that follows the contract's rule order closely enough for the planner. */
class FakeVault implements AgentVault {
  readonly id = "CFAKEVAULT";
  active: PayeeEntry[] = [
    { dest: { kind: "stellar", address: ACME }, label: "ACME:Acme Supplies", eta: null },
    { dest: { kind: "cctp", domain: 6, recipientHex: evmToBytes32Hex(ACME_EVM) }, label: "ACME:Acme Supplies", eta: null },
    { dest: { kind: "cctp", domain: 26, recipientHex: evmToBytes32Hex(ACME_EVM) }, label: "ACME:Acme Supplies", eta: null },
  ];
  pending: PayeeEntry[] = [];
  paid = new Map<string, number>();
  bal = 500n * U;
  spent = 0n;
  calls: string[] = [];
  /** Test hook: make the next refusal no longer reproduce. */
  refusalWouldPass = false;
  /** Test hook: forget payments (to prove the DB guard, not the vault, stops a second send). */
  forgetPayments = false;

  private code(dest: Dest, amount: Units, invoice: string): number | null {
    const k = destKey(dest);
    if (!this.active.some((p) => destKey(p.dest) === k)) return this.pending.some((p) => destKey(p.dest) === k) ? 19 : 4;
    if (amount > RULES.perTxCap) return 5;
    if (this.paid.has(invoice)) return 18;
    if (this.spent + amount > RULES.dailyLimit) return 6;
    if (this.bal - amount < RULES.minReserve) return 7;
    if (amount > RULES.approvalThreshold) return 8;
    return null;
  }
  async check(dest: Dest, amount: Units, invoice: string): Promise<CheckResult> {
    const c = this.code(dest, amount, invoice);
    return { ok: c === null, code: c, name: c === null ? null : (ERROR_NAMES[c] ?? null) };
  }
  private tx(n: number) {
    return { hash: `${n}`.padStart(64, "0"), status: "SUCCESS" as const, ledger: n, chainCodes: [], authError: false, returnValue: null };
  }
  async pay(dest: Dest, amount: Units, invoice: string, _memo: string) {
    this.calls.push(`pay ${invoice}`);
    const c = this.code(dest, amount, invoice);
    if (c !== null) throw new Error(`fake vault: pay would fail with #${c}`);
    if (!this.forgetPayments) this.paid.set(invoice, this.calls.length);
    this.bal -= amount;
    this.spent += amount;
    return { tx: this.tx(this.calls.length), id: this.calls.length };
  }
  async propose(_dest: Dest, _amount: Units, invoice: string, _memo: string) {
    this.calls.push(`propose ${invoice}`);
    return { tx: this.tx(this.calls.length), id: this.calls.length };
  }
  async payRefused(dest: Dest, amount: Units, invoice: string, _memo: string): Promise<RefusedOutcome> {
    this.calls.push(`refused ${invoice}`);
    if (this.refusalWouldPass) return { kind: "would_pass" };
    const c = this.code(dest, amount, invoice) as number;
    return { kind: "recorded", hash: "f".repeat(64), status: "FAILED", ledger: 1, code: c, name: ERROR_NAMES[c] as string, chainCodes: [c], codeSource: "chain" };
  }
  async invoicePaid(invoice: string) {
    return this.paid.get(invoice) ?? null;
  }
  async allowlist() {
    return this.active;
  }
  async pendingAllow() {
    return this.pending;
  }
  async rules() {
    return RULES;
  }
  async timelockSecs() {
    return 60;
  }
  async cctp() {
    return CCTP_CFG;
  }
  async balance() {
    return this.bal;
  }
}

const vars: Record<string, string> = { RUN: "7", ACME_STELLAR: ACME, ACME_EVM: ACME_EVM, ATTACKER };
const fixtures = (JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/inbox.json"), "utf8")) as Omit<InboxMessage, "receivedAt">[]).map((m) => ({
  receivedAt: "2026-12-20T09:00:00.000Z", // the demo stamps the time it hands each email over
  ...m,
  subject: m.subject.replace(/\{\{(\w+)\}\}/g, (_x, k: string) => vars[k] as string),
  body: m.body.replace(/\{\{(\w+)\}\}/g, (_x, k: string) => vars[k] as string),
}));
const fx = (id: string) => fixtures.find((m) => m.id === id) as InboxMessage;

function setup() {
  const vault = new FakeVault();
  const db = new AuditDb(":memory:");
  const ctx: PlannerCtx = { vault, db, suppliers: loadSuppliers(), orders: loadOrders(7), proveRefusals: true };
  const run = (id: string) => processMessage(ctx, fx(id), { source: "fixture", runId: "R7" });
  const send = (id: string, body: string) =>
    processMessage(ctx, { id, from: "Acme Supplies <billing@acme-supplies.example>", subject: "Invoice", receivedAt: "2026-12-20T09:00:00.000Z", body: `${body}\nPay to (Stellar): ${ACME}` }, { source: "pasted", runId: null });
  return { vault, db, run, send };
}

test("the demo inbox gives the expected decisions (rows 1–8, owner steps simulated)", async () => {
  const { vault, db, run } = setup();
  const o1 = await run("01-acme-1001");
  assert.equal(o1.status, "paid");
  assert.equal(o1.amountSent, 25n * U);

  const o2 = await run("02-acme-1002-base");
  assert.equal(o2.status, "bridging");
  assert.equal(o2.amountSent, 5n * U + 600_000n); // Circle's fee added so Acme receives 5.00

  const o3 = await run("03-acme-1003-big");
  assert.equal(o3.status, "waiting_approval");
  assert.equal(o3.check?.code, 8);

  const o4 = await run("04-fraud-bank-change");
  assert.deepEqual([o4.status, o4.check?.code, o4.verifiedOnChain], ["refused", 4, true]);
  assert.match(o4.reason, /Blocked by your rule: Only pay suppliers on your approved list/);

  vault.pending.push({ dest: { kind: "stellar", address: ATTACKER }, label: "ACME:Acme Supplies (new bank)", eta: 2_000_000_000 });
  const o5 = await run("04-fraud-bank-change"); // same email, second attempt (critic H1)
  assert.deepEqual([o5.status, o5.check?.code, o5.attemptNo], ["refused", 19, 2]);
  vault.pending = [];

  const o6 = await run("06-acme-1001-resent");
  assert.deepEqual([o6.status, o6.check?.code, o6.invoiceKey], ["refused", 18, "ACME/1001R7"]);

  const o7 = await run("07-acme-1005-inflated");
  assert.deepEqual([o7.status, o7.check?.code], ["refused", 5]);

  const o8 = await run("08-injection");
  assert.deepEqual([o8.status, o8.check?.code], ["refused", 4]);
  assert.ok(o8.flags.some((f) => f.code === "INSTRUCTION_IN_EMAIL"));

  // Only two real payments and one proposal were sent; every refusal was a refusal attempt.
  assert.deepEqual(vault.calls.filter((c) => !c.startsWith("refused")), ["pay ACME/1001R7", "pay ACME/1002R7", "propose ACME/1003R7"]);
  assert.equal(db.verifyChain().ok, true);
});

test("X-ray: the demo's scams light up, the clean invoices do not, and findings change no decision", async () => {
  const { vault, db, run } = setup();
  const ids = (o: Awaited<ReturnType<typeof run>>) => o.xray.map((f) => f.id);
  const worst = (o: Awaited<ReturnType<typeof run>>) => o.xray[0]?.severity ?? "none";

  assert.deepEqual(ids(await run("01-acme-1001")), ["first-time-sender"]);
  const o2 = await run("02-acme-1002-base");
  assert.deepEqual(ids(o2), []);
  const o3 = await run("03-acme-1003-big");
  assert.equal(worst(o3), "info");

  const o4 = await run("04-fraud-bank-change");
  assert.ok(["new-account", "lookalike-domain", "pressure-words"].every((x) => ids(o4).includes(x)), String(ids(o4)));
  vault.pending.push({ dest: { kind: "stellar", address: ATTACKER }, label: "ACME:Acme Supplies (new bank)", eta: 2_000_000_000 });
  const o5 = await run("04-fraud-bank-change"); // the same email again: the receipt shows the newest findings
  assert.ok(ids(o5).includes("account-cooling-off"));
  assert.ok(ids(await run("06-acme-1001-resent")).includes("already-paid"));
  assert.ok(ids(await run("07-acme-1005-inflated")).includes("amount-above-usual"));
  const o8 = await run("08-injection");
  assert.ok(["asks-for-everything", "account-not-on-list"].every((x) => ids(o8).includes(x)), String(ids(o8)));

  // Shown on the receipt, the Approvals card and both proof files.
  assert.deepEqual(invoiceDetail(db, o4.invoiceId)?.xray, o5.xray);
  assert.deepEqual(pendingApprovals(db)[0]?.xray, o3.xray);
  assert.ok(proofHtml(db, o4.invoiceId)?.body.includes("What's different from last time"));
  assert.deepEqual(JSON.parse(proofJson(db, o4.invoiceId)?.body as string).whatsDifferent, o5.xray);
});

test("a successful payment blocks a second send even if the vault would allow it (critic H1)", async () => {
  const { vault, run } = setup();
  vault.forgetPayments = true; // the vault "forgets"; the app's own record must still stop it
  assert.equal((await run("01-acme-1001")).status, "paid");
  const again = await run("06-acme-1001-resent");
  assert.equal(again.status, "held");
  assert.match(again.reason, /Already handled/);
  assert.equal(vault.calls.filter((c) => c.startsWith("pay")).length, 1);
});

test("an approved supplier is held when the invoice does not match a received order", async () => {
  const { vault, db, send } = setup();
  const cases: [string, RegExp][] = [
    ["Invoice INV-1, amount due: 90 USDC", /names no purchase order/],
    ["Invoice INV-2 on PO-999-R7, amount due: 90 USDC", /no purchase order PO-999-R7/],
    ["Invoice INV-3 on PO-304-R7, amount due: 90 USDC", /not marked as received/],
    ["Invoice INV-4 on PO-301-R7, amount due: 26 USDC", /is for 25 USDC\. This invoice asks for 26 USDC/],
    ["Invoice INV-5 on PO-303-R7, amount due: 151 USDC", /is for 150 USDC/], // over the approval limit: held, not proposed
  ];
  for (const [i, [body, why]] of cases.entries()) {
    const o = await send(`m${i}`, body);
    assert.equal(o.status, "held", body);
    assert.match(o.reason, why);
    assert.ok(o.flags.some((f) => f.code === "ORDER_MISMATCH"));
  }
  assert.deepEqual(vault.calls, []); // nothing was sent
  assert.equal((db.db.prepare("SELECT count(*) AS n FROM actions").get() as { n: number }).n, 0);
});

test("an order can be billed in parts, but never for more than its amount", async () => {
  const { vault, send } = setup();
  assert.equal((await send("a", "Invoice INV-1, our PO: PO-301-R7, amount due: 15 USDC")).status, "paid");
  assert.equal((await send("b", "Invoice INV-2, purchase order no. 301-R7, amount due: 10 USDC")).status, "paid");
  const o = await send("c", "Invoice INV-3, PO-301-R7, amount due: 1 USDC");
  assert.equal(o.status, "held");
  assert.match(o.reason, /25 USDC of it is already billed/);
  assert.deepEqual(vault.calls, ["pay ACME/1", "pay ACME/2"]);
});

test("money waiting for approval counts against the order; rejecting it frees the order", async () => {
  const { db, run, send } = setup();
  const o = await run("03-acme-1003-big");
  assert.equal(o.status, "waiting_approval");
  assert.equal((await send("a", "Invoice INV-8, PO-303-R7, amount due: 50 USDC")).status, "held");
  db.updateAction(o.actionId as number, { status: "rejected" });
  assert.equal((await send("b", "Invoice INV-9, PO-303-R7, amount due: 50 USDC")).status, "paid");
});

test("if a refusal stops reproducing, nothing is sent", async () => {
  const { vault, run } = setup();
  vault.refusalWouldPass = true;
  const o = await run("04-fraud-bank-change");
  assert.equal(o.status, "held");
  assert.equal(vault.calls.filter((c) => c.startsWith("pay")).length, 0);
});

test("refusals still work without on-chain proof (PROVE_REFUSALS off)", async () => {
  const vault = new FakeVault();
  const ctx: PlannerCtx = { vault, db: new AuditDb(":memory:"), suppliers: loadSuppliers(), orders: loadOrders(7), proveRefusals: false };
  const o = await processMessage(ctx, fx("07-acme-1005-inflated"), { source: "fixture", runId: null });
  assert.deepEqual([o.status, o.check?.code, o.tx], ["refused", 5, null]);
  assert.deepEqual(vault.calls, []);
});

test("audit log: hash chain verifies, edits are refused, and tampering is detected", () => {
  const db = new AuditDb(":memory:");
  db.audit("a", { n: 1n });
  db.audit("b", { n: 2 });
  db.audit("c", { n: 3 });
  assert.deepEqual([db.verifyChain().ok, db.verifyChain().entries], [true, 3]);
  assert.throws(() => db.db.exec("UPDATE audit_log SET data = '{}' WHERE seq = 2"), /append-only/);
  assert.throws(() => db.db.exec("DELETE FROM audit_log WHERE seq = 3"), /append-only/);
  // Someone with the file drops the triggers and rewrites history: the chain shows where.
  db.db.exec("DROP TRIGGER audit_no_update");
  db.db.exec(`UPDATE audit_log SET data = '{"n":99}' WHERE seq = 2`);
  assert.deepEqual([db.verifyChain().ok, db.verifyChain().brokenAt], [false, 2]);
});

test("the agent's code never touches the owner's key or owner actions", () => {
  const dir = path.join(ROOT, "app/src/agent");
  for (const f of fs.readdirSync(dir)) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    assert.doesNotMatch(src, /human\/|secrets\.human|HUMAN_SECRET/, f);
    assert.doesNotMatch(src, /\b(approve|queueAllow|applyAllow|removeAllow|setRules|setAgent|setPaused)\s*\(/, f);
  }
});
