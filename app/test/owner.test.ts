// The owner's key must only sign what the dashboard showed. A fake vault stands in
// for the chain, so these tests send nothing to testnet.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import type { Dest, Proposal, TxResult } from "../src/agent/types.ts";
import { AuditDb } from "../src/audit/db.ts";
import { Owner } from "../src/human/owner.ts";
import type { Vault } from "../src/stellar/vault.ts";

const ACME: Dest = { kind: "stellar", address: Keypair.random().publicKey() };
const THIEF: Dest = { kind: "stellar", address: Keypair.random().publicKey() };
const OK: TxResult = { hash: "ab".repeat(32), status: "SUCCESS", ledger: 1, chainCodes: [], authError: false, returnValue: null };

function setup(onChain: Partial<Proposal> | null, opts: { slowMs?: number } = {}) {
  const db = new AuditDb(":memory:");
  const { id } = db.createAction({
    idempotencyKey: "k1", vaultId: "CVAULT", role: "propose", actor: "agent",
    dest: ACME, amount: 150_0000000n, invoiceKey: "INV-7", status: "awaiting_approval",
  });
  db.updateAction(id, { proposalId: 4 });
  const signed: number[] = [];
  const vault = {
    id: "CVAULT",
    proposal: async () => (onChain === null ? null : { dest: ACME, amount: 150_0000000n, invoice: "INV-7", memo: "", created: 0, status: "pending", ...onChain }),
    approve: async (_k: Keypair, pid: number) => {
      signed.push(pid);
      if (opts.slowMs) await new Promise((r) => setTimeout(r, opts.slowMs));
      return OK;
    },
    reject: async () => OK,
  } as unknown as Vault;
  return { db, id, signed, owner: new Owner(vault, Keypair.random(), db) };
}

test("approve signs when the on-chain proposal matches Warden's records", async () => {
  const s = setup({});
  await s.owner.approve(s.id, "dashboard");
  assert.deepEqual(s.signed, [4]);
});

for (const [name, onChain, words] of [
  ["a different account", { dest: THIEF }, /different account/],
  ["a different amount", { amount: 900_0000000n }, /different amount/],
  ["a different invoice", { invoice: "INV-666" }, /different invoice/],
  ["an already executed proposal", { status: "executed" as const }, /already executed/],
  ["a missing proposal", null, /not in the vault/],
] as const) {
  test(`approve refuses ${name} and signs nothing`, async () => {
    const s = setup(onChain);
    await assert.rejects(s.owner.approve(s.id, "dashboard"), words);
    assert.deepEqual(s.signed, []);
    const kinds = (s.db.db.prepare("SELECT kind FROM audit_log").all() as { kind: string }[]).map((r) => r.kind);
    assert.ok(kinds.includes("owner_approve_blocked"), "the refusal is in the audit log");
  });
}

test("a double click sends one approval, not two", async () => {
  const s = setup({}, { slowMs: 50 });
  const [a, b] = await Promise.allSettled([s.owner.approve(s.id, "dashboard"), s.owner.approve(s.id, "dashboard")]);
  assert.equal(a.status, "fulfilled");
  assert.equal(b.status, "rejected");
  assert.deepEqual(s.signed, [4]);
});

test("a proposal recorded under an older vault is never signed on today's vault", async () => {
  const s = setup({});
  s.db.db.prepare("UPDATE actions SET vault_id = 'COLDVAULT' WHERE id = ?").run(s.id);
  await assert.rejects(s.owner.approve(s.id, "dashboard"), /no proposal for action/);
  await assert.rejects(s.owner.reject(s.id, "dashboard"), /no proposal for action/);
  assert.deepEqual(s.signed, []);
});
