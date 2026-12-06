import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.PIXABAY_API_KEY ||= 'test-key';
const {
  loadLibrary, libraryClips, orderLibraryClips, isReligiousStory, recordUsage,
  parseBatchVerdicts, isRefillCandidate, libraryVisionPrompt,
} = await import('../lib/clip-library.mjs');
const { getLibraryClip } = await import('../youtube-clips.mjs');
const { normalizeUrduScript } = await import('../lib/urdu-script.mjs');

const H = (id, extra = {}) => ({ id, cat: 'history', tags: [], ...extra });
const I = (id, extra = {}) => ({ id, cat: 'islamic', tags: [], ...extra });
const fixedRand = () => 0.5;

test('orderLibraryClips: a story not about religion never gets Islamic clips', () => {
  const order = orderLibraryClips([I(1), H(2), I(3), H(4)], { religious: false, rand: fixedRand });
  assert.deepEqual(order.map((c) => c.id).sort(), [2, 4]);
});

test('orderLibraryClips: a religious story gets Islamic clips first, then history', () => {
  const order = orderLibraryClips([H(2), I(1), H(4), I(3)], { religious: true, rand: fixedRand });
  assert.deepEqual(order.slice(0, 2).map((c) => c.cat), ['islamic', 'islamic']);
  assert.deepEqual(order.slice(2).map((c) => c.cat), ['history', 'history']);
});

test('orderLibraryClips: never-used clips first, then the ones used longest ago', () => {
  const usage = { 1: '2026-12-05', 2: '2026-11-01', 3: '2026-12-01' };
  const order = orderLibraryClips([H(1), H(2), H(3), H(4)], { usage, rand: fixedRand });
  assert.deepEqual(order.map((c) => c.id), [4, 2, 3, 1]);
});

test('orderLibraryClips: every clip appears once, so a video never repeats a shot', () => {
  const clips = Array.from({ length: 30 }, (_, i) => H(i + 1));
  const order = orderLibraryClips(clips, { matchWords: 'old fortress walls' });
  assert.equal(new Set(order.map((c) => c.id)).size, order.length);
  assert.equal(order.length, 30);
});

test('orderLibraryClips: excluded ids are left out', () => {
  const order = orderLibraryClips([H(1), H(2), H(3)], { exclude: ['2'], rand: fixedRand });
  assert.deepEqual(order.map((c) => c.id).sort(), [1, 3]);
});

test('orderLibraryClips: the opening shot matches the script footage words, among the least used', () => {
  const clips = [H(1, { tags: ['desert', 'dunes'] }), H(2, { tags: ['fortress', 'walls'] }), H(3, { tags: ['ruins'] })];
  const order = orderLibraryClips(clips, { matchWords: 'old fortress walls', rand: fixedRand });
  assert.equal(order[0].id, 2);
});

test('orderLibraryClips: a recently used clip is not pulled forward by a good match', () => {
  const clips = Array.from({ length: 40 }, (_, i) => H(i + 1, { tags: ['desert'] }));
  clips[39].tags = ['fortress'];
  const usage = { 40: '2026-12-06' };
  const order = orderLibraryClips(clips, { usage, matchWords: 'fortress', rand: fixedRand });
  assert.notEqual(order[0].id, 40);
});

test('orderLibraryClips: a religious story still opens on an Islamic clip when a history clip matches better', () => {
  const clips = [I(1, { tags: ['mosque'] }), H(2, { tags: ['fortress', 'walls'] })];
  const order = orderLibraryClips(clips, { religious: true, matchWords: 'fortress walls', rand: fixedRand });
  assert.equal(order[0].cat, 'islamic');
});

test('isReligiousStory: the script flag wins; otherwise religion words decide', () => {
  assert.equal(isReligiousStory({ religious: true, tags: ['battle of panipat'] }), true);
  assert.equal(isReligiousStory({ religious: false, tags: ['mosque'] }), false);
  assert.equal(isReligiousStory({ religious: null, tags: ['badshahi mosque'] }), true);
  assert.equal(isReligiousStory({ tags: ['abbasid caliphate', 'baghdad history'], facts: ['Baghdad was founded in 762'] }), false);
  assert.equal(isReligiousStory({}), false);
});

test('recordUsage: marks the clips used on the date, per channel', () => {
  const u = recordUsage({}, 'ankahi-tareekh', [11, 22], '2026-12-06');
  assert.deepEqual(u, { 'ankahi-tareekh': { 11: '2026-12-06', 22: '2026-12-06' } });
});

test('parseBatchVerdicts: reads verdicts by number, missing ones stay null', () => {
  const v = parseBatchVerdicts('[{"n":2,"ok":false,"reason":"car"},{"n":1,"ok":true,"cat":"islamic","reason":"mosque"}]', 3);
  assert.deepEqual(v[0], { ok: true, cat: 'islamic', reason: 'mosque' });
  assert.deepEqual(v[1], { ok: false, cat: 'history', reason: 'car' });
  assert.equal(v[2], null);
  assert.deepEqual(parseBatchVerdicts('not json', 2), [null, null]);
  assert.equal(parseBatchVerdicts('{"clips":[{"ok":true}]}', 1)[0].ok, true);
});

test('isRefillCandidate: tag screen before any AI call', () => {
  const ok = { id: 5, duration: 20, tags: 'ruins, ancient, desert', videos: { large: { url: 'u', width: 1920 }, tiny: { url: 't' } } };
  assert.equal(isRefillCandidate(ok), true);
  assert.equal(isRefillCandidate(ok, new Set(['5'])), false, 'known ids are skipped');
  assert.equal(isRefillCandidate({ ...ok, tags: 'church, ruins' }), false);
  assert.equal(isRefillCandidate({ ...ok, tags: 'ruins, statue' }), false);
  assert.equal(isRefillCandidate({ ...ok, duration: 5 }), false);
  assert.equal(isRefillCandidate({ ...ok, videos: { large: { url: 'u', width: 960 }, tiny: { url: 't' } } }), false);
  assert.equal(isRefillCandidate(ok, new Set(), { isTimelessHit: () => false }), false);
});

test('libraryVisionPrompt: names the count and the owner rules', () => {
  const p = libraryVisionPrompt(4);
  assert.match(p, /numbered 1 to 4/);
  assert.match(p, /Plain nature with nothing built/);
  assert.match(p, /"cat": "islamic"/);
});

test('getLibraryClip: looks the clip up by id and downloads it; a removed clip gives null', async () => {
  const hit = { id: 77, duration: 20, videos: { large: { url: 'https://x/77.mp4' } } };
  const fetchImpl = async (url) => ({ ok: true, json: async () => ({ hits: url.includes('id=77') ? [hit] : [] }) });
  let downloaded = null;
  const download = async (h, q, url) => { downloaded = url; return { file: 'f.mp4', id: h.id, start: 0 }; };
  const clip = await getLibraryClip({ id: 77, cat: 'history' }, 15, { fetchImpl, download });
  assert.equal(clip.id, 77);
  assert.equal(downloaded, 'https://x/77.mp4');
  assert.equal(await getLibraryClip({ id: 99, cat: 'history' }, 15, { fetchImpl, download }), null);
});

test('normalizeUrduScript: carries the religious flag (boolean, "true"/"false", or not said)', () => {
  const base = {
    hook: { ur: 'ا', roman: 'a' }, closing: { ur: 'ب', roman: 'b' }, thumb_headline: 'X', screen_hook: '',
    points: [1, 2, 3, 4].map(() => ({ title: 't', title_ur: 'ت', ur: 'ج', roman: 'j' })),
  };
  assert.equal(normalizeUrduScript({ ...base, religious: true }).religious, true);
  assert.equal(normalizeUrduScript({ ...base, religious: 'false' }).religious, false);
  assert.equal(normalizeUrduScript(base).religious, null);
});

test('clip library file: Ankahi Tareekh has 100+ unique vetted clips, none of them rejected', () => {
  const lib = loadLibrary();
  const clips = libraryClips(lib, 'ankahi-tareekh');
  assert.ok(clips.length >= 100, `only ${clips.length} clips`);
  assert.equal(new Set(clips.map((c) => String(c.id))).size, clips.length, 'duplicate ids');
  assert.ok(clips.some((c) => c.cat === 'islamic'));
  const rejected = new Set((lib.channels['ankahi-tareekh'].rejected || []).map(String));
  assert.ok(clips.every((c) => !rejected.has(String(c.id))));
  assert.ok(lib.channels['ankahi-tareekh'].refill.queries.history.length > 0);
});
