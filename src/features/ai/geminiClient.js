// Gemini backend (v2.4.0, opt-in): GREENBOT_LLM=gemini + GEMINI_API_KEY. Native generateContent API, because only it
// takes safetySettings (all OFF here — he's a hostile shitposter by design; the persona itself rules out slurs).
// Anything that goes wrong (HTTP error, timeout, blocked/empty reply) throws, and aiHandler falls back to local Ollama.
//
// Privacy: when on, the message, the room block (last ~12 human lines) and any image go to Google. Use a paid-tier key
// (paid-tier prompts are not used for training) — README "What is stored" says so.
const KEY = process.env.GEMINI_API_KEY || '';
export const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS ?? 15000);
// Thinking costs latency and tokens for one-liners. Gemini 3+ takes thinkingLevel (thinkingBudget:0 is a 400 there).
// Default 'low' (x0xt: room for the persona's 4-step loop); GEMINI_THINKING_LEVEL='' leaves it to the model.
const THINKING = process.env.GEMINI_THINKING_LEVEL ?? 'low';

const PRESENCE = Number(process.env.GEMINI_PRESENCE_PENALTY || 0);
const FREQUENCY = Number(process.env.GEMINI_FREQUENCY_PENALTY || 0);

export const geminiEnabled = () => process.env.GREENBOT_LLM === 'gemini' && !!KEY;

const SAFETY = ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT',
  'HARM_CATEGORY_DANGEROUS_CONTENT', 'HARM_CATEGORY_CIVIC_INTEGRITY'].map(category => ({ category, threshold: 'OFF' }));

// messages: [{ role: 'user'|'assistant'|'system', content, images?: [base64 jpeg] }] (Ollama shape). System turns are
// dropped — the persona goes in systemInstruction. Gemini wants alternating roles, so same-role neighbours are merged.
function toContents(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    const role = m.role === 'assistant' ? 'model' : 'user';
    const parts = [{ text: String(m.content ?? '') }, ...(m.images ?? []).map(data => ({ inline_data: { mime_type: 'image/jpeg', data } }))];
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].parts.push(...parts);
    else out.push({ role, parts });
  }
  if (out[0]?.role === 'model') out.unshift({ role: 'user', parts: [{ text: '(chat)' }] });
  return out;
}

export async function geminiChat(messages, { system, temperature = 1.0, maxTokens = 120, tag = '' } = {}) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const started = Date.now();
  try {
    // Thinking tokens count against maxOutputTokens, so the cap is generous and length is the persona's job.
    // temperature is ignored on Gemini 3.6+/4 (harmless); penalties are a 400 there, so they are opt-in by env.
    const generationConfig = { temperature: Math.min(2, Math.max(0, temperature)), maxOutputTokens: Math.max(1024, maxTokens), candidateCount: 1 };
    if (PRESENCE) generationConfig.presencePenalty = PRESENCE;
    if (FREQUENCY) generationConfig.frequencyPenalty = FREQUENCY;
    if (THINKING) generationConfig.thinkingConfig = { thinkingLevel: THINKING };
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: toContents(messages), safetySettings: SAFETY, generationConfig }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`gemini ${res.status} :: ${String(data?.error?.message || '').slice(0, 200)}`);
    const cand = data?.candidates?.[0];
    const text = (cand?.content?.parts ?? []).filter(p => !p.thought).map(p => p.text || '').join('').trim();
    const u = data?.usageMetadata ?? {};
    console.log(`LLM: ${tag} gemini=${GEMINI_MODEL} in=${u.promptTokenCount ?? '?'} out=${u.candidatesTokenCount ?? '?'} finish=${cand?.finishReason ?? data?.promptFeedback?.blockReason ?? '?'} total=${((Date.now() - started) / 1000).toFixed(1)}s`);
    if (!text) throw new Error(`gemini empty (${cand?.finishReason ?? data?.promptFeedback?.blockReason ?? 'no candidate'})`);
    return text;
  } finally {
    clearTimeout(t);
  }
}
