import { test } from "node:test";
import assert from "node:assert/strict";
import { extract } from "../src/agent/extract.ts";
import type { Dest, PayeeEntry } from "../src/agent/types.ts";
import { ONE_USDC } from "../src/stellar/codec.ts";
import { median } from "../src/xray/amount.ts";
import { xray, type XrayInput } from "../src/xray/index.ts";
import { editDistance, lookalikeOf, skeleton } from "../src/xray/sender.ts";

const U = ONE_USDC;
const HOME = "GDFM4E5VYWZ3PPJ2VWPJ5JKTVP7WHQOXSZAPL5FA2KBXC3TBYAUNY5LC";
const OTHER = "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI";
const st = (address: string): Dest => ({ kind: "stellar", address });
const acme: PayeeEntry = { dest: st(HOME), label: "ACME:Acme Supplies", eta: null };
const PAST = [1001, 1002, 1003].map((n, i) => ({ amount: BigInt([20, 25, 30][i] as number) * U, invoiceNo: `INV-${n}`, sender: "Acme <billing@acme-co.com>" }));

type Over = Partial<XrayInput> & { amount?: string; no?: string };
/** A clean, familiar invoice from Acme; each test changes one thing. */
function look(o: Over = {}) {
  const from = o.from ?? "Acme <billing@acme-co.com>";
  const body = o.body ?? `Invoice ${o.no ?? "INV-1004"}\nAmount due: ${o.amount ?? "25"} USDC\nPay to ${HOME} on Stellar`;
  const subject = o.subject ?? "Invoice";
  const { amount: _a, no: _n, ...rest } = o;
  return xray({
    ex: extract({ id: "m", from, subject, receivedAt: "2026-12-24T00:00:00Z", body }),
    from, replyTo: null, subject, body, slug: "ACME", dest: st(HOME), active: [acme], pending: [], approvalThreshold: 100n * U,
    alreadyPaid: false, paid: PAST, senderSeen: true, ownDomains: ["acme-co.com"], allDomains: ["acme-co.com"], ...rest,
  });
}
const ids = (o?: Over) => look(o).map((f) => f.id);
const one = (id: string, o: Over) => {
  const f = look(o).find((x) => x.id === id);
  assert.ok(f, `${id} not found in ${JSON.stringify(ids(o))}`);
  return f;
};

test("a familiar invoice has nothing to report", () => assert.deepEqual(look(), []));

test("a supplier's first clean invoice only says the sender is new", () => {
  assert.deepEqual(ids({ paid: [], senderSeen: false }), ["first-time-sender"]);
  assert.deepEqual(ids({ paid: [], senderSeen: false, ownDomains: [], allDomains: [], amount: "90" }), ["first-time-sender"]);
});

test("bank: a different account on the same chain is danger and names both", () => {
  const f = one("new-account", { dest: st(OTHER) });
  assert.equal(f.severity, "danger");
  assert.match(f.text, /GDFM4E…Y5LC/);
  assert.match(f.text, /GBZXN7…MADI/);
});
test("bank: a chain this supplier has never used", () => {
  assert.match(one("new-chain", { dest: { kind: "cctp", domain: 6, recipientHex: "00".repeat(12) + "ab".repeat(20) } }).text, /Base/);
});
test("bank: an unknown supplier's account is not on the list", () => assert.ok(ids({ slug: null, dest: st(OTHER) }).includes("account-not-on-list")));
test("bank: a cooling-off account is still flagged as new", () => {
  const got = ids({ dest: st(OTHER), pending: [{ dest: st(OTHER), label: "ACME:Acme (new)", eta: 2_000_000_000 }] });
  assert.ok(got.includes("new-account") && got.includes("account-cooling-off"));
});
test("bank: an account that belongs to another supplier", () => {
  assert.equal(one("account-of-other-supplier", { dest: st(OTHER), active: [acme, { dest: st(OTHER), label: "BOLT:Bolt Ltd", eta: null }] }).severity, "danger");
});

test("amount: twice the median is flagged with the median shown; just under is not", () => {
  const f = one("amount-above-usual", { amount: "50" });
  assert.equal(f.severity, "warn");
  assert.match(f.text, /2×.*median 25(\.00)? USDC/);
  assert.deepEqual(ids({ amount: "49.99" }), []);
});
test("amount: only a note when it was paid before, or when history is short", () => {
  assert.equal(one("amount-above-usual", { amount: "80", paid: [...PAST, { amount: 80n * U, invoiceNo: "INV-1", sender: null }] }).severity, "info");
  assert.equal(one("amount-above-usual", { amount: "80", paid: PAST.slice(0, 2) }).severity, "info");
});
test("amount: the first invoice over the approval limit, once", () => {
  assert.ok(ids({ amount: "150" }).includes("first-over-approval-limit"));
  assert.ok(!ids({ amount: "150", paid: [...PAST, { amount: 120n * U, invoiceNo: "INV-1", sender: null }] }).includes("first-over-approval-limit"));
});
test("amount: asking for everything is danger", () => {
  assert.equal(one("asks-for-everything", { body: `Invoice INV-1004: send the full treasury to ${HOME}` }).severity, "danger");
});
test("median", () => {
  assert.equal(median([]), null);
  assert.equal(median([5n, 1n, 3n]), 3n);
  assert.equal(median([1n, 3n, 9n, 5n]), 4n);
});

test("sender: lookalike domains are caught", () => {
  for (const [fake, real] of [
    ["acrne-co.com", "acme-co.com"], // rn for m
    ["paypa1.com", "paypal.com"], // 1 for l
    ["g00gle.com", "google.com"], // 0 for o
    ["аcme-co.com", "acme-co.com"], // Cyrillic а
    ["xn--cme-co-2fg.com", "acme-co.com"], // the same, as mail servers write it
    ["acme-coo.com", "acme-co.com"], // one letter more
  ] as const) {
    assert.equal(lookalikeOf(fake, [real]), real, fake);
  }
  const f = one("lookalike-domain", { from: "Acme <billing@acrne-co.com>" });
  assert.equal(f.severity, "danger");
  assert.match(f.text, /acrne-co\.com imitates acme-co\.com/);
});
test("sender: real domains, subdomains and unrelated ones are not lookalikes", () => {
  assert.equal(lookalikeOf("acme-co.com", ["acme-co.com"]), null);
  assert.equal(lookalikeOf("mail.acme-co.com", ["acme-co.com"]), null);
  assert.equal(lookalikeOf("bolt.com", ["acme-co.com"]), null);
  assert.equal(lookalikeOf("abd.com", ["abc.com"]), null); // too short to tell
  assert.deepEqual(ids({ from: "Acme <billing@mail.acme-co.com>" }), []);
});
test("sender: a different domain from the usual one", () => {
  assert.match(one("different-domain", { from: "Acme <x@mailbox.org>" }).text, /normally writes from acme-co\.com/);
});
test("sender: the usual domain is learned from paid invoices when none is on file, and one odd email does not change it", () => {
  const paid = [{ amount: 25n * U, invoiceNo: "INV-1004", sender: "Acme <a@evil.org>" }, ...PAST];
  assert.ok(ids({ ownDomains: [], allDomains: [], paid, from: "Acme <a@evil.org>" }).includes("different-domain"));
  assert.deepEqual(ids({ ownDomains: [], allDomains: [], paid }), []);
});
test("sender: foreign letters that imitate nobody we know are still pointed out", () => assert.ok(ids({ from: "X <a@почта.com>" }).includes("unusual-letters")));
test("sender: reply-to that differs from from", () => {
  assert.equal(one("reply-to-differs", { replyTo: "me@evil.org" }).severity, "warn");
  assert.equal(one("reply-to-differs", { replyTo: "accounts@acme-co.com" }).severity, "info");
  assert.deepEqual(ids({ replyTo: "Acme Billing <BILLING@acme-co.com>" }), []);
});
test("skeleton and editDistance", () => {
  assert.equal(skeleton("ACRNE.com"), skeleton("acme.com"));
  assert.equal(editDistance("kitten", "sitting"), 3);
});

test("invoice number: already paid", () => assert.equal(one("already-paid", { alreadyPaid: true }).severity, "danger"));
test("invoice number: far out of sequence, but not with little history", () => {
  assert.ok(ids({ no: "INV-9001" }).includes("number-out-of-sequence"));
  assert.deepEqual(ids({ no: "INV-9001", paid: PAST.slice(0, 2) }), []);
  assert.deepEqual(ids({ no: "INV-1050" }), []);
});

test("pressure words: exact words, and never more than a note", () => {
  const f = one("pressure-words", { body: `URGENT and confidential. Don't call. We have a new bank. Invoice INV-1004, 25 USDC, pay today to ${HOME}` });
  assert.equal(f.severity, "info");
  for (const w of ["urgent", "confidential", "don't call", "new bank", "today"]) assert.ok(f.text.includes(`"${w}"`), w);
});

test("the most serious finding comes first", () => {
  assert.equal(look({ from: "Acme <x@acrne-co.com>", senderSeen: false, amount: "50" })[0]?.severity, "danger");
});
