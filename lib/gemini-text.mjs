// Gemini JSON text calls with a model fallback list (12-05), used by the Urdu
// Shorts lane. Why not the shared script brain (lib/ai-adapter.mjs)? The
// adapter sends only one Gemini model and then falls to Groq, and the 12-05
// test render showed Groq's Urdu is not publishable (wrong spoken year,
// misspelled names, an invented "world's first" claim). The free daily quota
// is per model, so trying the next Gemini model is what keeps Urdu on Gemini.
// The key is GEMINI_API_KEY from the environment, which the pipeline has
// already set to the channel's own key when one is configured (BYOK).
import { envOf } from './env.mjs';
import { recordKeyUsage, resolveGeminiKeyName, extractRateLimitHeaders, classifyQuotaError } from './usage-ledger.mjs';

export const DEFAULT_URDU_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3-flash-preview',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
];

/** The text of a generateContent response (skipping hidden thought parts), or ''. */
export function responseText(json) {
  return (json?.candidates?.[0]?.content?.parts || [])
    .filter((p) => p && !p.thought)
    .map((p) => p?.text || '')
    .join('')
    .trim();
}

/**
 * Ask Gemini for JSON, trying each model in turn on quota (429), server (5xx)
 * or unusable replies. `accept(parsed)` decides whether a reply is usable.
 * @returns {Promise<{ok: true, parsed: object, model: string} | {ok: false, errors: string[]}>}
 */
// 12-09 (per-line footage, lib/line-footage.mjs): optional `images` (JPEG
// buffers) go with the prompt, and `onRequest` is called before every HTTP
// request so the caller can count them. Without them the call is unchanged.
export async function geminiJson(prompt, {
  models = DEFAULT_URDU_MODELS, accept = () => true, temperature = 0.7,
  apiKey = envOf('GEMINI_API_KEY'), fetchImpl = fetch, timeoutMs = 45000,
  images = [], onRequest = null, channelId = process.env.YT_CHANNEL_SLUG || null,
} = {}) {
  const errors = [];
  if (!apiKey) return { ok: false, errors: ['GEMINI_API_KEY missing'] };
  const keyName = resolveGeminiKeyName(apiKey);
  const action = images?.length ? 'vision' : 'text';
  const parts = [{ text: prompt }, ...(images || []).filter((b) => b && b.length).map((b) => ({ inline_data: { mime_type: 'image/jpeg', data: b.toString('base64') } }))];
  for (const model of models) {
    try {
      if (onRequest) onRequest(model);
      const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: 'application/json', temperature } }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const json = await res.json().catch(() => ({}));
      const tokens = Number(json?.usageMetadata?.totalTokenCount) || 0;
      const rl = extractRateLimitHeaders(res);
      const detail = json?.error?.message || '';
      if (!res.ok) {
        await recordKeyUsage({
          key_name: keyName, provider: 'gemini', channel_id: channelId, action, model,
          tokens, ok: false, http_status: res.status, error_class: classifyQuotaError(res.status, detail), ...rl,
        }, { skip: fetchImpl !== fetch });
        errors.push(`${model}: HTTP ${res.status}`);
        continue;
      }
      let parsed = null;
      try { parsed = JSON.parse(responseText(json).replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { parsed = null; }
      const usable = Boolean(parsed && accept(parsed));
      await recordKeyUsage({
        key_name: keyName, provider: 'gemini', channel_id: channelId, action, model,
        tokens, ok: usable, http_status: res.status, error_class: usable ? null : 'parse_error', ...rl,
      }, { skip: fetchImpl !== fetch });
      // errors: the models that failed before this one (12-10: the footage picker drops models out of quota)
      if (usable) return { ok: true, parsed, model, errors };
      errors.push(`${model}: unusable reply`);
    } catch (e) {
      await recordKeyUsage({
        key_name: keyName, provider: 'gemini', channel_id: channelId, action, model,
        tokens: 0, ok: false, error_class: 'network_error',
      }, { skip: fetchImpl !== fetch });
      errors.push(`${model}: ${String(e?.message || e).slice(0, 80)}`);
    }
  }
  return { ok: false, errors };
}
