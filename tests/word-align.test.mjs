// 12-10 Diffday owner report: "the video is too fast, and in some places the
// captions are being written before the voice pronounces them", and the last
// word sounded cut off. Real word times (faster-whisper), a pace limit, a
// breath after each beat and an end hold — all Diffday-only kit fields.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { alignWords, mergeHeard, cutsFromWords, tempoFor, sameWord } from '../lib/word-align.mjs';
import { compareTranscript } from '../lib/voice-check.mjs';
import { resolveBinary } from '../lib/ffmpeg.mjs';
import { wavSamples16, wavLevelDb, quietSections } from '../lib/voice-split.mjs';

process.env.PIXABAY_API_KEY ||= 'test-key';
const { narrateGeminiStory } = await import('../youtube-engine.mjs');
const { resolveBrand } = await import('../lib/brand-resolve.mjs');

// what faster-whisper heard in the first seconds of the 12-10 Short
const HEARD = [
  { w: 'finally', s: 0.38, e: 1.04 }, { w: 'make', s: 1.04, e: 1.34 }, { w: 'self', s: 1.34, e: 1.52 },
  { w: '-hosting', s: 1.52, e: 1.96 }, { w: 'your', s: 1.96, e: 2.10 }, { w: 'own', s: 2.10, e: 2.22 },
  { w: 'email', s: 2.22, e: 2.40 }, { w: 'server', s: 2.40, e: 2.74 }, { w: 'actually', s: 2.74, e: 3.28 },
  { w: 'work?', s: 3.28, e: 3.54 }, { w: 'Using', s: 4.18, e: 4.36 }, { w: 'Quen,', s: 4.36, e: 4.68 },
  { w: 'Ibrahim', s: 4.82, e: 4.96 }, { w: 'Diallo', s: 4.96, e: 5.42 }, { w: 'set', s: 5.42, e: 5.70 },
  { w: 'up', s: 5.70, e: 5.84 }, { w: 'Ubuntu', s: 5.84, e: 6.06 }, { w: '2404', s: 6.06, e: 7.10 },
  { w: 'with', s: 7.10, e: 7.30 }, { w: 'post', s: 7.30, e: 7.50 }, { w: '-fix,', s: 7.50, e: 7.78 },
];
const SCRIPT = 'Can AI finally make self-hosting your own email server actually work? Using Qwen, Ibrahim Diallo set up Ubuntu 24.04 with Postfix,'.split(' ');

test('mergeHeard: whisper\'s "-hosting" / "-fix," pieces join the word before them', () => {
  const m = mergeHeard(HEARD);
  assert.deepEqual(m.find((h) => h.k === 'selfhosting'), { w: 'self-hosting', s: 1.34, e: 1.96, k: 'selfhosting' });
  assert.ok(m.find((h) => h.k === 'postfix'));
});

test('alignWords (12-10 real take): every script word gets the time it was SAID, in order', () => {
  const t = alignWords(SCRIPT, HEARD, { start: 0, end: 8 });
  assert.equal(t.length, SCRIPT.length);
  const at = (w) => t[SCRIPT.indexOf(w)];
  assert.equal(at('self-hosting').s, 1.34);
  assert.equal(at('Qwen,').s, 4.36, '"Qwen" vs the model\'s "Quen" still matches');
  assert.equal(at('24.04').s, 6.06, 'the version number is placed where it was said (1.04 s long)');
  assert.equal(at('24.04').e, 7.10);
  assert.equal(at('Postfix,').s, 7.30);
  // the two opening words the model did not report sit before "finally"
  assert.ok(t[0].s >= 0 && t[1].e <= 0.38 + 1e-9);
  for (let i = 1; i < t.length; i++) assert.ok(t[i].s >= t[i - 1].s, 'times never go backwards');
});

test('alignWords: a transcript that does not fit the script gives null (estimated times kept)', () => {
  assert.equal(alignWords(['totally', 'different', 'words', 'here'], [{ w: 'hello', s: 0, e: 1 }]), null);
  assert.equal(alignWords(['a'], []), null);
});

test('sameWord: spelling noise matches, different words do not', () => {
  assert.ok(sameWord('ibrahim', 'ibraheem'));
  assert.ok(sameWord('qwen', 'quen'));
  assert.ok(!sameWord('desk', 'dock'));
});

test('cutsFromWords: a cut sits in the middle of the gap between two sections', () => {
  const times = [{ s: 0, e: 1 }, { s: 1, e: 2 }, { s: 3, e: 4 }];
  assert.deepEqual(cutsFromWords([2, 1], times), [2.5]);
});

test('tempoFor: the 12-10 take (~176 words/min) is slowed to the 153 target; a calm take is kept', () => {
  assert.equal(tempoFor(70, 23.9, 2.55), 0.871);
  assert.equal(tempoFor(60, 24, 2.55), 1);
  assert.equal(tempoFor(100, 20, 2.55), 0.85, 'never slower than 85%');
  assert.equal(tempoFor(70, 20, 0), 1, 'no target, no change');
});

test('take check (12-10 regression): a name spelled differently is not a slip, "dock" still is', () => {
  const line = 'Using Qwen, Ibrahim Diallo set up a mail server on his desk.';
  assert.equal(compareTranscript(line, 'Using Quen, Ibraheem Diallo set up a mail server on his desk.').ok, true);
  assert.deepEqual(compareTranscript(line, 'Using Qwen, Ibrahim Diallo set up a mail server on his dock.').missing, ['desk']);
  assert.equal(compareTranscript('Ibrahim set it up.', 'Ibraheem set it up.').ok, true, 'a name opening a sentence too');
});

test('kit: pace, word timing, and beat pause are Diffday-only; Everstoke uses endHold only', () => {
  const d = resolveBrand('diffday');
  assert.equal(d.captionAlign, 'whisper');
  assert.equal(d.ttsWordsPerSec, 2.55);
  assert.equal(d.sectionGap, 0.3);
  assert.equal(d.endHold, 1);
  assert.doesNotMatch(d.ttsStyle, /fast|brisk/i, 'the voice is no longer told to hurry');
  for (const slug of ['everstoke', 'ankahi-tareekh']) {
    const b = resolveBrand(slug);
    assert.equal(b.captionAlign, slug === 'ankahi-tareekh' ? 'groq-ur' : undefined, `${slug}.captionAlign`);
    for (const k of ['ttsWordsPerSec', 'sectionGap']) assert.equal(b[k], undefined, `${slug}.${k}`);
  }
  assert.equal(resolveBrand('ankahi-tareekh').endHold, undefined, 'ankahi-tareekh.endHold');
  assert.equal(resolveBrand('everstoke').endHold, 0.35, 'everstoke.endHold');
});

// a real 4 s WAV (ffmpeg tone) stands in for the voice
const FF = resolveBinary('ffmpeg');
// the Test Suite workflow has no ffmpeg (the autopilot installs it): the
// real-audio tests below skip there
const NO_FF = spawnSync(FF, ['-version']).error ? 'needs ffmpeg (not installed on this machine)' : false;
const toneSynth = (calls) => async (text, { outFile }) => {
  calls.push(text);
  fs.mkdirSync('pixabay-pool', { recursive: true });
  execFileSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=4:sample_rate=24000', '-ac', '1', '-c:a', 'pcm_s16le', outFile]);
  return { file: outFile, duration: 4 };
};
const sections = [{ text: 'One two three.' }, { text: 'Four five?' }];
const heard4 = [
  { w: 'One', s: 0.1, e: 0.5 }, { w: 'two', s: 0.5, e: 0.9 }, { w: 'three.', s: 0.9, e: 1.5 },
  { w: 'Four', s: 2.1, e: 2.8 }, { w: 'five?', s: 2.8, e: 3.95 },
];

test('narrateGeminiStory + captionAlign: cuts and captions follow the heard words; a fast take is slowed', { skip: NO_FF }, async () => {
  const parts = await narrateGeminiStory(sections, 'wa-test', { voice: 'Puck', captionAlign: 'whisper', ttsWordsPerSec: 1, endHold: 1 }, {
    synth: toneSynth([]), align: () => heard4,
  });
  // 5 words over 3.85 s = 1.3 words/s, target 1: slowed to 85% (the floor)
  const tempo = 0.85;
  assert.ok(Math.abs(parts[0].duration - (1.8 / tempo)) < 0.01, `cut in the 1.5-2.1 gap, scaled: ${parts[0].duration}`);
  assert.ok(Math.abs(parts[0].duration + parts[1].duration - 4 / tempo) < 0.02, 'the whole take is longer by 1/tempo');
  assert.deepEqual(parts[0].words.map((w) => w.w), ['One', 'two', 'three.']);
  assert.ok(Math.abs(parts[0].words[0].s - 0.1 / tempo) < 0.002);
  // section 2's caption times are local to its own clip
  assert.ok(Math.abs(parts[1].words[0].s - (2.1 / tempo - 1.8 / tempo)) < 0.002, `${parts[1].words[0].s}`);
  for (const p of parts) assert.ok(fs.existsSync(p.file));
  const real = Number(execFileSync(FF.replace(/ffmpeg(\.exe)?$/i, (m, x) => 'ffprobe' + (x || '')), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', parts[1].file], { encoding: 'utf8' }).trim() || 'NaN');
  if (!Number.isNaN(real)) assert.ok(Math.abs(real - parts[1].duration) < 0.05, 'the slowed audio really is that long');
  for (const p of parts) fs.rmSync(p.file, { force: true });
});

test('narrateGeminiStory: kits without captionAlign never run the word timing (Ankahi, Everstoke unchanged)', { skip: NO_FF }, async () => {
  let called = 0;
  const parts = await narrateGeminiStory(sections, 'wa-test2', { voice: 'Puck' }, {
    synth: toneSynth([]), align: () => { called++; return heard4; },
  });
  assert.equal(called, 0);
  assert.equal(parts.length, 2);
  for (const p of parts) fs.rmSync(p.file, { force: true });
});

test('narrateGeminiStory: word timing unavailable keeps the estimated captions', { skip: NO_FF }, async () => {
  const parts = await narrateGeminiStory(sections, 'wa-test3', { voice: 'Puck', captionAlign: 'whisper', ttsWordsPerSec: 1 }, {
    synth: toneSynth([]), align: () => null,
  });
  assert.equal(parts.length, 2);
  assert.ok(Math.abs(parts[0].duration + parts[1].duration - 4) < 0.01, 'no tempo change without word times');
  assert.equal(parts[0].words.length, 3);
  for (const p of parts) fs.rmSync(p.file, { force: true });
});

// ---------------------------------------------------------------------------
// 12-12 Diffday owner report: "the last sentence was written in the captions
// but not spoken — the video was mute for the last sentence". The 12-10 end
// fade ran on the whole take's clock; by the last section it had long ended
// and the section came out silent. The section is now cut on its own sample
// clock before the fade, and a section without sound stops the voice.
// ---------------------------------------------------------------------------
const wavOf = (samples) => {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(v, i * 2));
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8);
  head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(24000, 24); head.writeUInt32LE(48000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
};
const tone = (n, amp = 8000) => Array.from({ length: n }, (_, i) => Math.round(amp * Math.sin(2 * Math.PI * 300 * i / 24000)));
const rmsDb = (s, from = 0, to = s.length) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += s[i] * s[i];
  return from < to ? 10 * Math.log10(sum / (to - from) / 32768 / 32768) : -Infinity;
};

test('wavLevelDb / quietSections: a muted section stands out, a quiet sentence does not', () => {
  const sine = 20 * Math.log10(8000 / Math.SQRT2 / 32768);
  const loud = wavLevelDb(wavOf(tone(24000)));
  assert.ok(Math.abs(loud - sine) < 0.1, `a sine at amplitude 8000 measures ${sine.toFixed(1)} dB, got ${loud}`);
  assert.equal(wavLevelDb(wavOf(new Array(24000).fill(0))), -Infinity);
  assert.equal(wavLevelDb(Buffer.from('not a wav')), null);
  assert.deepEqual(quietSections([loud, loud - 2, loud - 6]), []);
  assert.deepEqual(quietSections([loud, loud - 2, loud - 12]), [], 'a quieter sentence with its pauses is still speech');
  assert.deepEqual(quietSections([loud, loud - 2, -Infinity]), [2], 'the muted last section');
  assert.deepEqual(quietSections([-Infinity, -Infinity]), [0, 1], 'a take with no sound at all');
  assert.deepEqual(quietSections([loud, null]), [], 'an unreadable file raises no false alarm');
});

const diffday = { voice: 'Puck', captionAlign: 'whisper', ttsWordsPerSec: 1, endHold: 1 };
const leftBehind = (tag) => fs.readdirSync('pixabay-pool').filter((f) => f.includes(tag));

test('narrateGeminiStory + endHold: the last section keeps its sound, only its last 60 ms fade (12-12 regression)', { skip: NO_FF }, async () => {
  const parts = await narrateGeminiStory(sections, 'wa-fix', diffday, { synth: toneSynth([]), align: () => heard4 });
  try {
    const bufs = parts.map((p) => fs.readFileSync(p.file));
    const levels = bufs.map(wavLevelDb);
    assert.ok(Math.abs(levels[1] - levels[0]) < 0.5, `the last section is as loud as the first: ${levels[1]} dB against ${levels[0]} dB`);
    assert.deepEqual(quietSections(levels), []);
    const last = wavSamples16(bufs[1]);
    const fadeAt = last.length - Math.round(0.06 * 24000);
    assert.ok(Math.abs(rmsDb(last, 0, fadeAt) - levels[0]) < 0.5, 'full level right up to the last 60 ms');
    assert.ok(rmsDb(last, last.length - Math.round(0.02 * 24000)) < levels[0] - 6, 'the final 20 ms fade out');
  } finally {
    for (const p of parts) fs.rmSync(p.file, { force: true });
  }
});

test('narrateGeminiStory + endHold: a section that came out silent stops the voice (the backup voice speaks the Short)', { skip: NO_FF }, async () => {
  // the "take" is a tone that stops right at the section cut: its last section carries no sound
  const stopsAtCut = async (text, { outFile }) => {
    fs.mkdirSync('pixabay-pool', { recursive: true });
    execFileSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=1.8:sample_rate=24000', '-af', 'apad', '-t', '4', '-ac', '1', '-c:a', 'pcm_s16le', outFile]);
    return { file: outFile, duration: 4 };
  };
  await assert.rejects(
    narrateGeminiStory(sections, 'wa-silent', diffday, { synth: stopsAtCut, align: () => heard4 }),
    /silent/,
  );
  assert.deepEqual(leftBehind('wa-silent'), [], 'the unusable sections are not left behind');
});

test('narrateGeminiStory without endHold: every section is still the plain cut of the take (Ankahi, Everstoke unchanged)', { skip: NO_FF }, async () => {
  let keep = null;
  const synth = async (text, opts) => {
    const r = await toneSynth([])(text, opts);
    keep = `${r.file}.keep.wav`;
    fs.copyFileSync(r.file, keep);
    return r;
  };
  const parts = await narrateGeminiStory(sections, 'wa-plain', { voice: 'Puck' }, { synth, align: () => heard4 });
  try {
    let at = 0;
    parts.forEach((p, i) => {
      const ref = `pixabay-pool/wa-plain-ref-${i}.wav`;
      execFileSync(FF, ['-v', 'error', '-y', '-i', keep, '-ss', String(at), '-to', String(at + p.duration), '-c:a', 'pcm_s16le', ref]);
      assert.ok(fs.readFileSync(ref).equals(fs.readFileSync(p.file)), `section ${i + 1} is byte for byte the cut the engine has always made`);
      fs.rmSync(ref, { force: true });
      at += p.duration;
    });
  } finally {
    for (const p of parts) fs.rmSync(p.file, { force: true });
    fs.rmSync(keep, { force: true });
  }
});

test('groqWords supports English word timestamps via whisper-large-v3-turbo', async () => {
  const { groqWords } = await import('../lib/word-align.mjs');
  const wav = 'pixabay-pool/groq-words-test.wav';
  fs.mkdirSync('pixabay-pool', { recursive: true });
  fs.writeFileSync(wav, wavOf(tone(4800)));
  let modelSent = '';
  let langSent = '';
  try {
    const words = await groqWords(wav, {
      apiKey: 'gsk_test',
      ff: '__missing__',
      fetchImpl: async (url, init) => {
        modelSent = init.body.get('model');
        langSent = init.body.get('language');
        return {
          ok: true,
          json: async () => ({ words: [{ word: 'Claude', start: 0.1, end: 0.45 }, { word: 'ships', start: 0.5, end: 0.9 }] }),
        };
      },
    });
    assert.equal(modelSent, 'whisper-large-v3-turbo');
    assert.equal(langSent, 'en');
    assert.deepEqual(words, [{ w: 'Claude', s: 0.1, e: 0.45 }, { w: 'ships', s: 0.5, e: 0.9 }]);
  } finally {
    fs.rmSync(wav, { force: true });
  }
});
