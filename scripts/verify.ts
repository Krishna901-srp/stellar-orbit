// npm run verify: re-check the published proof (proof/latest.json) against
// Stellar testnet and the destination chains of cross-chain payments. Needs no keys and no .env. Uses the saved
// raw record for a refusal's error number once Stellar RPC's 7-day window has passed.
import fs from "node:fs";
import path from "node:path";
import { ROOT, loadConfig, loadDotEnv } from "../app/src/config.ts";
import { type ProofDoc, checkTx, describeExpect } from "../app/src/ops/proof.ts";
import { friendlyError } from "../app/src/stellar/errors.ts";

loadDotEnv();
const cfg = loadConfig("offline");
const file = path.join(ROOT, "proof", "latest.json");
if (!fs.existsSync(file)) {
  console.error("No published proof yet (proof/latest.json). Make it with: npm run demo && npm run proof");
  process.exit(1);
}
const doc = JSON.parse(fs.readFileSync(file, "utf8")) as ProofDoc;
console.log(`Checking the proof captured ${doc.capturedAt.slice(0, 10)} (demo run ${doc.runId}) on Stellar testnet and each payment's destination chain.\nVault: ${doc.vault.url}\n`);
let bad = 0;
let saved = 0;
try {
  for (const row of doc.rows) {
    console.log(`Row ${row.row}. ${row.title}`);
    for (const t of row.txs) {
      const res = await checkTx(t, cfg, path.join(ROOT, doc.rawDir, `${t.hash}.json`), false);
      if (!res.ok) bad++;
      if (res.source === "saved") saved++;
      const from = res.source === "saved" ? " (error number from the saved record; RPC window passed)" : "";
      console.log(`  ${res.ok ? "✓" : "✗"} expected ${describeExpect(t.expect)}; ${res.found}${from}\n    ${t.url}`);
    }
  }
} catch (e) {
  console.error(`\nCould not finish: ${friendlyError(e)}`);
  process.exit(2);
}
const n = doc.rows.reduce((a, r) => a + r.txs.length, 0);
console.log(bad ? `\n✗ ${bad} of ${n} transactions differ from the proof.` : `\n✓ All ${n} transactions are on-chain exactly as the proof says.${saved ? ` ${saved} error number(s) came from saved records.` : ""}`);
process.exit(bad ? 1 : 0);
