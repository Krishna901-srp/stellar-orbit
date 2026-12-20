// Deterministic planner (no LLM): bills + balances + policy -> proposed actions.
// The planner's verdict is ADVISORY (for the UI). Every proposal is still sent
// to the policy contract, which is the only thing that can say yes.
const crypto = require('node:crypto');
const { toUnits, fromUnits } = require('./policy');

const HORIZON_MS = 3 * 24 * 3600 * 1000;
const idemKey = b => crypto.createHash('sha256').update(`${b.id}|${b.chain}|${b.address.toLowerCase()}|${toUnits(b.amount)}`).digest('hex');

// Mirror of the on-chain checks, in the SAME order the contract should use.
// Returns every rule that would fail (the contract reports only the first).
function precheck(policy, st, chain, address, units) {
  const fails = [];
  const allowed = policy.allowlist.some(w => w.chain === chain && w.address.toLowerCase() === address.toLowerCase());
  if (!allowed) fails.push('NOT_ALLOWLISTED');
  if (units > toUnits(policy.per_tx_cap)) fails.push('OVER_PER_TX_CAP');
  if (st.spentToday + units > toUnits(policy.daily_limit)) fails.push('OVER_DAILY_LIMIT');
  if (st.stellarBalance - units < toUnits(policy.min_reserve)) fails.push('BELOW_RESERVE');
  const needsApproval = units > toUnits(policy.approval_threshold);
  return { fails, verdict: fails.length ? 'WOULD_REJECT' : needsApproval ? 'NEEDS_APPROVAL' : 'AUTO' };
}

function plan({ policy, balances, spentToday = '0', bills, done = new Set(), now = Date.now() }) {
  const st = { stellarBalance: toUnits(balances.stellar), spentToday: toUnits(spentToday) };
  const due = bills
    .filter(b => !done.has(idemKey(b)) && Date.parse(b.due) - now <= HORIZON_MS)
    .sort((a, b) => Date.parse(a.due) - Date.parse(b.due) || a.id.localeCompare(b.id));
  return due.map(b => {
    const units = toUnits(b.amount);
    const pc = precheck(policy, st, b.chain, b.address, units);
    if (!pc.fails.length) { st.spentToday += units; st.stellarBalance -= units; } // reserve budget for later items
    const how = b.chain === 'stellar' ? 'a direct USDC transfer on Stellar' : `a CCTP transfer from Stellar to ${b.chain}`;
    return {
      idempotency_key: idemKey(b), bill_id: b.id, kind: b.chain === 'stellar' ? 'stellar_transfer' : 'cctp_transfer',
      chain: b.chain, address: b.address, amount: b.amount, source: b.source || 'ledger',
      precheck: pc,
      reasoning: `Bill ${b.id} (${b.payee}) for ${b.amount} USDC is due ${b.due.slice(0, 10)}. ` +
        `I propose ${how}. My local check says ${pc.verdict}` + (pc.fails.length ? ` (${pc.fails.join(', ')})` : '') +
        `. The policy contract makes the final decision.`
    };
  });
}

module.exports = { plan, precheck, idemKey, fromUnits };
