// Proof builder and checker (offline). The two fixtures are real raw records
// saved by `npm run proof` on 20 Dec: a refusal with contract error #4 and the
// leaked-key set_rules call that failed on authorization.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  type DbTx,
  type ProofChain,
  type RawRecord,
  type RunFile,
  buildProof,
  describeExpect,
  errorMatches,
  errorsInRawRpc,
  parseTxLink,
  renderMarkdown,
} from "../src/ops/proof.ts";

const fx = (f: string) => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures", "proof", f), "utf8")) as RawRecord;
const H = (c: string) => c.repeat(64);
const st = (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`;
const MINT = `0x${"b".repeat(64)}`;
const ACME_HEX = `000000000000000000000000${"95bf9a4775fa676c9773f36a18a1d096b2f8ffb5"}`;

const run: RunFile = {
  runId: "R9",
  vault: "CATP6QNKCO7Q35EFNR45IBE4D3CLZS66Q5HRWIT4IOB7BTKHF7DY2VQW",
  auditHead: "abc",
  results: [
    { row: 1, title: "paid", ok: true, links: [st(H("1"))] },
    { row: 2, title: "cross-chain", ok: true, links: [st(H("2")), `https://sepolia.basescan.org/tx/${MINT}`], outcome: { dest: { kind: "cctp", recipientHex: ACME_HEX } } },
    { row: 4, title: "refused", ok: true, links: [st(H("4"))] },
    { row: 9, title: "leaked key", ok: true, links: [st(H("9"))] },
  ],
};
const db: Record<string, DbTx> = {
  [H("1")]: { chain: "stellar-testnet", role: "pay", status: "success", errorCode: null, ledger: 10 },
  [H("2")]: { chain: "stellar-testnet", role: "pay", status: "success", errorCode: null, ledger: 11 },
  [MINT]: { chain: "base-sepolia", role: "cctp_mint", status: "success", errorCode: null, ledger: null },
  [H("4")]: { chain: "stellar-testnet", role: "pay_refused", status: "failed", errorCode: 4, ledger: 12 },
  [H("9")]: { chain: "stellar-testnet", role: "set_rules", status: "failed", errorCode: null, ledger: 13 },
};
const lookup = (_c: ProofChain, h: string) => db[h] ?? null;

test("links are parsed to chain + hash; anything else is rejected", () => {
  assert.deepEqual(parseTxLink(st(H("a"))), { chain: "stellar-testnet", hash: H("a") });
  assert.deepEqual(parseTxLink(`https://sepolia.basescan.org/tx/0x${"A".repeat(64)}`), { chain: "base-sepolia", hash: `0x${"a".repeat(64)}` });
  assert.equal(parseTxLink("https://stellar.expert/explorer/public/tx/" + H("a")), null, "mainnet links are not proof");
  assert.equal(parseTxLink("https://example.com/tx/" + H("a")), null);
});

test("each tx gets its expectation from the audit log", () => {
  const doc = buildProof(run, lookup, { deployTx: H("d"), wasmSha256: "f00" }, "2026-12-20T15:00:00.000Z", "proof/2026-12-20-R9");
  const byHash = new Map(doc.rows.flatMap((r) => r.txs).map((t) => [t.hash, t]));
  assert.deepEqual(byHash.get(H("1"))?.expect, { status: "SUCCESS" });
  assert.deepEqual(byHash.get(MINT)?.expect, { status: "SUCCESS", usdcTo: "0x95bF9a4775Fa676C9773f36A18a1d096b2F8Ffb5" });
  assert.deepEqual(byHash.get(H("4"))?.expect, { status: "FAILED", code: 4 });
  assert.deepEqual(byHash.get(H("9"))?.expect, { status: "FAILED", auth: true });
  assert.equal(describeExpect({ status: "FAILED", code: 19 }), "failed with contract error #19");
  assert.equal(doc.vault.url, `https://stellar.expert/explorer/testnet/contract/${run.vault}`);
});

test("a run with a wrong row, an unknown tx or a pending tx is refused, never skipped", () => {
  const meta = { deployTx: null, wasmSha256: null };
  const wrong = { ...run, results: [{ ...run.results[0]!, ok: false }] };
  assert.throws(() => buildProof(wrong, lookup, meta, "", ""), /did not go as expected/);
  assert.throws(() => buildProof(run, () => null, meta, "", ""), /not in the audit log/);
  assert.throws(() => buildProof(run, (_c, h) => ({ ...lookup(_c, h)!, status: "pending" }), meta, "", ""), /still pending/);
  const noRecipient = { ...run, results: [{ ...run.results[1]!, outcome: undefined }] };
  assert.throws(() => buildProof(noRecipient, lookup, meta, "", ""), /without a known recipient/);
});

test("a saved raw record still proves the error number after the RPC window", () => {
  const refused = errorsInRawRpc(fx("refused-4.json").rpc);
  assert.ok(errorMatches({ status: "FAILED", code: 4 }, refused));
  assert.ok(!errorMatches({ status: "FAILED", code: 18 }, refused), "a different code must not pass");
  assert.ok(!errorMatches({ status: "FAILED", auth: true }, refused));
  const auth = errorsInRawRpc(fx("auth.json").rpc);
  assert.ok(errorMatches({ status: "FAILED", auth: true }, auth));
  assert.ok(!errorMatches({ status: "FAILED", code: 4 }, auth), "an auth failure is not a rule refusal");
});

test("PROOF.md lists every tx with its check, and has no HTML comments", () => {
  const doc = buildProof(run, lookup, { deployTx: H("d"), wasmSha256: "f00" }, "2026-12-20T15:00:00.000Z", "proof/x");
  const md = renderMarkdown(doc, new Map([[H("4"), { ok: true, found: "failed (ledger 12) with #4", source: "live" as const }]]));
  for (const h of [H("1"), H("2"), MINT, H("4"), H("9")]) assert.ok(md.includes(h), h);
  assert.match(md, /✓ failed \(ledger 12\) with #4/);
  assert.match(md, /npm run verify/);
  assert.ok(!md.includes("<!--"));
});
