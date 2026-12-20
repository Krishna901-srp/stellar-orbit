// Probe: can we land a REAL failed Soroban tx on testnet (for a visible,
// on-chain "rejected" hash)? Technique: simulate a same-shaped call that
// succeeds to get the footprint, then swap in the bad args and submit.
// Uses the native XLM SAC so no custom contract is needed. Testnet only.
const sdk = require('../../../node_modules/@stellar/stellar-sdk');
const { rpc, Keypair, Contract, TransactionBuilder, Networks, Asset, nativeToScVal, Address, Operation, xdr } = sdk;
const server = new rpc.Server('https://soroban-testnet.stellar.org');
const XLM_SAC = Asset.native().contractId(Networks.TESTNET);
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const kp = Keypair.random(); // throwaway testnet key, never saved
  const fb = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
  console.log('friendbot', fb.status);
  const c = new Contract(XLM_SAC);
  const me = new Address(kp.publicKey()).toScVal();
  const mk = (acct, amt) => new TransactionBuilder(acct, { fee: '100000', networkPassphrase: Networks.TESTNET })
    .addOperation(c.call('transfer', me, me, nativeToScVal(amt, { type: 'i128' }))).setTimeout(60).build();
  let acct = await server.getAccount(kp.publicKey());
  const okSim = await server.simulateTransaction(mk(acct, 1n));
  console.log('legit-shaped sim ok:', !rpc.Api.isSimulationError(okSim));
  // build the "bad" tx (amount far above balance) using the legit footprint
  acct = await server.getAccount(kp.publicKey());
  const bad = mk(acct, 10n ** 18n);
  const badSim = await server.simulateTransaction(bad);
  console.log('bad sim fails as expected:', rpc.Api.isSimulationError(badSim), String(badSim.error).slice(0, 80));
  const assembled = rpc.assembleTransaction(bad, okSim).build();
  assembled.sign(kp);
  const send = await server.sendTransaction(assembled);
  console.log('send status:', send.status, 'hash:', send.hash);
  for (let i = 0; i < 20; i++) {
    await sleep(2000);
    const r = await server.getTransaction(send.hash);
    if (r.status !== 'NOT_FOUND') { console.log('final status:', r.status, 'ledger:', r.ledger); break; }
  }
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
