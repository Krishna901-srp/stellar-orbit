// Dump the on-chain contract spec (function signatures + docs + errors) of Stellar testnet contracts.
// Usage: node inspect.mjs <CONTRACT_ID> [...]
import { contract } from "@stellar/stellar-sdk";
const G = (o, k) => (typeof o[k] === "function" ? o[k]() : o[k]);
const rpcUrl = "https://soroban-testnet.stellar.org";
const t = (ty) => { const n = ty.type.replace("scSpecType", "");
  if (n === "Udt") return ty.udt.name.toString();
  if (n === "BytesN") return `BytesN<${ty.bytesN.n}>`;
  if (n === "Option") return `Option<${t(ty.option.valueType)}>`;
  if (n === "Vec") return `Vec<${t(ty.vec.elementType)}>`;
  if (n === "Result") return `Result<${t(ty.result.okType)},${t(ty.result.errorType)}>`;
  if (n === "Map") return `Map<${t(ty.map.keyType)},${t(ty.map.valueType)}>`;
  return n; };
for (const id of process.argv.slice(2)) {
  const c = await contract.Client.from({ contractId: id, rpcUrl, networkPassphrase: "Test SDF Network ; September 2015" });
  console.log("=== " + id);
  for (const f of c.spec.funcs()) {
    const ins = G(f,"inputs").map((i) => `${G(i,"name").toString()}: ${t(G(i,"type"))}`);
    console.log(`${G(f,"name").toString()}(${ins.join(", ")}) -> ${G(f,"outputs").map(t).join(",")}`);
    const doc = G(f,"doc").toString(); if (doc) console.log("    /// " + doc.replace(/\n/g, " | ").slice(0, 2000));
  }
}
