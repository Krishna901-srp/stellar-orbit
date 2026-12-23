// Replace the AI's key, e.g. after a leak. The contract drops the old key at once.
// The new key is saved before the vault learns it, so a crash at any point never
// loses it: running again finishes the job.
import { Keypair } from "@stellar/stellar-sdk";
import { readEnvValue, setEnvValue } from "../ops/state.ts";
import type { Vault } from "../stellar/vault.ts";
import type { Owner } from "./owner.ts";

const NEXT = "AGENT_SECRET_NEXT";

export async function rotateAgent(d: {
  envFile: string;
  vault: Pick<Vault, "agent">;
  owner: Pick<Owner, "replaceAgent">;
  /** Give the new account test XLM for fees. */
  fund: (address: string) => Promise<void>;
}): Promise<{ oldAddress: string; newAddress: string; url: string | null }> {
  const old = readEnvValue("AGENT_SECRET", d.envFile);
  if (!old) throw new Error("AGENT_SECRET is not in .env, so it can't be replaced here.");
  const saved = readEnvValue(NEXT, d.envFile);
  const next = saved ? Keypair.fromSecret(saved) : Keypair.random();
  if (!saved) setEnvValue(NEXT, next.secret(), d.envFile);
  const newAddress = next.publicKey();

  let url: string | null = null;
  if ((await d.vault.agent()) !== newAddress) {
    await d.fund(newAddress);
    url = (await d.owner.replaceAgent(newAddress, "cli")).url;
    if ((await d.vault.agent()) !== newAddress) throw new Error("The vault still lists the old AI key. Run this again.");
  }
  setEnvValue("AGENT_SECRET", next.secret(), d.envFile);
  if (readEnvValue("AGENT_PUBLIC", d.envFile)) setEnvValue("AGENT_PUBLIC", newAddress, d.envFile);
  setEnvValue(NEXT, null, d.envFile);
  return { oldAddress: Keypair.fromSecret(old).publicKey(), newAddress, url };
}
