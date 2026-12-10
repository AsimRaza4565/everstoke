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

test('kit: pace, word timing, beat pause and end hold are Diffday-only', () => {
  const d = resolveBrand('diffday');
  assert.equal(d.captionAlign, 'whisper');
  assert.equal(d.ttsWordsPerSec, 2.55);
  assert.equal(d.sectionGap, 0.3);
  assert.equal(d.endHold, 1);
  assert.doesNotMatch(d.ttsStyle, /fast|brisk/i, 'the voice is no longer told to hurry');
  for (const slug of ['everstoke', 'ankahi-tareekh']) {
    const b = resolveBrand(slug);
    for (const k of ['captionAlign', 'ttsWordsPerSec', 'sectionGap', 'endHold']) assert.equal(b[k], undefined, `${slug}.${k}`);
  }
});

// a real 4 s WAV (ffmpeg tone) stands in for the voice
const FF = resolveBinary('ffmpeg');
// the Test Suite workflow has no ffmpeg (the autopilot installs it): these
// three make real audio, so they skip there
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
