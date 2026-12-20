const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const Database = require('better-sqlite3');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

function open(file = ':memory:') {
  const db = new Database(file);
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8'));
  return db;
}
function addDecision(db, { run_id, planner, input, reasoning, llm_raw = null }) {
  const prev = db.prepare('SELECT row_hash FROM decisions ORDER BY id DESC LIMIT 1').get()?.row_hash || null;
  const input_json = JSON.stringify(input);
  const row_hash = sha([prev, run_id, planner, input_json, reasoning, llm_raw].join('\u0000'));
  return db.prepare('INSERT INTO decisions (run_id, planner, input_json, reasoning, llm_raw, prev_hash, row_hash) VALUES (?,?,?,?,?,?,?)')
    .run(run_id, planner, input_json, reasoning, llm_raw, prev, row_hash).lastInsertRowid;
}
function verifyChain(db) {
  let prev = null;
  for (const r of db.prepare('SELECT * FROM decisions ORDER BY id').all()) {
    if (r.prev_hash !== prev) return { ok: false, at: r.id };
    if (sha([prev, r.run_id, r.planner, r.input_json, r.reasoning, r.llm_raw].join('\u0000')) !== r.row_hash) return { ok: false, at: r.id };
    prev = r.row_hash;
  }
  return { ok: true };
}
// Idempotent: re-proposing the same bill returns the existing action instead of a duplicate.
function upsertAction(db, a) {
  const existing = db.prepare('SELECT * FROM actions WHERE idempotency_key = ?').get(a.idempotency_key);
  if (existing) return { id: existing.id, existing: true, status: existing.status };
  const id = db.prepare(`INSERT INTO actions (decision_id, bill_id, idempotency_key, kind, chain, dest_address, amount_units, policy_hash, precheck_verdict, precheck_fails, status)
    VALUES (@decision_id, @bill_id, @idempotency_key, @kind, @chain, @dest_address, @amount_units, @policy_hash, @precheck_verdict, @precheck_fails, @status)`).run(a).lastInsertRowid;
  return { id, existing: false, status: a.status };
}
const setStatus = (db, id, status, err = null) =>
  db.prepare("UPDATE actions SET status=?, last_error=?, attempts=attempts+(?='submitted'), updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(status, err, status, id);
const addTx = (db, t) => db.prepare(`INSERT OR IGNORE INTO chain_txs (action_id, policy_id, chain, role, tx_hash, status, error_code, error_name, ledger_or_block, explorer_url)
  VALUES (@action_id, @policy_id, @chain, @role, @tx_hash, @status, @error_code, @error_name, @ledger_or_block, @explorer_url)`).run({ policy_id: null, error_code: null, error_name: null, ledger_or_block: null, explorer_url: null, ...t });

module.exports = { open, addDecision, verifyChain, upsertAction, setStatus, addTx, sha };
