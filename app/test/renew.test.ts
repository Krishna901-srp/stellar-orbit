// Storage renewal maths (offline). The live renewal is checked by running npm run renew.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LEDGERS_PER_DAY, daysLeft } from "../src/ops/renew.ts";

test("days left come from ledgers at 17,280 a day and never go negative", () => {
  assert.equal(LEDGERS_PER_DAY, 17_280);
  assert.equal(daysLeft(1000 + 60 * LEDGERS_PER_DAY, 1000), 60);
  assert.equal(daysLeft(1000 + LEDGERS_PER_DAY / 2, 1000), 0.5);
  assert.equal(daysLeft(500, 1000), 0, "an expired entry shows 0, not a negative number");
});
