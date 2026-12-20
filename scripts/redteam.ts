// "What if the AI's key leaked?" Standalone run against the vault from setup:
//   npm run redteam
// The attack itself lives in app/src/ops/redteam.ts (also used by the demo and the dashboard).
import { Keypair } from "@stellar/stellar-sdk";
import { loadConfig } from "../app/src/config.ts";
import { stolenKeyTriesToChangeRules } from "../app/src/ops/redteam.ts";
import { StellarClient } from "../app/src/stellar/tx.ts";

export { LOOSE_RULES, stolenKeyTriesToChangeRules } from "../app/src/ops/redteam.ts";

if (import.meta.main) {
  const cfg = loadConfig("agent");
  const r = await stolenKeyTriesToChangeRules(new StellarClient(cfg), cfg.vaultId as string, Keypair.fromSecret(cfg.secrets.agent));
  console.log(`${r.status}${r.authError ? " (authorization refused)" : ""}: https://stellar.expert/explorer/testnet/tx/${r.hash}`);
  process.exit(r.status === "FAILED" && r.authError ? 0 : 1);
}
