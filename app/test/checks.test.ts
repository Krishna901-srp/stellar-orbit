// The "vault's checks" list (web/js/checks.js) must match the contract: same checks, same order.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { ERROR_NAMES } from "../src/stellar/errors.ts";
import { attemptChecks, CHECKS, vaultChecks } from "../../web/js/checks.js";

test("the list follows the order of check_rules in the contract, then the approval check", () => {
  const src = fs.readFileSync(new URL("../../contracts/vault/src/lib.rs", import.meta.url), "utf8");
  const start = src.indexOf("fn check_rules(");
  const body = src.slice(start, src.indexOf("\n}\n", start));
  const inContract = [...body.matchAll(/Err\(Error::(\w+)\)/g)].map((m) => m[1] as string);
  assert.ok(inContract.length >= 10, "found the contract's checks");
  const step = (name: string) => CHECKS.findIndex((c) => c.codes.some((code) => ERROR_NAMES[code] === name));
  // Rare technical errors that the list leaves out on purpose.
  const left = ["InvoiceBookFull", "UnsupportedDomain", "AmountNotCctpAligned"];
  assert.deepEqual(inContract.filter((n) => step(n) < 0), left);
  const steps = inContract.filter((n) => !left.includes(n)).map(step);
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b), "same order");
  assert.deepEqual([...new Set(steps)], [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(step("NeedsHumanApproval"), CHECKS.length - 1);
});

test("a refusal shows what passed, what failed and what was never reached", () => {
  assert.deepEqual(vaultChecks(4)?.map((c) => c.state), ["pass", "pass", "pass", "fail", "skipped", "skipped", "skipped", "skipped"]);
  assert.deepEqual(vaultChecks(8)?.map((c) => c.state), [...Array(7).fill("pass"), "ask"]);
  assert.ok(vaultChecks(null)?.every((c) => c.state === "pass"));
  for (const code of [1, 9, 15, 16, 21, 99]) assert.equal(vaultChecks(code), null);
});

test("nothing is claimed for an attempt whose answer isn't known", () => {
  assert.equal(attemptChecks({ role: "pay_refused", status: "error", checkCode: 4 }), null);
  assert.equal(attemptChecks({ role: "pay_refused", status: "failed", checkCode: null }), null);
  assert.equal(attemptChecks({ role: "pay", status: "planned", checkCode: null }), null);
  assert.equal(attemptChecks({ role: "approve", status: "success", checkCode: null }), null);
  assert.equal(attemptChecks({ role: "pay_refused", status: "failed", checkCode: 18 })?.[2]?.state, "fail");
});
