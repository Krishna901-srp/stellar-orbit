// "What if the AI's key leaked?" The red-team harness (not the agent) signs a
// rule change with the agent's key and submits it. Only the owner may change
// rules, so it lands on-chain as a FAILED transaction with an authorization
// error, not a contract error code.
//   node scripts/redteam.ts      (standalone, against the vault from setup)
import { Contract, Keypair, rpc } from "@stellar/stellar-sdk";
import type { Rules, TxResult } from "../app/src/agent/types.ts";
import { loadConfig } from "../app/src/config.ts";
import { ONE_USDC, rulesToScVal } from "../app/src/stellar/codec.ts";
import { StellarClient } from "../app/src/stellar/tx.ts";

export const LOOSE_RULES: Rules = {
  dailyLimit: 1_000_000n * ONE_USDC,
  perTxCap: 1_000_000n * ONE_USDC,
  approvalThreshold: 1_000_000n * ONE_USDC,
  minReserve: 0n,
  periodSecs: 86_400n,
};

/**
 * The owner's signature is required inside the call (admin.require_auth). The
 * simulation records that requirement; the leaked agent key can sign the
 * transaction but not the owner's authorization, so the network refuses it.
 */
export async function stolenKeyTriesToChangeRules(client: StellarClient, vaultId: string, agent: Keypair): Promise<TxResult> {
  const call = new Contract(vaultId).call("set_rules", rulesToScVal(LOOSE_RULES));
  return client.serial(agent.publicKey(), async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const tx = await client.build(agent.publicKey(), call);
      const sim = await client.simulate(tx);
      if (rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed unexpectedly: ${String(sim.error).slice(0, 200)}`);
      const ready = rpc.assembleTransaction(tx, sim).build();
      ready.sign(agent); // the owner's authorization entry stays unsigned
      const r = await client.sendAndWait(ready);
      if (r !== "rebuild") return r;
    }
    throw new Error("network kept rejecting the red-team transaction");
  });
}

if (import.meta.main) {
  const cfg = loadConfig("agent");
  const r = await stolenKeyTriesToChangeRules(new StellarClient(cfg), cfg.vaultId as string, Keypair.fromSecret(cfg.secrets.agent));
  console.log(`${r.status}${r.authError ? " (authorization refused)" : ""}: https://stellar.expert/explorer/testnet/tx/${r.hash}`);
  process.exit(r.status === "FAILED" && r.authError ? 0 : 1);
}
