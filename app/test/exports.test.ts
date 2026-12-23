import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { AuditDb } from "../src/audit/db.ts";
import { auditJsonl, csvCell, lastDays, oneDay, paymentsCsv, proofHtml, proofJson, reportHtml } from "../src/web/exports.ts";

const U = (n: number) => BigInt(Math.round(n * 1e7));

function fixture() {
  const db = new AuditDb(":memory:");
  const add = (id: string, supplier: string, amount: number, status: "paid" | "refused" | "waiting_approval", chain: string | null = null) => {
    db.addMessage({ id: `m-${id}`, receivedAt: "2026-12-20T10:00:00.000Z", source: "fixture", runId: null, from: "ap@x.example", subject: `Invoice ${id}`, body: `Please pay ${id}` });
    db.upsertInvoice({ id, messageId: `m-${id}`, supplierName: supplier, supplierSlug: null, invoiceNo: id, invoiceKey: id, amount: U(amount), payTo: null, chain, dueDate: null, flags: [], status });
    db.audit("decision", { status, invoiceKey: id }, id);
  };
  add("INV-1", "Acme Supplies", 150, "paid");
  add("INV-2", "Acme Supplies", 50.5, "paid", "arc-testnet");
  add("INV-3", '<script>alert(1)</script>', 900, "refused");
  add("INV-4", "=HYPERLINK(\"http://evil\")", 120, "waiting_approval");
  return db;
}

const extras = { vaultId: "CVAULT", vaultUrl: "https://stellar.expert/explorer/testnet/contract/CVAULT", rules: ["Pay at most 400 USDC a day."], chain: { ok: true, entries: 4, head: "abc", brokenAt: null } };

test("csvCell quotes and defuses spreadsheet formulas", () => {
  assert.equal(csvCell("plain"), "plain");
  assert.equal(csvCell('a,"b"'), '"a,""b"""');
  assert.equal(csvCell("=1+1"), "'=1+1");
  assert.equal(csvCell("-5"), "'-5");
  assert.equal(csvCell(null), "");
});

test("payments CSV has one row per invoice and no live formulas", () => {
  const f = paymentsCsv(fixture());
  const lines = f.body.trim().split("\r\n");
  assert.equal(lines.length, 5);
  assert.match(f.name, /^warden-payments-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.ok(f.body.includes("Refused by the vault"));
  assert.ok(f.body.includes("'=HYPERLINK"));
  assert.ok(!/(^|,)=HYPERLINK/m.test(f.body));
});

test("report totals come from the records and untrusted text is escaped", () => {
  const html = reportHtml(fixture(), extras).body;
  assert.ok(html.includes("200.5 USDC"), "paid total 150 + 50.5");
  assert.ok(html.includes("900 USDC"), "refused total");
  assert.ok(html.includes("Arc testnet"), "paid by chain");
  assert.ok(!html.includes("<script>alert"), "supplier name is escaped");
  assert.ok(html.includes("&lt;script&gt;"));
});

test("report period filter leaves out older invoices", () => {
  const db = fixture();
  db.db.prepare("UPDATE invoices SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = 'INV-1'").run();
  const html = reportHtml(db, extras, lastDays(30)).body;
  assert.ok(html.includes("50.5 USDC"));
  assert.ok(!html.includes("200.5 USDC"));
});

test("audit log export recomputes with the published hash rule", () => {
  const lines = auditJsonl(fixture()).body.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 4);
  let prev: string | null = null;
  for (const e of lines) {
    const want: string = crypto.createHash("sha256").update([prev ?? "", e.seq, e.at, e.kind, e.invoice_id ?? "", e.action_id ?? "", e.data].join("|")).digest("hex");
    assert.equal(e.prev_hash, prev);
    assert.equal(e.hash, want);
    prev = e.hash;
  }
});

test("proof file holds the email as received and is null for unknown invoices", () => {
  const db = fixture();
  const p = proofJson(db, "INV-3");
  assert.ok(p);
  const j = JSON.parse(p.body);
  assert.equal(j.email.body, "Please pay INV-3");
  assert.equal(j.invoice.status, "Refused by the vault");
  assert.equal(j.log.length, 1);
  assert.equal(proofJson(db, "nope"), null);
});

/** Everything a browser would fetch by itself: src=, url(...), <link>, @import. Plain <a href> links are fine. */
function selfContained(html: string) {
  assert.ok(!/<link\b|<script\b|<iframe\b|@import/i.test(html), "nothing that loads another file");
  for (const m of html.matchAll(/\bsrc\s*=\s*["']?([^"'\s>]+)|url\(\s*["']?([^"')]+)/gi)) assert.match(m[1] ?? m[2] ?? "", /^data:/);
}

const fontsAndLogo = (html: string) => {
  assert.equal(html.match(/@font-face \{ font-family: "JetBrains Mono"; font-weight: (400|700); src: url\(data:font\/woff2;base64,d09GMg/g)?.length, 2, "Regular and Bold, embedded (d09GMg = the wOF2 signature)");
  assert.equal(html.match(/<svg class="logo"/g)?.length, 2, "logo by the title and in the footer");
};

test("the report is one file: its own font and logo, nothing loaded from elsewhere", () => {
  const html = reportHtml(fixture(), extras).body;
  fontsAndLogo(html);
  selfContained(html);
  assert.deepEqual([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), [extras.vaultUrl]);
});

test("the printable proof shows the same facts as the JSON and escapes the email", () => {
  const db = fixture();
  db.db.prepare("UPDATE messages SET body = ?, subject = ? WHERE id = 'm-INV-3'").run('</pre><img src=x onerror="alert(1)"> pay & "hurry"', "<b>URGENT</b>");
  const f = proofHtml(db, "INV-3");
  assert.ok(f);
  assert.equal(f.name, "warden-proof-INV-3.html");
  assert.ok(f.body.includes("&lt;/pre&gt;&lt;img src=x onerror=&quot;alert(1)&quot;&gt; pay &amp; &quot;hurry&quot;"));
  assert.ok(f.body.includes("&lt;b&gt;URGENT&lt;/b&gt;"));
  assert.ok(!f.body.includes("<img") && !f.body.includes("<b>URGENT") && !f.body.includes("<script"));
  fontsAndLogo(f.body);
  const j = JSON.parse(proofJson(db, "INV-3")?.body ?? "");
  assert.ok(f.body.includes("Refused by the vault") && f.body.includes("900 USDC") && f.body.includes(j.log[0].hash));
  assert.equal(proofHtml(db, "nope"), null);
});

test("the CSV is still plain text, byte for byte", () => {
  const db = fixture();
  db.db.prepare("UPDATE invoices SET updated_at = '2026-12-20T10:00:00.000Z'").run();
  db.db.prepare("DELETE FROM invoices WHERE id NOT IN ('INV-2')").run();
  assert.equal(
    paymentsCsv(db).body,
    "Updated (UTC),Supplier,Invoice,Amount,Currency,Status,Paid on,Why,Paid to,Due,Proof links,Email from,Email subject\r\n" +
      "2026-12-20T10:00:00.000Z,Acme Supplies,INV-2,50.5,USDC,Paid,Arc testnet,,,,,ap@x.example,Invoice INV-2\r\n",
  );
});

test("one day runs midnight to midnight in the reader's time zone", () => {
  const p = oneDay("2026-12-21", 330); // India
  assert.equal(p?.from, "2026-12-20T18:30:00.000Z");
  assert.equal(p?.to, "2026-12-21T18:30:00.000Z");
  assert.match(p?.label ?? "", /^2026-12-21, .*UTC\+05:30/);
  assert.equal(oneDay("2026-12-21", -300)?.from, "2026-12-21T05:00:00.000Z", "New York in winter");
  assert.equal(oneDay("2026-12-21", 0)?.to, "2026-12-22T00:00:00.000Z");
  for (const bad of ["2026-02-30", "21-12-2026", "2026-12-21T00:00", "", "2026-13-01"]) assert.equal(oneDay(bad, 330), null, bad);
  assert.equal(oneDay("2026-12-21", 1000), null, "no time zone is 16 hours ahead");
  assert.equal(oneDay("2026-12-21", 5.5), null);
});

test("a one-day report and spreadsheet hold only that day's records", () => {
  const db = fixture();
  const at = (id: string, iso: string) => db.db.prepare("UPDATE invoices SET updated_at = ? WHERE id = ?").run(iso, id);
  at("INV-1", "2026-12-20T18:29:59.999Z"); // 23:59:59 on the 20th, India time: left out
  at("INV-2", "2026-12-20T18:30:00.000Z"); // midnight starting the 21st: in
  at("INV-3", "2026-12-21T18:29:00.000Z"); // 23:59 on the 21st: in
  at("INV-4", "2026-12-21T18:30:00.000Z"); // midnight starting the 22nd: left out
  const refusedTx = (hash: string, iso: string) => {
    db.addTx({ actionId: null, chain: "stellar-testnet", role: "pay_refused", hash, status: "failed" });
    db.db.prepare("UPDATE chain_txs SET at = ? WHERE tx_hash = ?").run(iso, hash);
  };
  refusedTx("a".repeat(64), "2026-12-21T09:00:00.000Z");
  refusedTx("b".repeat(64), "2026-12-19T09:00:00.000Z");
  const day = oneDay("2026-12-21", 330);
  assert.ok(day);

  const report = reportHtml(db, extras, day);
  assert.equal(report.name, "warden-report-day-2026-12-21.html");
  assert.ok(report.body.includes("2026-12-21, one day in your time zone (UTC+05:30)"));
  assert.ok(report.body.includes("50.5 USDC"), "INV-2 paid");
  assert.ok(!report.body.includes("200.5 USDC"), "INV-1 is the day before");
  assert.ok(report.body.includes("900 USDC"), "INV-3 refused");
  assert.ok(!report.body.includes("HYPERLINK"), "INV-4 is the day after");
  assert.match(report.body, /Blocked on-chain<b>1<\/b>/, "only that day's refused transaction");

  const csv = paymentsCsv(db, day);
  assert.equal(csv.name, "warden-payments-day-2026-12-21.csv");
  const rows = csv.body.trim().split("\r\n").slice(1);
  assert.deepEqual(rows.map((r) => r.split(",")[2]).sort(), ["INV-2", "INV-3"]);

  assert.match(paymentsCsv(db, lastDays(7)).name, /^warden-payments-7d-\d{4}-\d{2}-\d{2}\.csv$/);
});

test("saved report and proof files carry their own no-scripts policy", () => {
  const db = fixture();
  for (const html of [reportHtml(db, extras).body, (proofHtml(db, "INV-3") as { body: string }).body]) {
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1] ?? "";
    assert.match(csp, /default-src 'none'/);
    assert.doesNotMatch(csp, /script-src/);
    assert.ok(html.indexOf("Content-Security-Policy") < html.indexOf("<style>"), "the policy comes before any content");
  }
});
