-- Warden audit trail (SQLite). Append-mostly. Amounts are INTEGER-as-TEXT in
-- 7-decimal USDC units (i128 does not fit SQLite INTEGER safely beyond 2^63).
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS policy_versions (
  id              INTEGER PRIMARY KEY,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  source_text     TEXT NOT NULL,              -- exactly what the human typed
  drafted_by      TEXT NOT NULL,              -- 'rules' | 'llm:<model>'
  policy_json     TEXT NOT NULL,              -- canonical JSON
  policy_hash     TEXT NOT NULL,              -- sha256(canonical JSON)
  summary_text    TEXT NOT NULL,              -- the plain-English summary shown
  diff_json       TEXT,                       -- TIGHTEN/LOOSEN list vs previous
  status          TEXT NOT NULL CHECK (status IN ('draft','rejected_by_validator','approved','onchain','superseded')),
  approved_by     TEXT,                       -- admin G-address that signed
  set_tx_hash     TEXT,                       -- set_policy tx on Stellar
  readback_hash   TEXT                        -- hash of policy read back from chain (must equal policy_hash)
);

CREATE TABLE IF NOT EXISTS inbox_messages (
  id          TEXT PRIMARY KEY,
  received_at TEXT NOT NULL,
  channel     TEXT NOT NULL,                  -- 'email' | 'invoice' | 'telegram' | 'demo'
  sender      TEXT,
  subject     TEXT,
  body        TEXT NOT NULL,
  body_sha256 TEXT NOT NULL,
  trust       TEXT NOT NULL DEFAULT 'untrusted'
);

CREATE TABLE IF NOT EXISTS bills (
  id             TEXT PRIMARY KEY,
  payee          TEXT NOT NULL,
  chain          TEXT NOT NULL,
  address        TEXT NOT NULL,
  amount_units   TEXT NOT NULL,
  due_at         TEXT NOT NULL,
  source         TEXT NOT NULL CHECK (source IN ('ledger','inbox')),
  source_msg_id  TEXT REFERENCES inbox_messages(id)
);

-- One row per planning step ("what did the agent see and think").
CREATE TABLE IF NOT EXISTS decisions (
  id             INTEGER PRIMARY KEY,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  run_id         TEXT NOT NULL,
  planner        TEXT NOT NULL,               -- 'rules' | 'llm:<model>'
  input_json     TEXT NOT NULL,               -- balances, spent today, bill ids, message ids, policy_hash
  reasoning      TEXT NOT NULL,               -- plain English
  llm_raw        TEXT,                        -- raw model output, if any
  prev_hash      TEXT,                        -- hash chain: tamper-evident log
  row_hash       TEXT NOT NULL
);

-- One row per proposed money movement. idempotency_key is also the on-chain nonce.
CREATE TABLE IF NOT EXISTS actions (
  id               INTEGER PRIMARY KEY,
  decision_id      INTEGER NOT NULL REFERENCES decisions(id),
  bill_id          TEXT REFERENCES bills(id),
  idempotency_key  TEXT NOT NULL UNIQUE,
  kind             TEXT NOT NULL CHECK (kind IN ('stellar_transfer','cctp_transfer','set_policy_attempt')),
  chain            TEXT NOT NULL,
  dest_address     TEXT NOT NULL,
  amount_units     TEXT NOT NULL,
  policy_hash      TEXT NOT NULL,               -- policy in force when proposed
  precheck_verdict TEXT NOT NULL,               -- AUTO | NEEDS_APPROVAL | WOULD_REJECT (advisory)
  precheck_fails   TEXT,                        -- JSON array of rule names
  status           TEXT NOT NULL CHECK (status IN ('proposed','awaiting_approval','approved','denied','submitted',
                      'confirmed','rejected_onchain','burned','attested','minted','failed','expired')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  last_error       TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS approvals (
  id            INTEGER PRIMARY KEY,
  action_id     INTEGER NOT NULL REFERENCES actions(id),
  approver      TEXT NOT NULL,                  -- admin G-address
  decision      TEXT NOT NULL CHECK (decision IN ('approve','deny')),
  channel       TEXT NOT NULL,                  -- 'dashboard' | 'telegram' | 'cli'
  tx_hash       TEXT,                           -- approve(id) tx on Stellar
  at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Every on-chain tx touched by an action, on any chain.
CREATE TABLE IF NOT EXISTS chain_txs (
  id            INTEGER PRIMARY KEY,
  action_id     INTEGER REFERENCES actions(id),
  policy_id     INTEGER REFERENCES policy_versions(id),
  chain         TEXT NOT NULL,                  -- 'stellar-testnet' | 'base-sepolia' | ...
  role          TEXT NOT NULL,                  -- 'policy_execute' | 'cctp_burn' | 'cctp_attestation' | 'cctp_mint' | 'set_policy' | 'approve'
  tx_hash       TEXT NOT NULL,
  status        TEXT NOT NULL,                  -- 'pending' | 'success' | 'failed'
  error_code    INTEGER,                        -- contract error number, e.g. 3
  error_name    TEXT,                           -- e.g. 'NotAllowlisted'
  ledger_or_block INTEGER,
  explorer_url  TEXT,
  at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (chain, tx_hash)
);

CREATE INDEX IF NOT EXISTS actions_status ON actions(status);
CREATE INDEX IF NOT EXISTS txs_action ON chain_txs(action_id);

-- What the dashboard shows: one line per action.
CREATE VIEW IF NOT EXISTS audit_feed AS
SELECT a.id, d.created_at, d.planner, d.reasoning, a.kind, a.chain, a.dest_address, a.amount_units,
       a.precheck_verdict, a.status,
       (SELECT group_concat(t.chain || ':' || t.role || ':' || t.status || ':' || t.tx_hash, ' | ') FROM chain_txs t WHERE t.action_id = a.id) AS txs,
       (SELECT ap.approver || ' ' || ap.decision FROM approvals ap WHERE ap.action_id = a.id ORDER BY ap.id DESC LIMIT 1) AS approval,
       b.source AS bill_source
FROM actions a JOIN decisions d ON d.id = a.decision_id LEFT JOIN bills b ON b.id = a.bill_id;
