// First-run setup for the desktop app: the API behind web/setup.html.
// The page picks "try it with sample invoices" or "my own rules", watches the
// steps tick off (keys, free test money, the vault, the sample supplier), and can
// connect an AI while it waits. Everything happens on this computer and on
// Stellar testnet; nothing here needs a terminal.
import { Keypair } from "@stellar/stellar-sdk";
import { AiError, listModels, pickModel, providerById, PROVIDERS } from "../ai/providers.ts";
import { cleanKey, loadAi, publicAi, saveAi } from "../ai/settings.ts";
import { checkRules, FIELD_ORDER, RULE_FIELDS } from "../human/changes.ts";
import { loadConfig, storeEncrypted, storeName } from "../config.ts";
import { DEMO_RULES, runSetup, SETUP_STEPS, type SetupStep } from "../ops/setup.ts";
import { readState } from "../ops/state.ts";
import { fromUnits } from "../stellar/codec.ts";
import { friendlyError } from "../stellar/errors.ts";
import { StellarClient } from "../stellar/tx.ts";
import { Vault } from "../stellar/vault.ts";
import { HttpError, errorReply, reply, type Reply } from "./server.ts";

type StepState = "todo" | "doing" | "done" | "skipped";
type Mode = "demo" | "business";

interface Job {
  state: "idle" | "running" | "failed" | "done";
  mode: Mode;
  steps: Record<SetupStep, StepState>;
  log: string[];
  error: string | null;
  /** Seconds left in the cooling-off countdown, while it runs. */
  waitLeft: number | null;
  startedAt: string | null;
}

export interface FirstRun {
  handle(method: string, url: URL, body: Record<string, unknown>): Promise<Reply>;
}

/** True when this computer has a finished Warden: keys, a vault, its suppliers step done. */
export function isReady(): boolean {
  try {
    const cfg = loadConfig("setup");
    const s = readState(cfg.dataDir, cfg.networkPassphrase);
    return Boolean(s.vault && s.steps.suppliersApplied && cfg.secrets.agent && cfg.secrets.human);
  } catch {
    return false;
  }
}

/** Testnet is wiped every few months; then the saved vault is gone and setup must make a new one. */
export async function vaultGone(): Promise<boolean> {
  const cfg = loadConfig("setup");
  const s = readState(cfg.dataDir, cfg.networkPassphrase);
  if (!s.vault) return false;
  try {
    await new Vault(new StellarClient(cfg), s.vault.id, Keypair.fromSecret(cfg.secrets.agent).publicKey(), cfg.usdcSac).timelockSecs();
    return false;
  } catch (e) {
    return /not found|MissingValue|does not exist|NonExistent/i.test((e as Error).message);
  }
}

const freshSteps = (): Record<SetupStep, StepState> => Object.fromEntries(SETUP_STEPS.map((s) => [s.id, "todo"])) as Record<SetupStep, StepState>;

export function createFirstRun(opts: { onReady: () => Promise<void>; reset?: boolean }): FirstRun {
  const job: Job = { state: "idle", mode: "demo", steps: freshSteps(), log: [], error: null, waitLeft: null, startedAt: null };
  let reset = opts.reset === true;
  const aiLog: number[] = [];

  const view = () => {
    const dataDir = loadConfig("setup").dataDir;
    return {
      ready: isReady() && !reset,
      reset,
      job: { ...job, log: job.log.slice(-60) },
      steps: SETUP_STEPS.filter((s) => job.mode === "demo" || !s.demoOnly).map((s) => ({ id: s.id, title: s.title, state: job.steps[s.id] })),
      defaults: Object.fromEntries(FIELD_ORDER.map((f) => [f, { label: RULE_FIELDS[f].label, help: RULE_FIELDS[f].help, value: fromUnits(DEMO_RULES[f]) }])),
      ai: publicAi(loadAi(dataDir)),
      store: { name: storeName(), encrypted: storeEncrypted() },
      providers: PROVIDERS.map(({ id, name, keyUrl, keyHint, note }) => ({ id, name, keyUrl, keyHint, note: note ?? null })),
    };
  };

  function start(body: Record<string, unknown>) {
    if (job.state === "running") throw new HttpError(409, "Setup is already running.");
    const mode: Mode = body.mode === "business" ? "business" : "demo";
    let rules = DEMO_RULES;
    if (mode === "business") {
      const c = checkRules(DEMO_RULES, (body.rules ?? {}) as Record<string, string>);
      if (!c.ok) throw new HttpError(400, c.errors.join(" "), { error: c.errors.join(" "), errors: c.errors });
      rules = c.draft;
    }
    Object.assign(job, { state: "running", mode, steps: freshSteps(), log: [], error: null, waitLeft: null, startedAt: new Date().toISOString() });
    if (mode === "business") for (const s of SETUP_STEPS) if (s.demoOnly) job.steps[s.id] = "skipped";
    let current: SetupStep | null = null;
    void runSetup({
      mode,
      rules,
      redeploy: reset,
      report: {
        step: (id) => {
          if (current) job.steps[current] = "done";
          current = id;
          job.steps[id] = "doing";
          job.waitLeft = null;
        },
        info: (text) => {
          job.log.push(text);
          if (job.log.length > 200) job.log.shift();
        },
        wait: (left) => (job.waitLeft = left),
      },
    }).then(
      () => {
        if (current) job.steps[current] = "done";
        for (const s of SETUP_STEPS) if (job.steps[s.id] === "todo") job.steps[s.id] = "skipped";
        job.state = "done";
        job.waitLeft = null;
        reset = false;
      },
      (e: unknown) => {
        job.state = "failed";
        job.error = friendlyError(e);
        job.waitLeft = null;
      },
    );
  }

  async function connectAi(body: Record<string, unknown>) {
    const p = typeof body.provider === "string" ? providerById(body.provider) : undefined;
    if (!p) throw new HttpError(400, "Pick an AI provider.");
    const key = cleanKey(body.key);
    if (!key) throw new HttpError(400, "That doesn't look like an API key. Paste the whole key, with no spaces in it.");
    const now = Date.now();
    while (aiLog.length && now - (aiLog[0] as number) > 60_000) aiLog.shift();
    if (aiLog.length >= 12) throw new HttpError(429, "That's 12 tries this minute. Wait a moment and try again.");
    aiLog.push(now);
    const models = await listModels(p.id, key).catch((e: unknown) => {
      throw e instanceof AiError ? new HttpError(502, e.message) : e;
    });
    if (!models.length) throw new HttpError(400, `${p.name} accepted the key, but it offers no chat models Warden can use.`);
    saveAi(loadConfig("setup").dataDir, { provider: p.id, model: pickModel(p.id, models) as string, key });
    return view();
  }

  return {
    async handle(method, url, body) {
      try {
        const route = `${method} ${url.pathname}`;
        if (route === "GET /api/setup") return reply(200, view());
        if (route === "POST /api/setup/start") {
          start(body);
          return reply(200, view());
        }
        if (route === "POST /api/setup/ai") return reply(200, await connectAi(body));
        if (route === "POST /api/setup/finish") {
          if (!isReady() || reset) throw new HttpError(409, "Setup hasn't finished yet.");
          await opts.onReady();
          return reply(200, { ok: true });
        }
        throw new HttpError(404, "No such setup route");
      } catch (e) {
        return errorReply(e);
      }
    },
  };
}
