// Urdu Shorts (12-05): script contract, speech fixes, caption timing, the
// Gemini voice client and the kit passthrough. English channels must be
// untouched by all of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildUrduShortsPrompt, validUrduScript, fixUrduForSpeech, normalizeUrduScript, romanWordTimings } from '../lib/urdu-script.mjs';
import { wavDurationSec, extractAudio, retryAfterSec, isDailyQuota, synthesizeSpeech } from '../lib/gemini-tts.mjs';
import { registryToKit, languageFields, resolveBrand } from '../lib/brand-resolve.mjs';
import { buildScriptMeta } from '../youtube-engine.mjs';

const line = (ur, roman) => ({ ur, roman });
const goodScript = () => ({
  thumb_headline: 'SULTAN KA KHUFIA RAASTA',
  hook: line('سال تھا چودہ سو ترپن۔', 'Saal tha 1453.'),
  points: [
    { title: 'Na Mumkin Deewarein', ...line('قسطنطنیہ کی دیواریں صدیوں سے کھڑی تھیں۔', 'Qustuntunia ki deewarein sadiyon se khari thin.') },
    { title: 'Nojawan Sultan', ...line('اکیس سال کا ایک نوجوان سلطان آیا۔', 'Ikkees saal ka aik nojawan sultan aaya.') },
    { title: 'Khushki Par Jahaz', ...line('اُس نے جہاز خشکی پر چلا دیے۔', 'Us ne jahaz khushki par chala diye.') },
    { title: 'Fatah', ...line('شہر فتح ہو گیا۔', 'Shehar fatah ho gaya.') },
  ],
  closing: line('دنیا اُسے محمد فاتح کہتی ہے۔', 'Duniya use Muhammad Fateh kehti hai.'),
  broll_query: 'ancient fortress walls',
  facts: ['Constantinople fell to Mehmed II in 1453.'],
});

test('validUrduScript accepts a full script and rejects missing Urdu or Roman lines', () => {
  assert.equal(validUrduScript(goodScript()), true);
  const noUrdu = goodScript(); noUrdu.hook.ur = 'Saal tha 1453';
  assert.equal(validUrduScript(noUrdu), false, 'the voice line must be in Urdu script');
  const noRoman = goodScript(); noRoman.points[2].roman = '';
  assert.equal(validUrduScript(noRoman), false, 'captions need the Roman line');
  const short = goodScript(); short.points = short.points.slice(0, 3);
  assert.equal(validUrduScript(short), false);
  assert.equal(validUrduScript(null), false);
});

test('fixUrduForSpeech gives the year word its zabar (سَن, said "san") and leaves other words alone', () => {
  // owner 12-05: the year is said "san", but bare سن was read as "sun"
  assert.equal(fixUrduForSpeech('سن چودہ سو ترپن میں۔'), 'سَن چودہ سو ترپن میں۔');
  assert.equal(fixUrduForSpeech('یہ سن ۱۴۵۳ تھا'), 'یہ سَن ۱۴۵۳ تھا');
  assert.equal(fixUrduForSpeech('سنہ سات سو باسٹھ'), 'سَن سات سو باسٹھ');
  assert.equal(fixUrduForSpeech('سَن سات سو باسٹھ'), 'سَن سات سو باسٹھ', 'already marked: unchanged');
  assert.equal(fixUrduForSpeech('سنو، یہ کہانی سنا رہا ہوں'), 'سنو، یہ کہانی سنا رہا ہوں');
  assert.equal(fixUrduForSpeech('سنہری دور'), 'سنہری دور');
});

test('normalizeUrduScript maps to the renderer shape with Roman text and Urdu voice lines', () => {
  const s = normalizeUrduScript(goodScript());
  assert.equal(s.language, 'ur');
  assert.equal(s.hook, 'Saal tha 1453.');
  assert.equal(s.hookUr, 'سال تھا چودہ سو ترپن۔');
  assert.equal(s.points.length, 4);
  assert.deepEqual(Object.keys(s.points[0]).sort(), ['line', 'title', 'titleUr', 'ur']);
  assert.equal(s.points[0].titleUr, '', 'no title_ur in the draft: empty, the card falls back to Roman');
  assert.equal(s.thumbHeadline, 'SULTAN KA KHUFIA RAASTA');
  assert.equal(s.brollQuery, 'ancient fortress walls');
  const bad = goodScript(); bad.broll_query = 'قلعہ';
  assert.equal(normalizeUrduScript(bad).brollQuery, '', 'a non-English stock query is dropped');
});

test('romanWordTimings spreads every word inside the spoken length, in order', () => {
  const w = romanWordTimings('Saal tha 1453 aur sultan aaya.', 4);
  assert.equal(w.length, 6);
  assert.equal(w[0].w, 'Saal');
  for (let i = 1; i < w.length; i++) assert.ok(w[i].s > w[i - 1].s);
  const end = w[w.length - 1].s + w[w.length - 1].d;
  assert.ok(end <= 4 && end > 3.4, `ends inside the audio (${end})`);
  assert.deepEqual(romanWordTimings('', 3), []);
});

test('the Urdu prompt carries the fact, safety and pronunciation rules', () => {
  const p = buildUrduShortsPrompt({ brand: { label: 'Ankahi Tareekh', niche: 'history', niches: ['ottoman empire history'] }, themeLine: 'Topic: X' });
  for (const must of ['Never invent quotes', 'prophet', 'No sectarian', 'after 1950', 'سَن', 'title_ur', 'FOOTAGE RULES', '"tags"', 'المامون', 'Roman Urdu', 'Return ONLY valid JSON']) {
    assert.ok(p.includes(must), `prompt mentions: ${must}`);
  }
});

// --- Gemini voice client ---
function wav(seconds, rate = 24000) {
  const data = Buffer.alloc(Math.round(seconds * rate * 2));
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
const audioResponse = (buf) => ({ steps: [{ type: 'model_output', content: [{ type: 'audio', data: buf.toString('base64') }] }] });

test('wavDurationSec reads the length of a PCM WAV and rejects non-WAV bytes', () => {
  assert.equal(wavDurationSec(wav(2.5)), 2.5);
  assert.equal(wavDurationSec(Buffer.from('not audio at all, definitely not RIFF data here')), 0);
});

test('extractAudio, retryAfterSec and isDailyQuota parse API responses', () => {
  assert.equal(extractAudio(audioResponse(wav(1))).length, wav(1).length);
  assert.equal(extractAudio({ steps: [] }), null);
  assert.equal(retryAfterSec('Rate limit exceeded ... Please retry in 24s or upgrade'), 24);
  assert.equal(retryAfterSec('no hint'), null);
  assert.equal(isDailyQuota('Quota exceeded for metric: GenerateRequestsPerDayPerProjectPerModel'), true);
  assert.equal(isDailyQuota('limit: 3 requests per minute on Free Tier'), false);
});

test('synthesizeSpeech waits out a per-minute 429, then writes the WAV', async () => {
  const out = path.join(os.tmpdir(), `gtts-test-${process.pid}.wav`);
  const calls = [];
  const slept = [];
  const responses = [
    { ok: false, status: 429, json: { error: { message: 'limit: 3 requests per minute. Please retry in 10s.' } } },
    { ok: true, status: 200, json: audioResponse(wav(3)) },
  ];
  const fetchImpl = async (url, init) => { calls.push(JSON.parse(init.body)); const r = responses.shift(); return { ok: r.ok, status: r.status, json: async () => r.json }; };
  let t = 1e12;
  const res = await synthesizeSpeech('سال تھا', { voice: 'hi-in-tutor-1', style: 'warm', outFile: out, apiKey: 'k', fetchImpl, sleep: async (ms) => { slept.push(ms); t += ms; }, now: () => t });
  assert.equal(res.duration, 3);
  assert.ok(fs.existsSync(out));
  fs.rmSync(out, { force: true });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].generation_config.speech_config[0].voice, 'hi-in-tutor-1');
  assert.equal(calls[0].input[0].content[0].annotations[0].style, 'warm');
  assert.ok(slept.includes(12000), 'waited the time the API asked for (+2s)');
});

test('synthesizeSpeech fails at once on the daily quota (no fallback voice)', async () => {
  let n = 0;
  const fetchImpl = async () => { n++; return { ok: false, status: 429, json: async () => ({ error: { message: 'Quota exceeded for metric: GenerateRequestsPerDayPerProjectPerModel' } }) }; };
  let t = 2e12;
  await assert.rejects(
    synthesizeSpeech('سال', { voice: 'v', outFile: path.join(os.tmpdir(), 'never.wav'), apiKey: 'k', fetchImpl, sleep: async (ms) => { t += ms; }, now: () => t }),
    /gemini-tts failed: 429/,
  );
  assert.equal(n, 1);
});

// --- kit passthrough and metadata ---
test('language fields pass through only when the kit sets them', () => {
  assert.deepEqual(languageFields({}), {});
  assert.deepEqual(languageFields({ language: 'ur', ttsEngine: 'gemini', voice: 'x', aiDisclosure: false }), { language: 'ur', ttsEngine: 'gemini', aiDisclosure: false });
  const en = registryToKit({ slug: 'en-chan', label: 'EN', niche: 'focus' });
  assert.equal('language' in en, false, 'English registry channels gain no new keys');
  const ur = registryToKit({ slug: 'ur-chan', label: 'UR', niche: 'history', voice: 'hi-in-tutor-1', kit: { language: 'ur', ttsEngine: 'gemini', trendRegion: 'PK' } });
  assert.equal(ur.language, 'ur');
  assert.equal(ur.ttsEngine, 'gemini');
  assert.equal(ur.trendRegion, 'PK');
});

test('the registered Urdu channel resolves active, Urdu, Gemini voice, Sunday documentaries (12-06)', () => {
  const b = resolveBrand('ankahi-tareekh');
  assert.ok(b, 'ankahi-tareekh is registered');
  assert.equal(b.active, true);
  assert.equal(b.language, 'ur');
  assert.equal(b.ttsEngine, 'gemini');
  assert.equal(b.voice, 'hi-in-tutor-1');
  assert.equal(b.aiDisclosure, false, 'owner 12-06: no AI label on uploads');
  assert.equal(b.aiVoiceNote, undefined, 'owner 12-06: no AI-voice line in descriptions');
  assert.deepEqual(b.docDays, ['Sun']);
  const e = resolveBrand('everstoke');
  assert.equal(e.language, undefined, 'everstoke stays on the English defaults');
});

test('buildScriptMeta writes Roman Urdu metadata as a story, without an AI-voice line (owner 12-06)', () => {
  const brand = resolveBrand('ankahi-tareekh');
  const meta = buildScriptMeta({ id: 'yt-ankahi-tareekh', ytSlug: 'ankahi-tareekh', ytBrand: brand }, { ...normalizeUrduScript(goodScript()), source: 'test' });
  assert.equal(meta.title, 'Sultan Ka Khufia Raasta', 'no " | Ankahi Tareekh" ending (owner 12-06)');
  assert.ok(!/^\d\./m.test(meta.description), 'no numbered list');
  assert.ok(meta.description.includes('Saal tha 1453.'));
  assert.ok(meta.description.includes('سال تھا چودہ سو ترپن۔'));
  assert.ok(!/AI se tayyar/.test(meta.description), 'no AI-voice line (owner 12-06)');
  assert.ok(!meta.tags.includes('life lessons'));
});

test('Urdu metadata tags: channel tags + the story\'s own tags, never trend words', () => {
  const brand = resolveBrand('ankahi-tareekh');
  const raw = goodScript(); raw.tags = ['Fall of Constantinople', 'mehmed ii', 'قسطنطنیہ', 'x'];
  const page = { id: 'yt-ankahi-tareekh', ytSlug: 'ankahi-tareekh', ytBrand: brand, trend: { hotKeywords: ['ottoman', 'countryballs', 'empire'] } };
  const meta = buildScriptMeta(page, { ...normalizeUrduScript(raw), source: 'test' });
  assert.ok(meta.tags.includes('urdu history'));
  assert.ok(meta.tags.includes('fall of constantinople') && meta.tags.includes('mehmed ii'));
  for (const bad of ['ottoman', 'countryballs', 'empire', 'ottoman empire', 'mughal history', 'قسطنطنیہ', 'x']) assert.ok(!meta.tags.includes(bad), bad);
});

// --- Gemini-only writing with a strict review (12-05 test render: Groq's Urdu failed) ---
import { geminiJson, responseText } from '../lib/gemini-text.mjs';
import { buildUrduReviewPrompt, validUrduReview } from '../lib/urdu-script.mjs';
import { generateYouTubeScript } from '../youtube-engine.mjs';

const geminiReply = (obj) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] });

test('geminiJson moves to the next model on a quota error and returns the first usable reply', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    const model = url.match(/models\/([^:]+):/)[1];
    seen.push(model);
    if (model === 'm1') return { ok: false, status: 429, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => geminiReply({ a: 1 }) };
  };
  const r = await geminiJson('p', { models: ['m1', 'm2', 'm3'], apiKey: 'k', fetchImpl });
  assert.deepEqual(seen, ['m1', 'm2']);
  assert.equal(r.ok, true);
  assert.equal(r.model, 'm2');
  assert.deepEqual(r.parsed, { a: 1 });
  const none = await geminiJson('p', { models: ['m1'], apiKey: 'k', fetchImpl });
  assert.equal(none.ok, false);
  assert.equal(responseText({}), '');
});

test('the review prompt carries the draft and the checks; validUrduReview enforces the contract', () => {
  const p = buildUrduReviewPrompt(goodScript());
  for (const must of ['پندرہ سو چالیس', 'شیر not شِر', '"verdict":"ok|fixed|reject"', 'SULTAN KA KHUFIA RAASTA']) assert.ok(p.includes(must), must);
  assert.equal(validUrduReview({ verdict: 'reject', issues: ['untrue'] }), true);
  assert.equal(validUrduReview({ verdict: 'fixed', script: goodScript() }), true);
  assert.equal(validUrduReview({ verdict: 'fixed', script: { hook: 'x' } }), false);
  assert.equal(validUrduReview({ verdict: 'maybe', script: goodScript() }), false);
});

const urduPage = () => ({ id: 'yt-ankahi-tareekh', ytSlug: 'ankahi-tareekh', name: 'Ankahi Tareekh', ytBrand: resolveBrand('ankahi-tareekh') });

test('Urdu scripts use the reviewed version, and a rejected draft is rewritten', async () => {
  const fixed = goodScript(); fixed.thumb_headline = 'REVIEWED HEADLINE';
  const calls = [];
  const replies = [
    { ok: true, parsed: goodScript(), model: 'g1' },                                   // draft 1
    { ok: true, parsed: { verdict: 'reject', issues: ['untrue'] }, model: 'g1' },        // review 1
    { ok: true, parsed: goodScript(), model: 'g2' },                                   // draft 2
    { ok: true, parsed: { verdict: 'fixed', issues: ['year words'], script: fixed }, model: 'g2' }, // review 2
  ];
  const s = await generateYouTubeScript(urduPage(), 'Topic: X', { geminiJson: async (prompt, o) => { calls.push({ prompt, o }); return replies.shift(); } });
  assert.equal(calls.length, 4);
  assert.ok(calls[1].prompt.includes('strict editor'));
  assert.equal(s.language, 'ur');
  assert.equal(s.thumbHeadline, 'REVIEWED HEADLINE');
  assert.equal(s.review.verdict, 'fixed');
  assert.equal(s.source, 'gemini:g2');
});

test('no Gemini script or no review means no Urdu video (fallback, never Groq or English)', async () => {
  const down = await generateYouTubeScript(urduPage(), 'Topic: X', { geminiJson: async () => ({ ok: false, errors: ['all 429'] }) });
  assert.equal(down.source, 'fallback');
  const replies = [{ ok: true, parsed: goodScript(), model: 'g1' }, { ok: false, errors: ['429'] }];
  const unreviewed = await generateYouTubeScript(urduPage(), 'Topic: X', { geminiJson: async () => replies.shift() });
  assert.equal(unreviewed.source, 'fallback');
});

// --- one narration per Short, cut at the pauses (free voice tier: 10 requests a day) ---
import { parseSilenceDetect, expectedBoundaries, pickSectionCuts } from '../lib/voice-split.mjs';

test('parseSilenceDetect reads start/end pairs from ffmpeg output', () => {
  const log = '[silencedetect @ 0x1] silence_start: 2.1\n[silencedetect @ 0x1] silence_end: 2.6 | silence_duration: 0.5\nsilence_start: 5.0\nsilence_end: 5.9 | silence_duration: 0.9\nsilence_start: 9.7';
  assert.deepEqual(parseSilenceDetect(log), [{ start: 2.1, end: 2.6 }, { start: 5, end: 5.9 }]);
  assert.deepEqual(parseSilenceDetect(''), []);
});

test('expectedBoundaries splits the length by each section\'s share of the text', () => {
  assert.deepEqual(expectedBoundaries(['aaaa', 'aaaa', 'aaaaaaaa'], 16), [4, 8]);
});

test('pickSectionCuts takes the longest pause near each estimate, in order', () => {
  const silences = [{ start: 3.0, end: 3.2 }, { start: 3.6, end: 4.4 }, { start: 6.0, end: 6.1 }, { start: 8.1, end: 8.9 }];
  // pause at 3.6-4.4 (longest near 4) and 8.1-8.9 (near 8); the short 6.0 pause is a sentence gap
  assert.deepEqual(pickSectionCuts([4, 8], silences, 16), [4, 8.5]);
});

test('pickSectionCuts falls back to the estimate and never goes backwards', () => {
  assert.deepEqual(pickSectionCuts([4, 8], [], 16), [4, 8]);
  const cuts = pickSectionCuts([5, 5.2], [{ start: 4.9, end: 5.3 }], 12);
  assert.ok(cuts[1] >= cuts[0] + 1, `cuts stay at least a second apart (${cuts})`);
  assert.ok(cuts[1] <= 11);
});

// --- 12-05 owner fixes: captions follow the voice, Urdu captions, timeless footage, history seeds ---
import { speechWordTimings, speechIntervals } from '../lib/voice-split.mjs';
import { buildAssCaptions } from '../youtube-engine.mjs';
import { isTimelessHit, clipExpectedBytes, clipFileComplete } from '../youtube-clips.mjs';

test('a clip cut off mid-download is not reused (12-05: froze the first 13s of a Short)', () => {
  const hit = { videos: { large: { url: 'https://x/large.mp4', size: 46166352 }, medium: { url: 'https://x/medium.mp4', size: 20799777 } } };
  assert.equal(clipExpectedBytes(hit, 'https://x/large.mp4'), 46166352);
  assert.equal(clipExpectedBytes(hit, 'https://x/medium.mp4'), 20799777);
  assert.equal(clipExpectedBytes(hit, 'https://x/other.mp4'), 0);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-'));
  const f = path.join(dir, 'c.mp4');
  fs.writeFileSync(f, Buffer.alloc(2392064)); // the real fragment's size
  assert.equal(clipFileComplete(f, 46166352), false, 'a 2.4 MB piece of a 46 MB clip is incomplete');
  assert.equal(clipFileComplete(f, 0), true, 'size unknown: the old >500 KB rule');
  assert.equal(clipFileComplete(f, 2392500), true, 'within 2% of the reported size');
  assert.equal(clipFileComplete(path.join(dir, 'missing.mp4'), 0), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
import { HISTORY_OFF_NICHE_RE, resolveShortsOffNiche, filterOnNicheSeeds } from '../lib/niche-guard.mjs';

test('speechIntervals is the clip minus its pauses', () => {
  assert.deepEqual(speechIntervals([{ start: 0, end: 0.4 }, { start: 2, end: 2.6 }], 4), [{ a: 0.4, b: 2 }, { a: 2.6, b: 4 }]);
  assert.deepEqual(speechIntervals([], 3), [{ a: 0, b: 3 }]);
});

test('speechWordTimings: words sit on the speech, and a comma phrase waits out its pause', () => {
  // silence 0-0.4, speech 0.4-2.0, pause 2.0-2.6, speech 2.6-4.0, tail 4.0-4.3
  const sil = [{ start: 0, end: 0.4 }, { start: 2.0, end: 2.6 }, { start: 4.0, end: 4.3 }];
  const w = speechWordTimings('خلیفہ نے، شہر بنایا۔', 4.3, sil);
  assert.equal(w.length, 4);
  assert.equal(w[0].s, 0.4, 'the first caption waits for the voice');
  const end1 = w[1].s + w[1].d;
  assert.ok(Math.abs(end1 - 2.0) < 0.01, `phrase 1 ends where the pause starts (${end1})`);
  assert.equal(w[2].s, 2.6, 'phrase 2 starts when the voice comes back, not during the pause');
  const end = w[3].s + w[3].d;
  assert.ok(Math.abs(end - 4.0) < 0.01, `last word ends with the speech (${end})`);
  for (let i = 1; i < w.length; i++) assert.ok(w[i].s >= w[i - 1].s + w[i - 1].d - 1e-6, 'in order, no overlap');
});

test('speechWordTimings never runs ahead of a pause even without punctuation', () => {
  // the old even spread put word 3 of 4 inside the 1.0-2.0 pause
  const w = speechWordTimings('aaaa bbbb cccc dddd', 3, [{ start: 1.0, end: 2.0 }]);
  for (const x of w) assert.ok(!(x.s > 1.0 + 1e-6 && x.s < 2.0 - 1e-6), `no word starts inside the pause (${x.w} @ ${x.s})`);
  assert.deepEqual(speechWordTimings('', 3, []), []);
});

test('Urdu captions: Nastaliq style, no case change, no inline colour (it reverses RTL word order)', () => {
  const words = [{ w: 'خلیفہ', s: 0.4, d: 0.5 }, { w: 'المنصور', s: 0.9, d: 0.6 }, { w: 'نے،', s: 1.5, d: 0.3 }];
  const ass = buildAssCaptions(words, { urdu: true, dur: 5, headings: [{ text: 'نئے شہر کی بنیاد', y: 600, size: 124 }] });
  assert.ok(ass.includes('Style: Hormozi,Noto Nastaliq Urdu,'));
  assert.ok(ass.includes('خلیفہ المنصور نے'), 'words in spoken order, Urdu comma dropped');
  const cueLines = ass.split('\n').filter((l) => l.startsWith('Dialogue: 0,'));
  assert.ok(cueLines.every((l) => !/\\c&H/.test(l)), 'no colour override inside an Urdu cue');
  assert.ok(ass.includes('Style: Head0,Noto Nastaliq Urdu,124,'));
  assert.ok(/Dialogue: 1,0:00:00\.00,0:00:05\.00,Head0,.*نئے شہر کی بنیاد/.test(ass), 'heading spans the section');
  const en = buildAssCaptions([{ w: 'stay', s: 0, d: 0.3 }, { w: 'disciplined', s: 0.3, d: 0.5 }]);
  assert.ok(en.includes('Style: Hormozi,Anton,110,') && en.includes('DISCIPLINED') && !en.includes('Head0'), 'English captions unchanged');
});

test('isTimelessHit rejects people and modern scenes, keeps ruins and landscapes', () => {
  assert.equal(isTimelessHit({ tags: 'man, student, library, books, shelves, study, read' }), false);
  assert.equal(isTimelessHit({ tags: 'books, book store, library, reading, knowledge, education' }), false);
  assert.equal(isTimelessHit({ tags: 'gate, door, ruins, brick, wall, old, tower, stone, urban, city, historical' }), true);
  assert.equal(isTimelessHit({ tags: 'desert, sand, dunes, wind, sunset' }), true);
  assert.equal(isTimelessHit({ tags: 'beach, tourism, summer' }), false, 'scenery filter still applies');
  // second test video, clip 172470: a Roman marble statue in the ruins
  assert.equal(isTimelessHit({ tags: 'columns, ruins, stone, marble, old, architectural, city, hellenic, rome, antique, restoration, sculpture' }), false);
  assert.equal(isTimelessHit({ tags: 'temple, statue, ancient' }), false);
  // third test video, clip 95071: litter floating in the opening shot
  assert.equal(isTimelessHit({ tags: 'environment, waste, rubbish, plastic, dirty, liquid oil, unhealthy, pollution, sea, ocean, river, wave' }), false);
  assert.equal(isTimelessHit({ tags: 'fog, sun, mist, sunrise, sea of fog, nature, landscape' }), true);
});

import { parseUrduNumber, digitizeUrduYears, screenHook } from '../lib/urdu-script.mjs';

test('screenHook keeps a short Urdu text hook and drops copies of the spoken hook', () => {
  const spoken = 'قرطبہ کے مسلم خلیفہ نے اپنے کٹر دشمن کو کیوں بچایا؟';
  assert.equal(screenHook('دشمن کو کیوں بچایا؟', spoken), 'دشمن کو کیوں بچایا؟');
  assert.equal(screenHook(spoken, spoken), '', 'the spoken sentence itself');
  assert.equal(screenHook('قرطبہ کے مسلم خلیفہ نے اپنے کٹر دشمن کو کیوں بچایا', spoken), '', 'the spoken sentence without its question mark');
  assert.equal(screenHook('ENEMY SAVED', spoken), '', 'not Urdu');
  assert.equal(screenHook('دشمن', spoken), '', 'one word is too short');
  assert.equal(screenHook('', spoken), '');
  const s = normalizeUrduScript({ ...goodScript(), screen_hook: 'خشکی پر جہاز؟' });
  assert.equal(s.screenHookUr, 'خشکی پر جہاز؟');
  assert.equal(normalizeUrduScript(goodScript()).screenHookUr, '', 'no screen_hook: kicker and captions only');
});

test('Urdu headings: colour, shadow and pop make a title look unlike the white captions', () => {
  const ass = buildAssCaptions([{ w: 'شہر', s: 0.3, d: 0.4 }], { urdu: true, dur: 4, headings: [{ text: 'طب کا کمال', y: 620, size: 170, color: '&H3DD9FF&', pop: true }] });
  assert.ok(/Style: Head0,Noto Nastaliq Urdu,170,&H3DD9FF&,[^\n]*,1,12,5,5,90,90,0,1/.test(ass), 'yellow, outline 12, shadow 5');
  assert.ok(/Head0,,0,0,0,,\{\\an5\\q0\\pos\(540,620\)\\fad\(180,0\)/.test(ass), 'pops in at the section start');
  assert.ok(/Style: Hormozi,Noto Nastaliq Urdu,150,&HFFFFFF&/.test(ass), 'captions stay white');
  const plain = buildAssCaptions([{ w: 'شہر', s: 0.3, d: 0.4 }], { urdu: true, dur: 4, headings: [{ text: 'سوچیے', y: 330, size: 84 }] });
  assert.ok(/Style: Head0,[^\n]*,1,6,0,5,90,90,0,1/.test(plain) && !plain.includes('\\fad(180'), 'a kicker without pop has no shadow or pop');
});

test('parseUrduNumber reads spoken years', () => {
  assert.equal(parseUrduNumber(['نو', 'سو', 'اٹھاون']), 958);
  assert.equal(parseUrduNumber(['سات', 'سو', 'باسٹھ']), 762);
  assert.equal(parseUrduNumber(['چودہ', 'سو', 'ترپن']), 1453);
  assert.equal(parseUrduNumber(['پندرہ', 'سو', 'چالیس،']), 1540, 'trailing comma ignored');
  assert.equal(parseUrduNumber(['اٹھارہ', 'سو', 'ستاون']), 1857);
  assert.equal(parseUrduNumber(['دو', 'ہزار', 'پانچ']), 2005);
  assert.equal(parseUrduNumber(['ایک', 'ہزار']), 1000);
  assert.equal(parseUrduNumber(['چودہ', 'ترپن']), 0, 'two unit words without سو are not a number');
  assert.equal(parseUrduNumber(['کتاب']), 0);
  assert.equal(parseUrduNumber([]), 0);
});

const timed = (text) => text.split(' ').map((w, i) => ({ w, s: i * 0.5, d: 0.45 }));

test('digitizeUrduYears turns the spoken year after سَن into one digit word spanning it', () => {
  const out = digitizeUrduYears(timed('سَن نو سو اٹھاون میں سانچو آیا۔'), 'San 958 mein Sancho aaya.');
  assert.deepEqual(out.map((w) => w.w), ['سَن', '958', 'میں', 'سانچو', 'آیا۔']);
  const year = out[1];
  assert.equal(year.s, 0.5, 'starts when the first year word starts');
  assert.equal(year.d, 1.45, 'lasts until the last year word ends');
  // a comma after the year stays on the digits
  assert.deepEqual(digitizeUrduYears(timed('سَن سات سو باسٹھ، جب'), 'San 762, jab').map((w) => w.w), ['سَن', '762،', 'جب']);
});

test('digitizeUrduYears leaves number-like words alone unless they follow سَن', () => {
  // اسی (80 / "the same"), دو (2 / "give"), سو (100 / "sleep")
  const text = 'اسی شہر میں دو لوگ سو گئے';
  assert.deepEqual(digitizeUrduYears(timed(text), 'Isi shehr mein do log so gaye').map((w) => w.w), text.split(' '));
  // other numbers stay in words: "اکیس سال کا" is an age, not a year
  assert.deepEqual(digitizeUrduYears(timed('اکیس سال کا سلطان'), 'Ikkees saal ka sultan').map((w) => w.w), ['اکیس', 'سال', 'کا', 'سلطان']);
});

test('digitizeUrduYears keeps the words, and reports, when the Roman line has a different year', () => {
  const seen = [];
  const out = digitizeUrduYears(timed('سَن نو سو اٹھاون میں'), 'San 959 mein', (spoken, roman) => seen.push([spoken, roman]));
  assert.deepEqual(out.map((w) => w.w), ['سَن', 'نو', 'سو', 'اٹھاون', 'میں']);
  assert.deepEqual(seen, [[958, [959]]]);
  // no digits in the Roman line: nothing to check against, the spoken year is used
  assert.deepEqual(digitizeUrduYears(timed('سَن نو سو اٹھاون'), '').map((w) => w.w), ['سَن', '958']);
});

test('the year shows as digits in the caption cue, together with سَن', () => {
  const words = digitizeUrduYears(timed('پھر خلیفہ نے فوج بھیج کر سَن نو سو ساٹھ میں سانچو کو بادشاہ بنایا۔'), 'Phir khalifa ne fauj bhej kar San 960 mein Sancho ko badshah banaya.');
  const cues = buildAssCaptions(words, { urdu: true }).split('\n').filter((l) => l.startsWith('Dialogue: 0,')).map((l) => l.replace(/^.*\}/, ''));
  assert.ok(cues.some((c) => c.startsWith('سَن 960')), cues.join(' | '));
});

test('Urdu captions keep سَن and its whole year in one cue', () => {
  // the second test video showed "…فوج بھیج کر سَن" and then "نو سو ساٹھ"
  const text = 'پھر خلیفہ نے اپنی فوج بھیج کر سَن نو سو ساٹھ میں سانچو کو دوبارہ بادشاہ بنا دیا۔';
  const words = text.split(' ').map((w, i) => ({ w, s: i * 0.4, d: 0.38 }));
  const cues = buildAssCaptions(words, { urdu: true }).split('\n')
    .filter((l) => l.startsWith('Dialogue: 0,'))
    .map((l) => l.replace(/^.*\}/, ''));
  const yearCue = cues.find((c) => c.includes('سَن'));
  assert.ok(yearCue.startsWith('سَن'), `the year word starts its cue (${yearCue})`);
  assert.ok(yearCue.includes('سَن نو سو ساٹھ'), `the whole year is in the same cue (${yearCue})`);
  assert.ok(cues.every((c) => !c.endsWith('سَن')), 'no cue ends on سَن');
  // a short breath right after سَن does not split it either
  const breath = [{ w: 'سَن', s: 0, d: 0.3 }, { w: 'نو', s: 0.9, d: 0.2 }, { w: 'سو', s: 1.1, d: 0.2 }, { w: 'اٹھاون', s: 1.3, d: 0.4 }];
  const bc = buildAssCaptions(breath, { urdu: true }).split('\n').filter((l) => l.startsWith('Dialogue: 0,'));
  assert.equal(bc.length, 1);
});

test('history kits drop cartoon, drama and meme seeds but keep real history, Urdu titles included', () => {
  assert.equal(resolveShortsOffNiche('ankahi-tareekh', true, { theme: 'History' }), HISTORY_OFF_NICHE_RE);
  assert.equal(resolveShortsOffNiche('some-other', true), null, 'other registry channels unchanged');
  const vids = [
    { title: 'Biggest Empire Then, Smaller Now: Ottoman, Timurid, Inca #countryballs #shorts' },
    { title: 'Kurulus Osman Episode 170' },
    { title: 'ارطغرل ڈرامہ قسط 5' },
    { title: 'سلطنت عثمانیہ کی تاریخ' },
    { title: 'Fall of Baghdad 1258 explained' },
  ];
  const kept = filterOnNicheSeeds(vids, HISTORY_OFF_NICHE_RE, { allowNonEnglish: true }).map((v) => v.title);
  assert.deepEqual(kept, ['سلطنت عثمانیہ کی تاریخ', 'Fall of Baghdad 1258 explained']);
  assert.deepEqual(filterOnNicheSeeds(vids, HISTORY_OFF_NICHE_RE).map((v) => v.title), ['Fall of Baghdad 1258 explained'], 'default still drops non-English titles');
});

// 12-06 (owner): the Urdu Short's thumbnail showed the Roman headline; it must
// show the headline in Urdu script, like the documentary thumbnail
test('urdu short thumbnail: Urdu headline from thumb_ur, screen hook as fallback', async () => {
  const { urduThumbHeadline } = await import('../lib/urdu-script.mjs');
  assert.match(buildUrduShortsPrompt({ seed: 'babur', brand: {} }), /"thumb_ur"/);
  const s = normalizeUrduScript({ ...goodScript(), thumb_ur: 'سلطان کا خفیہ راستہ' });
  assert.equal(s.thumbHeadlineUr, 'سلطان کا خفیہ راستہ');
  // no thumb_ur: the Urdu screen hook stands in, never the Roman headline
  const f = normalizeUrduScript({ ...goodScript(), thumb_ur: undefined, screen_hook: 'دیواریں کیسے گریں؟' });
  assert.equal(f.thumbHeadlineUr, 'دیواریں کیسے گریں؟');
  assert.equal(urduThumbHeadline('SULTAN KA RAASTA'), '', 'Roman text is not an Urdu headline');
  assert.equal(urduThumbHeadline('سَن ۱۵۲۶ کی جنگ'), 'سَن 1526 کی جنگ', 'years show as digits');
});

test('urdu short thumbnail: big even lines, last line yellow, long lines shrink', async () => {
  const { urduShortThumbLayout } = await import('../youtube-engine.mjs');
  const two = urduShortThumbLayout('بابر کا وطن کس نے چھینا؟');
  assert.deepEqual(two.map((h) => h.text), ['بابر کا وطن', 'کس نے چھینا؟']);
  assert.equal(two[1].color, '&H3DD9FF&');
  assert.equal(two[0].color, '&HFFFFFF&');
  assert.ok(two[0].size >= 450, 'a short headline is drawn big');
  const three = urduShortThumbLayout('سلطان محمد فاتح نے قسطنطنیہ کیسے فتح کیا اور یورپ کیوں ہل گیا');
  assert.equal(three.length, 3);
  for (const h of three) assert.ok(h.size * 0.16 * h.text.length <= 900, `"${h.text}" must fit on one line`);
  // centred in the Shorts safe zone
  const mid = (three[0].y + three[2].y) / 2;
  assert.ok(Math.abs(mid - 900) <= 1);
});

test('urdu short thumbnail: the Short renders the Urdu thumbnail for Urdu scripts', () => {
  const src = fs.readFileSync('youtube-engine.mjs', 'utf8');
  assert.match(src, /isUrdu && script\.thumbHeadlineUr\s*\n?\s*\? renderUrduShortThumbnail\(script\.thumbHeadlineUr/);
});

test('math digits in Urdu titles, beat headers, and thumbnails (no spelled-out "Sola"/"سولہ"), while keeping spoken audio in words', async () => {
  const { toMathDigitsUrdu, toMathDigitsRoman } = await import('../lib/urdu-script.mjs');
  const { buildAssCaptions } = await import('../youtube-engine.mjs');

  assert.equal(toMathDigitsUrdu('سولہ سالہ لڑکے کی عظیم قربانی'), '16 سالہ لڑکے کی عظیم قربانی');
  assert.equal(toMathDigitsUrdu('سَن پندرہ سو چھبیس میں تین سو سپاہی'), 'سَن 1526 میں 300 سپاہی');
  assert.equal(toMathDigitsUrdu('ایک بادشاہ نے جواب دو'), 'ایک بادشاہ نے جواب دو', 'non-unit homographs stay words');
  assert.equal(toMathDigitsRoman('Sola Saala Larke Ki Azim Qurbani'), '16 Saala Larke Ki Azim Qurbani');
  assert.equal(toMathDigitsRoman('Do Ghante Mein Bees Din'), '2 Ghante Mein 20 Din');
  assert.equal(toMathDigitsRoman('Ek Badshah Do You Know'), 'Ek Badshah Do You Know', 'homographs without units stay untouched');

  const n = normalizeUrduScript({
    ...goodScript(),
    hook: { ur: 'سولہ سالہ لڑکے نے چودہ سو ترپن میں فتح حاصل کی۔', roman: 'Sola saala larke ne San 1453 mein fatah hasil ki.' },
    thumb_headline: 'SOLA SAALA LARKE KI AZIM QURBANI',
    thumb_ur: 'سولہ سالہ لڑکے کی عظیم قربانی',
    screen_hook: 'سولہ سالہ بہادر؟',
    points: goodScript().points.map((p, i) => (i === 0 ? { ...p, title: 'Do Ghante Baad', title_ur: 'دو گھنٹے بعد' } : p)),
  });
  assert.equal(n.thumbHeadline, '16 SAALA LARKE KI AZIM QURBANI');
  assert.equal(n.thumbHeadlineUr, '16 سالہ لڑکے کی عظیم قربانی');
  assert.equal(n.screenHookUr, '16 سالہ بہادر؟');
  assert.equal(n.points[0].title, '2 Ghante Baad');
  assert.equal(n.points[0].titleUr, '2 گھنٹے بعد');
  assert.match(n.hookUr, /سولہ سالہ/, 'spoken voice line remains in Urdu words');

  const meta = buildScriptMeta({ id: 'yt-ankahi', ytSlug: 'ankahi-tareekh', ytBrand: resolveBrand('ankahi-tareekh') }, { ...n, source: 'test' });
  assert.equal(meta.title, '16 Saala Larke Ki Azim Qurbani');

  const assDigits = buildAssCaptions([], { urdu: true, headings: [{ text: '16 سالہ لڑکے', y: 780 }] });
  assert.ok(assDigits.includes('\u200F16 سالہ لڑکے'), 'digit-leading Urdu ASS headings include RLM so numbers stay on the right');
});
