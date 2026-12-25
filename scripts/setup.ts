// npm run setup — one command from an empty .env to a ready Warden vault on Stellar testnet.
// Every step checks the chain first and only acts if needed, so re-running is safe.
//   --redeploy   keep keys and accounts, deploy a new vault (new contract id)
// The steps themselves live in app/src/ops/setup.ts, shared with the desktop app's wizard.
import { SETUP_STEPS, runSetup } from "../app/src/ops/setup.ts";
import { friendlyError } from "../app/src/stellar/errors.ts";

console.log("Warden setup — Stellar TESTNET only (no real money).");
try {
  await runSetup({
    redeploy: process.argv.includes("--redeploy"),
    report: {
      step: (id, title) => console.log(`\n[${SETUP_STEPS.findIndex((s) => s.id === id)}] ${title}`),
      info: (text) => console.log(`    ${text}`),
    },
  });
  console.log("\nNext: npm run demo");
} catch (e) {
  console.error(`\nSetup stopped: ${friendlyError(e)}`);
  console.error("Fix the problem above and run `npm run setup` again; finished steps are skipped.");
  process.exit(1);
}
