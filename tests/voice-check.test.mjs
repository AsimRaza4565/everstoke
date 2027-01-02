// 12-09 voice take check (owner go): Diffday's preview voice said "fitting on
// a dock" where the script and the captions said "desk".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolveBinary } from '../lib/ffmpeg.mjs';
import { compareTranscript, findRepeatedWordSpan, speechTokens } from '../lib/voice-check.mjs';

const FF = resolveBinary('ffmpeg');
const NO_FF = spawnSync(FF, ['-version']).error ? 'needs ffmpeg (not installed on this machine)' : false;

process.env.PIXABAY_API_KEY ||= 'test-key';
const { narrateGeminiStory } = await import('../youtube-engine.mjs');
const { resolveBrand } = await import('../lib/brand-resolve.mjs');

const LINE = 'The Intel N100 mini PC handled about 95% of a month’s office workload, fitting on a desk.';

test('compareTranscript (regression): the real "dock" slip is caught', () => {
  assert.deepEqual(compareTranscript(LINE, "The Intel N100 mini PC handled about 95% of a month's office workload fitting on a dock"), { ok: false, missing: ['desk'] });
});

test('compareTranscript: a dropped word is a slip too', () => {
  assert.deepEqual(compareTranscript('Mobile plugins can finally run commands.', 'Mobile plugins can run commands.').missing, ['finally']);
});

test('compareTranscript (regression): repeated closing/hallucinated sentence is caught', () => {
  const s = 'Claude Whiteboards is out. Will you use Claude to turn your brainstorms into slide decks?';
  const repeated = 'Claude Whiteboards is out. Will you use Claude to turn your brainstorms into slide decks? Will you use Claude to turn your brainstorms into slide decks?';
  const res = compareTranscript(s, repeated);
  assert.equal(res.ok, false);
  assert.match(res.missing[0], /^repeated /);
});

test('compareTranscript: numbers, names, acronyms, hyphens, apostrophes and joined words are no false alarm', () => {
  const cases = [
    [LINE, 'The Intel N one hundred mini P C handled about ninety five percent of a months office workload, fitting on a desk.'],
    ['But its four efficiency‑cores, single‑channel RAM and limited PCIe lanes force Windows onto SSD virtual memory.', 'But its four efficiency cores single channel ram and limited PCI E lanes force Windows onto SSD virtual memory'],
    ['Tauri 2.13 adds a pacman target that writes PKGBUILD files.', 'Tauri two point thirteen adds a Pac-Man target that writes package build files'],
    ['Use the web socket API.', 'Use the websocket API.'],
    ['GTK 0.19 fixes glib’s bug.', 'GTK zero point nineteen fixes glibs bug.'],
    ['Marlin-4B just hit 114.9 tok/s on an M4 Max.', 'Marlin 4B just hit 114.9 tokens per second on an M4 Max.'],
    ['CI/CD uploads hit 500 MB/s and 1200 req/s.', 'CI CD uploads hit 500 megabytes per second and 1200 requests per second.'],
  ];
  for (const [s, t] of cases) assert.deepEqual(compareTranscript(s, t), { ok: true, missing: [] }, t);
});

test('speechTokens: lowercase, no apostrophes, hyphens split', () => {
  assert.deepEqual(speechTokens('Month’s single‑channel, OK.').map((t) => t.w), ['months', 'single', 'channel', 'ok']);
});

test('diffday and everstoke check their Gemini takes; Ankahi does not', () => {
  assert.equal(resolveBrand('diffday').ttsVerify, true);
  assert.equal(resolveBrand('everstoke').ttsVerify, true);
  assert.equal(resolveBrand('ankahi-tareekh').ttsVerify, undefined);
});

const sections = [{ text: 'Fitting on a desk.' }, { text: 'Would you buy one?' }];
const fakeSynth = (calls) => async (text, { outFile }) => {
  calls.push(text);
  fs.mkdirSync('pixabay-pool', { recursive: true });
  fs.writeFileSync(outFile, 'x');
  return { file: outFile, duration: 3 };
};

test('a take that slips twice throws (the renderer then uses the backup voice), after exactly one retake', async () => {
  const calls = [];
  let heard = 0;
  await assert.rejects(
    narrateGeminiStory(sections, 'vc-test', { voice: 'Puck', ttsVerify: true }, {
      synth: fakeSynth(calls),
      transcribe: async () => { heard++; return { text: 'Fitting on a dock. Would you buy one?', model: 'fake' }; },
    }),
    /does not match the script \(desk\)/,
  );
  assert.equal(calls.length, 2, 'one fresh take, no more');
  assert.equal(heard, 2);
  assert.equal(fs.existsSync('pixabay-pool/yt-tts-vc-test-full.wav'), false, 'the wrong take is removed');
});

test('a kit without ttsVerify makes one take and never transcribes', async () => {
  const calls = [];
  let heard = 0;
  await assert.rejects(
    narrateGeminiStory(sections, 'vc-test2', { voice: 'Puck' }, {
      synth: async (text) => { calls.push(text); return { duration: 0 }; },
      transcribe: async () => { heard++; return null; },
    }),
    /unknown length/,
  );
  assert.equal(calls.length, 1);
  assert.equal(heard, 0);
});

test('findRepeatedWordSpan catches zEfyRRtFNRQ-style repeated Urdu closing even with Whisper spelling drift', () => {
  const script = 'طلاس کی اس جنگ نے وسطی ایشیا میں عباسی اثر و رسوخ بڑھایا۔';
  const makeWords = (arr, start, step = 0.4) => arr.map((w, i) => ({
    w,
    s: Math.round((start + i * step) * 100) / 100,
    e: Math.round((start + i * step + step - 0.05) * 100) / 100,
  }));
  const c1 = 'طلاس کی اس جنگ نے وسطی ایشیا میں عباسی اثر و رسوخ بڑھایا۔'.split(' ');
  // Simulate Whisper drift on copy 2: "تلاش" (2 edits from "طلاس") + "پڑھایا" (1 edit from "بڑھایا")
  const c2 = 'تلاش کی اس جنگ نے وسطی ایشیا میں عباسی اثر و رسوخ پڑھایا۔'.split(' ');
  const heard = [...makeWords(c1, 31.0), ...makeWords(c2, 36.6)];
  const rep = findRepeatedWordSpan(script, heard);
  assert.ok(rep, 'must detect repeated Urdu closing');
  assert.equal(rep.isTrailing, true);
  assert.equal(rep.dupStartIdx, c1.length, 'must cut before fuzzy-matched opener تلاش');
  assert.ok(rep.trimAt > 36.1 && rep.trimAt < 36.6, `trimAt=${rep.trimAt}`);

  // Clean take returns null
  assert.equal(findRepeatedWordSpan(script, makeWords(c1, 31.0)), null);
});

test('narrateGeminiStory (groq-ur): retakes once when Urdu closing repeats and skips duplicate cleanly', { skip: NO_FF }, async () => {
  const urSections = [
    { text: 'طلاس کی جنگ نے وسطی ایشیا میں عباسی اثر بڑھایا۔' },
    { text: 'یہ ایک اہم تاریخی واقعہ تھا۔' },
  ];
  const makeWav = (file, sec = 6) => {
    const sr = 16000;
    const samples = sr * sec;
    const buf = Buffer.alloc(44 + samples * 2);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + samples * 2, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sr, 24);
    buf.writeUInt32LE(sr * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(samples * 2, 40);
    fs.mkdirSync('pixabay-pool', { recursive: true });
    fs.writeFileSync(file, buf);
    return sec;
  };
  let synthCalls = 0;
  let alignCalls = 0;
  const dupWords = [
    'طلاس', 'کی', 'جنگ', 'نے', 'وسطی', 'ایشیا', 'میں', 'عباسی', 'اثر', 'بڑھایا',
    'یہ', 'ایک', 'اہم', 'تاریخی', 'واقعہ', 'تھا',
    'یہ', 'ایک', 'اہم', 'تاریخی', 'واقعہ', 'تھا',
  ].map((w, i) => ({ w, s: i * 0.3, e: i * 0.3 + 0.25 }));
  const cleanWords = dupWords.slice(0, 16);

  const parts = await narrateGeminiStory(urSections, 'ur-dedup-test', { voice: 'hi-in-tutor-1', captionAlign: 'groq-ur' }, {
    synth: async (_text, { outFile }) => ({ file: outFile, duration: makeWav(outFile, ++synthCalls === 1 ? 7 : 5) }),
    align: async () => (++alignCalls === 1 ? dupWords : cleanWords),
  });
  assert.equal(synthCalls, 2, 'one retake on repeated closing');
  assert.equal(alignCalls, 2);
  assert.equal(parts.length, 2);
  assert.ok(Math.abs(parts[0].duration + parts[1].duration - 5) < 0.05, 'uses clean 5s retake');
  for (const p of parts) fs.rmSync(p.file, { force: true });
});
