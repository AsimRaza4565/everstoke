// One narration per Short (12-05). The Gemini voice's free tier allows 10
// requests a day, and the per-section approach spent 6 per Short. Now the
// whole story is spoken in ONE request (also one continuous, natural take)
// and cut back into sections at the pauses. Pure logic, unit-tested in
// tests/urdu-shorts.test.mjs; youtube-engine.mjs runs ffmpeg around it.

/** Silences from ffmpeg `silencedetect` stderr: [{start, end}] in seconds. */
export function parseSilenceDetect(stderr) {
  const out = [];
  let start = null;
  for (const m of String(stderr || '').matchAll(/silence_(start|end):\s*(-?[\d.]+)/g)) {
    const t = Math.max(0, Number(m[2]));
    if (m[1] === 'start') start = t;
    else if (start !== null) { out.push({ start, end: t }); start = null; }
  }
  return out;
}

/**
 * Where each section should begin, estimated from its share of the text
 * (speech time is roughly proportional to characters). Returns the n-1
 * inner boundaries in seconds.
 */
export function expectedBoundaries(texts, duration) {
  const lens = texts.map((t) => String(t || '').replace(/\s+/g, ' ').trim().length || 1);
  const total = lens.reduce((a, b) => a + b, 0);
  const out = [];
  let acc = 0;
  for (let i = 0; i < lens.length - 1; i++) {
    acc += lens[i];
    out.push(duration * acc / total);
  }
  return out;
}

/**
 * Pick one cut per expected boundary: the longest pause near the estimate
 * (window = the larger of 1.5 s and 30% of the shorter neighbouring section),
 * cut in its middle. Cuts always move forward and stay at least `minGap`
 * apart; with no pause nearby, the estimate itself is used.
 * @returns {number[]} cut times in seconds (n-1 of them)
 */
export function pickSectionCuts(expected, silences, duration, { minGap = 1 } = {}) {
  const cuts = [];
  const used = new Set();
  for (let k = 0; k < expected.length; k++) {
    const prev = k ? cuts[k - 1] : 0;
    const prevExp = k ? expected[k - 1] : 0;
    const nextExp = k + 1 < expected.length ? expected[k + 1] : duration;
    const win = Math.max(1.5, 0.3 * Math.min(expected[k] - prevExp, nextExp - expected[k]));
    let best = null;
    silences.forEach((s, idx) => {
      const mid = (s.start + s.end) / 2;
      if (used.has(idx) || mid <= prev + minGap || mid >= duration - minGap) return;
      if (Math.abs(mid - expected[k]) > win) return;
      const len = s.end - s.start;
      if (!best || len > best.len) best = { idx, mid, len };
    });
    let cut = best ? best.mid : expected[k];
    if (best) used.add(best.idx);
    cut = Math.min(Math.max(cut, prev + minGap), duration - minGap * (expected.length - k));
    cuts.push(Math.round(cut * 1000) / 1000);
  }
  return cuts;
}

// ---------------------------------------------------------------------------
// Caption timing that follows the voice (12-05 owner report: captions ran
// ahead of the narration). The old estimate spread a section's words evenly
// over its whole clip, pauses included, so every comma pause pulled the
// captions further ahead. Now words are placed on SPEECH time only (the clip
// minus the pauses silencedetect found), and each phrase (text up to a comma
// or full stop) is pinned to the pause nearest its expected end.
// ---------------------------------------------------------------------------
const PHRASE_END = /[،,۔.!?؟؛;:…]$/;

/** Speech intervals of [0, duration]: everything that is not a pause. */
export function speechIntervals(silences, duration, { minSpeech = 0.06 } = {}) {
  const sil = (silences || [])
    .map((s) => ({ start: Math.max(0, s.start), end: Math.min(duration, s.end) }))
    .filter((s) => s.end - s.start > 0.05)
    .sort((a, b) => a.start - b.start);
  const out = [];
  let t = 0;
  for (const s of sil) {
    if (s.start - t >= minSpeech) out.push({ a: t, b: s.start });
    t = Math.max(t, s.end);
  }
  if (duration - t >= minSpeech) out.push({ a: t, b: duration });
  return out.length ? out : [{ a: 0, b: duration }];
}

// Real time of a point `p` seconds into the speech. At an exact interval
// edge, `startOfNext` puts a word's START after the pause, not before it.
function speechToReal(intervals, p, startOfNext = false) {
  let acc = 0;
  for (let i = 0; i < intervals.length; i++) {
    const len = intervals[i].b - intervals[i].a;
    if (p < acc + len - 1e-9 || (!startOfNext && p <= acc + len + 1e-9) || i === intervals.length - 1) {
      return intervals[i].a + Math.min(len, Math.max(0, p - acc));
    }
    acc += len;
  }
  return intervals.length ? intervals[intervals.length - 1].b : 0;
}

const URDU_MARKS = /[\u064B-\u065F\u0670]/g;
// Spread `words` over the speech inside [from, to], by spoken character share.
function placeWords(words, intervals, from, to) {
  const inside = intervals
    .map((iv) => ({ a: Math.max(iv.a, from), b: Math.min(iv.b, to) }))
    .filter((iv) => iv.b - iv.a > 0.02);
  const span = inside.length ? inside : [{ a: from, b: Math.max(to, from + 0.1) }];
  const speech = span.reduce((n, iv) => n + iv.b - iv.a, 0);
  const weight = (w) => String(w || '').replace(URDU_MARKS, '').length + 1;
  const total = words.reduce((n, w) => n + weight(w), 0) || 1;
  let p = 0;
  return words.map((w) => {
    const len = speech * weight(w) / total;
    const s = speechToReal(span, p, true);
    const e = speechToReal(span, p + len, false);
    p += len;
    return { w, s: Math.round(s * 1000) / 1000, d: Math.round(Math.max(0.05, e - s) * 1000) / 1000 };
  });
}

/**
 * Caption word timings for one section's audio, following the real speech.
 * @param {string} text the caption line (Urdu or Roman)
 * @param {number} duration the section's audio length in seconds
 * @param {{start:number,end:number}[]} silences pauses in this section, in its own time
 * @returns {{w:string,s:number,d:number}[]}
 */
// opts.splitWithoutPause (12-09, default true 12-17): split multi-phrase sections
// at expected punctuation boundaries even when silencedetect finds no pause >=0.2s.
export function speechWordTimings(text, duration, silences = [], { splitWithoutPause = true } = {}) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (!words.length || !(duration > 0)) return [];
  const intervals = speechIntervals(silences, duration);
  const first = intervals[0].a;
  const last = intervals[intervals.length - 1].b;
  // phrases end at punctuation; a pause INSIDE the speech is a candidate end
  const phrases = [];
  let cur = [];
  words.forEach((w, i) => {
    cur.push(w);
    if (PHRASE_END.test(w) || i === words.length - 1) { phrases.push(cur); cur = []; }
  });
  const inner = [];
  for (let i = 0; i + 1 < intervals.length; i++) inner.push({ start: intervals[i].b, end: intervals[i + 1].a });
  if (phrases.length > 1 && (inner.length || splitWithoutPause)) {
    const speech = intervals.reduce((n, iv) => n + iv.b - iv.a, 0);
    const expected = expectedBoundaries(phrases.map((ph) => ph.join(' ')), speech).map((p) => speechToReal(intervals, p));
    const span = Math.max(0.05, last - first);
    const minGap = Math.min(0.3, span / (phrases.length * 2));
    const cuts = pickSectionCuts(
      expected.map((e) => e - first),
      inner.map((s) => ({ start: s.start - first, end: s.end - first })),
      span,
      { minGap },
    ).map((c) => Math.round((first + c) * 1000) / 1000);
    const edges = [first, ...cuts, last];
    return phrases.flatMap((ph, k) => placeWords(ph, intervals, edges[k], edges[k + 1]));
  }
  return placeWords(words, intervals, first, last);
}

// ---------------------------------------------------------------------------
// 12-12 SILENT-SECTION GUARD (kit endHold — Diffday only). The 12-10 end fade
// ran on the whole take's clock and muted Diffday's last section: captions,
// no voice. The take check cannot see that (it listens to the take before the
// cuts), so the cut sections are measured, and one that came out silent stops
// the Gemini voice — the kit's backup voice speaks the Short instead.
// ---------------------------------------------------------------------------

/** Samples of a 16-bit PCM WAV (every channel, in order) from its RIFF bytes, or null. */
export function wavSamples16(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let bits = 0;
  let data = null;
  for (let off = 12; off + 8 <= buf.length;) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') bits = buf.readUInt16LE(off + 22);
    if (id === 'data') { data = buf.subarray(off + 8, off + 8 + Math.min(size, buf.length - off - 8)); break; }
    off += 8 + size + (size % 2);
  }
  if (!data || bits !== 16) return null;
  const out = new Int16Array(data.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = data.readInt16LE(i * 2);
  return out;
}

/** Loudness in dB RMS (0 dB = full scale): -Infinity for silence, null when not 16-bit PCM. */
export function wavLevelDb(buf) {
  const s = wavSamples16(buf);
  if (!s) return null;
  let sum = 0;
  for (let i = 0; i < s.length; i++) sum += s[i] * s[i];
  return s.length ? 10 * Math.log10(sum / s.length / 32768 / 32768) : -Infinity;
}

/**
 * Indices of the sections that are (near) silent: `belowDb` or more under
 * the loudest one. Speech level inside one take stays within a few dB, even
 * for a quiet sentence with its pauses, so that much under is not speech.
 * An unreadable file (null) raises no alarm.
 */
export function quietSections(levels, { belowDb = 30 } = {}) {
  const heard = levels.filter((l) => l !== null).map((l) => (Number.isFinite(l) ? l : -Infinity));
  const loudest = heard.length ? Math.max(...heard) : null;
  if (loudest === null) return [];
  if (loudest < -60) return levels.map((_, i) => i); // nothing was spoken at all
  return levels.flatMap((l, i) => (l !== null && l < loudest - belowDb ? [i] : []));
}
