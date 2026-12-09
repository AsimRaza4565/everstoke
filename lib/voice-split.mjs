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

// Spread `words` over the speech inside [from, to], by character share.
function placeWords(words, intervals, from, to) {
  const inside = intervals
    .map((iv) => ({ a: Math.max(iv.a, from), b: Math.min(iv.b, to) }))
    .filter((iv) => iv.b - iv.a > 0.02);
  const span = inside.length ? inside : [{ a: from, b: Math.max(to, from + 0.1) }];
  const speech = span.reduce((n, iv) => n + iv.b - iv.a, 0);
  const total = words.reduce((n, w) => n + w.length + 1, 0) || 1;
  let p = 0;
  return words.map((w) => {
    const len = speech * (w.length + 1) / total;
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
// opts.splitWithoutPause (12-09, kit cleanText — Diffday only): see below.
export function speechWordTimings(text, duration, silences = [], { splitWithoutPause = false } = {}) {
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
  let edges = [first, last];
  // 12-09 (splitWithoutPause): also when the section has NO inner pause
  // (pickSectionCuts then cuts at the expected spots). Without it, one edge per
  // section is left, so every phrase after the first gets NaN times and never
  // shows: Diffday's Gemini voice read "But its four efficiency-cores,
  // single-channel RAM..." without pausing at the comma, and the captions
  // stopped at "FOUR". Off for other channels (owner: they stay as they are).
  if (phrases.length > 1 && (inner.length || splitWithoutPause)) {
    const speech = intervals.reduce((n, iv) => n + iv.b - iv.a, 0);
    const expected = expectedBoundaries(phrases.map((ph) => ph.join(' ')), speech).map((p) => speechToReal(intervals, p));
    const cuts = pickSectionCuts(expected, inner, last, { minGap: 0.3 }).map((c) => Math.max(first, c));
    edges = [first, ...cuts, last];
  }
  return phrases.flatMap((ph, k) => placeWords(ph, intervals, edges[k], edges[k + 1]));
}
