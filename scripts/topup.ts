// npm run topup — more test XLM for the AI's account, from Friendbot. Recording
// refusals on-chain uses it up slowly. Testnet only; test XLM is free.
import { Asset, Keypair, Operation } from "@stellar/stellar-sdk";
import { loadConfig } from "../app/src/config.ts";
import { friendlyError } from "../app/src/stellar/errors.ts";
import { StellarClient } from "../app/src/stellar/tx.ts";

const cfg = loadConfig("agent");
const agent = Keypair.fromSecret(cfg.secrets.agent).publicKey();
const client = new StellarClient(cfg);
const xlm = async () => Number((await client.horizon.loadAccount(agent)).balances.find((b) => b.asset_type === "native")?.balance ?? 0);
try {
  const before = await xlm();
  // Friendbot fills new accounts, so fund a throwaway one and pass its XLM on.
  const helper = Keypair.random();
  const r = await fetch(`${cfg.friendbotUrl}?addr=${helper.publicKey()}`);
  if (!r.ok) throw new Error("Friendbot did not answer. Try again in a minute.");
  await client.classic(helper, [Operation.payment({ destination: agent, asset: Asset.native(), amount: "9990" })]);
  console.log(`The AI's account had ${before.toFixed(1)} test XLM and now has ${(await xlm()).toFixed(1)}.`);
} catch (e) {
  console.error(friendlyError(e));
  process.exit(1);
}
