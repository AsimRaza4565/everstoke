// 12-10 CAPTIONS ON THE REAL VOICE (kit captionAlign 'whisper', first:
// diffday, owner: "captions are being written before the voice pronounces
// them"). The old caption times were estimated from letter counts, and tech
// text breaks that estimate: "24.04", "95%" or "PKGBUILD" are short to write
// but long to say, so every caption after one ran ahead of the voice.
// youtube-flow/align_words.py (faster-whisper, local CPU model, no API quota)
// hears when each word is said; alignWords() matches those words to the
// script and gives every script word its real time. Words it cannot match
// (names the model spells differently) are spread between their matched
// neighbours. Pure logic, unit-tested in tests/word-align.test.mjs.

import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { envOf } from './env.mjs';
import { resolveBinary } from './ffmpeg.mjs';
import { recordKeyUsage, extractRateLimitHeaders, classifyQuotaError } from './usage-ledger.mjs';

/** Comparable form of a word: lowercase letters and digits only (Urdu diacritics stripped). */
export function alignKey(word) {
  return String(word || '')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .toLowerCase()
    .replace(/[‘’ʼ']/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * Whisper's words, cleaned: a piece that starts with a hyphen ("post" "-fix,")
 * is joined to the word before it, so it compares with the script's
 * "Postfix," or "self-hosting". Empty pieces are dropped.
 * @param {{w:string,s:number,e:number}[]} heard
 */
export function mergeHeard(heard) {
  const out = [];
  for (const h of heard || []) {
    const w = String(h?.w || '').trim();
    if (!w || !(Number(h.e) >= Number(h.s))) continue;
    if (/^[-‐‑]/.test(w) && out.length) {
      const prev = out[out.length - 1];
      prev.w += w;
      prev.e = Number(h.e);
      continue;
    }
    out.push({ w, s: Number(h.s), e: Number(h.e) });
  }
  return out.map((h) => ({ ...h, k: alignKey(h.w) })).filter((h) => h.k);
}

function levenshtein(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/** Same word, allowing the model's spelling noise ("Ibrahim"/"Ibraheem", "Qwen"/"Quen"). */
export function sameWord(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const n = Math.max(a.length, b.length);
  if (n < 4) return false;
  const d = levenshtein(a, b);
  return d <= 1 || d / n <= 0.3;
}

/**
 * Real times for the script's words.
 * @param {string[]} words the script words, in spoken order
 * @param {{w:string,s:number,e:number}[]} heard whisper's words with start/end seconds
 * @param {{ start?: number, end?: number, minMatch?: number }} opts start/end:
 *   the audio's bounds (unmatched words at the edges are placed inside them);
 *   minMatch: share of words that must match, else null (the caller keeps
 *   the estimate)
 * @returns {{s:number,e:number}[] | null} one entry per script word
 */
export function alignWords(words, heard, { start = 0, end = null, minMatch = 0.6 } = {}) {
  const list = (words || []).map((w) => alignKey(w));
  const h = mergeHeard(heard);
  if (!list.length || !h.length) return null;
  const last = end ?? h[h.length - 1].e;
  // longest common subsequence with fuzzy word equality
  const n = list.length;
  const m = h.length;
  const L = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i][j] = list[i] && sameWord(list[i], h[j].k) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
  }
  const match = new Array(n).fill(null);
  let matched = 0;
  for (let i = 0, j = 0; i < n && j < m;) {
    if (list[i] && sameWord(list[i], h[j].k) && L[i][j] === L[i + 1][j + 1] + 1) {
      match[i] = { s: h[j].s, e: h[j].e };
      matched++;
      i++; j++;
    } else if (L[i + 1][j] >= L[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  if (matched / n < minMatch) return null;
  // unmatched runs: spread over the gap between their matched neighbours,
  // by letter share (a number like "2404" said as words is not in the
  // transcript as written, but sits between two words that are)
  const out = match.slice();
  for (let i = 0; i < n;) {
    if (out[i]) { i++; continue; }
    let k = i;
    while (k < n && !out[k]) k++;
    const from = i > 0 ? out[i - 1].e : Math.min(start, h[0].s);
    const to = k < n ? out[k].s : Math.max(last, from);
    const run = words.slice(i, k);
    const total = run.reduce((t, w) => t + String(w).length + 1, 0) || 1;
    let t = from;
    for (let x = i; x < k; x++) {
      const len = (to - from) * (String(words[x]).length + 1) / total;
      out[x] = { s: t, e: t + len };
      t += len;
    }
    i = k;
  }
  // monotonic, at least 50 ms each (a caption cue needs a length)
  let prevEnd = -Infinity;
  return out.map((t) => {
    const s = Math.max(t.s, prevEnd);
    const e = Math.max(t.e, s + 0.05);
    prevEnd = e;
    return { s: Math.round(s * 1000) / 1000, e: Math.round(e * 1000) / 1000 };
  });
}

/** Trim leading/trailing breath silences that Whisper occasionally attaches to an adjacent word. */
export function snapWordsToSpeech(times, silences = []) {
  if (!Array.isArray(times) || !Array.isArray(silences) || !silences.length) return times;
  let prevEnd = -Infinity;
  return times.map((t) => {
    let s = Math.max(t.s, prevEnd);
    let e = Math.max(t.e, s + 0.05);
    for (const sil of silences) {
      if (sil.start <= s + 0.08 && sil.end > s + 0.02 && sil.end < e - 0.05) {
        s = Math.max(s, sil.end);
      }
      if (sil.start > s + 0.08 && sil.start < e - 0.08 && e <= sil.end + 0.08) {
        e = Math.min(e, sil.start);
      }
    }
    e = Math.max(e, s + 0.05);
    prevEnd = e;
    return { s: Math.round(s * 1000) / 1000, e: Math.round(e * 1000) / 1000 };
  });
}

/** Real word timestamps via Groq Whisper (`en` or `ur`), or null if unavailable. */
export async function groqWords(file, {
  language = 'en',
  model = language === 'ur' ? 'whisper-large-v3' : 'whisper-large-v3-turbo',
  apiKey = envOf('GROQ_API_KEY'),
  fetchImpl = fetch,
  ff = null,
  execImpl = execFileSync,
} = {}) {
  if (!apiKey || !file || !fs.existsSync(file)) return null;
  const wav = file.replace(/\.wav$/i, '') + '-groq16k.wav';
  let cleanup = false;
  try {
    let audioPath = file;
    try {
      const bin = ff || resolveBinary('ffmpeg');
      if (bin) {
        execImpl(bin, ['-y', '-v', 'error', '-i', file, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 60000 });
        if (fs.existsSync(wav)) { audioPath = wav; cleanup = true; }
      }
    } catch { /* keep raw WAV if downsample unavailable */ }
    const fd = new FormData();
    fd.append('file', new Blob([fs.readFileSync(audioPath)], { type: 'audio/wav' }), 'audio.wav');
    fd.append('model', model);
    if (language) fd.append('language', language);
    fd.append('response_format', 'verbose_json');
    fd.append('timestamp_granularities[]', 'word');
    const res = await fetchImpl('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: fd,
      signal: AbortSignal.timeout(45000),
    });
    const rl = extractRateLimitHeaders(res);
    const json = res.ok ? await res.json().catch(() => null) : null;
    const words = (json?.words || [])
      .map((w) => ({ w: String(w?.word || '').trim(), s: Number(w?.start), e: Number(w?.end) }))
      .filter((w) => w.w && Number.isFinite(w.s) && Number.isFinite(w.e) && w.e >= w.s);
    await recordKeyUsage({
      key_name: 'GROQ_API_KEY', provider: 'groq', channel_id: process.env.YT_CHANNEL_SLUG || null,
      action: 'transcribe', model, ok: Boolean(res.ok && words.length), http_status: res.status,
      error_class: res.ok ? (words.length ? null : 'empty_response') : classifyQuotaError(res.status), ...rl,
    }, { skip: fetchImpl !== fetch });
    if (!res.ok) return null;
    return words.length ? words : null;
  } catch {
    return null;
  } finally {
    if (cleanup) fs.rmSync(wav, { force: true });
  }
}

/** Real Urdu word timestamps via Groq whisper-large-v3 (language=ur), or null if unavailable. */
export async function groqUrduWords(file, opts = {}) {
  return groqWords(file, { ...opts, language: 'ur', model: 'whisper-large-v3' });
}

/**
 * Section cuts from aligned word times: the middle of the gap between a
 * section's last word and the next section's first word.
 * @param {number[]} counts words per section (in the same order as times)
 * @param {{s:number,e:number}[]} times one per word
 * @returns {number[]} n-1 cut times
 */
export function cutsFromWords(counts, times) {
  const cuts = [];
  let idx = 0;
  for (let k = 0; k < counts.length - 1; k++) {
    idx += counts[k];
    const before = times[idx - 1];
    const after = times[idx];
    if (!before || !after) return null;
    cuts.push(Math.round(((before.e + after.s) / 2) * 1000) / 1000);
  }
  return cuts;
}

/**
 * How much to slow a take (atempo factor, 1 = keep): words per second over
 * the spoken span, against the kit's target. Never below `floor` (a voice
 * slowed more than ~15% starts to sound drawn out).
 */
export function tempoFor(wordCount, speechSeconds, targetWps, { floor = 0.85, tolerance = 0.03 } = {}) {
  if (!(targetWps > 0) || !(speechSeconds > 0) || !(wordCount > 0)) return 1;
  const wps = wordCount / speechSeconds;
  if (wps <= targetWps * (1 + tolerance)) return 1;
  return Math.round(Math.max(floor, targetWps / wps) * 1000) / 1000;
}
