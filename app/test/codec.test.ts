import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, xdr } from "@stellar/stellar-sdk";
import type { Dest, Rules } from "../src/agent/types.ts";
import { bytes32HexToEvm, evmToBytes32Hex, grossUpForCctp, isEvmAddress, randomEvmAddress, toChecksumAddress } from "../src/cctp/evm.ts";
import {
  cctpFromScVal,
  cctpToScVal,
  destFromScVal,
  destText,
  destToScVal,
  fromUnits,
  ONE_USDC,
  rulesFromScVal,
  rulesToScVal,
  toUnits,
} from "../src/stellar/codec.ts";

// A real address from the CCTP proof run (RESEARCH.md §1).
const ACME_BASE = "0x95bF9a4775Fa676C9773f36A18a1d096b2F8Ffb5";

/** Through real XDR bytes and back, as the network would see it. */
const wire = (v: xdr.ScVal): xdr.ScVal => xdr.ScVal.fromXDR(v.toXDR("base64"), "base64");

test("USDC amounts convert exactly to 7-decimal units and back", () => {
  assert.equal(toUnits("25"), 250_000_000n);
  assert.equal(toUnits("4.94"), 49_400_000n);
  assert.equal(toUnits("0.0000001"), 1n);
  assert.equal(toUnits("1,100"), 11_000_000_000n);
  assert.equal(fromUnits(49_400_000n), "4.94");
  assert.equal(fromUnits(5_000_000_000n), "500");
  assert.throws(() => toUnits("1.00000001"));
  assert.throws(() => toUnits("-5"));
  assert.throws(() => toUnits("12 USDC"));
});

test("destinations survive the wire in both variants", () => {
  const g = Keypair.random().publicKey();
  const stellar: Dest = { kind: "stellar", address: g };
  const cctp: Dest = { kind: "cctp", domain: 6, recipientHex: evmToBytes32Hex(ACME_BASE) };
  assert.deepEqual(destFromScVal(wire(destToScVal(stellar))), stellar);
  assert.deepEqual(destFromScVal(wire(destToScVal(cctp))), cctp);
  assert.equal(destText(cctp), `${ACME_BASE} on Base Sepolia`);
  assert.throws(() => destToScVal({ kind: "cctp", domain: 6, recipientHex: "abc" }));
});

test("rules and CCTP settings survive the wire", () => {
  const r: Rules = { dailyLimit: 500n * ONE_USDC, perTxCap: 400n * ONE_USDC, approvalThreshold: 100n * ONE_USDC, minReserve: 100n * ONE_USDC, periodSecs: 86_400n };
  assert.deepEqual(rulesFromScVal(wire(rulesToScVal(r))), r);
  const c = { tokenMessenger: "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP", maxFee: 600_000n, minFinalityThreshold: 1000, hookDataHex: "ab".repeat(32) };
  assert.deepEqual(cctpFromScVal(wire(cctpToScVal(c))), c);
});

test("struct fields are encoded in sorted order (Soroban requires it)", () => {
  const r: Rules = { dailyLimit: 1n, perTxCap: 1n, approvalThreshold: 1n, minReserve: 0n, periodSecs: 1n };
  const keys = JSON.parse(JSON.stringify(rulesToScVal(r))).map.map((e: { key: { sym: string } }) => String(e.key.sym));
  assert.deepEqual(keys, [...keys].sort());
});

test("EVM addresses: left-padded to 32 bytes, checksum enforced", () => {
  const hex = evmToBytes32Hex(ACME_BASE);
  assert.equal(hex.length, 64);
  assert.ok(hex.startsWith("0".repeat(24)));
  assert.equal(bytes32HexToEvm(hex), ACME_BASE);
  assert.equal(toChecksumAddress(ACME_BASE.toLowerCase()), ACME_BASE);
  const badCase = ACME_BASE.replace("bF", "Bf"); // wrong mixed case
  assert.equal(isEvmAddress(badCase), false);
  assert.throws(() => evmToBytes32Hex(badCase));
  assert.equal(isEvmAddress("0x1234"), false);
  assert.ok(isEvmAddress(randomEvmAddress()));
});

test("cross-chain amounts add Circle's fee and round up to 10 units", () => {
  assert.equal(grossUpForCctp(5n * ONE_USDC, 600_000n), 50_600_000n);
  assert.equal(grossUpForCctp(1n, 600_000n), 600_010n);
  assert.equal(grossUpForCctp(49_999_995n, 0n) % 10n, 0n);
});
