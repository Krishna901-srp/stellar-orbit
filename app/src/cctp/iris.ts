// Follow a cross-chain payment through Circle: the vault's `pay` burned USDC on
// Stellar; Circle attests it, and the Forwarding Service mints on Base Sepolia.
// Port of spikes/cctp-bridge/lib.mjs pollIris (proven on testnet, ≈12 s).
import { sleep } from "../stellar/tx.ts";

export type CctpStage = "attesting" | "attested" | "forwarded" | "forward_failed" | "timeout";

export interface IrisResult {
  stage: CctpStage;
  status: string | null;
  forwardState: string | null;
  /** Base Sepolia transaction that minted the USDC to the supplier. */
  mintTxHash: string | null;
  seconds: number;
}

interface IrisMessage {
  status?: string;
  forwardState?: string;
  forwardTxHash?: string;
}

const STELLAR_DOMAIN = 27;

export async function trackCctp(
  irisUrl: string,
  burnTxHash: string,
  opts: { timeoutMs?: number; everyMs?: number; onUpdate?: (stage: CctpStage, seconds: number) => void } = {},
): Promise<IrisResult> {
  const { timeoutMs = 5 * 60_000, everyMs = 5000, onUpdate } = opts;
  const t0 = Date.now();
  let last: CctpStage | null = null;
  let m: IrisMessage | undefined;
  const secs = () => Math.round((Date.now() - t0) / 1000);
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`${irisUrl}/v2/messages/${STELLAR_DOMAIN}?transactionHash=${burnTxHash}`);
      if (r.status === 429) {
        // Circle locks out clients that poll too fast; back off for its 5-minute window.
        await sleep(Math.min(5 * 60_000, Math.max(0, timeoutMs - (Date.now() - t0))));
        continue;
      }
      if (r.ok) {
        m = ((await r.json()) as { messages?: IrisMessage[] }).messages?.[0];
        if (m) {
          const stage: CctpStage =
            m.forwardState === "CONFIRMED" ? "forwarded" : m.forwardState === "FAILED" ? "forward_failed" : m.status === "complete" ? "attested" : "attesting";
          if (stage !== last) onUpdate?.(stage, secs());
          last = stage;
          if (stage === "forwarded" || stage === "forward_failed") {
            return { stage, status: m.status ?? null, forwardState: m.forwardState ?? null, mintTxHash: m.forwardTxHash ?? null, seconds: secs() };
          }
        }
      }
    } catch {
      // network blip: keep polling
    }
    await sleep(everyMs);
  }
  return { stage: "timeout", status: m?.status ?? null, forwardState: m?.forwardState ?? null, mintTxHash: m?.forwardTxHash ?? null, seconds: secs() };
}
