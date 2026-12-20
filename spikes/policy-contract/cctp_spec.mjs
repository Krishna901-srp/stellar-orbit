// Reads the on-chain contract spec of a Soroban contract (default: Circle's Stellar
// testnet TokenMessengerMinter) and prints function signatures. Read-only.
// Usage: node cctp_spec.mjs [contractId] [nameFilter]
import { contract } from '@stellar/stellar-sdk';
const id = process.argv[2] || 'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP';
const c = await contract.Client.from({ contractId: id, rpcUrl: 'https://soroban-testnet.stellar.org', networkPassphrase: 'Test SDF Network ; September 2015' });
const t = (x) => { const s = x.switch ? x.switch().name : JSON.stringify(x); if (s==='scSpecTypeUdt') return x.udt().name().toString(); if (s==='scSpecTypeBytesN') return `BytesN<${x.bytesN().n()}>`; if (s==='scSpecTypeOption') return `Option<${t(x.option().valueType())}>`; if (s==='scSpecTypeVec') return `Vec<${t(x.vec().elementType())}>`; return s.replace('scSpecType',''); };
for (const f of c.spec.funcs()) {
  const g = (k) => (typeof f[k] === 'function' ? f[k]() : f[k]);
  const name = g('name').toString();
  if (process.argv[3] && !name.includes(process.argv[3])) continue;
  const ins = g('inputs').map(i => `${(typeof i.name==='function'?i.name():i.name).toString()}: ${t(typeof i.type==='function'?i.type():i.type)}`);
  console.log(`${name}(${ins.join(', ')}) -> ${g('outputs').map(t).join(',')}`);
  const doc = g('doc').toString(); if (doc) console.log('   doc:', doc.replace(/\n/g,' ').slice(0,600));
}
