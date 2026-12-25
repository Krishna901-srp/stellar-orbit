// The browser scripts are not loaded by the other tests, so a syntax error in one
// would only show up as a blank page. Check every file parses.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ROOT } from "../src/config.ts";

const dir = path.join(ROOT, "web/js");
for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".js"))) {
  test(`web/js/${f} parses`, () => {
    const r = spawnSync(process.execPath, ["--check", path.join(dir, f)], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  });
}
