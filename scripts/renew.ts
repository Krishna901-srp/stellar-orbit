// npm run renew [-- --days 60]: extend the vault's storage on testnet so it does
// not expire during a quiet period. Paid by the treasury key; changes no rules
// and moves no money. Safe to run any time.
import { Keypair } from "@stellar/stellar-sdk";
import { loadConfig, loadDotEnv } from "../app/src/config.ts";
import { daysLeft, extendTtl, readTtl } from "../app/src/ops/renew.ts";
import { friendlyError } from "../app/src/stellar/errors.ts";
import { StellarClient } from "../app/src/stellar/tx.ts";

loadDotEnv();
const cfg = loadConfig("read");
const i = process.argv.indexOf("--days");
const days = i > 0 ? Number(process.argv[i + 1]) : 60;
if (!Number.isFinite(days) || days < 1 || days > 170) {
  console.error("--days must be between 1 and 170.");
  process.exit(1);
}
if (!cfg.secrets.treasury) {
  console.error("TREASURY_SECRET is missing → run: npm run setup");
  process.exit(1);
}
const vault = cfg.vaultId as string;
const client = new StellarClient(cfg);
const fmt = (t: { instanceLiveUntil: number; codeLiveUntil: number; latestLedger: number }) =>
  `vault storage ${daysLeft(t.instanceLiveUntil, t.latestLedger).toFixed(1)} days, contract code ${daysLeft(t.codeLiveUntil, t.latestLedger).toFixed(1)} days`;
try {
  const before = await readTtl(client.server, vault);
  console.log(`Vault ${vault} (Stellar TESTNET)\nBefore: ${fmt(before)} left.`);
  if (daysLeft(Math.min(before.instanceLiveUntil, before.codeLiveUntil), before.latestLedger) >= days - 1) {
    console.log(`Both already last ${days} days or more. Nothing to do.`);
    process.exit(0);
  }
  const r = await extendTtl(client, Keypair.fromSecret(cfg.secrets.treasury), vault, before.codeHash, days);
  if (r.status !== "SUCCESS") throw new Error(`renew transaction ${r.hash} failed`);
  const after = await readTtl(client.server, vault);
  console.log(`After:  ${fmt(after)} left.\nTransaction: https://stellar.expert/explorer/testnet/tx/${r.hash}`);
} catch (e) {
  console.error(`Could not renew: ${friendlyError(e)}`);
  process.exit(1);
}
