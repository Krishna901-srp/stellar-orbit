// The chains Warden can pay suppliers on through Circle CCTP V2 with the
// Forwarding Service (Circle mints on the destination; we hold no EVM keys).
// Checked on 21 Dec 2026: each RPC answers with the chain id below and each
// USDC address is Circle's 6-decimal USDC. Every chain's Forwarding Service fee
// from Stellar was under the vault's 0.06 USDC max_fee (Arbitrum Sepolia, about
// 0.076, is left out for that reason).

export type EvmChain =
  | "eth-sepolia"
  | "avalanche-fuji"
  | "op-sepolia"
  | "base-sepolia"
  | "polygon-amoy"
  | "unichain-sepolia"
  | "arc-testnet";

export interface CctpChain {
  id: EvmChain;
  /** CCTP domain number. */
  domain: number;
  /** Full name, e.g. "Base Sepolia". */
  name: string;
  /** Short name for tight spaces, e.g. "Base". */
  short: string;
  chainId: number;
  rpcUrl: string;
  /** Circle's USDC on this chain. */
  usdc: string;
  /** Block explorer root, no trailing slash. */
  explorer: string;
  /** Explorer name for link text. */
  explorerName: string;
}

export const CCTP_CHAINS: readonly CctpChain[] = Object.freeze([
  { id: "base-sepolia", domain: 6, name: "Base Sepolia", short: "Base", chainId: 84532, rpcUrl: "https://sepolia.base.org", usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", explorer: "https://sepolia.basescan.org", explorerName: "Basescan" },
  { id: "eth-sepolia", domain: 0, name: "Ethereum Sepolia", short: "Ethereum", chainId: 11155111, rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com", usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", explorer: "https://sepolia.etherscan.io", explorerName: "Etherscan" },
  { id: "avalanche-fuji", domain: 1, name: "Avalanche Fuji", short: "Avalanche", chainId: 43113, rpcUrl: "https://api.avax-test.network/ext/bc/C/rpc", usdc: "0x5425890298aed601595a70AB815c96711a31Bc65", explorer: "https://testnet.snowtrace.io", explorerName: "Snowtrace" },
  { id: "op-sepolia", domain: 2, name: "OP Sepolia", short: "Optimism", chainId: 11155420, rpcUrl: "https://sepolia.optimism.io", usdc: "0x5fd84259d66Cd46123540766Be93DFE6D43130D7", explorer: "https://sepolia-optimism.etherscan.io", explorerName: "Etherscan" },
  { id: "polygon-amoy", domain: 7, name: "Polygon Amoy", short: "Polygon", chainId: 80002, rpcUrl: "https://polygon-amoy-bor-rpc.publicnode.com", usdc: "0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582", explorer: "https://amoy.polygonscan.com", explorerName: "Polygonscan" },
  { id: "unichain-sepolia", domain: 10, name: "Unichain Sepolia", short: "Unichain", chainId: 1301, rpcUrl: "https://sepolia.unichain.org", usdc: "0x31d0220469e10c4E71834a79b1f276d740d3768F", explorer: "https://sepolia.uniscan.xyz", explorerName: "Uniscan" },
  { id: "arc-testnet", domain: 26, name: "Arc testnet", short: "Arc", chainId: 5042002, rpcUrl: "https://arc-testnet.drpc.org", usdc: "0x3600000000000000000000000000000000000000", explorer: "https://testnet.arcscan.app", explorerName: "Arcscan" },
] as CctpChain[]);

export const DEFAULT_CCTP_CHAIN: EvmChain = "base-sepolia";

export function chainById(id: string): CctpChain | null {
  return CCTP_CHAINS.find((c) => c.id === id) ?? null;
}
export function chainByDomain(domain: number): CctpChain | null {
  return CCTP_CHAINS.find((c) => c.domain === domain) ?? null;
}
export const isEvmChain = (id: string): id is EvmChain => chainById(id) !== null;

/** Display name for a CCTP domain, honest about unknown ones. */
export const domainName = (domain: number) => chainByDomain(domain)?.name ?? `CCTP domain ${domain}`;

/** Find a chain named in free text ("pay on Polygon", "Arc testnet"). */
export function chainInText(text: string): CctpChain | null {
  const words: Array<[RegExp, EvmChain]> = [
    [/\bbase\b/i, "base-sepolia"],
    [/\b(ethereum|sepolia eth)\b/i, "eth-sepolia"],
    [/\b(avalanche|avax|fuji)\b/i, "avalanche-fuji"],
    [/\b(optimism|op sepolia)\b/i, "op-sepolia"],
    [/\b(polygon|amoy)\b/i, "polygon-amoy"],
    [/\bunichain\b/i, "unichain-sepolia"],
    [/\barc\b/i, "arc-testnet"],
  ];
  for (const [re, id] of words) if (re.test(text)) return chainById(id);
  return null;
}

export const evmTxUrl = (c: CctpChain, hash: string) => `${c.explorer}/tx/${hash}`;
export const evmAddressUrl = (c: CctpChain, address: string) => `${c.explorer}/address/${address}`;

/** keccak256("Transfer(address,address,uint256)") */
export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export interface Receipt {
  status?: string;
  blockNumber?: string;
  logs?: Array<{ address: string; topics: string[]; data?: string }>;
}

/** USDC (6-decimal units) sent to `to` in this receipt by the chain's USDC contract; null if none. */
export function usdcPaidTo(c: CctpChain, rc: Receipt, to: string): bigint | null {
  const want = to.toLowerCase().replace(/^0x/, "");
  let sum: bigint | null = null;
  for (const l of rc.logs ?? []) {
    if (l.address.toLowerCase() !== c.usdc.toLowerCase() || l.topics[0] !== TRANSFER_TOPIC) continue;
    if (!(l.topics[2] ?? "").toLowerCase().endsWith(want)) continue;
    sum = (sum ?? 0n) + BigInt(l.data && l.data !== "0x" ? l.data : "0x0");
  }
  return sum;
}

export async function getReceipt(c: CctpChain, hash: string, rpcUrl = c.rpcUrl): Promise<Receipt | null> {
  let last: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [hash] }),
        signal: AbortSignal.timeout(20_000),
      });
      const j = (await r.json()) as { result?: Receipt | null };
      return j.result ?? null;
    } catch (e) {
      last = e;
      await new Promise((res) => setTimeout(res, 1000 * (i + 1)));
    }
  }
  throw new Error(`Could not reach ${c.name} (${new URL(rpcUrl).host}): ${(last as Error)?.message ?? last}`);
}
