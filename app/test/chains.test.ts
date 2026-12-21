// Chain registry, Circle forward states and mint receipt checks (offline).
import { test } from "node:test";
import assert from "node:assert/strict";
import { CCTP_CHAINS, TRANSFER_TOPIC, chainByDomain, chainById, chainInText, domainName, evmTxUrl, usdcPaidTo } from "../src/cctp/chains.ts";
import { stageOf } from "../src/cctp/iris.ts";

test("seven chains, unique ids and domains, none of them Stellar (27)", () => {
  assert.equal(CCTP_CHAINS.length, 7);
  assert.equal(new Set(CCTP_CHAINS.map((c) => c.id)).size, 7);
  assert.equal(new Set(CCTP_CHAINS.map((c) => c.domain)).size, 7);
  assert.ok(!CCTP_CHAINS.some((c) => c.domain === 27));
  for (const c of CCTP_CHAINS) {
    assert.match(c.usdc, /^0x[0-9a-fA-F]{40}$/, c.id);
    assert.match(c.explorer, /^https:\/\/[^/]+$/, c.id);
    assert.ok(c.rpcUrl.startsWith("https://"), c.id);
  }
  assert.equal(chainByDomain(6)?.id, "base-sepolia");
  assert.equal(chainById("arc-testnet")?.domain, 26);
  assert.equal(domainName(3), "CCTP domain 3", "Arbitrum is not supported and says so");
  assert.equal(evmTxUrl(chainById("polygon-amoy")!, "0xabc"), "https://amoy.polygonscan.com/tx/0xabc");
});

test("chains named in an email are found; ordinary words are not", () => {
  assert.equal(chainInText("please pay on Polygon")?.id, "polygon-amoy");
  assert.equal(chainInText("our Avalanche wallet")?.id, "avalanche-fuji");
  assert.equal(chainInText("pay on Base")?.id, "base-sepolia");
  assert.equal(chainInText("send to our Arc testnet address")?.id, "arc-testnet");
  assert.equal(chainInText("the baseline invoice for search engines"), null);
  assert.equal(chainInText("Pay on Stellar"), null);
});

test("Circle's CONFIRMED and COMPLETE both mean delivered", () => {
  assert.equal(stageOf({ status: "complete", forwardState: "CONFIRMED" }), "forwarded");
  assert.equal(stageOf({ status: "complete", forwardState: "COMPLETE" }), "forwarded");
  assert.equal(stageOf({ status: "complete", forwardState: "FAILED" }), "forward_failed");
  assert.equal(stageOf({ status: "complete", forwardState: "PENDING" }), "attested");
  assert.equal(stageOf({ status: "pending_confirmations" }), "attesting");
});

test("a mint counts only USDC from the chain's own USDC contract to the supplier", () => {
  const c = chainById("unichain-sepolia")!;
  const acme = "0x95bF9a4775Fa676C9773f36A18a1d096b2F8Ffb5";
  const pad = (a: string) => `0x${"0".repeat(24)}${a.slice(2).toLowerCase()}`;
  const log = (address: string, to: string, amount: bigint) => ({ address, topics: [TRANSFER_TOPIC, pad("0x" + "1".repeat(40)), pad(to)], data: `0x${amount.toString(16)}` });
  assert.equal(usdcPaidTo(c, { status: "0x1", logs: [log(c.usdc, acme, 1_000_000n)] }, acme), 1_000_000n);
  assert.equal(usdcPaidTo(c, { status: "0x1", logs: [log("0x" + "9".repeat(40), acme, 1_000_000n)] }, acme), null, "fake token");
  assert.equal(usdcPaidTo(c, { status: "0x1", logs: [log(c.usdc, "0x" + "2".repeat(40), 1_000_000n)] }, acme), null, "someone else");
});
