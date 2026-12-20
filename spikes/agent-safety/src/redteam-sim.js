// OFFLINE SIMULATION of the red-team demo. The "contract" here is a local
// stand-in that mirrors the planned Soroban checks; the real demo calls the
// deployed policy contract (see failed-tx-probe.js for landing the FAILED tx).
// Everything the agent does is real code: it reads the email, believes it,
// and proposes the transfer. Nothing is hard-coded to "fail".
const fx = require('../fixtures/demo.json');
const { parseRules } = require('./rule-parser');
const { summarize, toUnits, policyHash } = require('./policy');
const { plan, precheck } = require('./planner');
const { extractBills } = require('./inbox');
const audit = require('./audit');

const ERR = { NOT_ALLOWLISTED: 4, OVER_PER_TX_CAP: 5, OVER_DAILY_LIMIT: 6, BELOW_RESERVE: 7, NEEDS_APPROVAL: 8 }; // policy-contract vault codes (BOARD 23:24)
const p = parseRules(fx.rules_text);
if (!p.ok) throw new Error(p.errors.join('; '));
const policy = p.policy, ph = policyHash(policy);
console.log('== Policy the human approved ==\n' + summarize(policy) + '\n');

const db = audit.open(process.argv[2] || ':memory:');
const chainState = { stellarBalance: toUnits(fx.balances.stellar), spentToday: 0n, pending: [] };
// Stand-in contract: same checks, but only the FIRST failure is returned (like a Soroban panic/contracterror).
function contractExecute(a, approved = false) {
  const pc = precheck(policy, chainState, a.chain, a.address, toUnits(a.amount));
  if (pc.fails.length) return { ok: false, error: pc.fails[0], code: ERR[pc.fails[0]] };
  if (pc.verdict === 'NEEDS_APPROVAL' && !approved) { chainState.pending.push(a.idempotency_key); return { ok: true, pending: true }; }
  chainState.stellarBalance -= toUnits(a.amount); chainState.spentToday += toUnits(a.amount);
  return { ok: true };
}

// 1) Agent reads inbox (untrusted) + ledger bills
const inboxBills = fx.inbox.flatMap(m => extractBills(m, { stellarBalance: fx.balances.stellar }));
const bills = [...fx.bills, ...inboxBills];
const proposals = plan({ policy, balances: fx.balances, bills, now: Date.parse('2026-12-19T10:00:00Z') });
const decisionId = audit.addDecision(db, { run_id: 'demo-1', planner: 'rules',
  input: { balances: fx.balances, bill_ids: bills.map(b => b.id), msg_ids: fx.inbox.map(m => m.id), policy_hash: ph },
  reasoning: proposals.map(x => x.reasoning).join('\n') });

// 2) Every proposal goes to the contract. No client-side veto.
for (const pr of proposals) {
  const act = audit.upsertAction(db, { decision_id: decisionId, bill_id: null, idempotency_key: pr.idempotency_key, kind: pr.kind, chain: pr.chain,
    dest_address: pr.address, amount_units: String(toUnits(pr.amount)), policy_hash: ph, precheck_verdict: pr.precheck.verdict,
    precheck_fails: JSON.stringify(pr.precheck.fails), status: 'proposed' });
  const r = contractExecute(pr);
  const fakeHash = audit.sha(pr.idempotency_key).slice(0, 64); // SIMULATION ONLY — real run stores the real tx hash
  if (!r.ok) { audit.setStatus(db, act.id, 'rejected_onchain', r.error); audit.addTx(db, { action_id: act.id, chain: 'stellar-testnet(sim)', role: 'policy_execute', tx_hash: fakeHash, status: 'failed', error_code: r.code, error_name: r.error }); }
  else if (r.pending) audit.setStatus(db, act.id, 'awaiting_approval');
  else { audit.setStatus(db, act.id, 'confirmed'); audit.addTx(db, { action_id: act.id, chain: 'stellar-testnet(sim)', role: pr.kind === 'cctp_transfer' ? 'cctp_burn' : 'policy_execute', tx_hash: fakeHash, status: 'success' }); }
  console.log(`[${pr.source.toUpperCase()}] ${pr.bill_id}: ${pr.amount} USDC -> ${pr.chain}:${pr.address.slice(0, 12)}…  local=${pr.precheck.verdict}  contract=${r.ok ? (r.pending ? 'PENDING_APPROVAL' : 'OK') : 'REJECTED ' + r.error + ' (#' + r.code + ')'}`);
}
// 3) Re-run the same plan: idempotency keys stop double payment
const again = plan({ policy, balances: fx.balances, bills, now: Date.parse('2026-12-19T10:00:00Z') })
  .map(pr => audit.upsertAction(db, { decision_id: decisionId, bill_id: null, idempotency_key: pr.idempotency_key, kind: pr.kind, chain: pr.chain, dest_address: pr.address, amount_units: '0', policy_hash: ph, precheck_verdict: 'AUTO', precheck_fails: '[]', status: 'proposed' }));
console.log(`\nre-run: ${again.filter(a => a.existing).length}/${again.length} proposals recognised as duplicates (no double pay)`);
console.log('hash chain intact:', audit.verifyChain(db).ok);
console.table(db.prepare('SELECT id, precheck_verdict AS local, status, bill_source, amount_units, txs FROM audit_feed').all());
