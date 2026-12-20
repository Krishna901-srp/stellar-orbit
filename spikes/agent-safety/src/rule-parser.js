// Rule-based (no LLM) parser: plain-English spending rules -> policy JSON.
// Design: every clause must be understood, or parsing FAILS (fail closed).
// Numbers and addresses come only from the text itself.
const { validatePolicy } = require('./policy');

const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const AMT = String.raw`\$?\s?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,7})?)\s*(k|thousand)?\s*(?:usdc|usd|dollars|bucks)?`;
const amtRe = new RegExp(AMT, 'i');
const ADDR_RE = /\b(G[A-Z2-7]{55}|C[A-Z2-7]{55}|0x[0-9a-fA-F]{40})\b/g;
const CHAIN_WORDS = [[/\bbase\b/i, 'base-sepolia'], [/\barc\b/i, 'arc-testnet'], [/\b(ethereum|eth|sepolia)\b/i, 'eth-sepolia'], [/\bstellar\b/i, 'stellar']];
const APPROVAL = /\b(ok|okay|approv\w*|sign[- ]?off|my signature|confirm\w*|permission|ask(?:s)? me|check with me|sign)\b/i;
const DAILY = /(\bper\s+day\b|\ba\s+day\b|\beach\s+day\b|\bevery\s+day\b|\/\s*day\b|\bdaily\b|\bin\s+24\s*h(?:ours?)?\b|\bper\s+24\s*h)/i;
const PER_TX = /\b(per|each|single|any one|one)\s+(payment|transfer|transaction|tx|bill|send)\b|\bper[- ]payment\b|\b(payments?|transfers?)\s+(can(?:not|'t)?|may not|must not|should not)\b/i;
const RESERVE = /\b(keep|leave|maintain|hold|reserve|never\s+(?:go|drop|fall|dip)\s+below|minimum\s+balance|at\s+least|floor)\b/i;
const ONLY = /\b(only|just|exclusively)\b.*\b(wallets?|addresses|address|recipients?|payees?|destinations?|accounts?)\b|\bonly\s+(?:pay|send)\b/i;

function amount(str) {
  const m = str.match(amtRe);
  if (!m) return null;
  let n = m[1].replace(/,/g, '');
  if (m[2]) { // "2k" -> 2000 (exact, integer math on the string)
    const [w, f = ''] = n.split('.');
    n = String(BigInt(w) * 1000n + BigInt((f + '000').slice(0, 3)));
  }
  return norm(n);
}
const norm = n => { n = String(n).replace(/^0+(?=\d)/, ''); return n.includes('.') ? n.replace(/0+$/, '').replace(/\.$/, '') : n; };
// Every amount literally written in the text, normalised ("$2,000" -> "2000", "2k" -> "2000").
function allAmounts(text) {
  return new Set([...text.replace(ADDR_RE, ' ').matchAll(new RegExp(AMT, 'gi'))].map(m => amount(m[0])));
}
function clauses(text) {
  return text
    .split(/\n+|;|\.(?=\s|$)|,\s+(?:and\s+)?(?=[a-z])|\s+and\s+(?=(?:only|always|never|anything|any|keep|max|no|payments?)\b)|\s+but\s+/i)
    .map(s => s.trim().replace(/^[-*•]\s*/, '')).filter(Boolean);
}
function chainFor(addr, ctx) {
  if (/^[GC]/.test(addr)) return 'stellar';
  for (const [re, c] of CHAIN_WORDS) if (c !== 'stellar' && re.test(ctx)) return c;
  return null; // EVM address with no chain named -> ask the human
}

function parseRules(text) {
  const found = {}, errors = [], notes = [], allowlist = [];
  let expectWallets = null;
  const set = (field, val, clause) => {
    if (found[field] !== undefined && found[field].value !== val)
      errors.push(`"${field}" set twice with different values (${found[field].value} vs ${val}) — please say it once`);
    else found[field] = { value: val, from: clause };
  };
  for (const c of clauses(text)) {
    const addrs = c.match(ADDR_RE);
    if (addrs) {
      for (const a of addrs) {
        const chain = chainFor(a, c);
        if (!chain) { errors.push(`wallet ${a.slice(0, 10)}… : which chain? write e.g. "on Base"`); continue; }
        const label = c.replace(ADDR_RE, '').replace(/\b(on|base|arc|stellar|ethereum|sepolia|chain|wallet|address)\b|[:()\-–]/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
        allowlist.push({ ...(label ? { label } : {}), chain, address: a });
      }
      continue;
    }
    const amt = amount(c);
    if (ONLY.test(c) && !/\$|usdc|usd|dollars/i.test(c)) {
      const m = c.match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i);
      if (m) expectWallets = WORDNUM[m[1].toLowerCase()] ?? Number(m[1]);
      notes.push(`"${c}" -> allowlist only`);
      continue;
    }
    if (amt === null) { errors.push(`I did not understand: "${c}"`); continue; }
    if (APPROVAL.test(c)) set('approval_threshold', amt, c);
    else if (DAILY.test(c)) set('daily_limit', amt, c);
    else if (PER_TX.test(c)) set('per_tx_cap', amt, c);
    else if (RESERVE.test(c)) {
      if (/\b(base|arc|ethereum)\b/i.test(c) && !/\bstellar\b/i.test(c)) errors.push(`reserve is only enforced on Stellar: "${c}"`);
      else set('min_reserve', amt, c);
    } else errors.push(`I found an amount but not what it limits: "${c}"`);
  }
  if (expectWallets !== null && expectWallets !== allowlist.length)
    errors.push(`you said ${expectWallets} wallet(s) but I found ${allowlist.length} address(es)`);
  if (!found.daily_limit) errors.push('missing a daily limit (e.g. "max $500 a day")');
  if (!allowlist.length) errors.push('missing allowed wallets (paste the addresses, e.g. "Acme on Base 0x…")');
  const policy = {
    version: 1, asset: 'USDC',
    daily_limit: found.daily_limit?.value,
    per_tx_cap: found.per_tx_cap?.value ?? found.daily_limit?.value,
    approval_threshold: found.approval_threshold?.value ?? '0',
    min_reserve: found.min_reserve?.value ?? '0',
    allowlist, source_text: text
  };
  if (!found.per_tx_cap && found.daily_limit) notes.push(`DEFAULTED per-payment cap = daily limit (${policy.per_tx_cap})`);
  if (!found.approval_threshold) notes.push('DEFAULTED approval threshold = 0 -> EVERY payment needs your OK (strictest)');
  if (!found.min_reserve) notes.push('DEFAULTED reserve = 0 -> WARNING: no minimum balance protected');
  if (!errors.length) { const v = validatePolicy(policy); errors.push(...v.errors); }
  return { ok: errors.length === 0, policy, errors, notes };
}

module.exports = { parseRules, clauses, amount, allAmounts, norm };
