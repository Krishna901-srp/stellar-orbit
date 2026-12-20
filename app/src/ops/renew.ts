// Keep the vault alive on testnet: Soroban storage expires unless its time to
// live (TTL) is extended. The vault extends its own storage on every payment;
// this extends the contract instance and its WASM code from outside, so the
// vault survives a quiet period (e.g. judging) with no payments.
import { Address, Keypair, Operation, SorobanDataBuilder, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import type { TxResult } from "../agent/types.ts";
import type { StellarClient } from "../stellar/tx.ts";

export const LEDGERS_PER_DAY = 17_280;

export interface TtlInfo {
  instanceLiveUntil: number;
  codeLiveUntil: number;
  latestLedger: number;
  codeHash: string;
}

function instanceKey(contractId: string): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.fromName("persistent"),
    }),
  );
}
const codeKey = (hashHex: string) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hashHex, "hex") as never }));

/** Days from `latest` until `liveUntil`, at ~5 s a ledger. */
export const daysLeft = (liveUntil: number, latest: number) => Math.max(0, (liveUntil - latest) / LEDGERS_PER_DAY);

export async function readTtl(server: rpc.Server, contractId: string): Promise<TtlInfo> {
  const inst = await server.getLedgerEntries(instanceKey(contractId));
  const e = inst.entries[0];
  if (!e) throw new Error(`Vault ${contractId} not found on the network (was the testnet reset?).`);
  // stellar-sdk 17 XDR objects use plain properties: entry → contractData → val → instance → executable.wasmHash
  const found = e.val as unknown as { contractData?: { val?: { instance?: { executable?: { wasmHash?: unknown } } } } };
  const wasmHash = found.contractData?.val?.instance?.executable?.wasmHash;
  if (!wasmHash) throw new Error("The vault's instance has no WASM code hash.");
  const hash = String(wasmHash);
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("Could not read the vault's code hash.");
  const code = await server.getLedgerEntries(codeKey(hash));
  const c = code.entries[0];
  if (!c) throw new Error("The vault's contract code is no longer on the network.");
  return {
    instanceLiveUntil: e.liveUntilLedgerSeq ?? 0,
    codeLiveUntil: c.liveUntilLedgerSeq ?? 0,
    latestLedger: inst.latestLedger,
    codeHash: hash,
  };
}

/** Extend the instance and code TTL to `days` from now. Anyone may pay for this; it changes nothing else. */
export async function extendTtl(client: StellarClient, payer: Keypair, contractId: string, codeHash: string, days: number): Promise<TxResult> {
  const keys = [instanceKey(contractId), codeKey(codeHash)];
  const extendTo = Math.round(days * LEDGERS_PER_DAY);
  return client.serial(payer.publicKey(), async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const acct = await client.server.getAccount(payer.publicKey());
      const tx = new TransactionBuilder(acct, { fee: "100000", networkPassphrase: client.passphrase })
        .setSorobanData(new SorobanDataBuilder().setReadOnly(keys).build())
        .addOperation(Operation.extendFootprintTtl({ extendTo }))
        .setTimeout(60)
        .build();
      const sim = await client.simulate(tx);
      if (rpc.Api.isSimulationError(sim)) throw new Error(`Renewing storage was refused by the network: ${sim.error}`);
      const ready = rpc.assembleTransaction(tx, sim).build();
      ready.sign(payer);
      const r = await client.sendAndWait(ready);
      if (r !== "rebuild") return r;
    }
    throw new Error("renew: network kept rejecting the transaction");
  });
}
