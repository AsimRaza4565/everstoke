// Tight audio pacing for Shorts (12-16, Everstoke): trims leading/trailing dead
// air and compresses long mid-line pauses on YouTube audio while keeping word
// caption timestamps locked to the speech. Pure planning logic here; ffmpeg runs
// in youtube-engine.mjs around it.
import { compressPauses } from './ig-short.mjs';
import { speechIntervals, speechWordTimings } from './voice-split.mjs';

const round3 = (n) => Math.round(n * 1000) / 1000;

/**
 * Compute kept audio spans `[start, end]` and compressed-timeline silences
 * from ffmpeg `silencedetect` output over an audio file of `duration` seconds.
 */
export function buildSpeechKeepPlan(silences, duration, { lead = 0.03, tail = 0.1, maxGap = 0.22 } = {}) {
  const dur = Number(duration);
  if (!(dur > 0)) return null;
  const intervals = speechIntervals(silences, dur, { minSpeech: 0.04 });
  if (!intervals.length) return null;

  const keep = [];
  const trimmedSilences = [];
  let curStart = Math.max(0, intervals[0].a - lead);
  const leadPad = intervals[0].a - curStart;
  if (leadPad > 0.01) trimmedSilences.push({ start: 0, end: round3(leadPad) });

  let outTime = intervals[0].b - curStart;
  for (let i = 0; i < intervals.length - 1; i++) {
    const prevEnd = intervals[i].b;
    const nextStart = intervals[i + 1].a;
    const gap = nextStart - prevEnd;
    if (gap <= maxGap) {
      if (gap > 0.01) trimmedSilences.push({ start: round3(outTime), end: round3(outTime + gap) });
      outTime += gap + (intervals[i + 1].b - nextStart);
      continue;
    }
    const half = maxGap / 2;
    keep.push([round3(curStart), round3(prevEnd + half)]);
    outTime += half;
    trimmedSilences.push({ start: round3(outTime), end: round3(outTime + maxGap) });
    curStart = nextStart - half;
    outTime += half + (intervals[i + 1].b - nextStart);
  }

  const lastEnd = intervals[intervals.length - 1].b;
  const keepEnd = Math.min(dur, lastEnd + tail);
  keep.push([round3(curStart), round3(Math.max(curStart + 0.05, keepEnd))]);
  const tailPad = keepEnd - lastEnd;
  if (tailPad > 0.01) trimmedSilences.push({ start: round3(outTime), end: round3(outTime + tailPad) });

  const keptDur = round3(keep.reduce((s, [a, b]) => s + (b - a), 0));
  if (!(keptDur > 0.2)) return null;
  return { keep, silences: trimmedSilences, duration: keptDur };
}

/**
 * Plan silence trimming and aligned word timings for one spoken Shorts section.
 * Returns `{ keep, words, duration, trimmed }` or `null` when unavailable.
 */
export function planSectionTightening(narration, text, silences = [], { lead = 0.03, tail = 0.1, maxGap = 0.22 } = {}) {
  if (!narration?.file) return null;
  const words = Array.isArray(narration.words) ? narration.words : [];

  // Edge-TTS and OpenAI Whisper provide real per-word timestamps: trim spans and
  // word timestamps together via compressPauses.
  if (narration.engine !== 'kokoro' && words.length > 0) {
    const squeezed = compressPauses(words, { maxGap, lead, tail, duration: narration.duration ?? null });
    if (!squeezed || !(squeezed.duration > 0.2)) return null;
    const rawDur = Number(narration.duration);
    const trimmed = !Number.isFinite(rawDur) || squeezed.duration < rawDur - 0.06 || squeezed.keep.length > 1 || squeezed.keep[0][0] > 0.04;
    return {
      keep: squeezed.keep,
      words: squeezed.words,
      duration: squeezed.duration,
      trimmed,
    };
  }

  // Kokoro writes a PCM WAV whose word timings are uniform estimates: tighten
  // from real silencedetect intervals and re-map captions onto active speech.
  const rawDur = Number(narration.duration);
  if (!(rawDur > 0)) return null;
  const plan = buildSpeechKeepPlan(silences, rawDur, { lead, tail, maxGap });
  if (!plan) return null;
  const trimmed = plan.duration < rawDur - 0.06 || plan.keep.length > 1 || plan.keep[0][0] > 0.04;
  const spokenText = String(text || words.map((w) => w.w).join(' ')).trim();
  const reWords = spokenText
    ? speechWordTimings(spokenText, plan.duration, plan.silences, { splitWithoutPause: true })
    : words;
  return {
    keep: plan.keep,
    words: reWords.length ? reWords : words,
    duration: plan.duration,
    trimmed,
  };
}
