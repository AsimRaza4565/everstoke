// Gemini TTS (12-05) — the narration engine for channels whose kit sets
// ttsEngine: 'gemini' (first: ankahi-tareekh, Urdu voice "hi-in-tutor-1",
// chosen by the owner from blind-tested samples). English channels keep the
// Python lane (youtube-flow/narrate.py) and never load this file's network path.
//
// Free tier: 3 requests a minute for gemini-3.8-flash-tts, so calls are spaced
// at least MIN_GAP_MS apart and a 429 waits for the time the API asks for.
// A daily-quota 429 fails at once: a missing Short is better than a wrong voice,
// so there is deliberately NO fallback to another (robotic) voice.
import fs from 'node:fs';
import { envOf } from './env.mjs';
import { recordKeyUsage, resolveGeminiKeyName, extractRateLimitHeaders, classifyQuotaError } from './usage-ledger.mjs';

export const DEFAULT_TTS_MODEL = 'gemini-3.8-flash-tts';
export const MIN_GAP_MS = 21000;
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';

let lastCallAt = 0;

/** Seconds of audio in a PCM WAV buffer (RIFF header), or 0 when unreadable. */
export function wavDurationSec(buf) {
  if (!buf || buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return 0;
  let byteRate = 0;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') byteRate = buf.readUInt32LE(off + 16);
    if (id === 'data') {
      // streamed WAVs may carry a placeholder size: fall back to the bytes present
      const bytes = Math.min(size, buf.length - off - 8);
      return byteRate ? bytes / byteRate : 0;
    }
    off += 8 + size + (size % 2);
  }
  return 0;
}

/** The last audio part of an Interactions API response, decoded, or null. */
export function extractAudio(resJson) {
  const parts = (resJson?.steps || [])
    .filter((s) => s?.type === 'model_output')
    .flatMap((s) => s.content || [])
    .filter((c) => c?.type === 'audio' && c.data);
  const last = parts[parts.length - 1];
  return last ? Buffer.from(last.data, 'base64') : null;
}

/** Seconds the API asks us to wait in a 429 message ("Please retry in 24s"), or null. */
export function retryAfterSec(message) {
  const m = String(message || '').match(/retry in\s+([\d.]+)\s*s/i);
  return m ? Math.ceil(Number(m[1])) : null;
}

/** True when a 429 is the daily cap (waiting minutes will not help). */
export function isDailyQuota(message) {
  return /per.?day|daily|RequestsPerDay/i.test(String(message || ''));
}

/**
 * Speak `text` with a Gemini voice and write a WAV file.
 * @returns {Promise<{file: string, duration: number}>}
 */
export async function synthesizeSpeech(text, {
  voice, style = '', outFile, model = DEFAULT_TTS_MODEL,
  apiKey = envOf('GEMINI_API_KEY'), fetchImpl = fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now(),
  maxAttempts = 4, channelId = process.env.YT_CHANNEL_SLUG || null,
} = {}) {
  if (!apiKey) throw new Error('gemini-tts: GEMINI_API_KEY missing');
  if (!voice) throw new Error('gemini-tts: voice is required');
  if (!String(text || '').trim()) throw new Error('gemini-tts: empty text');
  const keyName = resolveGeminiKeyName(apiKey);
  const content = { type: 'text', text: String(text) };
  if (style) content.annotations = [{ type: 'speech_metadata', style }];
  const body = JSON.stringify({
    model,
    input: [{ type: 'user_input', content: [content] }],
    response_format: { type: 'audio' },
    generation_config: { speech_config: [{ voice }] },
  });
  let lastErr = '';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const wait = lastCallAt + MIN_GAP_MS - now();
    if (wait > 0) await sleep(wait);
    lastCallAt = now();
    let res;
    let json = {};
    try {
      res = await fetchImpl(ENDPOINT, { method: 'POST', headers: { 'x-goog-api-key': apiKey, 'content-type': 'application/json' }, body });
      json = await res.json().catch(() => ({}));
    } catch (e) {
      await recordKeyUsage({
        key_name: keyName, provider: 'gemini', channel_id: channelId, action: 'tts', model,
        ok: false, error_class: 'network_error',
      }, { skip: fetchImpl !== fetch });
      lastErr = `network: ${String(e?.message || e).slice(0, 120)}`;
      await sleep(5000);
      continue;
    }
    const audio = res.ok ? extractAudio(json) : null;
    const rl = extractRateLimitHeaders(res);
    const msg = json?.error?.message || JSON.stringify(json).slice(0, 200);
    if (audio && audio.length > 44) {
      await recordKeyUsage({
        key_name: keyName, provider: 'gemini', channel_id: channelId, action: 'tts', model,
        ok: true, http_status: res.status, ...rl,
      }, { skip: fetchImpl !== fetch });
      fs.writeFileSync(outFile, audio);
      return { file: outFile, duration: wavDurationSec(audio) };
    }
    await recordKeyUsage({
      key_name: keyName, provider: 'gemini', channel_id: channelId, action: 'tts', model,
      ok: false, http_status: res.status, error_class: res.ok ? 'empty_response' : classifyQuotaError(res.status, msg), ...rl,
    }, { skip: fetchImpl !== fetch });
    lastErr = `${res.status} ${msg}`.slice(0, 300);
    if (res.status === 429) {
      if (isDailyQuota(msg)) break;
      await sleep(((retryAfterSec(msg) ?? 30) + 2) * 1000);
      continue;
    }
    if (res.ok || res.status >= 500) { await sleep(5000); continue; } // empty audio or server error: retry
    break; // 4xx other than 429: the request itself is wrong, retrying cannot help
  }
  throw new Error(`gemini-tts failed: ${lastErr}`);
}
