// Pluggable LLM. Default is NONE (rule-based). Any OpenAI-compatible endpoint
// works (Groq, OpenRouter ":free" models, Gemini's OpenAI endpoint, a remote
// Ollama, LM Studio...). Config only via env vars:
//   LLM_PROVIDER = none | openai | anthropic     (default none)
//   LLM_BASE_URL = https://openrouter.ai/api/v1   (openai-compatible base)
//   LLM_API_KEY  = ...   (lives in .env only; never logged)
//   LLM_MODEL    = e.g. z-ai/glm-5.3:free
//   LLM_TIMEOUT_MS = 20000
const { parseRules, allAmounts, norm } = require('./rule-parser');
const { validatePolicy, diffPolicy } = require('./policy');

const cfg = () => ({
  provider: (process.env.LLM_PROVIDER || 'none').toLowerCase(),
  base: process.env.LLM_BASE_URL, key: process.env.LLM_API_KEY, model: process.env.LLM_MODEL,
  timeout: Number(process.env.LLM_TIMEOUT_MS || 20000)
});

async function chatJSON(system, user) {
  const c = cfg();
  const signal = AbortSignal.timeout(c.timeout);
  if (c.provider === 'openai') {
    const r = await fetch(`${c.base.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json', ...(c.key ? { authorization: `Bearer ${c.key}` } : {}) },
      body: JSON.stringify({ model: c.model, temperature: 0, response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }] })
    });
    if (!r.ok) throw new Error(`LLM HTTP ${r.status}`);
    return JSON.parse((await r.json()).choices[0].message.content);
  }
  if (c.provider === 'anthropic') {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json', 'x-api-key': c.key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: c.model, max_tokens: 1024, system, messages: [{ role: 'user', content: user }] })
    });
    if (!r.ok) throw new Error(`LLM HTTP ${r.status}`);
    const t = (await r.json()).content.map(b => b.text || '').join('');
    return JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
  }
  throw new Error('no LLM configured');
}

// GROUNDING: every number and address in the LLM's policy must appear in the
// human's own text. The LLM can rephrase, never invent.
function groundingErrors(policy, text) {
  const e = [];
  const nums = allAmounts(text);
  for (const k of ['daily_limit', 'per_tx_cap', 'approval_threshold', 'min_reserve'])
    if (policy[k] !== undefined && policy[k] !== '0' && !nums.has(norm(policy[k]))) e.push(`${k}=${policy[k]} does not appear in your text`);
  for (const w of policy.allowlist || [])
    if (!text.toLowerCase().includes(String(w.address).toLowerCase())) e.push(`address ${String(w.address).slice(0, 10)}… does not appear in your text`);
  return e;
}

const SYSTEM = `Convert the user's treasury spending rules into JSON with exactly these keys:
version(1), asset("USDC"), daily_limit, per_tx_cap, approval_threshold, min_reserve (decimal strings of USDC),
allowlist([{label, chain: "stellar"|"base-sepolia"|"arc-testnet"|"eth-sepolia", address}]).
Use ONLY numbers and addresses that appear in the text. If something is missing or unclear, add "questions": [..].
Output JSON only.`;

// Draft a policy. Rule parser ALWAYS runs; the LLM (if any) is a second opinion
// that can only help understand phrasing. Deterministic checks decide.
async function draftPolicy(text) {
  const rb = parseRules(text);
  if (cfg().provider === 'none') return { source: 'rules', ...rb };
  let llm;
  try { llm = await chatJSON(SYSTEM, text); } catch (err) {
    return { source: 'rules', ...rb, notes: [...rb.notes, `LLM unavailable (${err.message}); used rule parser`] };
  }
  const questions = Array.isArray(llm.questions) ? llm.questions : [];
  delete llm.questions; llm.source_text = text;
  const errors = [...validatePolicy(llm).errors, ...groundingErrors(llm, text), ...questions.map(q => `LLM asks: ${q}`)];
  // If the rule parser understood the text too, the two MUST agree. Any
  // disagreement is shown to the human; we never silently pick the looser one.
  if (rb.ok && !errors.length) {
    const d = diffPolicy(rb.policy, llm);
    if (d.length) errors.push(...d.map(x => `LLM and rule parser disagree on ${x.field} (${x.kind} by LLM)`));
  }
  return { source: 'llm', ok: errors.length === 0, policy: llm, errors, notes: rb.notes };
}

module.exports = { draftPolicy, groundingErrors, chatJSON, cfg };
