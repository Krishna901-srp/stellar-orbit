// Policy parameters: JSON shape, unit conversion, deterministic validation,
// canonical hash and tighten/loosen diff. No LLM involved here, on purpose.
const crypto = require('node:crypto');
const { StrKey } = require('../../../node_modules/@stellar/stellar-sdk');
const { keccak_256 } = require('../../../node_modules/@noble/hashes/sha3.js');

const DECIMALS = 7; // Stellar USDC (SAC) uses 7 decimals
// CCTP domains from cctp-bridge (BOARD 22:53): Stellar 27, Base Sepolia 6, Arc 26, Eth Sepolia 0.
const CHAINS = { stellar: { kind: 'stellar', domain: 27 }, 'base-sepolia': { kind: 'evm', domain: 6 }, 'arc-testnet': { kind: 'evm', domain: 26 }, 'eth-sepolia': { kind: 'evm', domain: 0 } };
// Allowlist entry -> contract Destination enum (policy-contract BOARD 22:54):
// Stellar(Address) | Cctp(u32 domain, BytesN<32> = 12 zero bytes ++ 20-byte EVM address)
const toDestination = w => CHAINS[w.chain].kind === 'stellar' ? { Stellar: w.address }
  : { Cctp: [CHAINS[w.chain].domain, Buffer.concat([Buffer.alloc(12), Buffer.from(w.address.slice(2), 'hex')])] };

// JSON Schema (draft 2020-12) for the policy the human approves.
// Amounts are decimal USDC strings ("500", "1250.50") so humans can read them;
// toUnits() converts them exactly (no floats) to i128 7-decimal units for the contract.
const POLICY_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'warden/policy/v1',
  type: 'object',
  additionalProperties: false,
  required: ['version', 'asset', 'daily_limit', 'per_tx_cap', 'approval_threshold', 'min_reserve', 'allowlist'],
  properties: {
    version: { const: 1 },
    asset: { const: 'USDC' },
    daily_limit: { $ref: '#/$defs/usdc', description: 'Max total sent per UTC day (all chains)' },
    per_tx_cap: { $ref: '#/$defs/usdc', description: 'Max single payment; hard cap even with approval' },
    approval_threshold: { $ref: '#/$defs/usdc', description: 'Payments ABOVE this need the human co-sign' },
    min_reserve: { $ref: '#/$defs/usdc', description: 'Treasury balance on Stellar may never drop below this' },
    allowlist: {
      type: 'array', minItems: 1, maxItems: 10,
      items: {
        type: 'object', additionalProperties: false, required: ['chain', 'address'],
        properties: {
          label: { type: 'string', maxLength: 40 },
          chain: { enum: Object.keys(CHAINS) },
          address: { type: 'string', pattern: '^(G[A-Z2-7]{55}|C[A-Z2-7]{55}|0x[0-9a-fA-F]{40})$' }
        }
      }
    },
    source_text: { type: 'string', description: 'The exact English the human wrote (kept for audit)' }
  },
  $defs: { usdc: { type: 'string', pattern: '^(0|[1-9][0-9]{0,11})(\\.[0-9]{1,7})?$' } }
};

function toUnits(s) {
  if (typeof s !== 'string' || !/^(0|[1-9][0-9]{0,11})(\.[0-9]{1,7})?$/.test(s)) throw new Error(`bad amount: ${s}`);
  const [w, f = ''] = s.split('.');
  return BigInt(w) * 10n ** BigInt(DECIMALS) + BigInt((f + '0000000').slice(0, DECIMALS));
}
function fromUnits(u) {
  const w = u / 10n ** 7n, f = (u % 10n ** 7n).toString().padStart(7, '0').replace(/0+$/, '');
  return f ? `${w}.${f}` : `${w}`;
}

function isEip55(addr) {
  const hex = addr.slice(2);
  if (hex === hex.toLowerCase() || hex === hex.toUpperCase()) return true; // no checksum given
  const h = Buffer.from(keccak_256(Buffer.from(hex.toLowerCase()))).toString('hex');
  return [...hex].every((c, i) => (/[0-9]/.test(c) ? true : (parseInt(h[i], 16) >= 8 ? c === c.toUpperCase() : c === c.toLowerCase())));
}
function validAddress(chain, a) {
  const kind = CHAINS[chain]?.kind;
  if (kind === 'stellar') return StrKey.isValidEd25519PublicKey(a) || StrKey.isValidContract(a);
  if (kind === 'evm') return /^0x[0-9a-fA-F]{40}$/.test(a) && isEip55(a) && !/^0x0{40}$/.test(a);
  return false;
}

// Deterministic validation. Returns {ok, errors[]}. Fails closed.
function validatePolicy(p) {
  const e = [];
  const need = POLICY_SCHEMA.required;
  if (!p || typeof p !== 'object') return { ok: false, errors: ['not an object'] };
  for (const k of Object.keys(p)) if (!(k in POLICY_SCHEMA.properties)) e.push(`unknown field: ${k}`);
  for (const k of need) if (p[k] === undefined || p[k] === null) e.push(`missing: ${k}`);
  if (e.length) return { ok: false, errors: e };
  if (p.version !== 1) e.push('version must be 1');
  if (p.asset !== 'USDC') e.push('asset must be USDC');
  const u = {};
  for (const k of ['daily_limit', 'per_tx_cap', 'approval_threshold', 'min_reserve']) {
    try { u[k] = toUnits(p[k]); } catch { e.push(`${k} is not a valid USDC amount`); }
  }
  if (!e.length) {
    if (u.daily_limit <= 0n) e.push('daily_limit must be > 0');
    if (u.per_tx_cap <= 0n) e.push('per_tx_cap must be > 0');
    if (u.per_tx_cap > u.daily_limit) e.push('per_tx_cap cannot exceed daily_limit');
    if (u.approval_threshold > u.per_tx_cap) e.push('approval_threshold cannot exceed per_tx_cap');
  }
  if (!Array.isArray(p.allowlist) || p.allowlist.length < 1) e.push('allowlist must have at least one entry');
  else if (p.allowlist.length > 10) e.push('allowlist max 10 entries');
  else {
    const seen = new Set();
    p.allowlist.forEach((w, i) => {
      if (!CHAINS[w.chain]) e.push(`allowlist[${i}]: unknown chain ${w.chain}`);
      else if (!validAddress(w.chain, w.address)) e.push(`allowlist[${i}]: invalid ${w.chain} address`);
      const key = `${w.chain}:${String(w.address).toLowerCase()}`;
      if (seen.has(key)) e.push(`allowlist[${i}]: duplicate`); seen.add(key);
    });
  }
  return { ok: e.length === 0, errors: e };
}

// Canonical JSON (sorted keys) -> sha256. Shown to the human and stored in the
// audit log; the UI re-reads the on-chain policy after set and compares.
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
const policyHash = p => crypto.createHash('sha256').update(canonical({ ...p, source_text: undefined })).digest('hex');

// Classify each change vs the current policy as TIGHTEN or LOOSEN.
// Every LOOSEN item must be ticked individually by the human in the UI.
function diffPolicy(cur, next) {
  const out = [];
  const higherIsLooser = ['daily_limit', 'per_tx_cap', 'approval_threshold'];
  for (const k of higherIsLooser) {
    const a = toUnits(cur[k]), b = toUnits(next[k]);
    if (a !== b) out.push({ field: k, from: cur[k], to: next[k], kind: b > a ? 'LOOSEN' : 'TIGHTEN' });
  }
  const a = toUnits(cur.min_reserve), b = toUnits(next.min_reserve);
  if (a !== b) out.push({ field: 'min_reserve', from: cur.min_reserve, to: next.min_reserve, kind: b < a ? 'LOOSEN' : 'TIGHTEN' });
  const key = w => `${w.chain}:${w.address.toLowerCase()}`;
  const ca = new Set(cur.allowlist.map(key)), na = new Set(next.allowlist.map(key));
  for (const w of next.allowlist) if (!ca.has(key(w))) out.push({ field: 'allowlist', to: w, kind: 'LOOSEN', note: 'new destination' });
  for (const w of cur.allowlist) if (!na.has(key(w))) out.push({ field: 'allowlist', from: w, kind: 'TIGHTEN', note: 'removed destination' });
  return out;
}

function summarize(p) {
  const lines = [
    `Spend at most ${p.daily_limit} USDC per day in total (all chains).`,
    `No single payment can be larger than ${p.per_tx_cap} USDC, even with your approval.`,
    `Any payment above ${p.approval_threshold} USDC waits for YOUR signature.`,
    `The Stellar treasury will never drop below ${p.min_reserve} USDC.`,
    `Money can only go to these ${p.allowlist.length} wallet(s):`,
    ...p.allowlist.map(w => `  - ${w.label || '(no label)'} on ${w.chain}: ${w.address}`),
    `Anything else is refused by the contract on-chain. Policy fingerprint: ${policyHash(p).slice(0, 16)}`
  ];
  return lines.join('\n');
}

module.exports = { POLICY_SCHEMA, CHAINS, toDestination, toUnits, fromUnits, validAddress, validatePolicy, policyHash, diffPolicy, summarize, canonical };
