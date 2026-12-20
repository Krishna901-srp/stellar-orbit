// Spike: Blend testnet supply + withdraw round trip, by script.
// Uses a THROWAWAY testnet key read from env BLEND_SPIKE_SECRET (never printed).
// Steps: friendbot -> Blend faucet (trustlines + 1000 test USDC) -> pool.submit Supply(0) -> pool.submit Withdraw(1).
import { rpc, Keypair, TransactionBuilder, Networks, Contract, Address, nativeToScVal, xdr, scValToNative, Horizon } from '@stellar/stellar-sdk';
const RPC = new rpc.Server('https://soroban-testnet.stellar.org');
const HZ = new Horizon.Server('https://horizon-testnet.stellar.org');
const POOL = 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF';   // Blend TestnetV2 pool
const USDC = 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU';   // Blend test USDC SAC (issuer GATAL...)
const kp = Keypair.fromSecret(process.env.BLEND_SPIKE_SECRET);
const me = kp.publicKey();
const amt = BigInt(process.argv[2] || '100') * 10_000_000n;

async function fundIfNeeded() {
  try { await HZ.loadAccount(me); } catch { await fetch(`https://friendbot.stellar.org/?addr=${me}`); }
}
async function faucet() {
  const acct = await HZ.loadAccount(me);
  if (acct.balances.some(b => b.asset_code === 'USDC' && b.asset_issuer?.startsWith('GATAL'))) return console.log('faucet: already has trustline, skip');
  const x = await (await fetch(`https://ewqw4hx7oa.execute-api.us-east-1.amazonaws.com/getAssets?userId=${me}`)).text();
  const tx = TransactionBuilder.fromXDR(x.trim(), Networks.TESTNET);
  tx.sign(kp);
  const r = await HZ.submitTransaction(tx);
  console.log('faucet tx', r.hash);
}
function req(type, address, amount) {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: nativeToScVal('address', { type: 'symbol' }), val: new Address(address).toScVal() }),
    new xdr.ScMapEntry({ key: nativeToScVal('amount', { type: 'symbol' }), val: nativeToScVal(amount, { type: 'i128' }) }),
    new xdr.ScMapEntry({ key: nativeToScVal('request_type', { type: 'symbol' }), val: nativeToScVal(type, { type: 'u32' }) }),
  ]);
}
async function invoke(contract, method, args, label) {
  const src = await RPC.getAccount(me);
  let tx = new TransactionBuilder(src, { fee: '1000000', networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(contract).call(method, ...args)).setTimeout(60).build();
  tx = await RPC.prepareTransaction(tx);
  tx.sign(kp);
  const sent = await RPC.sendTransaction(tx);
  if (sent.status === 'ERROR') throw new Error(label + ' send error ' + JSON.stringify(sent.errorResult));
  const res = await RPC.pollTransaction(sent.hash, { attempts: 30 });
  console.log(label, res.status, sent.hash);
  return res;
}
async function usdcBal() {
  const tx = new TransactionBuilder(await RPC.getAccount(me), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(USDC).call('balance', new Address(me).toScVal())).setTimeout(30).build();
  const s = await RPC.simulateTransaction(tx); return scValToNative(s.result.retval);
}
await fundIfNeeded(); await new Promise(r => setTimeout(r, 6000));
await faucet(); await new Promise(r => setTimeout(r, 6000));
console.log('USDC before', (await usdcBal()).toString());
const a = new Address(me).toScVal();
const sup = await invoke(POOL, 'submit', [a, a, a, xdr.ScVal.scvVec([req(0, USDC, amt)])], 'supply');
console.log('positions after supply', JSON.stringify(scValToNative(sup.returnValue), (k, v) => typeof v === 'bigint' ? v.toString() : v));
console.log('USDC after supply', (await usdcBal()).toString());
// Withdraw more than supplied: Blend caps a Withdraw at the full position, so this drains it incl. accrued interest.
const wd = await invoke(POOL, 'submit', [a, a, a, xdr.ScVal.scvVec([req(1, USDC, amt * 2n)])], 'withdraw');
console.log('positions after withdraw', JSON.stringify(scValToNative(wd.returnValue), (k, v) => typeof v === 'bigint' ? v.toString() : v));
console.log('USDC after withdraw', (await usdcBal()).toString());
