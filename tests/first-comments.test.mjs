import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dueComments, hasOwnComment } from '../lib/first-comments.mjs';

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
