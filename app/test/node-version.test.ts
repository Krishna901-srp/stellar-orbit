import { test } from "node:test";
import assert from "node:assert/strict";

// Critic H6: the app runs TypeScript and node:sqlite with no flags, which needs Node 22.18+.
test("Node is new enough to run Warden without flags", () => {
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  assert.ok(major > 22 || (major === 22 && minor >= 18), `Node ${process.versions.node} is too old; need 22.18 or newer`);
});
