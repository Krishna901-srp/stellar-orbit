// Probe: an agent calls something that needs SOMEONE ELSE's auth (e.g. the
// admin-only set_rules). Simulation in recording mode succeeds and returns an
// auth entry for the other party; the agent cannot sign it. If we submit anyway,
// does the tx land on-chain as FAILED (real hash) or get refused at the door?
// Uses XLM SAC transfer from victim -> agent, signed only by the agent. Testnet only.
const sdk = require('../../../node_modules/@stellar/stellar-sdk');
const { rpc, Keypair, Contract, TransactionBuilder, Networks, Asset, nativeToScVal, Address } = sdk;
const server = new rpc.Server('https://soroban-testnet.stellar.org');
const XLM_SAC = Asset.native().contractId(Networks.TESTNET);
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const agent = Keypair.random(), victim = Keypair.random();
  for (const k of [agent, victim]) console.log('friendbot', (await fetch(`https://friendbot.stellar.org/?addr=${k.publicKey()}`)).status);
  const acct = await server.getAccount(agent.publicKey());
  const tx = new TransactionBuilder(acct, { fee: '100000', networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(XLM_SAC).call('transfer', new Address(victim.publicKey()).toScVal(), new Address(agent.publicKey()).toScVal(), nativeToScVal(10_000_000n, { type: 'i128' })))
    .setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  console.log('sim ok (recording mode):', !rpc.Api.isSimulationError(sim), 'auth entries:', sim.result?.auth?.length);
  const assembled = rpc.assembleTransaction(tx, sim).build();
  assembled.sign(agent); // victim's auth entry left unsigned
  const send = await server.sendTransaction(assembled);
  console.log('send status:', send.status, 'hash:', send.hash, send.errorResult ? send.errorResult.result().switch().name : '');
  if (send.status !== 'PENDING') return;
  for (let i = 0; i < 20; i++) { await sleep(2000); const r = await server.getTransaction(send.hash); if (r.status !== 'NOT_FOUND') { console.log('final:', r.status, 'ledger', r.ledger); break; } }
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
