import assert from "node:assert/strict";
import { test } from "node:test";
import { chainLabel, stampOf } from "../src/web/views.ts";

test("chainLabel names every payout chain", () => {
  assert.equal(chainLabel("stellar"), "Stellar testnet");
  assert.equal(chainLabel("stellar-testnet"), "Stellar testnet");
  assert.equal(chainLabel("base-sepolia"), "Base Sepolia");
  assert.equal(chainLabel("arc-testnet"), "Arc testnet");
  assert.equal(chainLabel("avalanche-fuji"), "Avalanche Fuji");
  assert.equal(chainLabel(null), null);
  assert.equal(chainLabel("mystery-chain"), "mystery-chain");
});

test("stampOf says which chain a cross-chain payment landed on", () => {
  assert.deepEqual(stampOf("paid", "arc-testnet"), { kind: "base", text: "Paid on Arc" });
  assert.deepEqual(stampOf("paid", "stellar"), { kind: "paid", text: "Paid" });
  assert.deepEqual(stampOf("refused", "stellar"), { kind: "refused", text: "Refused" });
});
