// Read-only Soroban simulate helper: node readcall.mjs <contractId> <method> [json-args...]
// Args: strings starting with C/G (56 chars) -> Address; {"sym":"X"} -> Symbol; numbers -> u32.
import { rpc, Contract, TransactionBuilder, Networks, Account, Keypair, nativeToScVal, scValToNative, Address, xdr } from '@stellar/stellar-sdk';
const server = new rpc.Server('https://soroban-testnet.stellar.org');
const [id, method, ...raw] = process.argv.slice(2);
const args = raw.map(a => {
  const v = JSON.parse(a);
  if (typeof v === 'string' && v.length === 56) return new Address(v).toScVal();
  if (v && v.sym) return nativeToScVal(v.sym, { type: 'symbol' });
  if (v && v.enumSym) return xdr.ScVal.scvVec([nativeToScVal(v.enumSym, { type: 'symbol' })]);
  if (v && v.enumAddr) return xdr.ScVal.scvVec([nativeToScVal(v.enumAddr[0], { type: 'symbol' }), new Address(v.enumAddr[1]).toScVal()]);
  if (v && v.enumOther) return xdr.ScVal.scvVec([nativeToScVal("Other", { type: "symbol" }), nativeToScVal(v.enumOther, { type: "symbol" })]);
  if (typeof v === 'number') return nativeToScVal(v, { type: 'u32' });
  return nativeToScVal(v);
});
const src = new Account(Keypair.random().publicKey(), '0'); // dummy source; simulation only, never submitted
const tx = new TransactionBuilder(src, { fee: '100', networkPassphrase: Networks.TESTNET })
  .addOperation(new Contract(id).call(method, ...args)).setTimeout(30).build();
const sim = await server.simulateTransaction(tx);
if (sim.error) { console.log('ERROR', sim.error.slice(0, 600)); process.exit(1); }
console.log(JSON.stringify(scValToNative(sim.result.retval), (k, v) => typeof v === 'bigint' ? v.toString() : v, 1));
