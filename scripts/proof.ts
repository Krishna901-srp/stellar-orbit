// npm run proof [-- --run R5]: turn the latest fully correct demo run into proof
// judges can check. Re-checks every transaction on public services, saves the
// raw records in proof/<date>-<run>/, and writes proof/latest.json and
// docs/PROOF.md. Stops with an error if any transaction is not as expected.
import fs from "node:fs";
import path from "node:path";
import { AuditDb } from "../app/src/audit/db.ts";
import { ROOT, loadConfig, loadDotEnv } from "../app/src/config.ts";
import { type CheckResult, type DbTx, type ProofChain, type RunFile, buildProof, checkTx, describeExpect, renderMarkdown } from "../app/src/ops/proof.ts";
import { readState } from "../app/src/ops/state.ts";
import { friendlyError } from "../app/src/stellar/errors.ts";

loadDotEnv();
const cfg = loadConfig("offline");
const want = (() => {
  const i = process.argv.indexOf("--run");
  return i > 0 ? process.argv[i + 1] : undefined;
})();

const runsDir = path.join(cfg.dataDir, "runs");
const runs = fs.existsSync(runsDir)
  ? fs
      .readdirSync(runsDir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => JSON.parse(fs.readFileSync(path.join(runsDir, f), "utf8")) as RunFile)
  : [];
const run = want ? runs.find((r) => r.runId === want) : [...runs].reverse().find((r) => r.results.length > 0 && r.results.every((x) => x.ok));
if (!run) {
  console.error(want ? `No demo run ${want} in ${runsDir}.` : "No fully correct demo run yet. Run: npm run demo");
  process.exit(1);
}

const db = AuditDb.open(cfg.dataDir);
const q = db.db.prepare("SELECT chain, role, status, error_code, ledger_or_block FROM chain_txs WHERE chain = ? AND lower(tx_hash) = lower(?)");
const lookup = (chain: ProofChain, hash: string): DbTx | null => {
  const r = q.get(chain, hash) as { chain: ProofChain; role: string; status: DbTx["status"]; error_code: number | null; ledger_or_block: number | null } | undefined;
  return r ? { chain: r.chain, role: r.role, status: r.status, errorCode: r.error_code, ledger: r.ledger_or_block } : null;
};
const state = readState(cfg.dataDir, cfg.networkPassphrase);
const sameVault = state.vault?.id === run.vault;
const capturedAt = new Date().toISOString();
const rawDir = path.posix.join("proof", `${capturedAt.slice(0, 10)}-${run.runId}`);

try {
  const doc = buildProof(run, lookup, { deployTx: sameVault ? (state.vault?.deployTx ?? null) : null, wasmSha256: sameVault ? state.wasmSha256 : null }, capturedAt, rawDir);
  console.log(`Proof for demo run ${run.runId}, vault ${run.vault} (Stellar TESTNET)\n`);
  const results = new Map<string, CheckResult>();
  let bad = 0;
  for (const row of doc.rows) {
    console.log(`Row ${row.row}. ${row.title}`);
    for (const t of row.txs) {
      const res = await checkTx(t, cfg, path.join(ROOT, rawDir, `${t.hash}.json`), true);
      results.set(t.hash, res);
      if (!res.ok) bad++;
      console.log(`  ${res.ok ? "✓" : "✗"} ${t.chain === "base-sepolia" ? "Base" : "Stellar"} ${t.role.replace(/_/g, " ")}: expected ${describeExpect(t.expect)}; ${res.found}\n    ${t.url}`);
    }
  }
  if (bad) {
    console.error(`\n${bad} transaction(s) are not as expected. Nothing was written to proof/latest.json or docs/PROOF.md.`);
    process.exit(1);
  }
  fs.writeFileSync(path.join(ROOT, "proof", "latest.json"), `${JSON.stringify(doc, null, 2)}\n`);
  fs.writeFileSync(path.join(ROOT, "docs", "PROOF.md"), renderMarkdown(doc, results));
  const n = doc.rows.reduce((a, r) => a + r.txs.length, 0);
  console.log(`\nAll ${n} transactions checked. Wrote proof/latest.json, docs/PROOF.md and ${n} raw records in ${rawDir}/.`);
  if (!sameVault) console.log("Note: this run used an older vault, so its deploy transaction is not listed.");
} catch (e) {
  console.error(`Proof failed: ${friendlyError(e)}`);
  process.exit(1);
} finally {
  db.close();
}
