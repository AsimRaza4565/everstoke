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

function normalizeScriptWord(raw) {
  return String(raw || '')
    .normalize('NFKC')
    .replace(/[\p{M}\u0640\u200c\u200d]/gu, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ة]/g, 'ه')
    .replace(/[يے]/g, 'ی')
    .replace(/[ك]/g, 'ک')
    .replace(/[ہھ]/g, 'ه')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();
}

function sameUrduWord(a, b, maxDist = 1) {
  if (!a || !b) return false;
  if (a === b) return true;
  const n = Math.max(a.length, b.length);
  if (n < 4) return false;
  return levenshtein(a, b) <= maxDist;
}

/**
 * Detect a hallucinated repeated phrase (>= `minLen` consecutive words) in a
 * Whisper word-timestamp array (Unicode/Urdu safe — reuses `groqUrduWords` with
 * zero extra API calls). Returns the duplicate span and a safe `trimAt` cut
 * time when the repeat runs to the end of the audio, or null when clean.
 */
export function findRepeatedWordSpan(scriptText, heardWords, { minLen = 4 } = {}) {
  const words = Array.isArray(heardWords) ? heardWords : [];
  if (words.length < minLen * 2) return null;
  const heard = words.map((w) => normalizeScriptWord(w?.w));
  const script = String(scriptText || '')
    .split(/\s+/)
    .map(normalizeScriptWord)
    .filter(Boolean);

  // Never flag a phrase the script itself intentionally repeats.
  const seenScript = new Set();
  for (let i = 0; i <= script.length - minLen; i++) {
    const slice = script.slice(i, i + minLen);
    if (!slice.every(Boolean)) continue;
    const g = slice.join(' ');
    if (seenScript.has(g)) return null;
    seenScript.add(g);
  }

  let best = null;
  const heardCount = heard.filter(Boolean).length;
  for (let i = 0; i < heard.length; i++) {
    if (!heard[i]) continue;
    for (let j = i + minLen; j <= heard.length - minLen; j++) {
      if (!sameUrduWord(heard[i], heard[j])) continue;
      let k = 0;
      while (
        i + k < j &&
        j + k < heard.length &&
        heard[i + k] && heard[j + k] &&
        sameUrduWord(heard[i + k], heard[j + k])
      ) {
        k++;
      }
      if (k < minLen) continue;
      const isTrailing = j + k >= heard.length - 2;
      const extraWords = heardCount >= script.length + 2;
      const adjacentLong = k >= 5 && j - (i + k) <= 2 && isTrailing;
      if (!extraWords && !adjacentLong) continue;
      if (!best || k > best.len || (k === best.len && isTrailing && !best.isTrailing)) {
        best = { firstStartIdx: i, firstEndIdx: i + k, dupStartIdx: j, dupEndIdx: j + k, len: k, isTrailing };
      }
    }
  }
  if (!best) return null;

  // Include a preceding fuzzy-matching sentence opener (e.g. "طلاس" vs "تلاش")
  // when Whisper spelled the first word of copy 2 with 2 character edits.
  if (
    best.firstStartIdx > 0 &&
    best.dupStartIdx - 1 === best.firstEndIdx &&
    sameUrduWord(heard[best.firstStartIdx - 1], heard[best.dupStartIdx - 1], 2)
  ) {
    best = {
      ...best,
      firstStartIdx: best.firstStartIdx - 1,
      dupStartIdx: best.dupStartIdx - 1,
      len: best.len + 1,
    };
  }

  let trimAt = null;
  if (best.isTrailing && best.dupStartIdx > 0) {
    const prevEnd = Number(words[best.dupStartIdx - 1]?.e);
    const dupStart = Number(words[best.dupStartIdx]?.s);
    if (Number.isFinite(prevEnd) && Number.isFinite(dupStart)) {
      trimAt = dupStart > prevEnd + 0.04
        ? Math.round(((prevEnd + dupStart) / 2) * 1000) / 1000
        : Math.round(Math.max(prevEnd, dupStart - 0.02) * 1000) / 1000;
      if (!(trimAt > 0.5)) trimAt = null;
    }
  }
  const phrase = words.slice(best.dupStartIdx, Math.min(best.dupEndIdx, best.dupStartIdx + 6)).map((w) => w.w).join(' ');
  return { ...best, phrase, trimAt };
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
