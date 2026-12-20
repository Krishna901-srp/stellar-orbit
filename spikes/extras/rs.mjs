// RedStone adapter read: read_price_data(Vec<String>) / read_prices
import { rpc, Contract, TransactionBuilder, Networks, Account, Keypair, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
const server = new rpc.Server('https://soroban-testnet.stellar.org');
const id = 'CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3';
const feeds = xdr.ScVal.scvVec(['USDC','XLM','BTC'].map(s => xdr.ScVal.scvString(s)));
for (const m of ['read_price_data', 'read_prices', 'read_timestamp']) {
  const args = m === 'read_timestamp' ? [xdr.ScVal.scvString('USDC')] : [feeds];
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(id).call(m, ...args)).setTimeout(30).build();
  const sim = await server.simulateTransaction(tx);
  console.log('--', m, sim.error ? 'ERROR ' + sim.error.slice(0, 200) : JSON.stringify(scValToNative(sim.result.retval), (k, v) => typeof v === 'bigint' ? v.toString() : v));
}
