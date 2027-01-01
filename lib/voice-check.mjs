// 12-09 VOICE TAKE CHECK (kit ttsVerify, first: diffday, owner go).
// The Gemini voice is generative: now and then it speaks a word that is not in
// the script. Diffday's preview said "fitting on a dock" where the script (and
// so the captions) said "desk". After each take, a Gemini text model
// transcribes the audio and compareTranscript() looks for script words the
// voice did not say. The renderer then asks for one fresh take; if that is
// wrong too, the kit's backup voice (Edge) speaks the Short.
//
// The comparison only judges ordinary words. Numbers, number words, product
// names and acronyms are skipped: a transcript writes them in many ways
// ("95%" / "95 percent", "PCIe" / "PCI E"), and a false alarm costs a take.
import fs from 'node:fs';
import { envOf } from './env.mjs';
import { responseText } from './gemini-text.mjs';
import { recordKeyUsage, resolveGeminiKeyName, extractRateLimitHeaders, classifyQuotaError } from './usage-ledger.mjs';

export const TRANSCRIBE_MODELS = ['gemini-3-flash-preview', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.5-flash'];

const NUMBER_WORDS = new Set(('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion trillion point percent dot x').split(' '));

/** Lowercase words of a text, apostrophes dropped, hyphenated words split.
 * name: a capitalised word inside a sentence (a person, product or company:
 * "Qwen, Ibrahim Diallo set up..."). */
export function speechTokens(text) {
  let start = true;
  return String(text || '')
    .replace(/[‘’ʼ']/g, '')
    .replace(/[-‐‑‒–—]/g, ' ')
    .split(/\s+/)
    .map((raw) => {
      const t = { raw: raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''), w: raw.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') };
      if (!t.w) return t;
      if (!start && /^\p{Lu}/u.test(t.raw)) t.name = true;
      start = /[.!?:]["”’)]*$/.test(raw);
      return t;
    })
    .filter((t) => t.w);
}

// a script word the check judges: plain letters, not a number word, not a
// name or acronym (a capital after its first letter, e.g. GTK, PCIe, iOS)
// 12-10: nor a capitalised word inside a sentence. Names have many spellings:
// the first Diffday Short lost a take because the transcript wrote "Ibrahim"
// as "Ibraheem" (the voice said it right). A real slip is an ordinary word
// ("dock" for "desk"), and those are still judged.
const judged = (t) => /^\p{L}+$/u.test(t.w) && !/\//.test(t.raw) && !NUMBER_WORDS.has(t.w) && !t.name && !/^.+\p{Lu}/u.test(t.raw) && !/^\p{Lu}{2,}$/u.test(t.raw);

function closeEnough(a, b, loose = false) {
  if (a === b) return true;
  // small spelling noise ("glibs"/"glib", "cancelled"/"canceled"); a
  // capitalised word (a name opening a sentence) may differ a little more
  const n = Math.max(a.length, b.length);
  if (n < 5) return false;
  const d = levenshtein(a, b);
  return d <= 1 || d / n <= (loose ? 0.3 : 0.2);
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

/**
 * Script words the transcript does not contain, in script order (LCS
 * alignment with fuzzy word equality). ok = nothing judged is missing.
 * @returns {{ ok: boolean, missing: string[] }}
 */
// "Pac-Man" (two words) against "pacman" (one): two neighbouring words that
// spell a word of the other side are joined first
function joinPairs(tokens, otherWords) {
  const out = [];
  for (let k = 0; k < tokens.length; k++) {
    const next = tokens[k + 1];
    if (next && !otherWords.has(tokens[k].w) && otherWords.has(tokens[k].w + next.w)) {
      out.push({ raw: tokens[k].raw + next.raw, w: tokens[k].w + next.w });
      k++;
    } else {
      out.push(tokens[k]);
    }
  }
  return out;
}

function findRepeatedPhrase(tokens, minLen = 4) {
  const words = tokens.map((t) => t.w).filter(Boolean);
  if (words.length < minLen * 2) return null;
  const seen = new Set();
  for (let i = 0; i <= words.length - minLen; i++) {
    const gram = words.slice(i, i + minLen).join(' ');
    if (seen.has(gram)) return words.slice(i, i + minLen).join(' ');
    seen.add(gram);
  }
  return null;
}

export function compareTranscript(script, transcript) {
  const S0 = speechTokens(script);
  const T0 = speechTokens(transcript);
  const T = joinPairs(T0, new Set(S0.map((t) => t.w)));
  const S = joinPairs(S0, new Set(T.map((t) => t.w)));
  const L = Array.from({ length: S.length + 1 }, () => new Array(T.length + 1).fill(0));
  for (let i = S.length - 1; i >= 0; i--) {
    for (let j = T.length - 1; j >= 0; j--) {
      L[i][j] = closeEnough(S[i].w, T[j].w, /^\p{Lu}/u.test(S[i].raw)) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
  }
  const missing = [];
  let i = 0;
  let j = 0;
  while (i < S.length) {
    if (j < T.length && closeEnough(S[i].w, T[j].w, /^\p{Lu}/u.test(S[i].raw))) { i++; j++; continue; }
    if (j < T.length && L[i][j + 1] >= L[i + 1][j]) { j++; continue; }
    if (judged(S[i])) missing.push(S[i].raw);
    i++;
  }
  // Catch generative TTS hallucinations that repeat an entire phrase/sentence (e.g. closing spoken twice)
  if (!missing.length && T.length > S.length + 3) {
    const rep = findRepeatedPhrase(T, 4);
    if (rep && !findRepeatedPhrase(S, 4)) {
      return { ok: false, missing: [`repeated "${rep}"`] };
    }
  }
  return { ok: missing.length === 0, missing };
}

/**
 * Word-for-word transcript of a WAV file from a Gemini text model, or null
 * when no model answers (the caller then keeps the take: a check outage must
 * never cost a Short).
 */
export async function transcribeAudio(file, {
  apiKey = envOf('GEMINI_API_KEY'), models = TRANSCRIBE_MODELS, fetchImpl = fetch, mime = 'audio/wav',
  channelId = process.env.YT_CHANNEL_SLUG || null,
} = {}) {
  if (!apiKey) return null;
  const keyName = resolveGeminiKeyName(apiKey);
  const data = fs.readFileSync(file).toString('base64');
  const body = JSON.stringify({
    contents: [{ parts: [
      { text: 'Transcribe this English speech verbatim, word for word, exactly as spoken (do not correct mistakes). Output only the spoken words.' },
      { inline_data: { mime_type: mime, data } },
    ] }],
    generationConfig: { temperature: 0 },
  });
  for (const model of models) {
    try {
      const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST', headers: { 'x-goog-api-key': apiKey, 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(60000),
      });
      const json = await res.json().catch(() => ({}));
      const rl = extractRateLimitHeaders(res);
      const tokens = Number(json?.usageMetadata?.totalTokenCount) || 0;
      const text = res.ok ? responseText(json).trim() : '';
      await recordKeyUsage({
        key_name: keyName, provider: 'gemini', channel_id: channelId, action: 'transcribe', model,
        tokens, ok: Boolean(text), http_status: res.status,
        error_class: text ? null : (res.ok ? 'empty_response' : classifyQuotaError(res.status, json?.error?.message || '')),
        ...rl,
      }, { skip: fetchImpl !== fetch });
      if (text) return { text, model };
    } catch {
      await recordKeyUsage({
        key_name: keyName, provider: 'gemini', channel_id: channelId, action: 'transcribe', model,
        ok: false, error_class: 'network_error',
      }, { skip: fetchImpl !== fetch });
    }
  }
  return null;
}
