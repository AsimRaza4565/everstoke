import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.PIXABAY_API_KEY ||= 'test-key';
const { safeHistoryQuery, hasHistoryTag, parseVisionReply, visionCheckImages, loadRejected, saveRejected } = await import('../lib/clip-vision.mjs');
const { pickSeenClip, isTimelessCandidate } = await import('../youtube-clips.mjs');

test('safeHistoryQuery: accepts only vetted words, 2-4 of them', () => {
  assert.equal(safeHistoryQuery('Ancient Ruins Desert'), 'ancient ruins desert');
  assert.equal(safeHistoryQuery('oil lamp flame dark'), '');          // "oil" is not vetted
  assert.equal(safeHistoryQuery('old map oil lamp'), '');             // found the litter clip on 12-05
  assert.equal(safeHistoryQuery('fortress'), '');                     // too short
  assert.equal(safeHistoryQuery('dark stormy sea waves golden'), ''); // too long
  assert.equal(safeHistoryQuery(''), '');
});

test('hasHistoryTag: needs at least one tag that fits history', () => {
  assert.equal(hasHistoryTag({ tags: 'ruins, columns, greece' }), true);
  assert.equal(hasHistoryTag({ tags: 'liquid, oil, abstract' }), false);
  assert.equal(hasHistoryTag({}), false);
});

test('isTimelessCandidate: bad tags lose even with a history tag', () => {
  assert.equal(isTimelessCandidate({ tags: 'sea, waves, sunset' }), true);
  assert.equal(isTimelessCandidate({ tags: 'sea, plastic, pollution' }), false);
  assert.equal(isTimelessCandidate({ tags: 'ruins, statue, marble' }), false);
});

test('parseVisionReply: JSON with a boolean ok, fenced or not', () => {
  assert.deepEqual(parseVisionReply('{"ok": false, "reason": "a person"}'), { ok: false, reason: 'a person' });
  assert.deepEqual(parseVisionReply('```json\n{"ok": true, "reason": "ruins"}\n```'), { ok: true, reason: 'ruins' });
  assert.equal(parseVisionReply('{"ok": "yes"}'), null);
  assert.equal(parseVisionReply('not json'), null);
});

const reply = (status, text) => ({ ok: status === 200, status, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) });

test('visionCheckImages: falls through to the next model and reports every error', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(String(url).match(/models\/([^:]+)/)[1]);
    return seen.length === 1 ? reply(429, '') : reply(200, '{"ok": false, "reason": "litter"}');
  };
  const v = await visionCheckImages([Buffer.alloc(2000)], { apiKey: 'k', fetchImpl, models: ['a', 'b'], retryDelayMs: 0 });
  assert.deepEqual(seen, ['a', 'b']);
  assert.deepEqual(v, { checked: true, ok: false, reason: 'litter', model: 'b' });

  const none = await visionCheckImages([Buffer.alloc(2000)], { apiKey: 'k', fetchImpl: async () => reply(404, ''), models: ['a', 'b'], retryDelayMs: 0 });
  assert.equal(none.checked, false);
  assert.equal(none.reason, 'a: HTTP 404; b: HTTP 404'); // 404 is not retried

  let n = 0;
  const later = await visionCheckImages([Buffer.alloc(2000)], { apiKey: 'k', models: ['a'], retryDelayMs: 0, fetchImpl: async () => (++n === 1 ? reply(429, '') : reply(200, '{"ok": true, "reason": "ruins"}')) });
  assert.deepEqual(later, { checked: true, ok: true, reason: 'ruins', model: 'a' }); // 429 is retried once
});

test('visionCheckImages: no key or no frames means unchecked, with no network call', async () => {
  const fetchImpl = async () => { throw new Error('no call expected'); };
  assert.equal((await visionCheckImages([Buffer.alloc(2000)], { apiKey: '', fetchImpl })).checked, false);
  assert.equal((await visionCheckImages([], { apiKey: 'k', fetchImpl })).checked, false);
});

test('loadRejected/saveRejected: round trip, missing file is an empty set', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rej-')), 'r.json');
  assert.equal(loadRejected(file).size, 0);
  saveRejected(new Set(['1', '2']), file);
  assert.deepEqual([...loadRejected(file)], ['1', '2']);
});

// pickSeenClip with every outside step faked
const hit = (id) => ({ id, videos: { large: { url: `https://x/${id}.mp4` } } });
function fakes(verdicts) {
  const log = { downloads: [], persisted: 0 };
  return {
    log,
    opts: {
      preview: async (h) => Buffer.from(`p${h.id}`),
      frames: () => [Buffer.from('f')],
      download: async (h) => { log.downloads.push(h.id); return { file: `${h.id}.mp4`, start: 0, maxDur: 14, id: h.id }; },
      check: async (imgs) => verdicts(String(imgs[0])),
      persist: () => { log.persisted++; },
      persistApproved: () => {},
      state: { down: '' },
    },
  };
}

test('pickSeenClip: a clip rejected on its preview is never downloaded', async () => {
  const { log, opts } = fakes((img) => (img === 'p1' ? { checked: true, ok: false, reason: 'person' } : { checked: true, ok: true, model: 'm' }));
  const rejected = new Set();
  const clip = await pickSeenClip([hit(1), hit(2)], 'q', 12, [], rejected, opts);
  assert.equal(clip.id, 2);
  assert.deepEqual(log.downloads, [2]);
  assert.deepEqual([...rejected], ['1']);
  assert.equal(log.persisted, 1);
});

test('pickSeenClip: a clip rejected on its frames is skipped and remembered', async () => {
  let n = 0;
  const { log, opts } = fakes((img) => (img === 'f' && ++n === 1 ? { checked: true, ok: false, reason: 'litter' } : { checked: true, ok: true, model: 'm' }));
  const rejected = new Set();
  const clip = await pickSeenClip([hit(1), hit(2)], 'q', 12, [], rejected, opts);
  assert.equal(clip.id, 2);
  assert.deepEqual(log.downloads, [1, 2]);
  assert.deepEqual([...rejected], ['1']);
});

test('pickSeenClip: check unavailable means no unchecked clip, only one approved before', async () => {
  const down = fakes(() => ({ checked: false, reason: 'quota' }));
  assert.equal(await pickSeenClip([hit(1), hit(2)], 'q', 12, [], new Set(), down.opts), null);
  assert.deepEqual(down.log.downloads, [], 'nothing is downloaded when nothing can be checked');

  const known = fakes(() => ({ checked: false, reason: 'quota' }));
  const clip = await pickSeenClip([hit(1), hit(2)], 'q', 12, [], new Set(), { ...known.opts, approved: new Set(['2']) });
  assert.equal(clip.id, 2);
  assert.deepEqual(known.log.downloads, [2]);
});

test('pickSeenClip: an approved clip is remembered and used again without a check', async () => {
  const saved = [];
  const first = fakes(() => ({ checked: true, ok: true, model: 'm' }));
  const approved = new Set();
  await pickSeenClip([hit(7)], 'q', 12, [], new Set(), { ...first.opts, approved, persistApproved: (s) => saved.push([...s]) });
  assert.deepEqual(saved, [['7']]);
  let calls = 0;
  const again = fakes(() => { calls++; return { checked: true, ok: false }; });
  assert.equal((await pickSeenClip([hit(7)], 'q', 12, [], new Set(), { ...again.opts, approved })).id, 7);
  assert.equal(calls, 0);
});

test('pickSeenClip: gives up after 4 rejections', async () => {
  const shut = fakes(() => ({ checked: true, ok: false, reason: 'modern' }));
  const rejected = new Set();
  assert.equal(await pickSeenClip([1, 2, 3, 4, 5, 6].map(hit), 'q', 12, [], rejected, shut.opts), null);
  assert.equal(rejected.size, 4);
  assert.deepEqual(shut.log.downloads, []);
});

test('getTopicClip timeless: only vetted words are ever searched, and no AI query is made', async () => {
  const { getTopicClip } = await import('../youtube-clips.mjs');
  const { safeHistoryQuery: vetted } = await import('../lib/clip-vision.mjs');
  const realFetch = globalThis.fetch;
  const searched = [];
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (!u.hostname.endsWith('pixabay.com')) throw new Error('unexpected network call: ' + u.hostname);
    searched.push(u.searchParams.get('q'));
    return { ok: true, json: async () => ({ hits: [] }) };
  };
  try {
    const page = { id: 'h', ytBrand: { niche: 'history', brollQueries: ['oil lamp flame dark', 'city night aerial', 'ancient fortress walls'] } };
    const clip = await getTopicClip(page, { headline: 'x', insight_body: 'y' }, 12, [], { query: 'old map oil lamp', strictTone: true, timeless: true });
    assert.equal(clip, null);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.ok(searched.length >= 2, 'searched something');
  assert.ok(searched.includes('ancient fortress walls'));
  for (const q of searched) assert.equal(vetted(q), q, `unvetted search: ${q}`);
});
