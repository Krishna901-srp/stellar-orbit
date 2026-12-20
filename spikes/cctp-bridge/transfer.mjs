// Real testnet CCTP V2 transfer Stellar -> EVM (Base Sepolia or Arc testnet).
//   node transfer.mjs --to base|arc --mode forward|manual --amount 1 [--recipient 0x...]
// forward: Circle Forwarding Service mints on the destination (no EVM gas or key needed).
// manual : we fetch the attestation and call receiveMessage on the destination ourselves (needs EVM gas).
// Writes a JSON record to runs/.
import fs from "node:fs";
import path from "node:path";
import {
  EVM, FORWARD_HOOK, IRIS, Keypair, STELLAR, evmClients, evmToBytes32, loadEnv, pollIris,
  stellarBurn, toStellarUnits, usdcBalance, ERC20, MT_ABI,
} from "./lib.mjs";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const dest = arg("to", "base");
const mode = arg("mode", "forward");
const amountStr = arg("amount", "1");
const finality = Number(arg("finality", "1000"));
const env = loadEnv();
if (!EVM[dest]) throw new Error("--to must be base or arc");
if (!env.CCTP_SPIKE_SECRET) throw new Error("run `node setup.mjs` first");
const kp = Keypair.fromSecret(env.CCTP_SPIKE_SECRET);
const recipient = arg("recipient", env.EVM_ADDRESS);
const { cfg, pub, wallet } = evmClients(dest, mode === "manual" ? env.EVM_PRIVATE_KEY : undefined);
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

// Amounts. Stellar units are 7-dec; CCTP message is 6-dec. Keep amounts multiples of 10 (no dust).
const amount = toStellarUnits(amountStr);
let maxFee = 0n;
const feeRes = await (await fetch(`${IRIS}/v2/burn/USDC/fees/${STELLAR.domain}/${cfg.domain}${mode === "forward" ? "?forward=true" : ""}`)).json();
const fee = feeRes.find((f) => f.finalityThreshold === finality) ?? feeRes[0];
const protocolFee6 = BigInt(Math.ceil((Number(amount / 10n) * fee.minimumFee) / 10_000));
const forwardFee6 = mode === "forward" ? BigInt(fee.forwardFee[arg("feeLevel", "med")]) : 0n; // Circle keeps the whole max_fee (no refund), so use "med"
maxFee = (protocolFee6 + forwardFee6) * 10n; // -> 7-dec local units (TMM converts to 6-dec)
log(`fees quote: ${JSON.stringify(fee)} -> max_fee ${maxFee} (7-dec)`);

const usdcBefore = await usdcBalance(kp.publicKey());
const evmBefore = await pub.readContract({ address: cfg.usdc, abi: ERC20, functionName: "balanceOf", args: [recipient] });
log(`Stellar ${kp.publicKey()} USDC=${usdcBefore}; ${dest} recipient ${recipient} USDC(6dec)=${evmBefore}`);

const t0 = Date.now();
log(`burning ${amountStr} USDC on Stellar -> domain ${cfg.domain} (${dest}), mode=${mode}, finality=${finality}`);
const { approve, burn, method } = await stellarBurn(kp, {
  amount, destDomain: cfg.domain, mintRecipient32: evmToBytes32(recipient), maxFee, finality,
  hookHex: mode === "forward" ? FORWARD_HOOK : undefined,
});
const tBurn = Date.now();
log(`approve tx ${approve.hash}`);
log(`${method} tx ${burn.hash} (ledger ${burn.ledger}) ${STELLAR.explorerTx(burn.hash)}`);

let msg, mintHash;
if (mode === "forward") {
  msg = await pollIris(STELLAR.domain, burn.hash, {
    until: (m) => m.forwardTxHash || ["CONFIRMED", "COMPLETE", "FAILED"].includes(m.forwardState), log,
  });
  mintHash = msg.forwardTxHash;
  if (msg.forwardState === "FAILED") log("FORWARD FAILED", JSON.stringify(msg).slice(0, 800));
} else {
  msg = await pollIris(STELLAR.domain, burn.hash, { log });
  const tAtt = Date.now();
  log(`attestation ready after ${((tAtt - tBurn) / 1000).toFixed(0)}s; calling receiveMessage on ${dest}`);
  mintHash = await wallet.writeContract({ address: cfg.messageTransmitter, abi: MT_ABI, functionName: "receiveMessage", args: [msg.message, msg.attestation] });
}
const tAttest = Date.now();
if (mintHash) {
  const rcpt = await pub.waitForTransactionReceipt({ hash: mintHash, timeout: 300_000 });
  log(`mint tx ${mintHash} status=${rcpt.status} block=${rcpt.blockNumber} ${cfg.explorerTx(mintHash)}`);
}
const tEnd = Date.now();
const evmAfter = await pub.readContract({ address: cfg.usdc, abi: ERC20, functionName: "balanceOf", args: [recipient] });
const usdcAfter = await usdcBalance(kp.publicKey());
log(`Stellar USDC ${usdcBefore} -> ${usdcAfter}; ${dest} USDC(6dec) ${evmBefore} -> ${evmAfter} (+${evmAfter - evmBefore})`);
const record = {
  date: new Date().toISOString(), dest, mode, finality, amount: amountStr, maxFee7: maxFee.toString(), feeQuote: fee,
  stellar: { account: kp.publicKey(), approveTx: approve.hash, burnTx: burn.hash, method, link: STELLAR.explorerTx(burn.hash) },
  evm: { recipient, mintTx: mintHash ?? null, link: mintHash ? cfg.explorerTx(mintHash) : null, received6: (evmAfter - evmBefore).toString() },
  iris: { status: msg.status, forwardState: msg.forwardState ?? null, eventNonce: msg.eventNonce, decoded: msg.decodedMessage ?? null },
  timingsSec: { burn: (tBurn - t0) / 1000, burnToAttestOrForward: (tAttest - tBurn) / 1000, endToEnd: (tEnd - t0) / 1000 },
};
fs.mkdirSync(path.join(import.meta.dirname ?? ".", "runs"), { recursive: true });
const out = path.join(import.meta.dirname ?? ".", "runs", `${record.date.replace(/[:.]/g, "-")}-${dest}-${mode}.json`);
fs.writeFileSync(out, JSON.stringify(record, null, 2));
log(`end-to-end ${record.timingsSec.endToEnd}s; record -> ${out}`);
