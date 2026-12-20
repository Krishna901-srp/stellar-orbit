// Check that contract instances exist on Stellar testnet (read-only getLedgerEntries).
import { rpc, Address, xdr } from '@stellar/stellar-sdk';
const server = new rpc.Server('https://soroban-testnet.stellar.org');
for (const id of process.argv.slice(2)) {
  const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(id).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.fromName("persistent") }));
  const r = await server.getLedgerEntries(key);
  const e = r.entries[0];
  if (!e) { console.log(id, 'NOT FOUND'); continue; }
  console.log(id, 'EXISTS', 'lastModLedger', e.lastModifiedLedgerSeq, 'liveUntil', e.liveUntilLedgerSeq);
}
const l = await server.getLatestLedger(); console.log('latest ledger', l.sequence);
