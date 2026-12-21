// npm run chains [-- --only polygon-amoy,arc-testnet]: pay Acme 1 USDC on every
// CCTP chain Warden supports, from the vault, and check each mint on that chain.
// Adds Acme's payee for each missing chain first (owner key; waits out the
// cooling-off). Writes proof/chains.json with the Stellar burn and the
// destination mint of each chain. Testnet only; spends about 1.06 test USDC a chain.
import fs from "node:fs";
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import type { Dest } from "../app/src/agent/types.ts";
import { AuditDb } from "../app/src/audit/db.ts";
import { CCTP_CHAINS, type CctpChain, evmTxUrl, getReceipt, usdcPaidTo } from "../app/src/cctp/chains.ts";
import { evmToBytes32Hex, grossUpForCctp } from "../app/src/cctp/evm.ts";
import { trackCctp } from "../app/src/cctp/iris.ts";
import { CCTP, ROOT, loadConfig, loadDotEnv } from "../app/src/config.ts";
import { Owner } from "../app/src/human/owner.ts";
import { destKey, fromUnits } from "../app/src/stellar/codec.ts";
import { friendlyError } from "../app/src/stellar/errors.ts";
import { StellarClient, sleep } from "../app/src/stellar/tx.ts";
import { Vault } from "../app/src/stellar/vault.ts";

loadDotEnv();
const cfg = loadConfig("admin");
if (!cfg.secrets.agent || !cfg.acmeEvmAddress) {
  console.error("AGENT_SECRET or ACME_EVM_ADDRESS is missing → run: npm run setup");
  process.exit(1);
}
const only = (() => {
  const i = process.argv.indexOf("--only");
  return i > 0 ? new Set((process.argv[i + 1] ?? "").split(",")) : null;
})();
const chains = CCTP_CHAINS.filter((c) => !only || only.has(c.id));
const NET = 10_000_000n; // 1 USDC reaches Acme
const gross = grossUpForCctp(NET, CCTP.maxFee);
const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 13); // 20261221T1530
const stellarUrl = (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`;

const agentKey = Keypair.fromSecret(cfg.secrets.agent);
const client = new StellarClient(cfg);
const vault = new Vault(client, cfg.vaultId as string, agentKey.publicKey(), cfg.usdcSac);
const db = AuditDb.open(cfg.dataDir);
const owner = new Owner(vault, Keypair.fromSecret(cfg.secrets.human), db);
const destOf = (c: CctpChain): Dest => ({ kind: "cctp", domain: c.domain, recipientHex: evmToBytes32Hex(cfg.acmeEvmAddress) });

const OUT = path.join(ROOT, "proof", "chains.json");

interface Row {
  chain: string;
  name: string;
  domain: number;
  burnTx: string | null;
  burnUrl: string | null;
  mintTx: string | null;
  mintUrl: string | null;
  sentUsdc: string;
  receivedUsdc: string | null;
  seconds: number | null;
  ok: boolean;
  note: string;
}

/** Wait for Circle's mint of one burn and check it on the destination chain. */
async function finish(c: CctpChain, hash: string | null, note: string, timeoutMs: number): Promise<Row> {
  const base: Row = { chain: c.id, name: c.name, domain: c.domain, burnTx: hash, burnUrl: hash ? stellarUrl(hash) : null, mintTx: null, mintUrl: null, sentUsdc: fromUnits(gross), receivedUsdc: null, seconds: null, ok: false, note };
  if (!hash) return base;
  const ir = await trackCctp(cfg.irisUrl, hash, { timeoutMs });
  if (ir.stage !== "forwarded" || !ir.mintTxHash) return { ...base, seconds: ir.seconds, note: `Circle: ${ir.stage} (${ir.forwardState ?? ir.status ?? "no state"})` };
  let rc = await getReceipt(c, ir.mintTxHash);
  for (let i = 0; !rc && i < 6; i++) {
    await sleep(5000);
    rc = await getReceipt(c, ir.mintTxHash);
  }
  const paid = rc ? usdcPaidTo(c, rc, cfg.acmeEvmAddress) : null;
  const ok = rc?.status === "0x1" && paid !== null && paid > 0n;
  return {
    ...base,
    mintTx: ir.mintTxHash,
    mintUrl: evmTxUrl(c, ir.mintTxHash),
    seconds: ir.seconds,
    receivedUsdc: paid === null ? null : (Number(paid) / 1e6).toFixed(6),
    ok,
    note: ok ? "" : !rc ? "mint receipt not found" : rc.status !== "0x1" ? "mint reverted" : "no USDC transfer to Acme in the mint",
  };
}

function save(rows: Row[]): void {
  const prev = fs.existsSync(OUT) ? (JSON.parse(fs.readFileSync(OUT, "utf8")) as { rows: Row[] }).rows : [];
  const merged = [...prev.filter((p) => !rows.some((r) => r.chain === p.chain && (r.ok || !p.ok))), ...rows.filter((r) => r.ok || !prev.some((p) => p.chain === r.chain && p.ok))];
  merged.sort((a, b) => CCTP_CHAINS.findIndex((c) => c.id === a.chain) - CCTP_CHAINS.findIndex((c) => c.id === b.chain));
  fs.writeFileSync(OUT, `${JSON.stringify({ vault: vault.id, recipient: cfg.acmeEvmAddress, capturedAt: new Date().toISOString(), rows: merged }, null, 2)}\n`);
}

function report(rows: Row[]): void {
  for (const r of rows) {
    console.log(`${r.ok ? "✓" : "✗"} ${r.name.padEnd(17)} ${r.ok ? `${r.receivedUsdc} USDC arrived${r.seconds !== null ? ` after ${r.seconds}s` : ""}` : r.note}`);
    if (r.burnUrl) console.log(`    burn ${r.burnUrl}`);
    if (r.mintUrl) console.log(`    mint ${r.mintUrl}`);
  }
}

// --recheck: look again at saved payments that had not arrived. Pays nothing.
if (process.argv.includes("--recheck")) {
  const saved = fs.existsSync(OUT) ? (JSON.parse(fs.readFileSync(OUT, "utf8")) as { rows: Row[] }).rows : [];
  const todo = saved.filter((r) => !r.ok && r.burnTx && (!only || only.has(r.chain)));
  console.log(`Rechecking ${todo.length} saved payment(s) that had not arrived; nothing is paid.\n`);
  const rows = (await Promise.all(todo.map((r) => finish(CCTP_CHAINS.find((c) => c.id === r.chain) as CctpChain, r.burnTx, "", 60_000)))).map((r) => ({ ...r, seconds: null }));
  report(rows);
  save(rows);
  db.close();
  process.exit(rows.every((r) => r.ok) ? 0 : 1);
}

try {
  console.log(`Vault ${vault.id} (Stellar TESTNET) pays Acme ${cfg.acmeEvmAddress} on ${chains.length} chain(s), ${fromUnits(gross)} USDC each (1 USDC arrives, up to ${fromUnits(CCTP.maxFee)} is Circle's fee).\n`);

  // 1. Make sure Acme is an active payee on each chain.
  const active = new Set((await vault.allowlist()).map((p) => destKey(p.dest)));
  const pending = new Map((await vault.pendingAllow()).map((p) => [destKey(p.dest), p.eta ?? 0]));
  const toApply: Array<{ c: CctpChain; eta: number }> = [];
  for (const c of chains) {
    const k = destKey(destOf(c));
    if (active.has(k)) continue;
    if (pending.has(k)) {
      toApply.push({ c, eta: pending.get(k) as number });
      continue;
    }
    const r = await owner.queuePayee(destOf(c), `Acme Supplies (${c.name})`, "cli");
    console.log(`Added Acme on ${c.name}: cooling off until ${new Date((r.eta ?? 0) * 1000).toISOString().slice(11, 19)} UTC  ${r.url}`);
    toApply.push({ c, eta: r.eta ?? 0 });
  }
  if (toApply.length) {
    const wait = Math.max(...toApply.map((t) => t.eta)) * 1000 - Date.now() + 6000;
    if (wait > 0) {
      console.log(`Waiting ${Math.ceil(wait / 1000)} s for the cooling-off…`);
      await sleep(wait);
    }
    for (const { c } of toApply) {
      const r = await owner.applyPayee(destOf(c), "cli");
      console.log(`Acme on ${c.name} is now active  ${r.url}`);
    }
  }

  // 2. Pay on each chain (one Stellar tx each), then wait for Circle in parallel.
  const burns: Array<{ c: CctpChain; hash: string | null; note: string }> = [];
  for (const c of chains) {
    const invoice = `W2-${c.domain}-${stamp}`;
    try {
      const r = await vault.pay(agentKey, destOf(c), gross, invoice, `W2 chain check ${c.name}`);
      if (r.tx.status !== "SUCCESS") throw new Error(`pay failed with ${r.tx.chainCodes.join(",") || "no code"}`);
      console.log(`Paid on Stellar for ${c.name}  ${stellarUrl(r.tx.hash)}`);
      burns.push({ c, hash: r.tx.hash, note: "" });
    } catch (e) {
      console.log(`✗ ${c.name}: ${friendlyError(e)}`);
      burns.push({ c, hash: null, note: friendlyError(e) });
    }
  }
  console.log("\nWaiting for Circle to mint on each chain…");
  const rows: Row[] = await Promise.all(burns.map(({ c, hash, note }) => finish(c, hash, note, 6 * 60_000)));

  console.log("");
  report(rows);
  save(rows);
  const good = rows.filter((r) => r.ok).length;
  console.log(`\n${good} of ${rows.length} chains paid and checked. Saved proof/chains.json.`);
  process.exit(good === rows.length ? 0 : 1);
} catch (e) {
  console.error(`Stopped: ${friendlyError(e)}`);
  process.exit(1);
} finally {
  db.close();
}
