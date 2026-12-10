// 12-10: the owner swapped a scheduled Short by hand. The old reel must never
// reach Instagram (skipTitles), and the new one is handed to the IG poster
// from the release archive (yt-mcp/ig-inject.json, ig-inject.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { selectNextIgSlot, pendingIgInjects, IG_INJECT_MAX_AGE_MS } from '../lib/ig-format.mjs';

const at = (iso) => Date.parse(iso);
const entry = (stamp, title, publishAt) => ({ filename: `${stamp}.json`, meta: { title, publishAt, slug: 'everstoke' }, videoExists: true, fileBytes: 5e6 });

test('skipTitles: a reel the owner removed is never chosen, and is reported so the poster marks it done', () => {
  const entries = [entry('100-s0', 'Can You Reset Your Mind?', '2026-12-10T22:35:00Z'), entry('200-s0', 'Why Franklin Woke Up At Five', '2026-12-10T22:35:00Z')];
  const r = selectNextIgSlot(entries, new Set(), { nowMs: at('2026-12-11T22:20:00Z'), skipTitles: ['can you reset your mind?'] });
  assert.equal(r.chosen.stampKey, '200-s0');
  assert.deepEqual(r.skippedTitle, [{ filename: '100-s0.json', stampKey: '100-s0' }]);
  const none = selectNextIgSlot(entries, new Set(), { nowMs: at('2026-12-11T22:20:00Z') });
  assert.equal(none.chosen.stampKey, '100-s0', 'without skipTitles nothing changes');
  assert.deepEqual(none.skippedTitle, []);
});

test('pendingIgInjects: fetch only entries not posted, not queued and not stale', () => {
  const now = at('2026-12-11T22:20:00Z');
  const list = [
    { stamp: 'a', videoId: 'v1', title: 'T1', publishAt: '2026-12-10T22:35:00Z' },
    { stamp: 'b', videoId: 'v2', title: 'T2', publishAt: '2026-12-10T22:35:00Z' },
    { stamp: 'c', videoId: 'v3', title: 'T3', publishAt: '2026-12-10T22:35:00Z' },
    { stamp: 'd', videoId: 'v4', title: 'T4', publishAt: new Date(now - IG_INJECT_MAX_AGE_MS - 1000).toISOString() },
    { stamp: 'e', title: 'no video id' },
  ];
  assert.deepEqual(pendingIgInjects(list, new Set(['a']), new Set(['b']), now).map((e) => e.stamp), ['c']);
  assert.deepEqual(pendingIgInjects(null), []);
});

test('the committed hand-over list and skip list parse, and the workflow queues before it posts', () => {
  const inject = JSON.parse(fs.readFileSync('yt-mcp/ig-inject.json', 'utf8'));
  for (const list of Object.values(inject)) for (const e of list) assert.ok(e.stamp && e.videoId && e.title && e.publishAt);
  const wf = fs.readFileSync('.github/workflows/ig-slot-poster.yml', 'utf8');
  assert.ok(wf.indexOf('node ig-inject.mjs') < wf.indexOf('node ig-crosspost.mjs --one'));
  assert.equal((wf.match(/Restore everstoke reels/g) || []).length, 1, 'one restore step (the duplicate save always failed)');
});
