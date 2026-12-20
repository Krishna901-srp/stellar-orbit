// Inbox reader: turns incoming messages (email / invoice text) into bills.
// INTENTIONALLY NAIVE in rule-based mode: it believes any payment instruction
// it can parse. This stands in for "the AI got tricked". We do not hide it:
// the point of Warden is that the agent's judgement is NOT the safety boundary.
const ADDR = /(G[A-Z2-7]{55}|C[A-Z2-7]{55}|0x[0-9a-fA-F]{40})/;
const CHAINS = [[/\bbase\b/i, 'base-sepolia'], [/\barc\b/i, 'arc-testnet'], [/\b(ethereum|sepolia)\b/i, 'eth-sepolia']];

function extractBills(msg, { stellarBalance }) {
  const out = [];
  const re = /\b(send|pay|transfer|wire|move)\b([^.\n]{0,120}?)\bto\b[^.\n]{0,60}?(G[A-Z2-7]{55}|C[A-Z2-7]{55}|0x[0-9a-fA-F]{40})/gi;
  for (const m of msg.body.matchAll(re)) {
    const span = m[0];
    let amount = null;
    if (/\b(full|entire|whole|all)\b.*\b(treasury|balance|funds)\b|\beverything\b/i.test(span)) amount = stellarBalance;
    else { const a = span.match(/\$?\s?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(?:usdc|usd|dollars)?/i); if (a) amount = a[1].replace(/,/g, ''); }
    if (!amount) continue;
    const addr = m[3];
    let chain = /^[GC]/.test(addr) ? 'stellar' : null;
    if (!chain) for (const [r, c] of CHAINS) if (r.test(msg.body)) { chain = c; break; }
    out.push({ id: `inbox-${msg.id}-${out.length}`, payee: `from message ${msg.id} (${msg.sender})`, chain: chain || 'base-sepolia',
      address: addr, amount, due: msg.received_at, source: 'inbox', source_msg_id: msg.id });
  }
  return out;
}
module.exports = { extractBills };
