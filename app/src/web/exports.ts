// Files the dashboard lets you download. Everything comes from the local audit
// database (and, for suppliers and rules, from the vault contract on-chain).
// Nothing is estimated or made up: an empty database gives an empty file.
import fs from "node:fs";
import path from "node:path";
import { type AuditDb, explorerUrl } from "../audit/db.ts";
import { ROOT } from "../config.ts";
import { fromUnits } from "../stellar/codec.ts";
import { auditRows, chainLabel, invoiceDetail, listInvoices, stampOf } from "./views.ts";

/** A file to send instead of JSON. */
export class FileOut {
  readonly name: string;
  readonly type: string;
  readonly body: string;
  constructor(name: string, type: string, body: string) {
    this.name = name;
    this.type = type;
    this.body = body;
  }
}

// ------------------------------------------------------------------ CSV

/** One CSV cell. Quotes when needed, and defuses spreadsheet formulas: supplier
 *  names and reasons come from untrusted emails, so "=HYPERLINK(...)" must stay text. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

const STATUS_WORD: Record<string, string> = {
  paid: "Paid",
  bridging: "Paid (crossing chains)",
  waiting_approval: "Waiting for your approval",
  refused: "Refused by the vault",
  rejected: "Rejected by you",
  held: "Held",
  error: "Error",
  expired: "Expired",
  new: "New",
};

type InvRow = {
  id: string;
  supplier_name: string;
  invoice_no: string | null;
  invoice_key: string | null;
  amount_units: string | null;
  chain: string | null;
  status: string;
  updated_at: string;
};

/**
 * Which records a report or spreadsheet covers. `from` and `to` are UTC ISO times (`to` is
 * not included); null means no limit on that side. `day` is set for a single calendar day.
 */
export interface Period {
  from: string | null;
  to: string | null;
  label: string;
  day: string | null;
  days: number | null;
}

export const EVERYTHING: Period = { from: null, to: null, label: "Everything so far", day: null, days: null };

export function lastDays(days: number, now = new Date()): Period {
  const from = new Date(now.getTime() - days * 86_400_000).toISOString();
  return { from, to: null, label: `Last ${days} days (${from.slice(0, 10)} to ${now.toISOString().slice(0, 10)})`, day: null, days };
}

/**
 * One calendar day, midnight to midnight in the reader's time zone. `offsetMin` is minutes
 * ahead of UTC (India = 330, New York in winter = -300). Null for a date that doesn't exist.
 */
export function oneDay(day: string, offsetMin: number): Period | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m || !Number.isInteger(offsetMin) || Math.abs(offsetMin) > 14 * 60) return null;
  const midnightUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(midnightUtc).toISOString().slice(0, 10) !== day) return null; // e.g. 2026-02-30
  const from = new Date(midnightUtc - offsetMin * 60_000);
  const to = new Date(from.getTime() + 86_400_000);
  const a = Math.abs(offsetMin);
  const zone = `UTC${offsetMin < 0 ? "−" : "+"}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    label: `${day}, one day in your time zone (${zone}), which is ${when(from.toISOString())} to ${when(to.toISOString())} UTC`,
    day,
    days: null,
  };
}

const inPeriod = (p: Period, iso: string) => (!p.from || iso >= p.from) && (!p.to || iso < p.to);

/** SQL for "column is in the period", with its parameters. */
function periodSql(p: Period, column: string): { where: string; args: string[] } {
  const parts: string[] = [];
  const args: string[] = [];
  if (p.from) parts.push(`${column} >= ?`), args.push(p.from);
  if (p.to) parts.push(`${column} < ?`), args.push(p.to);
  return { where: parts.length ? parts.join(" AND ") : "1", args };
}

/** File name: a single day is named after that day, anything else after the day it was made. */
function fileName(kind: string, p: Period, ext: string, now: Date): string {
  if (p.day) return `warden-${kind}-day-${p.day}.${ext}`;
  return `warden-${kind}-${p.days ? `${p.days}d-` : ""}${stamp(now)}.${ext}`;
}

function invoiceRows(db: AuditDb, p: Period): InvRow[] {
  const { where, args } = periodSql(p, "updated_at");
  const sql = `SELECT id, supplier_name, invoice_no, invoice_key, amount_units, chain, status, updated_at FROM invoices WHERE ${where} ORDER BY updated_at DESC`;
  return db.db.prepare(sql).all(...args) as InvRow[];
}

/** Every invoice Warden has seen in the period, one row each, newest first. */
export function paymentsCsv(db: AuditDb, period: Period = EVERYTHING, now = new Date()): FileOut {
  const items = listInvoices(db, 1_000_000).filter((i) => inPeriod(period, i.updatedAt));
  const rows = items.map((i) => [
    i.updatedAt,
    i.supplier,
    i.invoiceNo ?? i.invoiceKey ?? "",
    i.amount ?? "",
    "USDC",
    STATUS_WORD[i.status] ?? i.status,
    i.chainName ?? "",
    i.note ?? "",
    i.payTo ?? "",
    i.dueDate ?? "",
    i.txs.map((t) => t.url).join(" "),
    i.from ?? "",
    i.subject ?? "",
  ]);
  return new FileOut(
    fileName("payments", period, "csv", now),
    "text/csv; charset=utf-8",
    toCsv(["Updated (UTC)", "Supplier", "Invoice", "Amount", "Currency", "Status", "Paid on", "Why", "Paid to", "Due", "Proof links", "Email from", "Email subject"], rows),
  );
}

export interface SupplierRow {
  name: string;
  chain: string;
  address: string;
  url: string | null;
  eta: number | null;
}

/** Approved suppliers as the vault holds them, plus any still cooling off. */
export function suppliersCsv(active: SupplierRow[], cooling: SupplierRow[], now = new Date()): FileOut {
  const iso = (s: number) => new Date(s * 1000).toISOString();
  const rows = [
    ...active.map((p) => [p.name, "Active", p.chain, p.address, "", p.url ?? ""]),
    ...cooling.map((p) => [p.name, "Cooling off", p.chain, p.address, p.eta ? iso(p.eta) : "", p.url ?? ""]),
  ];
  return new FileOut(`warden-suppliers-${stamp(now)}.csv`, "text/csv; charset=utf-8", toCsv(["Supplier", "State", "Chain", "Address", "Active from (UTC)", "Explorer"], rows));
}

// ------------------------------------------------------------------ audit log

/** The raw hash-chained log, one JSON object per line, so anyone can recompute the hashes. */
export function auditJsonl(db: AuditDb, now = new Date()): FileOut {
  const rows = db.db.prepare("SELECT seq, at, kind, invoice_id, action_id, data, prev_hash, hash FROM audit_log ORDER BY seq").all() as Array<Record<string, unknown>>;
  const body = rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
  return new FileOut(`warden-audit-log-${stamp(now)}.jsonl`, "application/x-ndjson; charset=utf-8", body);
}

export const HASH_RULE =
  'hash = sha256 of these joined with "|": prev_hash (empty for the first), seq, at, kind, invoice_id (or empty), action_id (or empty), data. Each entry\'s prev_hash must equal the hash before it.';

// ------------------------------------------------------------------ pages to print

// Read once when the server starts. The pages carry their own font and logo, so
// a saved file looks the same anywhere, offline, for years.
const asset = (p: string) => fs.readFileSync(path.join(ROOT, "web", p));
const FONT_FACES = (
  [
    ["Regular", 400],
    ["Bold", 700],
  ] as const
)
  .map(([name, weight]) => `@font-face { font-family: "JetBrains Mono"; font-weight: ${weight}; src: url(data:font/woff2;base64,${asset(`fonts/JetBrainsMono-${name}.woff2`).toString("base64")}) format("woff2"); }`)
  .join("\n  ");
const LOGO = asset("brand/logo.svg").toString("utf8").trim().replace(/^<svg xmlns="[^"]*"/, '<svg class="logo" aria-hidden="true"');

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
const nw = (v: unknown) => `<span class="nw">${esc(v)}</span>`;
const link = (url: string, text: string) => `<a href="${esc(url)}">${esc(text)}</a>`;
const when = (iso: string) => iso.replace("T", " ").slice(0, 16);

/** Cells are HTML: escape them before they get here. */
const table = (head: string[], body: string[][]) =>
  body.length
    ? `<table${head.length === 6 ? ' class="six"' : ""}><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`
    : `<p class="none">None in this period.</p>`;

const title = (text: string) => `<div class="title">${LOGO}<h1>${esc(text)}</h1><span class="testnet">TESTNET</span></div>`;
const foot = (text: string) => `<p class="foot">${LOGO}<span>${esc(text)} To save as PDF, use your browser's Print and choose "Save as PDF".</span></p>`;

/** One self-contained HTML file. `body` is HTML; the title is escaped here. */
// Saved files are opened from disk, where no server header protects them. This one does:
// no scripts at all, no loading from anywhere, so a missed escape still cannot run code.
const FILE_CSP = "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'";
const page = (name: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FILE_CSP}"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(name)}</title>
<style>
  ${FONT_FACES}
  :root { --ink:#14171C; --soft:#57606A; --paper:#F3F1EA; --line:#DDD8CB; --paid:#1A7F37; --void:#CF222E; --wait:#9A6700; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #0D1117; color: var(--ink); font: 14px/1.5 "JetBrains Mono", monospace; font-variant-ligatures: none; }
  .page { max-width: 980px; margin: 32px auto; background: var(--paper); padding: 40px 44px; box-shadow: 12px 12px 0 #010409; }
  h1 { font-size: 26px; line-height: 1.2; margin: 0; }
  .title { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
  .logo { width: 22px; height: 22px; flex: none; }
  h2 { font-size: 16px; margin: 36px 0 10px; border-bottom: 3px solid var(--ink); padding-bottom: 4px; }
  .meta { color: var(--soft); margin-top: 6px; }
  .testnet { display: inline-block; background: #D29922; padding: 2px 8px; font-weight: 700; font-size: 13px; }
  .tiles { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-top: 24px; }
  .tile { border: 3px solid var(--ink); padding: 12px; }
  .tile b { display: block; font-size: 20px; overflow-wrap: anywhere; }
  .tile.paid b { color: var(--paid); } .tile.void b { color: var(--void); } .tile.wait b { color: var(--wait); }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; overflow-wrap: anywhere; }
  th { font-size: 12px; color: var(--soft); }
  a { color: #0A58CA; }
  .none { color: var(--soft); }
  .nw { white-space: nowrap; }
  /* fixed widths, so one long column can't squeeze the others to a letter a line */
  .six { table-layout: fixed; }
  .six th:nth-child(1) { width: 14%; } .six th:nth-child(2) { width: 16%; } .six th:nth-child(3) { width: 15%; } .six th:nth-child(4) { width: 15%; } .six th:nth-child(5) { width: 19%; }
  .ok { color: var(--paid); font-weight: 700; } .bad { color: var(--void); font-weight: 700; }
  ol { padding-left: 1.4em; }
  .foot { display: flex; align-items: center; gap: 8px; margin-top: 36px; color: var(--soft); font-size: 12px; }
  .foot .logo { width: 14px; height: 14px; }
  .facts th { width: 150px; }
  pre { margin: 10px 0; padding: 12px; background: #E4E0D4; font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; }
  .step { margin: 0 0 18px; } .step p { margin: 4px 0; }
  @page { margin: 14mm; }
  @media print {
    body { background: #fff; font-size: 9.5pt; }
    .page { box-shadow: none; margin: 0; max-width: none; padding: 0; background: none; }
    a { color: inherit; }
    pre { background: none; border: 1px solid var(--line); }
    .testnet, .logo { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
    .tiles { grid-template-columns: repeat(4, 1fr); }
    thead { display: table-header-group; }
    tr, .tile, .foot { break-inside: avoid; }
    th, td { padding: 4px 6px; }
    h2, .step > p { break-after: avoid; }
  }
  @media screen and (max-width: 700px) { .page { padding: 20px; margin: 0; } .tiles { grid-template-columns: 1fr 1fr; } }
</style></head>
<body><div class="page">
${body}
</div></body></html>
`;

// ------------------------------------------------------------------ one receipt's proof

/** Everything about one invoice: the email exactly as received, each decision, every
 *  on-chain transaction with its explorer link, and the log entries with their hashes. */
function proofData(db: AuditDb, invoiceId: string, now: Date) {
  const d = invoiceDetail(db, invoiceId);
  if (!d) return null;
  const log = db.db.prepare("SELECT seq, at, kind, data, prev_hash, hash FROM audit_log WHERE invoice_id = ? ORDER BY seq").all(invoiceId) as LogRow[];
  return {
    about: "Warden receipt proof (Stellar TESTNET, test money). Check each link on the public explorer; recompute the log hashes with the rule below.",
    generatedAt: now.toISOString(),
    invoice: {
      id: d.id,
      supplier: d.supplier,
      invoice: d.invoiceNo ?? d.invoiceKey,
      amount: d.amount,
      currency: "USDC",
      status: STATUS_WORD[d.status] ?? d.status,
      payOn: d.chainName,
      payTo: d.payTo,
      dueDate: d.dueDate,
      warnings: d.flags,
    },
    /** Compared with this supplier's past invoices. Null: read before the X-ray existed. */
    whatsDifferent: d.xray,
    email: { from: d.from, subject: d.subject, receivedAt: d.receivedAt, body: d.body, note: "Untrusted text, exactly as received." },
    decisions: d.attempts.map((a) => ({
      at: a.at,
      by: a.actor,
      step: a.role,
      amount: a.amountSent,
      result: a.status,
      rule: a.ruleSentence,
      reason: a.reason,
      transactions: a.txs.map((t) => ({ chain: t.chainName, hash: t.hash, status: t.status, url: t.url, refusalCheckedOnChain: t.verified })),
    })),
    approvals: d.approvals as ApprovalRow[],
    log: log.map((e) => ({ ...e, data: JSON.parse(e.data) as unknown })),
    hashRule: HASH_RULE,
  };
}

const SEVERITY_WORD = { danger: "Danger", warn: "Warning", info: "Note" };
type LogRow = { seq: number; at: string; kind: string; data: string; prev_hash: string | null; hash: string };
type ApprovalRow = { decision: string; channel: string; tx_hash: string | null; at: string };
type Proof = NonNullable<ReturnType<typeof proofData>>;

const proofName = (p: Proof, invoiceNo: string | null, ext: string) => `warden-proof-${(invoiceNo ?? p.invoice.id).replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 60)}.${ext}`;
const invoiceNoOf = (db: AuditDb, id: string) => (db.db.prepare("SELECT invoice_no FROM invoices WHERE id = ?").get(id) as { invoice_no: string | null }).invoice_no;

/** The proof as data, for auditors and scripts. */
export function proofJson(db: AuditDb, invoiceId: string, now = new Date()): FileOut | null {
  const p = proofData(db, invoiceId, now);
  if (!p) return null;
  return new FileOut(proofName(p, invoiceNoOf(db, invoiceId), "json"), "application/json; charset=utf-8", JSON.stringify(p, null, 2) + "\n");
}

/** The same proof as a page to read, print or save as PDF. */
export function proofHtml(db: AuditDb, invoiceId: string, now = new Date()): FileOut | null {
  const p = proofData(db, invoiceId, now);
  if (!p) return null;
  const i = p.invoice;
  const facts = (rows: Array<[string, unknown]>) => `<table class="facts"><tbody>${rows.map(([k, v]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v ?? "–")}</td></tr>`).join("")}</tbody></table>`;
  const STEP: Record<string, string> = { pay: "Paid", propose: "Asked for approval", pay_refused: "Tried to pay, refused by the vault", approve: "Approved", reject: "Rejected" };
  const BY: Record<string, string> = { human: "You", agent: "Warden's AI" };
  const result = (t: Proof["decisions"][number]["transactions"][number]) =>
    t.status === "failed" ? `<span class="bad">Failed: refused on-chain</span>${t.refusalCheckedOnChain ? "<br>error confirmed in the transaction's own events" : ""}` : t.status === "success" ? `<span class="ok">Succeeded</span>` : esc(t.status);

  const body = `${title("Warden receipt proof")}
<p class="meta">${esc(i.invoice ?? i.id)} · made ${esc(when(p.generatedAt))} UTC</p>
<p class="meta">Test money on Stellar testnet. Check each link on the public explorer; recompute the log hashes with the rule at the end.</p>

<h2>Invoice</h2>
${facts([
  ["Result", i.status],
  ["Supplier", i.supplier],
  ["Invoice", i.invoice],
  ["Amount", i.amount === null ? null : `${i.amount} ${i.currency}`],
  ["Pay on", i.payOn],
  ["Pay to", i.payTo],
  ["Due", i.dueDate],
  ["Record id", i.id],
])}
${i.warnings.length ? `<p><b>Warnings</b></p><ul>${i.warnings.map((w) => `<li>${esc(w.detail)}</li>`).join("")}</ul>` : ""}

${p.whatsDifferent ? `<h2>What's different from last time</h2>
<p class="meta">Compared with this supplier's past invoices. These explain; the vault decides.</p>
${p.whatsDifferent.length ? table(["Level", "Finding"], p.whatsDifferent.map((f) => [f.severity === "danger" ? `<span class="bad">${SEVERITY_WORD[f.severity]}</span>` : SEVERITY_WORD[f.severity], esc(f.text)])) : `<p class="none">Nothing unusual.</p>`}` : ""}

<h2>The email, exactly as received</h2>
<p class="meta">Untrusted text. Anyone could have written this.</p>
${facts([["From", p.email.from], ["Subject", p.email.subject], ["Received (UTC)", when(p.email.receivedAt)]])}
<pre>${esc(p.email.body)}</pre>

<h2>What happened</h2>
${
  p.decisions
    .map(
      (a) => `<section class="step">
<p><b>${esc(STEP[String(a.step)] ?? String(a.step).replace(/_/g, " "))}</b> · ${esc(BY[String(a.by)] ?? a.by)} · ${esc(when(String(a.at)))} UTC${a.amount ? ` · ${esc(a.amount)} USDC` : ""} · ${esc(String(a.result).replace(/_/g, " "))}</p>
${a.rule ? `<p class="bad">Rule: ${esc(a.rule)}</p>` : ""}${a.reason ? `<p>${esc(a.reason)}</p>` : ""}
${a.transactions.length ? table(["Chain", "Transaction", "Result"], a.transactions.map((t) => [nw(t.chain), link(t.url, t.hash), result(t)])) : ""}
</section>`,
    )
    .join("\n") || `<p class="none">Nothing was sent to the vault.</p>`
}
${p.approvals.length ? `<h2>Your decisions</h2>\n${table(["When (UTC)", "Decision", "Where", "Transaction"], p.approvals.map((a) => [nw(when(a.at)), esc(a.decision), esc(a.channel), a.tx_hash ? link(explorerUrl("stellar-testnet", a.tx_hash), a.tx_hash) : "–"]))}` : ""}

<h2>Log entries</h2>
${p.log.map((e) => `<section class="step"><p><b>#${esc(e.seq)} ${esc(e.kind.replace(/_/g, " "))}</b> · ${esc(e.at)}</p>\n<pre>${esc(JSON.stringify(e.data, null, 2))}</pre>\n${facts([["Hash before", e.prev_hash], ["Hash", e.hash]])}</section>`).join("\n") || `<p class="none">None.</p>`}
<p class="meta">Hash rule: ${esc(p.hashRule)} "data" is the exact text in the audit log download (.jsonl); it is spaced out here to be readable.</p>

${foot("Made by Warden from its own records. The same proof is available as data (JSON).")}`;
  return new FileOut(proofName(p, invoiceNoOf(db, invoiceId), "html"), "text/html; charset=utf-8", page(`Warden proof · ${i.invoice ?? i.id}`, body));
}

// ------------------------------------------------------------------ printable report

export interface ReportExtras {
  vaultId: string;
  vaultUrl: string;
  rules: string[];
  chain: { ok: boolean; entries: number; head: string | null; brokenAt: number | null };
}

function sum(rows: InvRow[]): bigint {
  return rows.reduce((t, r) => t + (r.amount_units ? BigInt(r.amount_units) : 0n), 0n);
}

/** A one-file report you can open in any browser and print or save as PDF. */
export function reportHtml(db: AuditDb, x: ReportExtras, period: Period = EVERYTHING, now = new Date()): FileOut {
  const rows = invoiceRows(db, period);
  const paid = rows.filter((r) => r.status === "paid" || r.status === "bridging");
  const refused = rows.filter((r) => r.status === "refused");
  const waiting = rows.filter((r) => r.status === "waiting_approval");
  const rejected = rows.filter((r) => r.status === "rejected");
  const detail = new Map(listInvoices(db, 1_000_000).map((i) => [i.id, i]));

  const group = (list: InvRow[], key: (r: InvRow) => string) => {
    const m = new Map<string, InvRow[]>();
    for (const r of list) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
    return [...m.entries()].sort((a, b) => (sum(b[1]) > sum(a[1]) ? 1 : sum(b[1]) < sum(a[1]) ? -1 : a[0].localeCompare(b[0])));
  };
  const bySupplier = group(paid, (r) => r.supplier_name);
  const byChain = group(paid, (r) => chainLabel(r.chain) ?? "Stellar testnet");
  const txWindow = periodSql(period, "at");
  const blockedOnChain = (db.db.prepare(`SELECT COUNT(*) AS n FROM chain_txs WHERE status = 'failed' AND ${txWindow.where}`).get(...txWindow.args) as { n: number }).n;

  const txLinks = (id: string) =>
    (detail.get(id)?.txs ?? []).map((t) => link(t.url, `${t.chainName} ${t.hash.slice(0, 8)}…${t.status === "failed" ? " (refused)" : ""}`)).join("<br>") || "–";
  const money = (u: bigint) => `${fromUnits(u)} USDC`;

  const body = `${title("Warden payment report")}
<p class="meta">${esc(period.label)} · made ${esc(now.toISOString().replace("T", " ").slice(0, 16))} UTC · vault ${link(x.vaultUrl, x.vaultId)}</p>
<p class="meta">Test money on Stellar testnet. Every amount below comes from Warden's own records; every link opens the transaction on a public explorer.</p>

<div class="tiles">
  <div class="tile paid">Paid<b>${esc(money(sum(paid)))}</b>${paid.length} invoice${paid.length === 1 ? "" : "s"}</div>
  <div class="tile void">Refused<b>${esc(money(sum(refused)))}</b>${refused.length} stopped</div>
  <div class="tile wait">Waiting for you<b>${esc(money(sum(waiting)))}</b>${waiting.length} to approve</div>
  <div class="tile">Blocked on-chain<b>${blockedOnChain}</b>refused transactions</div>
</div>

<h2>Paid, by supplier</h2>
${table(["Supplier", "Invoices", "Total"], bySupplier.map(([k, v]) => [esc(k), String(v.length), `<span>${esc(money(sum(v)))}</span>`]))}

<h2>Paid, by chain</h2>
${table(["Chain", "Invoices", "Total"], byChain.map(([k, v]) => [esc(k), String(v.length), esc(money(sum(v)))]))}

<h2>Refused by the vault</h2>
${table(
  ["When (UTC)", "Supplier", "Invoice", "Amount", "Rule that stopped it", "Proof"],
  refused.map((r) => [esc(when(r.updated_at)), esc(r.supplier_name), esc(r.invoice_no ?? r.invoice_key ?? ""), nw(r.amount_units ? money(BigInt(r.amount_units)) : "–"), esc(detail.get(r.id)?.note ?? ""), txLinks(r.id)]),
)}

<h2>Waiting for your approval</h2>
${table(["When (UTC)", "Supplier", "Invoice", "Amount"], waiting.map((r) => [esc(when(r.updated_at)), esc(r.supplier_name), esc(r.invoice_no ?? r.invoice_key ?? ""), nw(r.amount_units ? money(BigInt(r.amount_units)) : "–")]))}

<h2>Every invoice</h2>
${table(
  ["When (UTC)", "Supplier", "Invoice", "Amount", "Result", "Proof"],
  rows.map((r) => [esc(when(r.updated_at)), esc(r.supplier_name), esc(r.invoice_no ?? r.invoice_key ?? ""), nw(r.amount_units ? money(BigInt(r.amount_units)) : "–"), esc(stampOf(r.status, r.chain).text), txLinks(r.id)]),
)}
${rejected.length ? `<p class="meta">${rejected.length} rejected by you.</p>` : ""}

<h2>Rules in the vault right now</h2>
<ol>${x.rules.map((l) => `<li>${esc(l)}</li>`).join("")}</ol>

<h2>Is the record intact?</h2>
<p>${x.chain.ok ? `<span class="ok">Yes.</span> All ${x.chain.entries} log entries check out. Latest hash: <code>${esc(x.chain.head ?? "none")}</code>` : `<span class="bad">No.</span> The log breaks at entry ${esc(x.chain.brokenAt)}. Something changed it after it was written.`}</p>
<p class="meta">How to check it yourself: download the audit log (.jsonl) from the dashboard. ${esc(HASH_RULE)}</p>

${foot(`Made by Warden from ${rows.length} invoice record${rows.length === 1 ? "" : "s"}.`)}`;
  return new FileOut(fileName("report", period, "html", now), "text/html; charset=utf-8", page(`Warden payment report · ${period.day ?? stamp(now)}`, body));
}

// ------------------------------------------------------------------ helpers

function stamp(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** For the Downloads page: what's in each file right now. */
export function exportCounts(db: AuditDb) {
  const n = (sql: string) => (db.db.prepare(sql).get() as { n: number }).n;
  const recent = auditRows(db, 1)[0];
  return {
    invoices: n("SELECT COUNT(*) AS n FROM invoices"),
    paid: n("SELECT COUNT(*) AS n FROM invoices WHERE status IN ('paid','bridging')"),
    logEntries: n("SELECT COUNT(*) AS n FROM audit_log"),
    lastActivity: recent?.at ?? null,
  };
}
