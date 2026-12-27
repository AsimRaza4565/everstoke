// Footage checks for history channels (12-05, owner: the same kind of footage
// problem kept coming back). The old guard read only a clip's text tags
// against a list of bad words, so every new kind of bad clip got through
// once: a student in a bookshop, a modern harbour, a marble statue, then
// litter floating on the sea (tagged "liquid oil", found by "old map oil
// lamp"). Three layers now, each one independent of the others:
//   1. the search words must come from a vetted vocabulary (safeHistoryQuery)
//   2. a clip must carry at least one tag that fits history (hasHistoryTag)
//   3. an AI vision model LOOKS at the clip (its preview image before the
//      download, then frames of the part that will play) and rejects people,
//      modern objects, litter, statues, text and the like (visionCheckImages)
// Used only in getTopicClip's timeless mode (kit theme 'History').
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolveBinary } from './ffmpeg.mjs';
import { envOf } from './env.mjs';
import { recordKeyUsage, resolveGeminiKeyName, extractRateLimitHeaders, classifyQuotaError } from './usage-ledger.mjs';

// --- 2. tags that fit a history story (at least one is required) ---
export const HISTORY_GOOD_TAGS = [
  'ruins', 'ruin', 'fortress', 'fort', 'castle', 'citadel', 'palace', 'desert', 'dunes', 'dune', 'sand',
  'mosque', 'minaret', 'dome', 'arch', 'arches', 'columns', 'column', 'pillars', 'ancient', 'medieval',
  'historic', 'historical', 'history', 'heritage', 'antique', 'old', 'stone', 'wall', 'walls', 'tower',
  'mountain', 'mountains', 'mist', 'fog', 'misty', 'foggy', 'river', 'valley', 'canyon', 'sea', 'ocean',
  'waves', 'sunset', 'sunrise', 'dusk', 'dawn', 'clouds', 'sky', 'storm', 'forest', 'landscape', 'nature',
  'lamp', 'candle', 'flame', 'fire', 'campfire', 'map', 'parchment', 'scroll', 'sword', 'horse', 'horses',
  'camel', 'camels', 'caravan', 'oasis', 'night', 'stars', 'moon',
];
const GOOD = new Set(HISTORY_GOOD_TAGS);
const tagWords = (hit) => String(hit?.tags || '').toLowerCase().split(/[^a-z]+/).filter(Boolean);
export function hasHistoryTag(hit) {
  return tagWords(hit).some((w) => GOOD.has(w));
}

// --- 1. the search words must all come from this vocabulary ---
const QUERY_EXTRA = ['dark', 'golden', 'slow', 'dramatic', 'stormy', 'quiet', 'empty', 'distant',
  'flickering', 'burning', 'glowing', 'winding', 'rocky', 'snowy', 'blue', 'gold', 'shadow', 'shadows', 'light', 'rays', 'architecture', 'wind'];
const VOCAB = new Set([...HISTORY_GOOD_TAGS, ...QUERY_EXTRA]);
/** The query itself when every word is vetted and it has 2-4 words; otherwise ''. */
export function safeHistoryQuery(q) {
  const words = String(q || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 4) return '';
  return words.every((w) => VOCAB.has(w)) ? words.join(' ') : '';
}

// --- 3. the AI looks at the footage ---
export const VISION_PROMPT = `These images are frames of one stock video clip. It would play behind the narration of a true history story (empires, rulers, battles, medieval and Islamic history) on a YouTube channel for a Pakistani audience.
Answer "ok": false if ANY image clearly shows any of these:
- a person, a face, hands or any human figure (even small or in the background)
- anything modern: cars, roads with markings, power lines, modern buildings or windows, signs, phones, screens, motorboats, modern clothes, lighthouses with modern fittings
- litter, plastic, cans, bottles or pollution
- text, letters, logos or watermarks
- statues, sculptures, idols or paintings of people
- alcohol, gore, or anything indecent
Otherwise answer "ok": true. Landscapes, ruins, fortresses, deserts, mosques, the sea, fire, lamps and old objects are all fine.
Return ONLY JSON: {"ok": true or false, "reason": "a few words"}`;

/** {ok, reason} from the model's text, or null when it is not a usable answer. */
export function parseVisionReply(text) {
  try {
    const obj = JSON.parse(String(text || '').replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim());
    if (typeof obj?.ok !== 'boolean') return null;
    return { ok: obj.ok, reason: String(obj.reason || '').slice(0, 120) };
  } catch { return null; }
}

// Best -> Normal -> Lite vision order across Flash models before Flash-Lite fallback.
export const VISION_MODELS = [
  'gemini-3-flash-preview',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.7-flash',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
];

/**
 * Ask a Gemini vision model whether the images are fit for a history video.
 * @param {Buffer[]} images JPEG frames
 * @returns {Promise<{checked:boolean, ok?:boolean, reason:string, model?:string}>}
 *   checked:false when no model could answer (the caller decides what to do)
 */
export async function visionCheckImages(images, { apiKey = envOf('GEMINI_API_KEY'), fetchImpl = fetch, models = VISION_MODELS, timeoutMs = 60000, retryDelayMs = 20000 } = {}) {
  if (!apiKey) return { checked: false, reason: 'no GEMINI_API_KEY' };
  const imgs = (images || []).filter((b) => b && b.length);
  if (!imgs.length) return { checked: false, reason: 'no frames' };
  const parts = [{ text: VISION_PROMPT }, ...imgs.map((b) => ({ inline_data: { mime_type: 'image/jpeg', data: b.toString('base64') } }))];
  const errors = [];
  // two rounds: the free tier's per-minute limit (HTTP 429) clears after a short wait
  for (let round = 0; round < 2; round++) {
    if (round) await new Promise((r) => setTimeout(r, retryDelayMs));
    for (const m of models) {
      try {
        const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
          body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0, responseMimeType: 'application/json' } }),
        });
        const rl = extractRateLimitHeaders(res);
        const keyName = resolveGeminiKeyName(apiKey);
        if (!res.ok) {
          await recordKeyUsage({
            key_name: keyName, provider: 'gemini', channel_id: process.env.YT_CHANNEL_SLUG || 'ankahi-tareekh',
            action: 'clip-vision', model: m, ok: false, http_status: res.status,
            error_class: classifyQuotaError(res.status), ...rl,
          }, { skip: fetchImpl !== fetch });
          errors.push(`${m}: HTTP ${res.status}`); continue;
        }
        const data = await res.json();
        const tokens = Number(data?.usageMetadata?.totalTokenCount) || 0;
        const text = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
        const verdict = parseVisionReply(text);
        await recordKeyUsage({
          key_name: keyName, provider: 'gemini', channel_id: process.env.YT_CHANNEL_SLUG || 'ankahi-tareekh',
          action: 'clip-vision', model: m, tokens, ok: Boolean(verdict), http_status: res.status,
          error_class: verdict ? null : 'parse_error', ...rl,
        }, { skip: fetchImpl !== fetch });
        if (verdict) return { checked: true, ...verdict, model: m };
        errors.push(`${m}: unusable reply`);
      } catch (e) {
        errors.push(`${m}: ${String(e?.message || e).slice(0, 60)}`);
      }
    }
    if (!errors.some((e) => / 429|timeout|aborted/i.test(e))) break; // a 404 or bad reply will not get better
  }
  return { checked: false, reason: errors.join('; ') || 'no answer' };
}

/** JPEG frames (512 px wide) of a local video at the given times in seconds. */
export function clipFrames(file, times, ff = resolveBinary('ffmpeg')) {
  const out = [];
  for (const t of times) {
    try {
      const buf = execFileSync(ff, ['-v', 'error', '-ss', String(Math.max(0, t)), '-i', file, '-frames:v', '1', '-vf', 'scale=512:-2', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '5', '-'], { maxBuffer: 8 * 1024 * 1024 });
      if (buf.length > 1000) out.push(buf);
    } catch { /* a frame past the end: skip it */ }
  }
  return out;
}

/** A clip's preview image from the stock site (checked before downloading). */
export async function previewImage(hit, fetchImpl = fetch) {
  const url = hit?.videos?.medium?.thumbnail || hit?.videos?.large?.thumbnail || hit?.videos?.small?.thumbnail;
  if (!url) return null;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch { return null; }
}

// Clips the AI rejected are remembered, so they are never downloaded or
// checked again (pixabay-pool/yt-rejected.json, ids only).
const REJECTED_FILE = 'pixabay-pool/yt-rejected.json';
export function loadRejected(file = REJECTED_FILE) {
  try { return new Set(JSON.parse(fs.readFileSync(file, 'utf8')).map(String)); } catch { return new Set(); }
}
export function saveRejected(set, file = REJECTED_FILE) {
  try { fs.writeFileSync(file, JSON.stringify([...set].slice(-2000))); } catch { /* best effort */ }
}
// Clips the AI approved are remembered too: they are used again without a new
// check, and they are the only ones allowed when the check is unavailable.
const APPROVED_FILE = 'pixabay-pool/yt-approved.json';
export const loadApproved = (file = APPROVED_FILE) => loadRejected(file);
export const saveApproved = (set, file = APPROVED_FILE) => saveRejected(set, file);
