// Confirm-by-email, offline: who is asked, which answers count, and that no answer moves money.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import type { AgentVault } from "../src/agent/planner.ts";
import type { Dest, PayeeEntry } from "../src/agent/types.ts";
import { AuditDb } from "../src/audit/db.ts";
import { loadConfig } from "../src/config.ts";
import { describe as review, supplierDraft, supplierEmailDraft } from "../src/human/changes.ts";
import { cleanEmail, confirmations, contactOf, type OutgoingMail, setContact, typedPart } from "../src/mail/confirm.ts";
import { handleEmail, type MailCtx, type RawMail } from "../src/mail/handle.ts";
import { mailer } from "../src/mail/smtp.ts";
import { publicReceipts, scoreboard } from "../src/public/data.ts";
import { destKey, ONE_USDC as U } from "../src/stellar/codec.ts";

const ACME = Keypair.random().publicKey();
const NEW = Keypair.random().publicKey();
const ON_FILE = "warden+acme@example.org";
const LIST: PayeeEntry[] = [{ dest: { kind: "stellar", address: ACME }, label: "ACME:Acme Supplies", eta: null }];
const dirs: string[] = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function setup(contact: string | null = ON_FILE, sending: "ok" | "broken" | "off" = "ok") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "warden-confirm-"));
  dirs.push(dir);
  const db = AuditDb.open(dir);
  const moved: string[] = [];
  const sent: OutgoingMail[] = [];
  const bad = (d: Dest) => destKey(d) !== destKey(LIST[0]?.dest as Dest);
  const tx = { hash: "a".repeat(64), status: "SUCCESS" as const, ledger: 1, chainCodes: [], authError: false, returnValue: null };
  const vault: AgentVault = {
    id: "CFAKE",
    check: async (d) => ({ ok: !bad(d), code: bad(d) ? 4 : null, name: bad(d) ? "DestinationNotAllowed" : null }),
    pay: async () => (moved.push("pay"), { tx, id: 1 }),
    propose: async () => (moved.push("propose"), { tx, id: 1 }),
    payRefused: async () => ({ kind: "recorded", hash: "f".repeat(64), status: "FAILED", ledger: 1, code: 4, name: "DestinationNotAllowed", chainCodes: [4], codeSource: "chain" }),
    invoicePaid: async () => null,
    allowlist: async () => LIST,
    pendingAllow: async () => [],
    rules: async () => ({ dailyLimit: 500n * U, perTxCap: 400n * U, approvalThreshold: 100n * U, minReserve: 100n * U, periodSecs: 86_400n }),
    timelockSecs: async () => 60,
    cctp: async () => ({ tokenMessenger: "", maxFee: 600_000n, minFinalityThreshold: 1000, hookDataHex: "" }),
    balance: async () => 500n * U,
  };
  const ctx: MailCtx = {
    planner: { vault, db, suppliers: [{ slug: "ACME", names: ["Acme Supplies"], domains: ["acme-supplies.example"] }], orders: [] },
    proveRefusals: true,
    mail: { ...loadConfig("offline", {}).mail, on: true, user: "warden@example.org" },
    ai: null,
    send: sending === "off" ? null : async (m) => {
      if (sending === "broken") throw new Error("mail server is down");
      sent.push(m);
    },
  };
  if (contact) setContact(db, "ACME", contact);
  return { db, ctx, moved, sent };
}

let n = 0;
const mail = (o: Partial<RawMail> = {}): RawMail => ({
  headerId: `<c${++n}@test>`, from: "Acme Supplies <billing@acme-supplies.example>", replyTo: "crook@evil.example", subject: "New bank details", receivedAt: new Date().toISOString(), automatic: false,
  text: `Supplier: Acme Supplies\nInvoice INV-${4000 + n}. Our bank details changed. Pay 80 USDC on Stellar to ${NEW}.`, ...o,
});
const codeIn = (m: OutgoingMail | undefined) => /CONFIRM (\d{6})/.exec(m?.text ?? "")?.[1] as string;
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");
const answer = (ctx: MailCtx, text: string, from = ON_FILE) => handleEmail(ctx, mail({ from, replyTo: null, subject: "Re: Please confirm", text }));

test("asks only the address on file, never the sender or reply-to, with a code and the account's last 6", async () => {
  const { ctx, sent, db } = setup();
  await handleEmail(ctx, mail());
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.to, ON_FILE);
  assert.ok(sent[0]?.text.includes(NEW.slice(-6)) && !sent[0].text.includes(NEW));
  assert.match(sent[0]?.text ?? "", /80 USDC/);
  assert.doesNotMatch(JSON.stringify(sent[0]), /evil|crook|https?:/);
  const code = codeIn(sent[0]);
  assert.ok(!JSON.stringify(db.db.prepare("SELECT * FROM audit_log").all()).includes(code));
  assert.ok(!JSON.stringify(confirmations(db)).includes(code));
  assert.equal(confirmations(db)[0]?.text, "No reply yet");
});

test("asks at most once per supplier per day", async () => {
  const { ctx, sent, db } = setup();
  await handleEmail(ctx, mail());
  await handleEmail(ctx, mail());
  assert.equal(sent.length, 1);
  db.db.exec("UPDATE confirmations SET at = '2020-01-01T00:00:00.000Z'");
  await handleEmail(ctx, mail());
  assert.equal(sent.length, 2);
});

test("asks nobody when there is no address on file, no mail server, or nothing new about the account", async () => {
  for (const s of [setup(null), setup(ON_FILE, "off")]) {
    await handleEmail(s.ctx, mail());
    assert.deepEqual([s.sent.length, confirmations(s.db).length], [0, 0]);
  }
  const { ctx, sent } = setup();
  await handleEmail(ctx, mail({ text: `Supplier: Acme Supplies\nInvoice INV-1, 20 USDC on Stellar to ${ACME}` }));
  assert.equal(sent.length, 0);
  const off = loadConfig("offline", {}).mail;
  assert.equal(mailer(off, "x"), null);
  assert.equal(mailer({ ...off, on: true, missing: [], smtpHost: "" }, "x"), null);
});

test("a request that came from the address on file is not 'confirmed' by asking that same mailbox", async () => {
  const { ctx, sent, db } = setup("billing@acme-supplies.example");
  await handleEmail(ctx, mail());
  assert.equal(sent.length, 0);
  assert.equal(confirmations(db)[0]?.state, "same_address");
});

test("a mail server failure is shown, and does not disturb the refusal", async () => {
  const { ctx, db } = setup(ON_FILE, "broken");
  assert.equal((await handleEmail(ctx, mail())).result?.status, "refused");
  assert.equal(confirmations(db)[0]?.state, "failed");
});

test("CONFIRM and NOT ME are recorded once, move no money, and never appear in public", async () => {
  for (const [word, state] of [["CONFIRM", "confirmed"], ["not me", "denied"]] as const) {
    const { ctx, sent, db, moved } = setup();
    await handleEmail(ctx, mail());
    const before = [publicReceipts(db.db).length, scoreboard(db.db).attempts];
    const code = codeIn(sent[0]);
    assert.equal((await answer(ctx, `${word} ${code}`)).outcome, "ignored");
    assert.equal(confirmations(db)[0]?.state, state);
    const other = state === "confirmed" ? "NOT ME" : "CONFIRM";
    await answer(ctx, `${other} ${code}`); // the code is spent
    assert.equal(confirmations(db)[0]?.state, state);
    assert.deepEqual(moved, []);
    assert.deepEqual([publicReceipts(db.db).length, scoreboard(db.db).attempts], before);
    assert.equal(db.verifyChain().ok, true);
    // The same new account is still refused afterwards.
    assert.equal((await handleEmail(ctx, mail())).result?.status, "refused");
    assert.deepEqual(moved, []);
  }
});

test("answers that must not count: another sender, a wrong code, an old code, both words, a quoted original", async () => {
  const { ctx, sent, db } = setup();
  await handleEmail(ctx, mail());
  const code = codeIn(sent[0]);
  const state = () => confirmations(db)[0]?.state;
  await answer(ctx, `CONFIRM ${code}`, "billing@acme-supplies.example");
  await answer(ctx, `CONFIRM ${code}`, "warden+other@example.org");
  await answer(ctx, `CONFIRM ${wrong(code)}`);
  await answer(ctx, `CONFIRM ${code}\nNOT ME ${code}`);
  await answer(ctx, `Who is this?\n\n${sent[0]?.text}`);
  await answer(ctx, `Hm.\nOn Thu, 24 Dec 2026 at 15:00, Warden <warden@example.org> wrote:\nCONFIRM ${code}`);
  assert.equal(state(), "sent");
  db.db.prepare("UPDATE confirmations SET at = ?").run(new Date(Date.now() - 49 * 3_600_000).toISOString());
  await answer(ctx, `CONFIRM ${code}`);
  assert.equal(state(), "expired");
});

test("guessing: after five wrong codes even the right one is ignored", async () => {
  const { ctx, sent, db } = setup();
  await handleEmail(ctx, mail());
  const code = codeIn(sent[0]);
  for (let i = 0; i < 5; i++) await answer(ctx, `CONFIRM ${wrong(code)}`);
  await answer(ctx, `CONFIRM ${code}`);
  assert.equal(confirmations(db)[0]?.state, "locked");
});

test("the typed part stops at a quoted original", () => {
  assert.equal(typedPart("CONFIRM 123456\n\n> NOT ME 123456").trim(), "CONFIRM 123456");
  assert.equal(typedPart("yes\n\nFrom: Warden\nCONFIRM 1").trim(), "yes");
});

test("addresses on file: one plain address only, reviewed before saving", () => {
  assert.equal(cleanEmail(" a+b@c.org "), "a+b@c.org");
  for (const bad of ["a@b", "a@b.org, c@d.org", "A <a@b.org>", "a@b.org\nBcc: c@d.org", "", 5, null]) assert.equal(cleanEmail(bad), null, String(bad));
  const ok = supplierEmailDraft({ slug: "ACME", email: "x@y.org" }, null, LIST, []);
  assert.ok(ok.ok && review(ok.draft, 60).warnings.length === 2);
  assert.equal(supplierEmailDraft({ slug: "NOPE", email: "x@y.org" }, null, LIST, []).ok, false);
  assert.equal(supplierEmailDraft({ slug: "ACME", email: "x@y.org" }, "x@y.org", LIST, []).ok, false);
  const gone = supplierEmailDraft({ slug: "ACME", email: "" }, "x@y.org", LIST, []);
  assert.ok(gone.ok && gone.draft.to === null);
  const add = supplierDraft({ name: "Globex", chain: "stellar", address: NEW, email: "g@globex.example" }, LIST, []);
  assert.ok(add.ok && add.draft.email === "g@globex.example");
  assert.equal(supplierDraft({ name: "Globex", chain: "stellar", address: NEW, email: "nope" }, LIST, []).ok, false);
  const { db } = setup();
  setContact(db, "ACME", null);
  assert.equal(contactOf(db, "ACME"), null);
});
