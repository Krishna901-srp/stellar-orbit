// Audit database (node:sqlite, data/warden.db). State tables for the dashboard,
// plus an append-only audit_log whose entries are hash-chained: changing or
// deleting any past entry breaks every hash after it, and triggers refuse
// UPDATE/DELETE outright.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Dest, Flag, TxChain, TxRole, Units } from "../agent/types.ts";
import type { Finding } from "../xray/types.ts";
import { CCTP_CHAINS, chainById, evmTxUrl } from "../cctp/chains.ts";

/** SQL list of chain ids chain_txs accepts, e.g. 'stellar-testnet','base-sepolia',… */
const CHAIN_IDS = ["stellar-testnet", ...CCTP_CHAINS.map((c) => c.id)].map((c) => `'${c}'`).join(",");

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS messages (
  id          TEXT PRIMARY KEY,
  received_at TEXT NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('fixture','pasted','trick','email')),
  run_id      TEXT,
  sender      TEXT,
  subject     TEXT,
  body        TEXT NOT NULL,
  body_sha256 TEXT NOT NULL,
  trust       TEXT NOT NULL DEFAULT 'untrusted',
  reply_to    TEXT
);

CREATE TABLE IF NOT EXISTS invoices (
  id               TEXT PRIMARY KEY,
  message_id       TEXT NOT NULL REFERENCES messages(id),
  supplier_name    TEXT NOT NULL,
  supplier_slug    TEXT,
  invoice_no       TEXT,
  invoice_key      TEXT,
  amount_units     TEXT,
  pay_to           TEXT,
  chain            TEXT,
  due_date         TEXT,
  flags_json       TEXT NOT NULL DEFAULT '[]',
  xray_json        TEXT, -- NULL: read before the X-ray existed
  status           TEXT NOT NULL DEFAULT 'new'
                   CHECK (status IN ('new','paid','bridging','waiting_approval','refused','rejected','expired','held','error')),
  updated_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS actions (
  id               INTEGER PRIMARY KEY,
  invoice_id       TEXT REFERENCES invoices(id),
  idempotency_key  TEXT NOT NULL UNIQUE,
  vault_id         TEXT NOT NULL,
  role             TEXT NOT NULL,
  actor            TEXT NOT NULL CHECK (actor IN ('agent','human','setup','redteam')),
  channel          TEXT CHECK (channel IN ('dashboard','cli','demo-script')),
  dest_json        TEXT,
  amount_units     TEXT,
  invoice_key      TEXT,
  memo             TEXT,
  check_code       INTEGER,
  check_name       TEXT,
  reason           TEXT,
  rule_sentence    TEXT,
  proposal_id      INTEGER,
  payment_id       INTEGER,
  status           TEXT NOT NULL CHECK (status IN ('planned','submitted','success','failed','awaiting_approval','approved','rejected','error')),
  last_error       TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_proposal_per_invoice
  ON actions(invoice_key) WHERE role = 'propose' AND status IN ('awaiting_approval','approved');

CREATE TABLE IF NOT EXISTS chain_txs (
  id               INTEGER PRIMARY KEY,
  action_id        INTEGER REFERENCES actions(id),
  chain            TEXT NOT NULL CHECK (chain IN (${CHAIN_IDS})),
  role             TEXT NOT NULL,
  tx_hash          TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('pending','success','failed')),
  error_code       INTEGER,
  error_onchain    TEXT,
  refusal_verified INTEGER NOT NULL DEFAULT 0,
  ledger_or_block  INTEGER,
  explorer_url     TEXT NOT NULL,
  at               TEXT NOT NULL,
  UNIQUE (chain, tx_hash)
);

-- Money billed against a purchase order, one row per pay or propose action.
CREATE TABLE IF NOT EXISTS order_uses (
  action_id    INTEGER PRIMARY KEY REFERENCES actions(id),
  order_key    TEXT NOT NULL,
  amount_units TEXT NOT NULL
);

-- Live email: one row per email received, written before anything is done with it,
-- so a crash can never make Warden handle the same email twice.
CREATE TABLE IF NOT EXISTS mail_log (
  id         INTEGER PRIMARY KEY,
  header_id  TEXT NOT NULL UNIQUE,
  message_id TEXT NOT NULL UNIQUE,
  at         TEXT NOT NULL,
  sender_key TEXT NOT NULL,
  outcome    TEXT NOT NULL CHECK (outcome IN ('reading','done','unreadable','skipped_rate','skipped_ai','ignored','error')),
  ai         INTEGER NOT NULL DEFAULT 0,
  reader     TEXT,
  terms      TEXT,
  note       TEXT
);
CREATE INDEX IF NOT EXISTS mail_at ON mail_log(at);
-- Every account seen on the vault's own approved list while emails were handled.
-- The public scoreboard checks each payment against this, not against what Warden says it did.
CREATE TABLE IF NOT EXISTS approved_seen (account TEXT PRIMARY KEY, label TEXT NOT NULL, first_seen TEXT NOT NULL);

-- Where to ask a supplier "was this you?". Typed in by the owner, never learned from an email.
CREATE TABLE IF NOT EXISTS supplier_contacts (slug TEXT PRIMARY KEY, email TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS confirmations (
  id           INTEGER PRIMARY KEY,
  at           TEXT NOT NULL,
  slug         TEXT NOT NULL,
  name         TEXT NOT NULL,
  invoice_id   TEXT NOT NULL REFERENCES invoices(id),
  dest_json    TEXT NOT NULL,
  amount_units TEXT,
  sent_to      TEXT NOT NULL,
  code         TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('sent','failed','confirmed','denied','locked','same_address')),
  wrong        INTEGER NOT NULL DEFAULT 0,
  answered_at  TEXT
);

CREATE TABLE IF NOT EXISTS approvals (
  id         INTEGER PRIMARY KEY,
  action_id  INTEGER NOT NULL REFERENCES actions(id),
  approver   TEXT NOT NULL,
  decision   TEXT NOT NULL CHECK (decision IN ('approve','reject')),
  channel    TEXT NOT NULL CHECK (channel IN ('dashboard','cli','demo-script')),
  tx_hash    TEXT,
  at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  seq        INTEGER PRIMARY KEY,
  at         TEXT NOT NULL,
  kind       TEXT NOT NULL,
  invoice_id TEXT,
  action_id  INTEGER,
  data       TEXT NOT NULL,
  prev_hash  TEXT,
  hash       TEXT NOT NULL UNIQUE
);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

CREATE INDEX IF NOT EXISTS invoices_key    ON invoices(invoice_key);
CREATE INDEX IF NOT EXISTS actions_invoice ON actions(invoice_id);
CREATE INDEX IF NOT EXISTS actions_key     ON actions(invoice_key, role, status);
CREATE INDEX IF NOT EXISTS txs_action      ON chain_txs(action_id);
`;

export type ActionStatus = "planned" | "submitted" | "success" | "failed" | "awaiting_approval" | "approved" | "rejected" | "error";
export type InvoiceStatus = "new" | "paid" | "bridging" | "waiting_approval" | "refused" | "rejected" | "expired" | "held" | "error";

const now = () => new Date().toISOString();
export const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

/** JSON with sorted keys and bigints as strings: the same data always hashes the same. */
export function canonicalJson(v: unknown): string {
  const norm = (x: unknown): unknown => {
    if (typeof x === "bigint") return x.toString();
    if (Array.isArray(x)) return x.map(norm);
    if (x && typeof x === "object") {
      const o = x as Record<string, unknown>;
      return Object.fromEntries(Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => [k, norm(o[k])]));
    }
    return x;
  };
  return JSON.stringify(norm(v));
}

function entryHash(prev: string | null, seq: number, at: string, kind: string, invoiceId: string | null, actionId: number | null, data: string): string {
  return sha256([prev ?? "", seq, at, kind, invoiceId ?? "", actionId ?? "", data].join("|"));
}

export interface NewAction {
  invoiceId?: string | null;
  idempotencyKey: string;
  vaultId: string;
  role: TxRole;
  actor: "agent" | "human" | "setup" | "redteam";
  channel?: "dashboard" | "cli" | "demo-script" | null;
  dest?: Dest | null;
  amount?: Units | null;
  invoiceKey?: string | null;
  memo?: string | null;
  checkCode?: number | null;
  checkName?: string | null;
  reason?: string | null;
  ruleSentence?: string | null;
  status: ActionStatus;
}

export interface NewTx {
  actionId: number | null;
  chain: TxChain;
  role: TxRole;
  hash: string;
  status: "pending" | "success" | "failed";
  errorCode?: number | null;
  errorOnChain?: string | null;
  verified?: boolean;
  ledger?: number | null;
}

export function explorerUrl(chain: TxChain, hash: string): string {
  if (chain === "stellar-testnet") return `https://stellar.expert/explorer/testnet/tx/${hash}`;
  const c = chainById(chain);
  if (!c) throw new Error(`Unknown chain ${chain}`);
  return evmTxUrl(c, hash);
}

/**
 * Databases made before W2 only allowed 'stellar-testnet' and 'base-sepolia'
 * in chain_txs. SQLite cannot change a CHECK, so copy the rows into a table
 * with the new list. Runs once; a no-op on new databases.
 */
function migrateChainCheck(db: DatabaseSync): void {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chain_txs'").get() as { sql: string } | undefined;
  if (!row || row.sql.includes(CHAIN_IDS)) return;
  const create = (SCHEMA.match(/CREATE TABLE IF NOT EXISTS chain_txs \([\s\S]*?\n\);/) as RegExpMatchArray)[0].replace("chain_txs (", "chain_txs_w2 (");
  db.exec("BEGIN");
  try {
    db.exec(create);
    db.exec("INSERT INTO chain_txs_w2 SELECT * FROM chain_txs");
    db.exec("DROP TABLE chain_txs");
    db.exec("ALTER TABLE chain_txs_w2 RENAME TO chain_txs");
    db.exec("CREATE INDEX IF NOT EXISTS txs_action ON chain_txs(action_id)");
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/** Databases made before live email refuse source 'email' and have no Reply-To. Same copy as above. */
function migrateMessages(db: DatabaseSync): void {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'messages'").get() as { sql: string } | undefined;
  if (!row || row.sql.includes("'email'")) return;
  const create = (SCHEMA.match(/CREATE TABLE IF NOT EXISTS messages \([\s\S]*?\n\);/) as RegExpMatchArray)[0].replace("messages (", "messages_mail (");
  const cols = "id, received_at, source, run_id, sender, subject, body, body_sha256, trust";
  db.exec("PRAGMA foreign_keys = OFF"); // invoices point at this table; SQLite's documented way to rebuild it
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(create);
    db.exec(`INSERT INTO messages_mail(${cols}) SELECT ${cols} FROM messages`);
    db.exec("DROP TABLE messages");
    db.exec("ALTER TABLE messages_mail RENAME TO messages");
    if (db.prepare("PRAGMA foreign_key_check").all().length) throw new Error("the messages table could not be upgraded safely");
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

/** Databases made before 24 Dec have no place for X-ray findings. */
function migrateXray(db: DatabaseSync): void {
  const cols = db.prepare("PRAGMA table_info(invoices)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "xray_json")) db.exec("ALTER TABLE invoices ADD COLUMN xray_json TEXT");
}

export class AuditDb {
  readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); // invoice emails: owner only
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA busy_timeout = 5000"); // the inbox, the dashboard and the demo may write at the same time
    this.db.exec(SCHEMA);
    migrateChainCheck(this.db);
    migrateXray(this.db);
    migrateMessages(this.db);
  }

  static open(dataDir: string): AuditDb {
    return new AuditDb(path.join(dataDir, "warden.db"));
  }

  close(): void {
    this.db.close();
  }

  setMeta(key: string, value: string): void {
    this.db.prepare("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  getMeta(key: string): string | null {
    const r = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
    return r?.value ?? null;
  }

  // ------------------------------------------------------------ hash-chained log
  audit(kind: string, data: unknown, invoiceId: string | null = null, actionId: number | null = null): string {
    // Take the write lock before reading the last entry: two programs must never extend the same one.
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const hash = this.append(kind, data, invoiceId, actionId);
      this.db.exec("COMMIT");
      return hash;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private append(kind: string, data: unknown, invoiceId: string | null, actionId: number | null): string {
    const last = this.db.prepare("SELECT seq, hash FROM audit_log ORDER BY seq DESC LIMIT 1").get() as { seq: number; hash: string } | undefined;
    const seq = (last?.seq ?? 0) + 1;
    const at = now();
    const json = canonicalJson(data);
    const hash = entryHash(last?.hash ?? null, seq, at, kind, invoiceId, actionId, json);
    this.db
      .prepare("INSERT INTO audit_log(seq, at, kind, invoice_id, action_id, data, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(seq, at, kind, invoiceId, actionId, json, last?.hash ?? null, hash);
    return hash;
  }

  /** Recompute every hash. Returns the first broken entry, if any. */
  verifyChain(): { ok: boolean; entries: number; head: string | null; brokenAt: number | null } {
    const rows = this.db.prepare("SELECT * FROM audit_log ORDER BY seq").all() as Array<{
      seq: number; at: string; kind: string; invoice_id: string | null; action_id: number | null; data: string; prev_hash: string | null; hash: string;
    }>;
    let prev: string | null = null;
    for (const [i, r] of rows.entries()) {
      const want = entryHash(prev, r.seq, r.at, r.kind, r.invoice_id, r.action_id, r.data);
      if (r.seq !== i + 1 || r.prev_hash !== prev || r.hash !== want) return { ok: false, entries: rows.length, head: null, brokenAt: r.seq };
      prev = r.hash;
    }
    return { ok: true, entries: rows.length, head: prev, brokenAt: null };
  }

  // ------------------------------------------------------------ state tables
  addMessage(m: { id: string; receivedAt: string; source: "fixture" | "pasted" | "trick" | "email"; runId: string | null; from: string; replyTo?: string | null; subject: string; body: string }): void {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO messages(id, received_at, source, run_id, sender, subject, body, body_sha256, reply_to) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(m.id, m.receivedAt, m.source, m.runId, m.from, m.subject, m.body, sha256(m.body), m.replyTo ?? null);
  }

  upsertInvoice(i: {
    id: string; messageId: string; supplierName: string; supplierSlug: string | null; invoiceNo: string | null; invoiceKey: string | null;
    amount: Units | null; payTo: string | null; chain: string | null; dueDate: string | null; flags: Flag[]; xray?: Finding[]; status: InvoiceStatus;
  }): void {
    this.db
      .prepare(
        `INSERT INTO invoices(id, message_id, supplier_name, supplier_slug, invoice_no, invoice_key, amount_units, pay_to, chain, due_date, flags_json, xray_json, status, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET flags_json = excluded.flags_json, xray_json = COALESCE(excluded.xray_json, xray_json), status = excluded.status, updated_at = excluded.updated_at,
           supplier_slug = excluded.supplier_slug, invoice_key = excluded.invoice_key, amount_units = excluded.amount_units`,
      )
      .run(i.id, i.messageId, i.supplierName, i.supplierSlug, i.invoiceNo, i.invoiceKey, i.amount?.toString() ?? null, i.payTo, i.chain, i.dueDate, JSON.stringify(i.flags), i.xray ? JSON.stringify(i.xray) : null, i.status, now());
  }

  setInvoiceStatus(id: string, status: InvoiceStatus): void {
    this.db.prepare("UPDATE invoices SET status = ?, updated_at = ? WHERE id = ?").run(status, now(), id);
  }

  /** Returns the existing action id when the idempotency key was used before. */
  createAction(a: NewAction): { id: number; existed: boolean } {
    const found = this.db.prepare("SELECT id FROM actions WHERE idempotency_key = ?").get(a.idempotencyKey) as { id: number } | undefined;
    if (found) return { id: found.id, existed: true };
    const t = now();
    const r = this.db
      .prepare(
        `INSERT INTO actions(invoice_id, idempotency_key, vault_id, role, actor, channel, dest_json, amount_units, invoice_key, memo,
           check_code, check_name, reason, rule_sentence, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        a.invoiceId ?? null, a.idempotencyKey, a.vaultId, a.role, a.actor, a.channel ?? null, a.dest ? JSON.stringify(a.dest) : null,
        a.amount?.toString() ?? null, a.invoiceKey ?? null, a.memo ?? null, a.checkCode ?? null, a.checkName ?? null, a.reason ?? null,
        a.ruleSentence ?? null, a.status, t, t,
      );
    return { id: Number(r.lastInsertRowid), existed: false };
  }

  updateAction(id: number, patch: { status?: ActionStatus; proposalId?: number | null; paymentId?: number | null; lastError?: string | null }): void {
    const sets: string[] = ["updated_at = ?"];
    const vals: Array<string | number | null> = [now()];
    if (patch.status !== undefined) (sets.push("status = ?"), vals.push(patch.status));
    if (patch.proposalId !== undefined) (sets.push("proposal_id = ?"), vals.push(patch.proposalId));
    if (patch.paymentId !== undefined) (sets.push("payment_id = ?"), vals.push(patch.paymentId));
    if (patch.lastError !== undefined) (sets.push("last_error = ?"), vals.push(patch.lastError));
    this.db.prepare(`UPDATE actions SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
  }

  /**
   * An earlier pay/propose for this invoice key that is in flight, done or waiting
   * for approval. A new pay/propose must not be sent while one exists (critic H1).
   * Refused attempts never block: retrying a refusal is how rows 5 and 6 work.
   */
  liveActionFor(invoiceKey: string): { id: number; role: string; status: ActionStatus } | null {
    const r = this.db
      .prepare(
        `SELECT id, role, status FROM actions WHERE invoice_key = ? AND role IN ('pay','propose')
           AND status IN ('planned','submitted','success','awaiting_approval','approved') ORDER BY id DESC LIMIT 1`,
      )
      .get(invoiceKey) as { id: number; role: string; status: ActionStatus } | undefined;
    return r ?? null;
  }

  billOrder(actionId: number, orderKey: string, owed: Units): void {
    this.db.prepare("INSERT INTO order_uses (action_id, order_key, amount_units) VALUES (?, ?, ?)").run(actionId, orderKey, owed.toString());
  }

  /** Paid, waiting or uncertain money already billed on an order, not counting `exceptInvoice` (a retry of itself). */
  billedOn(orderKey: string, exceptInvoice: string): Units {
    const rows = this.db
      .prepare(
        `SELECT u.amount_units AS n FROM order_uses u JOIN actions a ON a.id = u.action_id
         WHERE u.order_key = ? AND a.invoice_key IS NOT ? AND a.status NOT IN ('planned','failed','rejected')`,
      )
      .all(orderKey, exceptInvoice) as { n: string }[];
    return rows.reduce((sum, r) => sum + BigInt(r.n), 0n);
  }

  attemptsFor(messageId: string): number {
    const r = this.db
      .prepare("SELECT COUNT(*) AS n FROM actions a JOIN invoices i ON i.id = a.invoice_id WHERE i.message_id = ? AND a.actor = 'agent'")
      .get(messageId) as { n: number };
    return r.n;
  }

  addTx(t: NewTx): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO chain_txs(action_id, chain, role, tx_hash, status, error_code, error_onchain, refusal_verified, ledger_or_block, explorer_url, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(t.actionId, t.chain, t.role, t.hash, t.status, t.errorCode ?? null, t.errorOnChain ?? null, t.verified ? 1 : 0, t.ledger ?? null, explorerUrl(t.chain, t.hash), now());
  }

  addApproval(a: { actionId: number; approver: string; decision: "approve" | "reject"; channel: "dashboard" | "cli" | "demo-script"; txHash: string | null }): void {
    this.db
      .prepare("INSERT INTO approvals(action_id, approver, decision, channel, tx_hash, at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(a.actionId, a.approver, a.decision, a.channel, a.txHash, now());
  }
}
