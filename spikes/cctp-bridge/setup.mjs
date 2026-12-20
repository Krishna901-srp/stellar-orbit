// One-time setup for the spike (testnet only):
//  - creates a dedicated Stellar spike account (Friendbot) -> .env CCTP_SPIKE_PUBLIC/SECRET
//  - creates an EVM testnet key -> .env EVM_PRIVATE_KEY/EVM_ADDRESS
//  - adds a USDC trustline and swaps XLM -> testnet USDC on the testnet DEX/AMM (no human faucet needed)
// Usage: node setup.mjs [targetUsdc=20]
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Keypair, Operation, USDC_ASSET, Asset, appendEnv, classicTx, loadEnv, usdcBalance, horizon } from "./lib.mjs";

const target = Number(process.argv[2] ?? 20);
let env = loadEnv();

if (!env.CCTP_SPIKE_SECRET) {
  const kp = Keypair.random();
  appendEnv({ CCTP_SPIKE_PUBLIC: kp.publicKey(), CCTP_SPIKE_SECRET: kp.secret() }, "cctp-bridge spike Stellar testnet account");
  console.log("created spike Stellar account", kp.publicKey());
}
if (!env.EVM_PRIVATE_KEY) {
  const pk = generatePrivateKey();
  appendEnv({ EVM_PRIVATE_KEY: pk, EVM_ADDRESS: privateKeyToAccount(pk).address }, "cctp-bridge EVM testnet key (testnet only)");
  console.log("created EVM testnet key, address", privateKeyToAccount(pk).address);
}
env = loadEnv();
const kp = Keypair.fromSecret(env.CCTP_SPIKE_SECRET);
const me = kp.publicKey();

let bal = await usdcBalance(me);
if (bal === undefined) {
  const r = await fetch(`https://friendbot.stellar.org/?addr=${me}`);
  console.log("friendbot:", r.status);
  bal = await usdcBalance(me);
}
if (bal === null) {
  const h = await classicTx(kp, [Operation.changeTrust({ asset: USDC_ASSET })]);
  console.log("USDC trustline tx:", h);
  bal = "0";
}
if (Number(bal) < target) {
  const need = (target - Number(bal)) * 1.05;
  const paths = await horizon.strictReceivePaths([Asset.native()], USDC_ASSET, need.toFixed(7)).call();
  const best = paths.records[0];
  if (!best) throw new Error("no XLM->USDC path on testnet");
  const sendMax = (Number(best.source_amount) * 1.02).toFixed(7);
  const h = await classicTx(kp, [Operation.pathPaymentStrictReceive({
    sendAsset: Asset.native(), sendMax, destination: me, destAsset: USDC_ASSET, destAmount: need.toFixed(7),
    path: best.path.map((p) => (p.asset_type === "native" ? Asset.native() : new Asset(p.asset_code, p.asset_issuer))),
  })]);
  console.log(`swapped <=${sendMax} XLM -> ${need.toFixed(7)} USDC, tx: ${h}`);
}
console.log("Stellar spike account:", me, "USDC:", await usdcBalance(me));
console.log("EVM address:", loadEnv().EVM_ADDRESS);
