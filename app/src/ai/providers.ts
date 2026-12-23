// Bring-your-own-key AI connection. The owner picks a provider and pastes a key.
// Requests go only to that provider's own fixed address (there is no custom URL,
// so a pasted key can never be sent anywhere else). Anthropic goes through its
// official SDK; the others through their documented HTTP APIs.
// The AI only ever returns text and a JSON draft. It holds no Stellar key and
// cannot change anything: app/src/ai/assistant.ts checks every draft, and the
// owner confirms each change with a button.
import Anthropic from "@anthropic-ai/sdk";

export type ProviderId = "anthropic" | "openai" | "gemini" | "deepseek" | "mistral" | "xai" | "groq" | "openrouter";
type Kind = "anthropic" | "openai" | "gemini";

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  kind: Kind;
  baseUrl: string;
  /** Where the owner creates a key. */
  keyUrl: string;
  /** What a key starts with, shown as the input's placeholder. */
  keyHint: string;
  /** OpenAI-style "json_schema" response format; the rest get "json_object" and a strict check here. */
  jsonSchema?: boolean;
  /** Preferred models, best first; the first one the account can use is picked. */
  prefer: RegExp[];
  note?: string;
}

export const PROVIDERS: readonly ProviderInfo[] = Object.freeze([
  { id: "anthropic", name: "Anthropic (Claude)", kind: "anthropic", baseUrl: "https://api.anthropic.com", keyUrl: "https://console.anthropic.com/settings/keys", keyHint: "sk-ant-…", prefer: [/^claude-opus-5-6$/, /^claude-opus-5/, /^claude-sonnet-5/, /^claude-/] },
  { id: "openai", name: "OpenAI (GPT)", kind: "openai", baseUrl: "https://api.openai.com/v1", keyUrl: "https://platform.openai.com/api-keys", keyHint: "sk-…", jsonSchema: true, prefer: [/^gpt-5(\.\d+)?$/, /^gpt-5/, /^gpt-4\.1$/, /^gpt-4o$/, /^gpt-/] },
  { id: "gemini", name: "Google Gemini", kind: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", keyUrl: "https://aistudio.google.com/apikey", keyHint: "AIza…", prefer: [/^gemini-[\d.]+-pro$/, /^gemini-[\d.]+-flash$/, /^gemini-.*pro/, /^gemini-/] },
  { id: "deepseek", name: "DeepSeek", kind: "openai", baseUrl: "https://api.deepseek.com", keyUrl: "https://platform.deepseek.com/api_keys", keyHint: "sk-…", prefer: [/^deepseek-chat$/, /^deepseek-/] },
  { id: "mistral", name: "Mistral", kind: "openai", baseUrl: "https://api.mistral.ai/v1", keyUrl: "https://console.mistral.ai/api-keys", keyHint: "your Mistral key", prefer: [/^mistral-large-latest$/, /^mistral-medium-latest$/, /^mistral-/] },
  { id: "xai", name: "xAI (Grok)", kind: "openai", baseUrl: "https://api.x.ai/v1", keyUrl: "https://console.x.ai", keyHint: "xai-…", prefer: [/^grok-\d+$/, /^grok-/] },
  { id: "groq", name: "Groq", kind: "openai", baseUrl: "https://api.groq.com/openai/v1", keyUrl: "https://console.groq.com/keys", keyHint: "gsk_…", prefer: [/llama-3\.3-70b/, /llama/, /./] },
  { id: "openrouter", name: "OpenRouter (many models)", kind: "openai", baseUrl: "https://openrouter.ai/api/v1", keyUrl: "https://openrouter.ai/keys", keyHint: "sk-or-…", prefer: [/^anthropic\/claude-opus/, /^openai\/gpt-5/, /^google\/gemini/, /./], note: "One key for models from many companies, such as Llama, Qwen and Cohere." },
]);

export const providerById = (id: string): ProviderInfo | undefined => PROVIDERS.find((p) => p.id === id);

export interface AiCall {
  provider: ProviderId;
  key: string;
  model: string;
}
export interface Turn {
  role: "user" | "assistant";
  text: string;
}
/** Tests pass a fake fetch; the app always uses the real one. */
export interface Deps {
  fetch?: typeof fetch;
}

/** A problem worth showing to the owner, in plain words, never containing the key. */
export class AiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiError";
  }
}

export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
const TIMEOUT_MS = 60_000;
const MAX_REPLY_BYTES = 1_000_000;
/** Models that are not for chat (speech, pictures, embeddings and the like). */
const NOT_CHAT = /embed|tts|whisper|dall-e|image|audio|realtime|moderation|transcri|speech|rerank|guard|search|computer-use|vision-preview|aqa|veo|imagen|lyria/i;

const scrub = (s: string, key: string) => (key.length >= 8 ? s.split(key).join("[key]") : s).slice(0, 300);

function statusError(p: ProviderInfo, status: number, detail: string): AiError {
  if (status === 401 || status === 403) return new AiError(`${p.name} refused this key. Check that you copied all of it, and that it is still active.`);
  if (status === 402 || status === 429) return new AiError(`${p.name} says this key is out of credit or sending too many requests. Check your account with ${p.name}, then try again.`);
  if (status === 404) return new AiError(`${p.name} doesn't know that model for this key. Pick another model in Settings.`);
  return new AiError(`${p.name} answered with an error (${status})${detail ? `: ${detail}` : ""}.`);
}

async function getJson(p: ProviderInfo, key: string, url: string, init: RequestInit, deps: Deps): Promise<unknown> {
  const f = deps.fetch ?? fetch;
  let res: Response;
  try {
    res = await f(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
  } catch (e) {
    const name = (e as Error)?.name;
    throw new AiError(name === "TimeoutError" ? `${p.name} took too long to answer. Try again.` : `Could not reach ${p.name}. Check the internet connection and try again.`);
  }
  const text = await res.text();
  if (text.length > MAX_REPLY_BYTES) throw new AiError(`${p.name} sent an unexpectedly large answer.`);
  if (!res.ok) {
    let detail = "";
    try {
      const j = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
      detail = typeof j.error === "string" ? j.error : (j.error?.message ?? j.message ?? "");
    } catch {
      /* not JSON */
    }
    throw statusError(p, res.status, scrub(detail, key));
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AiError(`${p.name} sent an answer Warden could not read.`);
  }
}

function anthropicClient(key: string, deps: Deps): Anthropic {
  return new Anthropic({ apiKey: key, maxRetries: 1, timeout: TIMEOUT_MS, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
}

function anthropicError(p: ProviderInfo, e: unknown, key: string): AiError {
  if (e instanceof AiError) return e;
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return statusError(p, 401, "");
  if (e instanceof Anthropic.NotFoundError) return statusError(p, 404, "");
  if (e instanceof Anthropic.RateLimitError) return statusError(p, 429, "");
  if (e instanceof Anthropic.APIConnectionTimeoutError) return new AiError(`${p.name} took too long to answer. Try again.`);
  if (e instanceof Anthropic.APIConnectionError) return new AiError(`Could not reach ${p.name}. Check the internet connection and try again.`);
  if (e instanceof Anthropic.APIError) return statusError(p, e.status ?? 0, scrub(e.message, key));
  return new AiError(`${p.name}: ${scrub((e as Error)?.message ?? String(e), key)}`);
}

/** The chat models this key can use, sorted. Also proves the key works. */
export async function listModels(providerId: ProviderId, key: string, deps: Deps = {}): Promise<string[]> {
  const p = providerById(providerId);
  if (!p) throw new AiError("Unknown AI provider.");
  let ids: string[];
  if (p.kind === "anthropic") {
    try {
      ids = [];
      for await (const m of anthropicClient(key, deps).models.list({ limit: 100 })) ids.push(m.id);
    } catch (e) {
      throw anthropicError(p, e, key);
    }
  } else if (p.kind === "gemini") {
    const j = (await getJson(p, key, `${p.baseUrl}/models?pageSize=1000`, { headers: { "x-goog-api-key": key } }, deps)) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    ids = (j.models ?? []).filter((m) => m.supportedGenerationMethods?.includes("generateContent")).map((m) => String(m.name ?? "").replace(/^models\//, ""));
  } else {
    const j = (await getJson(p, key, `${p.baseUrl}/models`, { headers: { Authorization: `Bearer ${key}` } }, deps)) as { data?: Array<{ id?: string }> };
    ids = (j.data ?? []).map((m) => String(m.id ?? ""));
  }
  return [...new Set(ids.filter((id) => MODEL_RE.test(id) && !NOT_CHAT.test(id)))].sort();
}

/** The model to start with: the provider's preferred one if this key has it. */
export function pickModel(providerId: ProviderId, models: string[]): string | null {
  const p = providerById(providerId);
  if (!p || !models.length) return null;
  for (const re of p.prefer) {
    const hits = models.filter((m) => re.test(m)).sort().reverse();
    if (hits[0]) return hits[0];
  }
  return models[0] ?? null;
}

// Claude model families: which request options each accepts.
const CLAUDE_STRUCTURED = /^claude-(fable|mythos|opus-5|sonnet-5|haiku-5|opus-4-[5-8]|sonnet-4-6|haiku-4-5)/;
const CLAUDE_EFFORT = /^claude-(fable|mythos|opus-5|sonnet-5|haiku-5|opus-4-[5-8]|sonnet-4-6)/;
const CLAUDE_FALLBACKS = /^claude-(fable-5-2|fable-5-1|opus-5-6|opus-5-5|opus-5|sonnet-5-6|sonnet-5-5)$/;

/**
 * One request, one JSON object back. `schema` is a JSON Schema for the answer;
 * providers that can enforce it do, and the caller checks it again either way.
 */
export async function askJson(call: AiCall, system: string, turns: Turn[], schema: Record<string, unknown>, deps: Deps = {}): Promise<unknown> {
  const p = providerById(call.provider);
  if (!p) throw new AiError("Unknown AI provider.");
  if (!MODEL_RE.test(call.model)) throw new AiError("That model name doesn't look right. Pick one in Settings.");
  const text = p.kind === "anthropic" ? await askAnthropic(p, call, system, turns, schema, deps) : p.kind === "gemini" ? await askGemini(p, call, system, turns, deps) : await askOpenAi(p, call, system, turns, schema, deps);
  const body = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new AiError(`${p.name} didn't answer in the expected form. Try again, or pick a different model in Settings.`);
  }
}

async function askAnthropic(p: ProviderInfo, call: AiCall, system: string, turns: Turn[], schema: Record<string, unknown>, deps: Deps): Promise<string> {
  const client = anthropicClient(call.key, deps);
  const base = {
    model: call.model,
    max_tokens: 16000,
    system,
    messages: turns.map((t) => ({ role: t.role, content: t.text })),
    ...(CLAUDE_STRUCTURED.test(call.model) || CLAUDE_EFFORT.test(call.model)
      ? {
          output_config: {
            ...(CLAUDE_STRUCTURED.test(call.model) ? { format: { type: "json_schema" as const, schema } } : {}),
            ...(CLAUDE_EFFORT.test(call.model) ? { effort: "medium" as const } : {}),
          },
        }
      : {}),
  };
  try {
    // On the newest models a safety decline is re-run on another model inside the same call.
    const msg = CLAUDE_FALLBACKS.test(call.model)
      ? await client.beta.messages.create({ ...base, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
      : await client.messages.create(base);
    if (msg.stop_reason === "refusal") throw new AiError("Claude declined to answer that. Try rewording it.");
    if (msg.stop_reason === "max_tokens") throw new AiError("Claude's answer was cut off. Try a shorter message.");
    if ((msg.stop_reason as string) === "schema_enforcement_failed") throw new AiError("Claude's answer didn't come out in the expected form. Try again.");
    return msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  } catch (e) {
    throw anthropicError(p, e, call.key);
  }
}

async function askOpenAi(p: ProviderInfo, call: AiCall, system: string, turns: Turn[], schema: Record<string, unknown>, deps: Deps): Promise<string> {
  const j = (await getJson(
    p,
    call.key,
    `${p.baseUrl}/chat/completions`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${call.key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: call.model,
        messages: [{ role: "system", content: system }, ...turns.map((t) => ({ role: t.role, content: t.text }))],
        response_format: p.jsonSchema ? { type: "json_schema", json_schema: { name: "warden_reply", strict: true, schema } } : { type: "json_object" },
      }),
    },
    deps,
  )) as { choices?: Array<{ finish_reason?: string; message?: { content?: string | null; refusal?: string | null } }> };
  const c = j.choices?.[0];
  if (c?.message?.refusal) throw new AiError(`${p.name} declined to answer that. Try rewording it.`);
  if (c?.finish_reason === "length") throw new AiError(`${p.name}'s answer was cut off. Try a shorter message.`);
  if (typeof c?.message?.content !== "string") throw new AiError(`${p.name} sent an empty answer. Try again.`);
  return c.message.content;
}

async function askGemini(p: ProviderInfo, call: AiCall, system: string, turns: Turn[], deps: Deps): Promise<string> {
  const j = (await getJson(
    p,
    call.key,
    `${p.baseUrl}/models/${encodeURIComponent(call.model)}:generateContent`,
    {
      method: "POST",
      headers: { "x-goog-api-key": call.key, "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: turns.map((t) => ({ role: t.role === "assistant" ? "model" : "user", parts: [{ text: t.text }] })),
        generationConfig: { responseMimeType: "application/json" },
      }),
    },
    deps,
  )) as { promptFeedback?: { blockReason?: string }; candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string }> } }> };
  if (j.promptFeedback?.blockReason) throw new AiError(`${p.name} declined to answer that. Try rewording it.`);
  const c = j.candidates?.[0];
  if (c?.finishReason === "MAX_TOKENS") throw new AiError(`${p.name}'s answer was cut off. Try a shorter message.`);
  if (c?.finishReason && !["STOP", "FINISH_REASON_UNSPECIFIED"].includes(c.finishReason)) throw new AiError(`${p.name} stopped early (${c.finishReason}). Try rewording it.`);
  const text = (c?.content?.parts ?? []).map((x) => x.text ?? "").join("");
  if (!text) throw new AiError(`${p.name} sent an empty answer. Try again.`);
  return text;
}
