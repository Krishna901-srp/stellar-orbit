// npm run rotate-key [-- --yes]: replace the AI's key in the vault and in .env.
// Use it if the AI's key may have leaked. The old key stops working at once.
import readline from "node:readline/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { AuditDb } from "../app/src/audit/db.ts";
import { ENV_PATH, loadConfig } from "../app/src/config.ts";
import { Owner } from "../app/src/human/owner.ts";
import { rotateAgent } from "../app/src/human/rotate.ts";
import { readEnvValue, readState, writeState } from "../app/src/ops/state.ts";
import { friendlyError } from "../app/src/stellar/errors.ts";
import { sleep, StellarClient } from "../app/src/stellar/tx.ts";
import { Vault } from "../app/src/stellar/vault.ts";

async function main(): Promise<void> {
  const cfg = loadConfig("admin");
  if (readEnvValue("AGENT_SECRET", ENV_PATH) !== cfg.secrets.agent) throw new Error("AGENT_SECRET is set outside .env, so this script can't replace it.");
  const client = new StellarClient(cfg);
  const human = Keypair.fromSecret(cfg.secrets.human);
  const vault = new Vault(client, cfg.vaultId as string, human.publicKey(), cfg.usdcSac);
  console.log(`Vault ${vault.id} (Stellar TESTNET)\nAI key now: ${await vault.agent()}`);
  console.log("This makes a new AI key, tells the vault to accept only that one, and saves it in .env. The old key stops working at once.");
  if (!process.argv.includes("--yes")) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const a = await rl.question("Replace the AI's key? Type yes: ");
    rl.close();
    if (a.trim().toLowerCase() !== "yes") return console.log("Nothing changed.");
  }
  const db = AuditDb.open(cfg.dataDir);
  try {
    const r = await rotateAgent({
      envFile: ENV_PATH,
      vault,
      owner: new Owner(vault, human, db),
      fund: async (address) => {
        for (let i = 1; i <= 3; i++) {
          const res = await fetch(`${cfg.friendbotUrl}?addr=${address}`);
          if (res.ok || (await client.horizon.loadAccount(address).then(() => true, () => false))) return;
          await sleep(2000 * i);
        }
        throw new Error("Friendbot did not fund the new key (3 tries). Nothing changed in the vault. Run this again in a minute.");
      },
    });
    const state = readState(cfg.dataDir, cfg.networkPassphrase);
    state.accounts.agent = r.newAddress;
    writeState(cfg.dataDir, state);
    console.log(`Done.\nOld key, now refused: ${r.oldAddress}\nNew key: ${r.newAddress}${r.url ? `\nTransaction: ${r.url}` : ""}\nRestart the dashboard so it uses the new key.`);
  } finally {
    db.close();
  }
}

main().catch((e: unknown) => {
  console.error(`Could not replace the key: ${friendlyError(e)}`);
  process.exit(1);
});
