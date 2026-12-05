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
