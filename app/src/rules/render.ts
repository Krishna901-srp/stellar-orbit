// Rules → plain English, from values read off the chain only (never from a
// local draft), so what the owner reads is what the vault enforces.
import type { Rules } from "../agent/types.ts";
import { formatDuration, ruleSentence, type RuleId } from "../stellar/errors.ts";

export interface RuleLine {
  id: RuleId;
  text: string;
}

const ORDER: RuleId[] = ["allowlist", "cooling_off", "duplicate", "per_tx_cap", "daily_limit", "min_reserve", "approval"];

export function renderRules(rules: Rules, timelockSecs: number, opts: { paused?: boolean } = {}): RuleLine[] {
  const ids = opts.paused ? (["paused", ...ORDER] as RuleId[]) : ORDER;
  return ids.map((id) => ({ id, text: ruleSentence(id, rules, timelockSecs) }));
}

export function renderPending(pending: { rules: Rules; eta: number } | null, timelockSecs: number, nowSecs = Math.floor(Date.now() / 1000)): string | null {
  if (!pending) return null;
  const left = pending.eta - nowSecs;
  const when = left > 0 ? `in ${formatDuration(Math.max(1, left))}` : "now (run: npm run rules -- --apply)";
  const lines = renderRules(pending.rules, timelockSecs).filter((l) => ["per_tx_cap", "daily_limit", "min_reserve", "approval"].includes(l.id));
  return `Waiting to take effect ${when}:\n${lines.map((l) => `  - ${l.text}`).join("\n")}`;
}
