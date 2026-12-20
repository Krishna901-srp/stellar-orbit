import { test } from "node:test";
import assert from "node:assert/strict";
import type { Rules } from "../src/agent/types.ts";
import { ONE_USDC } from "../src/stellar/codec.ts";
import { ERROR_NAMES, explain, formatDuration, isAuthError, parseContractCode, refusalText } from "../src/stellar/errors.ts";

const rules: Rules = {
  dailyLimit: 500n * ONE_USDC,
  perTxCap: 400n * ONE_USDC,
  approvalThreshold: 100n * ONE_USDC,
  minReserve: 100n * ONE_USDC,
  periodSecs: 86_400n,
};

test("every vault error code 1–21 has a name and a sentence", () => {
  for (let code = 1; code <= 21; code++) {
    const e = explain(code, rules, 60);
    assert.ok(ERROR_NAMES[code], `name for ${code}`);
    assert.ok(e.sentence.length > 10 && !e.sentence.includes("refused this (error"), `sentence for ${code}: ${e.sentence}`);
  }
});

test("names match the contract enum", () => {
  assert.equal(ERROR_NAMES[4], "DestinationNotAllowed");
  assert.equal(ERROR_NAMES[18], "DuplicateInvoice");
  assert.equal(ERROR_NAMES[19], "PayeeCoolingOff");
  assert.equal(ERROR_NAMES[21], "InvoiceBookFull");
});

test("the cooling-off sentence uses the timelock read from the chain", () => {
  assert.equal(refusalText(explain(19, rules, 60)), "Blocked by your rule: New or changed payees wait 1 minute before the first payment.");
  assert.match(explain(19, rules, 86_400).sentence, /wait 24 hours/);
  assert.match(explain(19, rules, 300).sentence, /wait 5 minutes/);
});

test("rule refusals quote the on-chain amounts", () => {
  assert.equal(explain(5, rules, 60).sentence, "No single payment over 400 USDC, even with your OK.");
  assert.equal(explain(6, rules, 60).sentence, "At most 500 USDC a day.");
  assert.equal(explain(7, rules, 60).sentence, "Always keep 100 USDC in the vault.");
  assert.equal(explain(8, rules, 60).sentence, "Payments over 100 USDC need your OK.");
  assert.equal(explain(4, rules, 60).isRule, true);
  assert.equal(explain(20, rules, 60).isRule, false);
});

test("an auth failure is explained as owner-only", () => {
  const e = explain(null, rules, 60);
  assert.equal(e.name, "NotAuthorized");
  assert.match(e.sentence, /Only the owner/);
});

test("codes are read from host error messages", () => {
  assert.equal(parseContractCode("HostError: Error(Contract, #18)\n..."), 18);
  assert.equal(parseContractCode("Error(Auth, InvalidAction)"), null);
  assert.equal(isAuthError("HostError: Error(Auth, InvalidAction)"), true);
  assert.equal(isAuthError("Error(Contract, #4)"), false);
});

test("durations read naturally", () => {
  assert.equal(formatDuration(60), "1 minute");
  assert.equal(formatDuration(3600), "1 hour");
  assert.equal(formatDuration(90), "90 seconds");
});
