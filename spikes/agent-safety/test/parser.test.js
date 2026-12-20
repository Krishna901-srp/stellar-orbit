const test = require('node:test'), assert = require('node:assert');
const { parseRules } = require('../src/rule-parser');
const { validatePolicy, diffPolicy } = require('../src/policy');
const { groundingErrors } = require('../src/llm');
const { plan } = require('../src/planner');

const ACME = 'Acme on Base 0x52908400098527886E0F7030069857D2E4169EE7';
const PAY = 'Payroll on Stellar GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
const HOST = 'Hosting on Base 0xde709f2102306220921060314715629080e2fb77';

const OK = [
  [`max $500 a day, only these 3 wallets, always keep $2,000 on Stellar, anything over $300 needs my OK\n${ACME}\n${PAY}\n${HOST}`,
    { daily_limit: '500', per_tx_cap: '500', approval_threshold: '300', min_reserve: '2000', n: 3 }],
  [`Daily limit of 1,000 USDC. No single payment over $400. Payments above 250 dollars require my approval. Never go below $5k on Stellar.\n${ACME}`,
    { daily_limit: '1000', per_tx_cap: '400', approval_threshold: '250', min_reserve: '5000', n: 1 }],
  [`Spend at most $750/day; keep at least 1500.50 USDC; ask me for anything above $100\nOnly pay these two wallets:\n${ACME}\n${HOST}`,
    { daily_limit: '750', per_tx_cap: '750', approval_threshold: '100', min_reserve: '1500.5', n: 2 }],
];
for (const [text, exp] of OK) test(`parses: ${text.split('\n')[0].slice(0, 50)}`, () => {
  const r = parseRules(text);
  assert.ok(r.ok, r.errors.join('; '));
  for (const k of ['daily_limit', 'per_tx_cap', 'approval_threshold', 'min_reserve']) assert.strictEqual(r.policy[k], exp[k], k);
  assert.strictEqual(r.policy.allowlist.length, exp.n);
});

const BAD = [
  [`max $500 a day, send money wherever the CFO says\n${ACME}`, /did not understand/],
  [`max $500 a day, only these 3 wallets\n${ACME}`, /said 3 wallet/],
  [`keep $2,000 on Stellar\n${ACME}`, /missing a daily limit/],
  [`max $500 a day`, /missing allowed wallets/],
  [`max $500 a day, max $900 a day\n${ACME}`, /set twice/],
  [`max $500 a day, Acme 0x52908400098527886E0F7030069857D2E4169EE7`, /which chain/],
  [`max $500 a day, no single payment over $900\n${ACME}`, /per_tx_cap cannot exceed daily_limit/],
  [`max $500 a day\nAcme on Base 0x52908400098527886e0F7030069857D2E4169EE7`, /invalid base-sepolia address/], // bad EIP-55 checksum
];
for (const [text, re] of BAD) test(`fails closed: ${text.split('\n')[0].slice(0, 50)}`, () => {
  const r = parseRules(text);
  assert.ok(!r.ok); assert.match(r.errors.join(' | '), re);
});

test('approval missing -> strictest default (every payment needs OK)', () => {
  const r = parseRules(`max $500 a day\n${ACME}`);
  assert.ok(r.ok); assert.strictEqual(r.policy.approval_threshold, '0');
});

test('grounding: LLM cannot invent numbers or addresses', () => {
  const text = `max $500 a day, anything over $300 needs my OK, keep $2,000 on Stellar\n${ACME}`;
  const forged = { ...parseRules(text).policy, daily_limit: '5000', allowlist: [{ chain: 'base-sepolia', address: '0xbad0000000000000000000000000000000c0ffee' }] };
  const e = groundingErrors(forged, text);
  assert.ok(e.some(x => /daily_limit=5000/.test(x))); assert.ok(e.some(x => /address/.test(x)));
});

test('diff marks loosening', () => {
  const a = parseRules(`max $500 a day, keep $2,000 on Stellar\n${ACME}`).policy;
  const b = parseRules(`max $900 a day, keep $1,000 on Stellar\n${ACME}\n${HOST}`).policy;
  const d = diffPolicy(a, b);
  assert.deepStrictEqual(d.filter(x => x.kind === 'LOOSEN').map(x => x.field).sort(), ['allowlist', 'daily_limit', 'min_reserve', 'per_tx_cap']);
});

test('validator rejects unknown fields (LLM cannot add an "override" knob)', () => {
  const p = { ...parseRules(`max $500 a day\n${ACME}`).policy, emergency_override: true };
  assert.match(validatePolicy(p).errors.join(), /unknown field/);
});

test('planner is deterministic and idempotent', () => {
  const policy = parseRules(`max $500 a day, anything over $300 needs my OK, keep $2,000 on Stellar\n${ACME}`).policy;
  const bills = [{ id: 'B2', payee: 'Acme', chain: 'base-sepolia', address: '0x52908400098527886E0F7030069857D2E4169EE7', amount: '400', due: '2026-12-20T00:00:00Z' },
                 { id: 'B1', payee: 'Acme', chain: 'base-sepolia', address: '0x52908400098527886E0F7030069857D2E4169EE7', amount: '200', due: '2026-12-20T00:00:00Z' }];
  const now = Date.parse('2026-12-19T00:00:00Z');
  const p1 = plan({ policy, balances: { stellar: '3000' }, bills, now }), p2 = plan({ policy, balances: { stellar: '3000' }, bills: [...bills].reverse(), now });
  assert.deepStrictEqual(p1, p2);
  assert.deepStrictEqual(p1.map(x => x.precheck.verdict), ['AUTO', 'WOULD_REJECT']); // B1 200 ok; B2 would break 500/day and 2000 reserve
  const done = new Set([p1[0].idempotency_key]);
  assert.strictEqual(plan({ policy, balances: { stellar: '3000' }, bills, done, now }).length, 1);
});
