// 12-10: the owner swapped a scheduled Short by hand. The old reel must never
// reach Instagram (skipTitles), and the new one is handed to the IG poster
// from the release archive (yt-mcp/ig-inject.json, ig-inject.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  selectNextIgSlot,
  pendingIgInjects,
  IG_INJECT_MAX_AGE_MS,
  resolveOutboxVideoId,
  applyLiveYouTubeMeta,
  pickBestYouTubeThumb,
  pickShortsAspectRatioThumb,
  buildIgCaption,
  isIgPaused,
} from '../lib/ig-format.mjs';
import sharp from 'sharp';
import { findBlackBarBox, prepareIgCoverBuffer, resolveIgCoverUrl } from '../lib/ig-cover.mjs';

const at = (iso) => Date.parse(iso);
const entry = (stamp, title, publishAt, extra = {}) => ({
  filename: `${stamp}.json`,
  meta: { title, publishAt, slug: 'everstoke', ...extra },
  videoExists: true,
  fileBytes: 5e6,
});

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
  assert.ok(wf.includes('ig-slot-ankahi'), 'workflow routes dedicated Ankahi IG slot');
  assert.ok(wf.includes('YT_TOKEN_ANKAHI_TAREEKH'), 'workflow exposes YouTube tokens for live sync');
  assert.ok(wf.includes('YT_TOKEN_EVERSTOKE'), 'workflow exposes Everstoke YouTube token for live sync');
});

test('resolveOutboxVideoId prefers meta.videoId and falls back to lastVideos / shortLogs match', () => {
  const state = {
    lastVideos: [
      { videoId: 'vid-by-at', publishAt: '2026-12-25T15:00:00Z', title: 'Old Cached Title' },
      { videoId: 'vid-by-title', publishAt: '2026-12-26T15:00:00Z', title: 'Exact Title Match' },
    ],
    shortLogs: [
      { videoId: 'vid-from-log', at: '2026-12-21T22:35:00Z', title: 'How Cato Chose Virtue Over Caesar' },
    ],
  };
  assert.equal(resolveOutboxVideoId({ videoId: 'direct-id', publishAt: '2026-12-25T15:00:00Z' }, state), 'direct-id');
  assert.equal(resolveOutboxVideoId({ publishAt: '2026-12-25T15:00:00Z', title: 'Edited' }, state), 'vid-by-at');
  assert.equal(resolveOutboxVideoId({ publishAt: '2026-12-27T15:00:00Z', title: '  exact title match  ' }, state), 'vid-by-title');
  assert.equal(resolveOutboxVideoId({ publishAt: '2026-12-21T22:35:00Z', title: 'Renamed Later' }, state), 'vid-from-log');
  assert.equal(resolveOutboxVideoId({ publishAt: '2026-12-29T15:00:00Z', title: 'Missing' }, state), null);
});

test('applyLiveYouTubeMeta syncs YT Studio edits, skips deleted videos, and defers postponed Ankahi Shorts', () => {
  const baseAnkahi = entry('100-s0', 'Old Cache Title', '2026-12-25T15:00:00Z', {
    slug: 'ankahi-tareekh',
    videoId: 'yt-1',
    description: 'Old Desc\n#shorts',
  });

  // 1) Deleted on YT -> skippedDeleted
  const deletedEntry = applyLiveYouTubeMeta(baseAnkahi, null, { hasLiveLookup: true, slug: 'ankahi-tareekh' });
  const delRes = selectNextIgSlot([deletedEntry], new Set(), { nowMs: at('2026-12-25T15:05:00Z') });
  assert.equal(delRes.chosen, null);
  assert.equal(delRes.skippedDeleted.length, 1);

  // 2) Postponed in YT Studio (still private, moved or awaiting publish) -> deferred for Ankahi
  const postponedAnkahi = applyLiveYouTubeMeta(baseAnkahi, {
    id: 'yt-1',
    snippet: { title: 'Updated Studio Title', description: 'Updated body', publishedAt: '2026-12-25T01:07:00Z' },
    status: { privacyStatus: 'private', publishAt: '2026-12-25T15:30:00Z' },
  }, { hasLiveLookup: true, slug: 'ankahi-tareekh' });
  const postRes = selectNextIgSlot([postponedAnkahi], new Set(), { nowMs: at('2026-12-25T15:05:00Z') });
  assert.equal(postRes.chosen, null);
  assert.equal(postRes.deferred.length, 1);
  assert.equal(postRes.deferred[0].ytPrivacyStatus, 'private');

  // 3) Private unscheduled draft (no publishAt) -> deferred even for Everstoke
  const everstokeDraft = applyLiveYouTubeMeta(
    entry('200-s0', 'Old Stoic Title', '2026-12-25T22:35:00Z', { slug: 'everstoke', videoId: 'yt-e1' }),
    { id: 'yt-e1', snippet: { title: 'New Stoic Title', description: 'New body', publishedAt: '2026-12-25T01:07:00Z' }, status: { privacyStatus: 'private' } },
    { hasLiveLookup: true, slug: 'everstoke' },
  );
  assert.equal(selectNextIgSlot([everstokeDraft], new Set(), { nowMs: at('2026-12-25T22:20:00Z') }).chosen, null);

  // 4) Everstoke scheduled for 22:35 UTC: defers while private at 22:20 UTC, posts once public at 22:40 UTC
  const everstokePrivate = applyLiveYouTubeMeta(
    entry('201-s0', 'Old Stoic Title', '2026-12-25T22:35:00Z', { slug: 'everstoke', videoId: 'yt-e2' }),
    { id: 'yt-e2', snippet: { title: 'Edited Stoic Title', description: 'Fresh Studio hook\n\n#shorts' }, status: { privacyStatus: 'private', publishAt: '2026-12-25T22:35:00Z' } },
    { hasLiveLookup: true, slug: 'everstoke' },
  );
  assert.equal(selectNextIgSlot([everstokePrivate], new Set(), { nowMs: at('2026-12-25T22:20:00Z') }).chosen, null);

  const everstokeReady = applyLiveYouTubeMeta(
    entry('201-s0', 'Old Stoic Title', '2026-12-25T22:35:00Z', { slug: 'everstoke', videoId: 'yt-e2' }),
    { id: 'yt-e2', snippet: { title: 'Edited Stoic Title', description: 'Fresh Studio hook\n\n#shorts' }, status: { privacyStatus: 'public', publishAt: '2026-12-25T22:35:05Z' } },
    { hasLiveLookup: true, slug: 'everstoke' },
  );
  const evRes = selectNextIgSlot([everstokeReady], new Set(), { nowMs: at('2026-12-25T22:40:00Z') });
  assert.equal(evRes.chosen?.meta.title, 'Edited Stoic Title');
  const cap = buildIgCaption(evRes.chosen.meta, '#motivation #discipline');
  assert.ok(cap.startsWith('Edited Stoic Title'));
  assert.ok(cap.includes('Fresh Studio hook'));
  assert.ok(!cap.includes('#shorts'));

  // 5) Public Ankahi -> posts with updated YT Studio metadata, and skipTitles still catches old cached title
  const liveAnkahi = applyLiveYouTubeMeta(baseAnkahi, {
    id: 'yt-1',
    snippet: { title: 'Updated Studio Title', description: 'Fresh Urdu story\n#historyshorts' },
    status: { privacyStatus: 'public', publishAt: '2026-12-25T15:00:10Z' },
  }, { hasLiveLookup: true, slug: 'ankahi-tareekh' });
  const pubRes = selectNextIgSlot([liveAnkahi], new Set(), { nowMs: at('2026-12-25T15:05:00Z') });
  assert.equal(pubRes.chosen?.meta.title, 'Updated Studio Title');
  const skippedByOldTitle = selectNextIgSlot([liveAnkahi], new Set(), { nowMs: at('2026-12-25T15:05:00Z'), skipTitles: ['Old Cache Title'] });
  assert.equal(skippedByOldTitle.chosen, null);
  assert.equal(skippedByOldTitle.skippedTitle.length, 1);
});

test('isIgPaused checks per-channel paused, pausedUntil, and global _allPaused', () => {
  assert.equal(isIgPaused(null, 'everstoke', '2026-12-26'), false);
  assert.equal(isIgPaused({ everstoke: { posted: [] } }, 'everstoke', '2026-12-26'), false);
  assert.equal(isIgPaused({ everstoke: { paused: true } }, 'everstoke', '2026-12-26'), true);
  assert.equal(isIgPaused({ everstoke: { paused: true } }, 'ankahi-tareekh', '2026-12-26'), false);
  assert.equal(isIgPaused({ _allPaused: true }, 'ankahi-tareekh', '2026-12-26'), true);
  assert.equal(isIgPaused({ everstoke: { pausedUntil: '2026-12-26' } }, 'everstoke', '2026-12-26'), true);
  assert.equal(isIgPaused({ everstoke: { pausedUntil: '2026-12-25' } }, 'everstoke', '2026-12-26'), false);
});

test('pickBestYouTubeThumb and applyLiveYouTubeMeta prefer highest-res live YT thumbnail', () => {
  assert.equal(pickBestYouTubeThumb(null), null);
  assert.equal(pickBestYouTubeThumb({
    high: { url: 'https://i.ytimg.com/vi/abc/hqdefault.jpg' },
    maxres: { url: 'https://i.ytimg.com/vi/abc/maxresdefault.jpg' },
  }), 'https://i.ytimg.com/vi/abc/maxresdefault.jpg');

  const merged = applyLiveYouTubeMeta(
    entry('300-s0', 'Old Title', '2026-12-27T15:00:00Z', { slug: 'ankahi-tareekh', videoId: 'yt-t1' }),
    {
      id: 'yt-t1',
      snippet: {
        title: 'Fresh Title',
        description: 'Fresh Desc',
        thumbnails: {
          standard: { url: 'https://i.ytimg.com/vi/yt-t1/sddefault.jpg' },
          high: { url: 'https://i.ytimg.com/vi/yt-t1/hqdefault.jpg' },
        },
      },
      status: { privacyStatus: 'public', publishAt: '2026-12-27T15:00:00Z' },
    },
    { hasLiveLookup: true, slug: 'ankahi-tareekh' },
  );
  assert.equal(merged.meta.thumbnailUrl, 'https://i.ytimg.com/vi/yt-t1/sddefault.jpg');
});

test('findBlackBarBox strips pillarbox/letterbox bars and prepareIgCoverBuffer builds 1080x1920 JPEG', async () => {
  // Construct 128x72 RGB image with bright center 40x72 strip and black pillarbox bars
  const w = 128;
  const h = 72;
  const rgb = Buffer.alloc(w * h * 3, 0);
  for (let y = 0; y < h; y++) {
    for (let x = 44; x < 84; x++) {
      const i = (y * w + x) * 3;
      rgb[i] = 220;
      rgb[i + 1] = 160;
      rgb[i + 2] = 60;
    }
  }
  const box = findBlackBarBox(rgb, w, h, 3);
  assert.deepEqual(box, { left: 44, top: 0, width: 40, height: 72 });

  const pngBuf = await sharp(rgb, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
  const coverJpg = await prepareIgCoverBuffer(pngBuf);
  const meta = await sharp(coverJpg).metadata();
  assert.equal(meta.format, 'jpeg');
  assert.equal(meta.width, 1080);
  assert.equal(meta.height, 1920);

  const hosted = await resolveIgCoverUrl('https://i.ytimg.com/vi/x/maxresdefault.jpg', {
    fetchImpl: async () => ({ ok: true, arrayBuffer: async () => pngBuf }),
    hostFn: async (buf, mime, filename) => {
      assert.equal(mime, 'image/jpeg');
      assert.equal(filename, 'cover.jpg');
      assert.ok(buf.length > 0);
      return 'https://cdn.example/cover.jpg';
    },
  });
  assert.equal(hosted, 'https://cdn.example/cover.jpg');

  assert.equal(await resolveIgCoverUrl('https://bad/404.jpg', {
    fetchImpl: async () => ({ ok: false }),
    hostFn: async () => 'https://should.not.call',
  }), null);

  // Free temp hosts return null -> fall back to live YouTube shortsAspectRatio URL
  const yt9x16 = 'https://i9.ytimg.com/vi/x/sardefault.jpg';
  assert.equal(pickShortsAspectRatioThumb({
    maxres: { url: 'https://i.ytimg.com/vi/x/maxresdefault.jpg' },
    shortsAspectRatio: { url: yt9x16 },
  }), yt9x16);
  assert.equal(pickShortsAspectRatioThumb({ maxres: { url: 'https://i.ytimg.com/vi/x/maxresdefault.jpg' } }), null);

  // When temp hosting succeeds, hosted cover wins over shortsAspectRatio fallback
  assert.equal(await resolveIgCoverUrl('https://i.ytimg.com/vi/x/maxresdefault.jpg', {
    fallbackUrl: yt9x16,
    fetchImpl: async () => ({ ok: true, arrayBuffer: async () => pngBuf }),
    hostFn: async () => 'https://cdn.example/hosted.jpg',
  }), 'https://cdn.example/hosted.jpg');

  // When all 3 temp hosts fail (return null), use shortsAspectRatio before video frame
  assert.equal(await resolveIgCoverUrl('https://i.ytimg.com/vi/x/maxresdefault.jpg', {
    fallbackUrl: yt9x16,
    fetchImpl: async () => ({ ok: true, arrayBuffer: async () => pngBuf }),
    hostFn: async () => null,
  }), yt9x16);

  // When download fails, still fall back to shortsAspectRatio before returning null
  assert.equal(await resolveIgCoverUrl('https://bad/404.jpg', {
    fallbackUrl: yt9x16,
    fetchImpl: async () => ({ ok: false }),
    hostFn: async () => 'https://should.not.call',
  }), yt9x16);

  // applyLiveYouTubeMeta carries shortsThumbUrl alongside thumbnailUrl
  const mergedWith9x16 = applyLiveYouTubeMeta(
    entry('301-s0', 'Old Title', '2026-12-27T15:00:00Z', { slug: 'ankahi-tareekh', videoId: 'yt-t2' }),
    {
      id: 'yt-t2',
      snippet: {
        title: 'Fresh Title',
        thumbnails: {
          maxres: { url: 'https://i.ytimg.com/vi/yt-t2/maxresdefault.jpg' },
          shortsAspectRatio: { url: yt9x16 },
        },
      },
      status: { privacyStatus: 'public', publishAt: '2026-12-27T15:00:00Z' },
    },
    { hasLiveLookup: true, slug: 'ankahi-tareekh' },
  );
  assert.equal(mergedWith9x16.meta.thumbnailUrl, 'https://i.ytimg.com/vi/yt-t2/maxresdefault.jpg');
  assert.equal(mergedWith9x16.meta.shortsThumbUrl, yt9x16);
});

test('selectNextIgSlot forceVideoId targets one cached private/skipped reel by id or original title', () => {
  const future = '2027-01-03T15:00:00Z';
  const items = [
    entry('100-s0', 'Unrelated Older Reel', '2026-12-20T15:00:00Z', { slug: 'ankahi-tareekh', videoId: 'old1' }),
    entry('200-s0', 'Sahra Mein Barf Ka Raaz', future, { slug: 'ankahi-tareekh', ytPrivacyStatus: 'private', ytRequirePublic: true }),
    entry('300-s0', 'Another Future Reel', '2027-01-04T15:00:00Z', { slug: 'ankahi-tareekh', videoId: 'fut2', ytPrivacyStatus: 'private', ytRequirePublic: true }),
  ];

  // Matched by forceTitles when outbox JSON lacks videoId; ignores skipTitles and never marks other entries skipped
  const byTitle = selectNextIgSlot(items, new Set(), {
    nowMs: at('2026-12-29T08:00:00Z'),
    forceVideoId: 'ZFsbFOlbAkQ',
    forceTitles: ['Sahra Mein Barf Ka Raaz', 'Jalti Rait Par Barf: Abbasi Saltanat Ka Karishma'],
    skipTitles: ['Sahra Mein Barf Ka Raaz', 'Unrelated Older Reel'],
  });
  assert.equal(byTitle.chosen?.stampKey, '200-s0');
  assert.deepEqual(byTitle.skippedTitle, []);
  assert.deepEqual(byTitle.skippedDeleted, []);

  // Matched directly by videoId
  const byId = selectNextIgSlot(items, new Set(), {
    nowMs: at('2026-12-29T08:00:00Z'),
    forceVideoId: 'fut2',
  });
  assert.equal(byId.chosen?.stampKey, '300-s0');
});
