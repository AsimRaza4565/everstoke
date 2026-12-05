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

test('fixUrduForSpeech turns the bare year word سن into سال but leaves other words alone', () => {
  assert.equal(fixUrduForSpeech('سن چودہ سو ترپن۔'), 'سال چودہ سو ترپن۔');
  assert.equal(fixUrduForSpeech('یہ سن ۱۴۵۳ تھا'), 'یہ سال ۱۴۵۳ تھا');
  assert.equal(fixUrduForSpeech('سنو، یہ کہانی سنا رہا ہوں'), 'سنو، یہ کہانی سنا رہا ہوں');
  assert.equal(fixUrduForSpeech('سنہری دور'), 'سنہری دور');
});

test('normalizeUrduScript maps to the renderer shape with Roman text and Urdu voice lines', () => {
  const s = normalizeUrduScript(goodScript());
  assert.equal(s.language, 'ur');
  assert.equal(s.hook, 'Saal tha 1453.');
  assert.equal(s.hookUr, 'سال تھا چودہ سو ترپن۔');
  assert.equal(s.points.length, 4);
  assert.deepEqual(Object.keys(s.points[0]).sort(), ['line', 'title', 'ur']);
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
  for (const must of ['Never invent quotes', 'prophet', 'No sectarian', 'after 1950', 'سال', 'Roman Urdu', 'Return ONLY valid JSON']) {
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

test('the registered Urdu channel resolves switched off, Urdu, Gemini voice, no documentaries', () => {
  const b = resolveBrand('ankahi-tareekh');
  assert.ok(b, 'ankahi-tareekh is registered');
  assert.equal(b.active, false);
  assert.equal(b.language, 'ur');
  assert.equal(b.ttsEngine, 'gemini');
  assert.equal(b.voice, 'hi-in-tutor-1');
  assert.equal(b.aiDisclosure, true);
  assert.deepEqual(b.docDays, null);
  const e = resolveBrand('everstoke');
  assert.equal(e.language, undefined, 'everstoke stays on the English defaults');
});

test('buildScriptMeta writes Roman Urdu metadata as a story with the AI-voice note', () => {
  const brand = resolveBrand('ankahi-tareekh');
  const meta = buildScriptMeta({ id: 'yt-ankahi-tareekh', ytSlug: 'ankahi-tareekh', ytBrand: brand }, { ...normalizeUrduScript(goodScript()), source: 'test' });
  assert.equal(meta.title, 'Sultan Ka Khufia Raasta | Ankahi Tareekh');
  assert.ok(!/^\d\./m.test(meta.description), 'no numbered list');
  assert.ok(meta.description.includes('Saal tha 1453.'));
  assert.ok(meta.description.includes('سال تھا چودہ سو ترپن۔'));
  assert.ok(meta.description.includes(brand.aiVoiceNote));
  assert.ok(!meta.tags.includes('life lessons'));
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
