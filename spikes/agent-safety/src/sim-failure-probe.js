// Probe: when a Soroban contract call FAILS in simulation, does RPC still return
// a footprint (transactionData)? This decides whether we can submit a doomed
// tx on purpose to get a real failed tx hash for the red-team demo.
const sdk = require('../../../node_modules/@stellar/stellar-sdk');
const { rpc, Keypair, Contract, TransactionBuilder, Networks, Account, nativeToScVal, Address } = sdk;
const server = new rpc.Server('https://soroban-testnet.stellar.org');
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
(async () => {
  const from = Keypair.random(), to = Keypair.random();
  const src = new Account(from.publicKey(), '0'); // sim does not check seq
  const c = new Contract(USDC);
  const tx = new TransactionBuilder(src, { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(c.call('transfer', new Address(from.publicKey()).toScVal(), new Address(to.publicKey()).toScVal(), nativeToScVal(1000000n, { type: 'i128' })))
    .setTimeout(30).build();
  const sim = await server.simulateTransaction(tx);
  console.log('isError:', rpc.Api.isSimulationError(sim));
  console.log('keys:', Object.keys(sim));
  console.log('error:', String(sim.error).slice(0, 300));
  console.log('has transactionData:', !!sim.transactionData);
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
