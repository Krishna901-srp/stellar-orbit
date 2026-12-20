// Return trip EVM -> Stellar (CCTP V2), testnet.
//   node return.mjs --from arc|base --amount 1 [--recipient G...|C...]
// EVM side: approve + depositForBurnWithHook(mintRecipient = destinationCaller = Stellar CctpForwarder,
//   hookData = forwardRecipient strkey). Stellar side: we call CctpForwarder.mint_and_forward(message, attestation).
// G/M recipients need a USDC trustline; C (contract) recipients do not.
import fs from "node:fs";
import path from "node:path";
import { xdr } from "@stellar/stellar-sdk";
import {
  ERC20, Keypair, STELLAR, StrKey, TM_ABI, contractToBytes32, evmClients, loadEnv, pollIris, sorobanInvoke, usdcBalance,
} from "./lib.mjs";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const from = arg("from", "arc");
const amount6 = BigInt(Math.round(Number(arg("amount", "1")) * 1e6));
const finality = Number(arg("finality", "2000"));
const env = loadEnv();
const kp = Keypair.fromSecret(env.CCTP_SPIKE_SECRET);
const recipient = arg("recipient", kp.publicKey());
const { cfg, pub, wallet } = evmClients(from, env.EVM_PRIVATE_KEY);
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

// Hook data for CctpForwarder: 24 zero bytes | u32 version 0 | u32 len | strkey utf8
function forwarderHook(strkey) {
  if (!(StrKey.isValidEd25519PublicKey(strkey) || StrKey.isValidContract(strkey) || StrKey.isValidMed25519PublicKey(strkey))) throw new Error("bad strkey");
  const r = Buffer.from(strkey, "utf8");
  const h = Buffer.alloc(32 + r.length);
  h.writeUInt32BE(0, 24); h.writeUInt32BE(r.length, 28); r.copy(h, 32);
  return `0x${h.toString("hex")}`;
}
const forwarder32 = `0x${contractToBytes32(STELLAR.cctpForwarder).toString("hex")}`;

const feeRes = await (await fetch(`https://iris-api-sandbox.circle.com/v2/burn/USDC/fees/${cfg.domain}/${STELLAR.domain}`)).json();
const fee = feeRes.find((f) => f.finalityThreshold === finality) ?? feeRes[0];
const maxFee = BigInt(Math.ceil((Number(amount6) * fee.minimumFee) / 10_000));
log(`fee quote ${JSON.stringify(fee)} -> maxFee ${maxFee} (6-dec)`);

const sBefore = await usdcBalance(StrKey.isValidContract(recipient) ? kp.publicKey() : recipient);
const t0 = Date.now();
const approveHash = await wallet.writeContract({ address: cfg.usdc, abi: ERC20, functionName: "approve", args: [cfg.tokenMessenger, amount6] });
await pub.waitForTransactionReceipt({ hash: approveHash });
log(`${from} approve ${approveHash}`);
const burnHash = await wallet.writeContract({
  address: cfg.tokenMessenger, abi: TM_ABI, functionName: "depositForBurnWithHook",
  args: [amount6, STELLAR.domain, forwarder32, cfg.usdc, forwarder32, maxFee, finality, forwarderHook(recipient)],
});
const rc = await pub.waitForTransactionReceipt({ hash: burnHash });
const tBurn = Date.now();
log(`${from} depositForBurnWithHook ${burnHash} status=${rc.status} ${cfg.explorerTx(burnHash)}`);

const msg = await pollIris(cfg.domain, burnHash, { log });
const tAtt = Date.now();
log(`attestation after ${((tAtt - tBurn) / 1000).toFixed(0)}s; calling mint_and_forward on Stellar`);
const mint = await sorobanInvoke(kp, STELLAR.cctpForwarder, "mint_and_forward", [
  xdr.ScVal.scvBytes(Buffer.from(msg.message.slice(2), "hex")),
  xdr.ScVal.scvBytes(Buffer.from(msg.attestation.slice(2), "hex")),
]);
const tEnd = Date.now();
log(`Stellar mint_and_forward ${mint.hash} ${STELLAR.explorerTx(mint.hash)}`);
const sAfter = await usdcBalance(StrKey.isValidContract(recipient) ? kp.publicKey() : recipient);
log(`recipient ${recipient} USDC ${sBefore} -> ${sAfter}`);
const rec = {
  date: new Date().toISOString(), from, amount6: amount6.toString(), finality, recipient, feeQuote: fee,
  evm: { approveTx: approveHash, burnTx: burnHash, link: cfg.explorerTx(burnHash) },
  stellar: { mintAndForwardTx: mint.hash, link: STELLAR.explorerTx(mint.hash), before: sBefore, after: sAfter },
  timingsSec: { burn: (tBurn - t0) / 1000, attestation: (tAtt - tBurn) / 1000, endToEnd: (tEnd - t0) / 1000 },
};
const out = path.join(import.meta.dirname, "runs", `${rec.date.replace(/[:.]/g, "-")}-${from}-to-stellar.json`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(rec, null, 2));
log(`end-to-end ${rec.timingsSec.endToEnd}s; record -> ${out}`);
