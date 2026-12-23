// npm run rules                         show the rules the vault enforces (read from the chain)
// npm run rules -- "At most 300 USDC a day. …"   draft from plain English: check, compare, preview
// npm run rules -- --file fixtures/rules.txt     same, from a file
//   add --yes to send it (signed with the owner's key); without it nothing is sent
// npm run rules -- --apply              apply a loosening once its cooling-off has passed
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { toDest } from "../app/src/agent/payees.ts";
import type { Rules } from "../app/src/agent/types.ts";
import { AuditDb } from "../app/src/audit/db.ts";
import { loadConfig, loadDotEnv } from "../app/src/config.ts";
import { Owner } from "../app/src/human/owner.ts";
import { diffRules, parseRules, type RuleField } from "../app/src/rules/parse.ts";
import { renderPending, renderRules } from "../app/src/rules/render.ts";
import { destKey, fromUnits } from "../app/src/stellar/codec.ts";
import { formatDuration } from "../app/src/stellar/errors.ts";
import { StellarClient } from "../app/src/stellar/tx.ts";
import { Vault } from "../app/src/stellar/vault.ts";

const FIELD_NAME: Record<RuleField, string> = {
  dailyLimit: "Daily limit",
  perTxCap: "Single-payment cap",
  approvalThreshold: "Needs your OK above",
  minReserve: "Always keep",
};
const line = (s = "") => console.log(s);
const amt = (f: RuleField, u: bigint) => (f === "approvalThreshold" && u <= 1n ? "every payment" : `${fromUnits(u)} USDC`);

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`${question} (yes/no) `)).trim().toLowerCase();
  rl.close();
  return a === "yes" || a === "y";
}

function showChain(rules: Rules, timelock: number, paused: boolean, pending: { rules: Rules; eta: number } | null): void {
  line("Rules your vault enforces now (read from the chain):");
  for (const l of renderRules(rules, timelock, { paused })) line(`  - ${l.text}`);
  const p = renderPending(pending, timelock);
  if (p) line(`\n${p}`);
}

async function main(): Promise<void> {
  loadDotEnv();
  const args = process.argv.slice(2);
  const yes = args.includes("--yes");
  const fileIdx = args.indexOf("--file");
  const cfg = loadConfig("admin");
  const client = new StellarClient(cfg);
  const human = Keypair.fromSecret(cfg.secrets.human);
  const vault = new Vault(client, cfg.vaultId as string, human.publicKey(), cfg.usdcSac);
  const [rules, timelock, paused, pending] = await Promise.all([vault.rules(), vault.timelockSecs(), vault.isPaused(), vault.pendingRules()]);

  if (args.includes("--apply")) {
    if (!pending) return line("There is no rule change waiting. Nothing to apply.");
    const left = pending.eta - Math.floor(Date.now() / 1000);
    if (left > 0) return line(`The change is still cooling off: ${formatDuration(left)} to go.`);
    const db = AuditDb.open(cfg.dataDir);
    const r = await new Owner(vault, human, db).applyRules("cli");
    line(`Applied: ${r.url}\n`);
    showChain(await vault.rules(), timelock, paused, await vault.pendingRules());
    return db.close();
  }

  const text = fileIdx >= 0 ? fs.readFileSync(path.resolve(args[fileIdx + 1] ?? ""), "utf8") : args.filter((a) => !a.startsWith("--")).join(" ");
  if (!text.trim()) return showChain(rules, timelock, paused, pending);

  // ---- draft
  const parsed = parseRules(text);
  for (const n of parsed.notes) line(`  note: ${n}`);
  if (parsed.coolingOffClaimSecs !== null && parsed.coolingOffClaimSecs !== timelock) {
    parsed.errors.push(`You wrote a cooling-off of ${formatDuration(parsed.coolingOffClaimSecs)}, but this vault's is ${formatDuration(timelock)} (fixed when it was deployed).`);
  }
  if (parsed.errors.length || !parsed.rules) {
    line("\nNot sent. Please fix these and try again:");
    for (const e of parsed.errors) line(`  - ${e}`);
    process.exitCode = 1;
    return;
  }
  const next = parsed.rules;
  const changes = diffRules(rules, next);
  const [active, pend] = await Promise.all([vault.allowlist(), vault.pendingAllow()]);
  const known = new Set([...active, ...pend].map((p) => destKey(p.dest)));
  const newPayees = parsed.payees
    .map((p) => ({ ...p, dest: toDest(p.address, p.chain) }))
    .filter((p): p is typeof p & { dest: NonNullable<typeof p.dest> } => p.dest !== null && !known.has(destKey(p.dest)));

  line("\nYour new rules, as the vault would enforce them:");
  for (const l of renderRules(next, timelock)) line(`  - ${l.text}`);
  if (!changes.length && !newPayees.length) return line("\nThat is exactly what the vault enforces already. Nothing to send.");
  line("\nChanges:");
  for (const c of changes) {
    line(`  ${c.kind === "TIGHTEN" ? "stricter " : "LOOSER   "} ${FIELD_NAME[c.field]}: ${amt(c.field, c.from)} → ${amt(c.field, c.to)}${parsed.from[c.field] ? `   (you wrote: "${parsed.from[c.field]}")` : ""}`);
  }
  for (const p of newPayees) line(`  LOOSER    New payee: ${p.name} on ${p.chain === "stellar" ? "Stellar" : "Base"} ${p.address}`);
  const looser = changes.some((c) => c.kind === "LOOSEN") || newPayees.length > 0;
  if (looser) line(`\nA rule change with anything looser in it waits ${formatDuration(timelock)} (the cooling-off) as a whole, and so does a new payee, so a stolen key cannot loosen rules instantly.`);

  if (!yes && !(await confirm("\nSend this to the vault, signed with your owner key?"))) {
    return line("\nNot sent. Add --yes to send it.");
  }
  const db = AuditDb.open(cfg.dataDir);
  const owner = new Owner(vault, human, db);
  if (changes.length) {
    const r = await owner.setRules(next, text, "cli");
    line(r.eta ? `\nQueued; takes effect after ${new Date(r.eta * 1000).toISOString()} (then run: npm run rules -- --apply): ${r.url}` : `\nDone, in effect now: ${r.url}`);
  }
  for (const p of newPayees) {
    const slug = p.name.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) || "PAYEE";
    const r = await owner.queuePayee(p.dest, `${slug}:${p.name}`, "cli");
    line(`Added payee ${p.name}; payable after ${new Date((r.eta ?? 0) * 1000).toISOString()}: ${r.url}`);
  }
  line("");
  showChain(await vault.rules(), timelock, paused, await vault.pendingRules());
  db.close();
}

main().catch((e: unknown) => {
  console.error(`rules: ${(e as Error).message}`);
  process.exit(1);
});
