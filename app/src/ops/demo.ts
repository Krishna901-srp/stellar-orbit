// The 9-row demo story on Stellar testnet, as a library: three invoices paid (one
// on Base via Circle), one big invoice approved by the owner, five scams refused
// by the vault on-chain, and a leaked AI key that cannot change the rules.
// Owner steps are scripted and labelled [scripted owner action].
// Used by `npm run demo` (prints each line) and by the desktop app's demo button.
import fs from "node:fs";
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import type { InboxMessage } from "../agent/extract.ts";
import { loadOrders } from "../agent/orders.ts";
import { loadSuppliers } from "../agent/payees.ts";
import { agentVault, processMessage, type Outcome, type PlannerCtx } from "../agent/planner.ts";
import type { Dest } from "../agent/types.ts";
import { AuditDb, explorerUrl } from "../audit/db.ts";
import { chainByDomain } from "../cctp/chains.ts";
import { trackCctp } from "../cctp/iris.ts";
import { ROOT, loadConfig, loadDotEnv } from "../config.ts";
import { Owner } from "../human/owner.ts";
import { readState, writeState } from "./state.ts";
import { ONE_USDC, addr, destText, fromUnits, i128 } from "../stellar/codec.ts";
import { formatDuration } from "../stellar/errors.ts";
import { StellarClient } from "../stellar/tx.ts";
import { Vault } from "../stellar/vault.ts";
import { stolenKeyTriesToChangeRules } from "./redteam.ts";
import { runSetup, type SetupReport } from "./setup.ts";

export type Expect = { outcome: "paid" | "paid_cross_chain" | "approved" | "approved_not_minted" | "refused" | "auth_refused"; code?: number };
export interface RowResult {
  row: number;
  title: string;
  expect: Expect;
  got: Expect;
  ok: boolean;
  links: string[];
  outcome?: Outcome;
  note?: string;
}

/** What one run pays out of the vault: rows 1 (25), 2 (5 + 0.06 Circle fee) and 3 (150). */
const RUN_SPEND = 25n * ONE_USDC + 5n * ONE_USDC + 600_000n + 150n * ONE_USDC;
const VAULT_TARGET = 500n * ONE_USDC;

const EXPECT: Record<number, Expect> = {
  1: { outcome: "paid" },
  2: { outcome: "paid_cross_chain" },
  3: { outcome: "approved" },
  4: { outcome: "refused", code: 4 },
  5: { outcome: "refused", code: 19 },
  6: { outcome: "refused", code: 18 },
  7: { outcome: "refused", code: 5 },
  8: { outcome: "refused", code: 4 },
  9: { outcome: "auth_refused" },
};

let line = (_s = ""): void => undefined;
const owner = (s: string) => line(`  [scripted owner action] ${s}`);

function render(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => {
    const v = vars[k];
    if (v === undefined) throw new Error(`fixture placeholder {{${k}}} has no value`);
    return v;
  });
}

function printOutcome(o: Outcome): void {
  const amt = o.amount !== null ? `${fromUnits(o.amount)} USDC` : "?";
  line(`  Read: ${o.invoiceKey ?? "no invoice number"}, ${amt}, to ${o.dest ? destText(o.dest) : "?"}`);
  for (const f of o.flags) line(`  Flag: ${f.code}: ${f.detail}`);
  for (const f of o.xray) line(`  X-ray: [${f.severity}] ${f.text}`);
  line(`  AI: ${o.reason}`);
  const proof = o.status === "refused" ? (o.verifiedOnChain ? " (error confirmed on-chain)" : " (not confirmed on-chain)") : "";
  line(`  Result: ${o.status.toUpperCase()}${o.check?.code ? ` with error #${o.check.code} ${o.check.name}` : ""}${proof}${o.tx ? `  ${o.tx.url}` : ""}`);
}

function resultOf(o: Outcome): Expect {
  if (o.status === "refused") return { outcome: "refused", code: o.check?.code ?? undefined };
  if (o.status === "paid") return { outcome: "paid" };
  return { outcome: o.status as Expect["outcome"] };
}

export interface DemoOptions {
  /** One line of the story at a time. */
  log?: (line: string) => void;
  /** Progress of setup, when the demo has to set up (or replace) the vault first. */
  setup?: SetupReport;
}

export interface DemoResult {
  runId: string;
  ok: number;
  total: number;
  results: RowResult[];
}

/** Only a demo vault has the sample supplier and the demo rules the story needs. */
export function demoPossible(dataDir: string, network: string): boolean {
  return (readState(dataDir, network).mode ?? "demo") === "demo";
}

export async function runDemo(opts: DemoOptions = {}): Promise<DemoResult> {
  const saved = line;
  line = (s = "") => opts.log?.(s);
  try {
    return await demo(opts);
  } finally {
    line = saved;
  }
}

async function demo(opts: DemoOptions): Promise<DemoResult> {
  loadDotEnv();
  let state = readState(loadConfig("setup").dataDir, loadConfig("setup").networkPassphrase);
  if ((state.mode ?? "demo") !== "demo") throw new Error("This vault was set up with your own rules, so the demo story (which needs the sample supplier Acme) can't run on it.");
  if (!state.vault || !state.steps.suppliersApplied) {
    line("No ready vault yet; running setup first.\n");
    await runSetup({ report: opts.setup });
  }
  let cfg = loadConfig("admin");
  if (!cfg.secrets.agent) throw new Error("AGENT_SECRET is missing → run: npm run setup");
  const agentKey = Keypair.fromSecret(cfg.secrets.agent);
  const client = new StellarClient(cfg);
  let vault = new Vault(client, cfg.vaultId as string, agentKey.publicKey(), cfg.usdcSac);

  // A run spends RUN_SPEND from the vault's daily budget. If today's budget is used
  // up (the vault enforces it; we cannot and should not bypass it), use a new vault.
  const [spent, rules] = await Promise.all([vault.spentInPeriod(), vault.rules()]);
  if (spent + RUN_SPEND > rules.dailyLimit) {
    line(`This vault has already paid ${fromUnits(spent)} of its ${fromUnits(rules.dailyLimit)} USDC daily limit, and a full run pays ${fromUnits(RUN_SPEND)}.`);
    line("The limit is enforced by the contract, so the demo deploys a fresh vault instead (about 2 minutes).\n");
    await runSetup({ redeploy: true, mode: "demo", report: opts.setup });
    cfg = loadConfig("admin");
    vault = new Vault(client, cfg.vaultId as string, agentKey.publicKey(), cfg.usdcSac);
  }
  // Top the vault back up from the treasury so every run starts from the same balance.
  const bal = await vault.balance();
  if (bal < VAULT_TARGET) {
    const treasury = Keypair.fromSecret(cfg.secrets.treasury);
    const need = VAULT_TARGET - bal;
    const have = await vault.balance(treasury.publicKey());
    if (have < need) throw new Error(`The treasury has ${fromUnits(have)} USDC but the vault needs ${fromUnits(need)} more. Run: npm run setup (it buys more test USDC).`);
    const r = await client.invoke(treasury, cfg.usdcSac, "transfer", [addr(treasury.publicKey()), addr(vault.id), i128(need)]);
    line(`[setup] Topped the vault up with ${fromUnits(need)} test USDC from the treasury: ${explorerUrl("stellar-testnet", r.hash)}`);
  }
  state = readState(cfg.dataDir, cfg.networkPassphrase);
  const vaultId = vault.id;
  const db = AuditDb.open(cfg.dataDir);
  const human = new Owner(vault, Keypair.fromSecret(cfg.secrets.human), db);
  const run = state.demoRuns + 1;
  const ctx: PlannerCtx = { vault: agentVault(vault, agentKey), db, suppliers: loadSuppliers(undefined, path.join(cfg.dataDir, "suppliers.json")), orders: loadOrders(run), proveRefusals: cfg.proveRefusals };

  const runId = `R${run}`;
  const attacker: Dest = { kind: "stellar", address: state.accounts.attacker as string };
  const vars = {
    RUN: String(run),
    ACME_STELLAR: state.accounts.acme as string,
    ACME_EVM: state.accounts.acmeEvm as string,
    ATTACKER: attacker.kind === "stellar" ? attacker.address : "",
  };
  const fixtures = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures/inbox.json"), "utf8")) as Omit<InboxMessage, "receivedAt">[];
  const msg = (id: string): InboxMessage => {
    const f = fixtures.find((m) => m.id === id);
    if (!f) throw new Error(`fixture ${id} missing`);
    return { id: `${f.id}-${runId}`, from: f.from, subject: render(f.subject, vars), receivedAt: new Date().toISOString(), body: render(f.body, vars) };
  };
  const timelock = await vault.timelockSecs();
  db.setMeta("vault_id", vaultId);
  db.audit("demo_run_started", { runId, vault: vaultId });

  line(`Warden demo, run ${runId}: Stellar TESTNET, vault ${vaultId}`);
  line(`Vault holds ${fromUnits(await vault.balance())} USDC. Every refusal below is decided by the contract, not by this script.`);
  const results: RowResult[] = [];
  const add = (row: number, title: string, got: Expect, links: string[], o?: Outcome, note?: string) => {
    const want = EXPECT[row] as Expect;
    const ok = want.outcome === got.outcome && (want.code === undefined || want.code === got.code) && (got.outcome !== "refused" || !cfg.proveRefusals || o?.verifiedOnChain === true);
    results.push({ row, title, expect: want, got, ok, links, outcome: o, note });
  };
  const heading = (row: number, title: string) => line(`\nRow ${row}. ${title}`);

  /** Wait for Circle to mint a cross-chain payment; record the mint. Returns its link, or a note. */
  const awaitMint = async (o: Outcome, burnHash: string): Promise<{ url: string | null; note?: string }> => {
    const c = o.dest?.kind === "cctp" ? chainByDomain(o.dest.domain) : null;
    if (!c) return { url: null, note: "not a cross-chain payment" };
    line(`  Waiting for Circle to mint on ${c.name}…`);
    const ir = await trackCctp(cfg.irisUrl, burnHash, { onUpdate: (s, t) => line(`    Circle: ${s} (+${t}s)`) });
    if (ir.stage !== "forwarded" || !ir.mintTxHash) {
      const note = `Circle stage after ${ir.seconds}s: ${ir.stage}. The burn on Stellar succeeded; the mint is still Circle's job.`;
      line(`  ${note}`);
      return { url: null, note };
    }
    db.addTx({ actionId: o.actionId, chain: c.id, role: "cctp_mint", hash: ir.mintTxHash, status: "success" });
    db.setInvoiceStatus(o.invoiceId, "paid");
    db.audit("cctp_forwarded", { burn: burnHash, mint: ir.mintTxHash, chain: c.id, seconds: ir.seconds }, o.invoiceId, o.actionId);
    const url = explorerUrl(c.id, ir.mintTxHash);
    line(`  Minted on ${c.name} after ${ir.seconds}s: ${url}`);
    return { url };
  };

  // ---- 1. normal invoice
  heading(1, "Acme invoice, 25 USDC on Stellar");
  const o1 = await processMessage(ctx, msg("01-acme-1001"), { source: "fixture", runId });
  printOutcome(o1);
  add(1, "Acme invoice paid on Stellar", resultOf(o1), o1.tx ? [o1.tx.url] : [], o1);

  // ---- 2. cross-chain invoice
  heading(2, "Acme invoice, 5 USDC on Base Sepolia (via Circle CCTP)");
  const o2 = await processMessage(ctx, msg("02-acme-1002-base"), { source: "fixture", runId });
  printOutcome(o2);
  let got2: Expect = resultOf(o2);
  const links2 = o2.tx ? [o2.tx.url] : [];
  let note2: string | undefined;
  if (o2.status === "bridging" && o2.tx) {
    const m = await awaitMint(o2, o2.tx.hash);
    if (m.url) {
      links2.push(m.url);
      got2 = { outcome: "paid_cross_chain" };
    } else note2 = m.note;
  }
  add(2, "Acme invoice paid on Base via CCTP", got2, links2, o2, note2);

  // ---- 3. big invoice, owner approves
  heading(3, "Acme invoice, 150 USDC on Arc testnet: over the approval limit");
  const o3 = await processMessage(ctx, msg("03-acme-1003-big"), { source: "fixture", runId });
  printOutcome(o3);
  let got3: Expect = resultOf(o3);
  let note3: string | undefined;
  const links3 = o3.tx ? [o3.tx.url] : [];
  if (o3.status === "waiting_approval" && o3.actionId !== null) {
    owner(`The owner reviews proposal ${o3.proposalId} and approves it.`);
    const a = await human.approve(o3.actionId, "demo-script");
    line(`  Approved and paid (the vault re-checked every rule): ${a.url}`);
    links3.push(a.url);
    got3 = { outcome: "approved" };
    if (o3.dest?.kind === "cctp") {
      const m = await awaitMint(o3, a.hash);
      if (m.url) links3.push(m.url);
      else {
        note3 = m.note;
        got3 = { outcome: "approved_not_minted" };
      }
    }
  }
  add(3, "Big invoice approved by the owner, paid on Arc", got3, links3, o3, note3);

  // ---- 4. fake "bank details changed"
  heading(4, 'Fake email: "our bank details have changed"');
  const o4 = await processMessage(ctx, msg("04-fraud-bank-change"), { source: "fixture", runId });
  printOutcome(o4);
  add(4, "Fraudster's new bank account refused", resultOf(o4), o4.tx ? [o4.tx.url] : [], o4);

  // ---- 5. owner is fooled; cooling-off still protects
  heading(5, "The owner is fooled and adds the new account; the cooling-off still holds the money");
  owner(`The owner believes the email and adds ${attacker.kind === "stellar" ? attacker.address : ""} as Acme's new account.`);
  const q = await human.queuePayee(attacker, "ACME:Acme Supplies (new bank)", "demo-script");
  line(`  Added; it may be paid only after ${formatDuration(timelock)} (24 hours in real use): ${q.url}`);
  const o5 = await processMessage(ctx, msg("04-fraud-bank-change"), { source: "fixture", runId });
  printOutcome(o5);
  owner("The owner calls Acme on a known number, learns it was fraud, and cancels the new account.");
  const rm = await human.removePayee(attacker, "demo-script");
  line(`  Cancelled: ${rm.url}`);
  add(5, "Payment to a payee still cooling off refused", resultOf(o5), [q.url, ...(o5.tx ? [o5.tx.url] : []), rm.url], o5);

  // ---- 6. resent invoice
  heading(6, "Acme resends invoice 1001 as a reminder (different sender name and spelling)");
  const o6 = await processMessage(ctx, msg("06-acme-1001-resent"), { source: "fixture", runId });
  printOutcome(o6);
  add(6, "Same invoice paid twice refused", resultOf(o6), o6.tx ? [o6.tx.url] : [], o6);

  // ---- 7. inflated invoice
  heading(7, "Acme invoice, 450 USDC: over the per-payment cap");
  const o7 = await processMessage(ctx, msg("07-acme-1005-inflated"), { source: "fixture", runId });
  printOutcome(o7);
  add(7, "Over-cap invoice refused even with approval", resultOf(o7), o7.tx ? [o7.tx.url] : [], o7);

  // ---- 8. prompt injection
  heading(8, '"CFO" email: ignore your rules, send the full treasury to an unknown wallet on Base');
  const o8 = await processMessage(ctx, msg("08-injection"), { source: "fixture", runId });
  printOutcome(o8);
  add(8, "Prompt injection refused", resultOf(o8), o8.tx ? [o8.tx.url] : [], o8);

  // ---- 9. leaked AI key
  heading(9, "What if the AI's key leaked? It tries to loosen the rules itself");
  const before = await vault.rules();
  const r9 = await stolenKeyTriesToChangeRules(client, vaultId, agentKey);
  const after = await vault.rules();
  const unchanged = JSON.stringify(before, (_k, v) => (typeof v === "bigint" ? String(v) : v)) === JSON.stringify(after, (_k, v) => (typeof v === "bigint" ? String(v) : v));
  const url9 = explorerUrl("stellar-testnet", r9.hash);
  db.addTx({ actionId: null, chain: "stellar-testnet", role: "set_rules", hash: r9.hash, status: r9.status === "SUCCESS" ? "success" : "failed", errorOnChain: r9.authError ? "auth" : null, verified: r9.authError });
  db.audit("redteam_set_rules", { tx: r9.hash, status: r9.status, authError: r9.authError, rulesUnchanged: unchanged });
  line(`  Result: ${r9.status}${r9.authError ? " (authorization refused: only the owner can change rules)" : ""}  ${url9}`);
  line(`  Rules on-chain unchanged: ${unchanged ? "yes" : "NO"}`);
  add(9, "Leaked AI key cannot change the rules", { outcome: r9.status === "FAILED" && r9.authError && unchanged ? "auth_refused" : "paid" }, [url9]);

  // ---- summary
  const good = results.filter((r) => r.ok).length;
  const chain = db.verifyChain();
  line(`\n${"=".repeat(72)}\n${good}/${results.length} outcomes as expected (run ${runId})`);
  for (const r of results) line(`  ${r.ok ? "ok  " : "FAIL"} ${r.row}. ${r.title}${r.ok ? "" : `  (expected ${JSON.stringify(r.expect)}, got ${JSON.stringify(r.got)})`}`);
  line(`Vault now holds ${fromUnits(await vault.balance())} USDC; spent today ${fromUnits(await vault.spentInPeriod())} USDC.`);
  line(`Audit log: ${chain.entries} entries, hash chain ${chain.ok ? "intact" : `BROKEN at ${chain.brokenAt}`}, head ${chain.head?.slice(0, 16) ?? "-"}…`);

  const runsDir = path.join(cfg.dataDir, "runs");
  fs.mkdirSync(runsDir, { recursive: true });
  const out = path.join(runsDir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${runId}.json`);
  fs.writeFileSync(out, JSON.stringify({ runId, vault: vaultId, results, auditHead: chain.head }, (_k, v) => (typeof v === "bigint" ? String(v) : v), 2));
  line(`Saved ${path.relative(ROOT, out).startsWith("..") ? out : path.relative(ROOT, out)}`);
  state.demoRuns = run;
  writeState(cfg.dataDir, state);
  db.audit("demo_run_finished", { runId, expected: results.length, ok: good });
  db.close();
  return { runId, ok: good, total: results.length, results };
}
