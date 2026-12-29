import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dueComments, hasOwnComment, mergeDueLiveVideos, parseIsoSeconds, savedCommentsById } from '../lib/first-comments.mjs';

const now = new Date('2026-12-05T22:55:00Z');
const short = { videoId: 's1', publishAt: '2026-12-05T22:35:00Z', title: 'A Short', comment: 'Which one hit hardest?' };

test('a Short whose slot has passed is due its saved comment', () => {
  assert.deepEqual(dueComments({ lastVideos: [short] }, now), [{ videoId: 's1', text: 'Which one hit hardest?' }]);
});

test('nothing is due before the slot, so a private video is never commented on', () => {
  assert.deepEqual(dueComments({ lastVideos: [short] }, new Date('2026-12-05T22:00:00Z')), []);
});

test('old videos, failed uploads and videos saved before this change are left alone', () => {
  const state = { lastVideos: [
    { ...short, videoId: 'old', publishAt: '2026-12-03T22:35:00Z' },
    { videoId: null, publishAt: short.publishAt, title: 'GATE-EXHAUSTED', gateRejected: true },
    { videoId: 'nocomment', publishAt: short.publishAt, title: 'uploaded before 12-05' }
  ] };
  assert.deepEqual(dueComments(state, now), []);
});

test('the documentary is included and a video listed twice is posted once', () => {
  const doc = { videoId: 'd1', publishAt: '2026-12-05T21:00:00Z', comment: 'Which chapter hit hardest?' };
  const due = dueComments({ lastVideos: [short, short], deepdiveVideo: doc }, now);
  assert.deepEqual(due.map((d) => d.videoId), ['s1', 'd1']);
});

test('only a comment by the channel itself counts as already posted', () => {
  const thread = (author) => ({ snippet: { channelId: 'UC_OWN', topLevelComment: { snippet: { authorChannelId: { value: author } } } } });
  assert.equal(hasOwnComment([thread('UC_VIEWER')]), false);
  assert.equal(hasOwnComment([thread('UC_VIEWER'), thread('UC_OWN')]), true);
  assert.equal(hasOwnComment([]), false);
});

test('channel firstComment config and yt-daily fallback contain no subscribe ask', () => {
  const reg = JSON.parse(fs.readFileSync('yt-mcp/studio-channels.json', 'utf8'));
  for (const ch of reg.channels || []) {
    assert.doesNotMatch(String(ch?.kit?.firstComment || ''), /\bsubscribe\b/i, `${ch.slug} firstComment`);
  }
  const src = fs.readFileSync('yt-daily.mjs', 'utf8');
  assert.doesNotMatch(src, /Subscribe for daily/, 'yt-daily fallback comment must not ask to subscribe');
});

test('parseIsoSeconds handles Shorts and documentary durations', () => {
  assert.equal(parseIsoSeconds('PT46S'), 46);
  assert.equal(parseIsoSeconds('PT1M2S'), 62);
  assert.equal(parseIsoSeconds('PT6M13S'), 373);
  assert.equal(parseIsoSeconds(''), 0);
});

test('mergeDueLiveVideos catches Shorts overwritten in lastVideos or rescheduled in Studio', () => {
  const tNow = new Date('2026-12-29T06:50:00Z');
  const fallback = 'Agli kahani kis par ho?';
  const live = [
    // Overwritten in state.lastVideos by a newer manual upload, went public 16h ago
    { id: 'qE64NdB4CUk', status: { privacyStatus: 'public' }, snippet: { publishedAt: '2026-12-28T15:00:03Z' }, contentDetails: { duration: 'PT46S' } },
    // Rescheduled in Studio: saved publishAt is stale (>36h), live publishedAt is 4h ago
    { id: 'resched', status: { privacyStatus: 'public' }, snippet: { publishedAt: '2026-12-29T02:50:00Z' }, contentDetails: { duration: 'PT35S' } },
    // Too old (>36h) — ignored
    { id: 'oldPub', status: { privacyStatus: 'public' }, snippet: { publishedAt: '2026-12-26T09:00:35Z' }, contentDetails: { duration: 'PT33S' } },
    // Still private — ignored
    { id: 'priv', status: { privacyStatus: 'private' }, snippet: { publishedAt: '2026-12-28T07:45:00Z' }, contentDetails: { duration: 'PT30S' } },
    // Documentary (>62s) without saved comment — ignored
    { id: 'docNoSaved', status: { privacyStatus: 'public' }, snippet: { publishedAt: '2026-12-28T21:00:00Z' }, contentDetails: { duration: 'PT6M13S' } },
  ];
  const state = { lastVideos: [{ videoId: 'resched', publishAt: '2026-12-25T15:00:00Z', comment: 'Custom saved question?' }] };
  const merged = mergeDueLiveVideos(dueComments(state, tNow), live, {
    commentById: savedCommentsById(state),
    fallbackShortComment: fallback,
    now: tNow,
  });
  assert.deepEqual(merged, [
    { videoId: 'qE64NdB4CUk', text: fallback },
    { videoId: 'resched', text: 'Custom saved question?' },
  ]);
});

test('mergeDueLiveVideos keeps state comment and deduplicates videos in both lists', () => {
  const tNow = new Date('2026-12-28T22:55:00Z');
  const state = { lastVideos: [{ videoId: 's1', publishAt: '2026-12-28T22:35:00Z', comment: 'Custom AI comment?' }] };
  const live = [
    { id: 's1', status: { privacyStatus: 'public' }, snippet: { publishedAt: '2026-12-28T22:35:04Z' }, contentDetails: { duration: 'PT25S' } },
  ];
  assert.deepEqual(
    mergeDueLiveVideos(dueComments(state, tNow), live, { commentById: savedCommentsById(state), fallbackShortComment: 'Fallback?', now: tNow }),
    [{ videoId: 's1', text: 'Custom AI comment?' }],
  );
});
