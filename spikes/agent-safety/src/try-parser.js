const { parseRules } = require('./rule-parser');
const { summarize } = require('./policy');
const text = process.argv[2] || require('fs').readFileSync(0, 'utf8');
const r = parseRules(text);
console.log(JSON.stringify({ ok: r.ok, errors: r.errors, notes: r.notes }, null, 2));
if (r.ok) console.log('\n' + summarize(r.policy));
