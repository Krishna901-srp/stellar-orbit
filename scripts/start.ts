// npm start — one command for a judge: set up (first time only), then play the
// 9-row demo, then show what to try next. Everything is on Stellar TESTNET.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, loadConfig, loadDotEnv } from "../app/src/config.ts";
import { readState } from "../app/src/ops/state.ts";
import { StellarClient } from "../app/src/stellar/tx.ts";
import { Vault } from "../app/src/stellar/vault.ts";

const node = (script: string, ...args: string[]) =>
  spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", path.join(ROOT, script), ...args], { stdio: "inherit" }).status ?? 1;

/** Testnet is wiped every few months. Then the saved vault no longer exists and must be redeployed. */
async function vaultIsAlive(): Promise<"alive" | "missing" | "none"> {
  if (fs.existsSync(path.join(ROOT, ".env"))) loadDotEnv();
  const base = loadConfig("setup");
  const state = readState(base.dataDir, base.networkPassphrase);
  if (!state.vault) return "none";
  try {
    const cfg = loadConfig("read");
    await new Vault(new StellarClient(cfg), state.vault.id, state.accounts.treasury ?? "", cfg.usdcSac).timelockSecs();
    return "alive";
  } catch (e) {
    const msg = (e as Error).message;
    if (/not found|MissingValue|does not exist|NonExistent/i.test(msg)) return "missing";
    throw e;
  }
}

const status = await vaultIsAlive().catch((e: unknown) => {
  console.error(`Could not reach Stellar testnet: ${(e as Error).message}\nCheck your internet connection and try again.`);
  process.exit(1);
});
if (status === "missing") {
  console.log("Your saved vault no longer exists on testnet (testnet is reset every few months). Setting up a new one.\n");
  if (node("scripts/setup.ts", "--redeploy") !== 0) process.exit(1);
} else if (status === "none") {
  if (node("scripts/setup.ts") !== 0) process.exit(1);
}

const demo = node("scripts/demo.ts");
if (demo !== 0) process.exit(demo);
console.log(`
What to try next:
  the dashboard (starting now)           see every decision with its proof, approve payments, try to trick it
  npm run rules                          see the rules your vault enforces (read from the chain)
  npm run rules -- "At most 200 USDC a day. Payments over 50 USDC need my OK."
                                         change them in plain English (looser rules wait out the cooling-off)
  npm run demo                           play the story again
  npm run redteam                        the leaked-AI-key attack on its own`);
// Keep running with the dashboard open (Ctrl+C stops it). Skip with --no-dashboard.
if (process.argv.includes("--no-dashboard")) process.exit(0);
const { startServer } = await import("../app/src/web/server.ts");
const s = await startServer().catch((e: unknown) => {
  console.error(`\nThe dashboard could not start: ${e instanceof Error ? e.message : String(e)}\nYou can still use the commands above.`);
  process.exit(0);
});
console.log(`\nWarden dashboard (Stellar TESTNET): ${s.url}\nOpen that link in your browser. It only works on this computer. Press Ctrl+C to stop.\n`);
