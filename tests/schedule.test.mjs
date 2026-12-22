import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextSlotISO } from '../lib/schedule.mjs';

test('nextSlotISO returns today UTC slot when comfortably in the future', () => {
  const now = new Date('2026-10-20T10:00:00Z');
  assert.equal(nextSlotISO('22:35', now), '2026-10-20T22:35:00Z');
});

test('nextSlotISO rolls to tomorrow when the slot is nearer than 35 minutes', () => {
  const now = new Date('2026-10-20T22:10:00Z'); // 25 min before 22:35
  assert.equal(nextSlotISO('22:35', now), '2026-10-21T22:35:00Z');
});

test('nextSlotISO rolls to tomorrow when the slot already passed', () => {
  const now = new Date('2026-10-20T23:50:00Z');
  assert.equal(nextSlotISO('22:35', now), '2026-10-21T22:35:00Z');
});

// ---- #37: topup suppress semantics ----
import { shouldSuppressNext, resolveLastRunDate, findMatchingShortForSlot, recentUploadSlotVideos } from '../lib/schedule.mjs';

test('#37 a reel landing TODAY must not suppress tomorrow (oscillation kill)', () => {
  const results = [{ videoId: 'v1', publishAt: '2026-10-24T22:35:00Z' }];
  assert.equal(shouldSuppressNext(results, 1, '2026-10-25'), false);
});

test('#37 a reel landing TOMORROW covers tomorrow -> suppress', () => {
  const results = [{ videoId: 'v1', publishAt: '2026-10-25T22:35:00Z' }];
  assert.equal(shouldSuppressNext(results, 1, '2026-10-25'), true);
});

test('#37 gate rejections / slot errors never suppress', () => {
  const results = [
    { videoId: null, gateRejected: true, publishAt: '2026-10-25T22:35:00Z' },
    { videoId: null, slotError: true, publishAt: '2026-10-25T22:35:00Z' },
  ];
  assert.equal(shouldSuppressNext(results, 1, '2026-10-25'), false);
});

test('#37 partial tomorrow-coverage does not blank the whole day', () => {
  const results = [{ videoId: 'v1', publishAt: '2026-10-25T09:00:00Z' }];
  assert.equal(shouldSuppressNext(results, 3, '2026-10-25'), false);
});

test('#37 full tomorrow-coverage suppresses', () => {
  const results = [
    { videoId: 'v1', publishAt: '2026-10-25T09:00:00Z' },
    { videoId: 'v2', publishAt: '2026-10-25T15:00:00Z' },
    { videoId: 'v3', publishAt: '2026-10-25T22:35:00Z' },
  ];
  assert.equal(shouldSuppressNext(results, 3, '2026-10-25'), true);
});

test('resolveLastRunDate does not mark today done when all slots failed or rejected', () => {
  assert.equal(
    resolveLastRunDate({
      results: [{ videoId: null, publishAt: '2026-11-25T22:35:00Z', title: null, slotError: true }],
      slotsCount: 1,
      today: '2026-11-25',
      tomorrowStr: '2026-11-26',
      prevLastRunDate: '2026-11-24',
      topupCount: 0,
    }),
    '2026-11-24',
  );
  assert.equal(
    resolveLastRunDate({
      results: [{ videoId: null, publishAt: '2026-11-25T22:35:00Z', title: 'GATE-EXHAUSTED', gateRejected: true }],
      slotsCount: 1,
      today: '2026-11-25',
      tomorrowStr: '2026-11-26',
      prevLastRunDate: '2026-11-24',
      topupCount: 1,
    }),
    '2026-11-24',
  );
});

test('resolveLastRunDate advances to today on partial/full upload and tomorrow on full topup', () => {
  assert.equal(
    resolveLastRunDate({
      results: [
        { videoId: 'v1', publishAt: '2026-11-25T22:35:00Z', title: 'Ok' },
        { videoId: null, publishAt: '2026-11-25T23:35:00Z', title: null, slotError: true },
      ],
      slotsCount: 2,
      today: '2026-11-25',
      tomorrowStr: '2026-11-26',
      prevLastRunDate: '2026-11-24',
      topupCount: 0,
    }),
    '2026-11-25',
  );
  assert.equal(
    resolveLastRunDate({
      results: [{ videoId: 'v1', publishAt: '2026-11-26T22:35:00Z', title: 'Healed' }],
      slotsCount: 1,
      today: '2026-11-25',
      tomorrowStr: '2026-11-26',
      prevLastRunDate: '2026-11-24',
      topupCount: 1,
    }),
    '2026-11-26',
  );
});

test('findMatchingShortForSlot catches exact/near slot Shorts and ignores docs, manual catch-up slots, and other days', () => {
  const target = '2026-12-22T15:00:00Z';
  const videos = [
    // Documentary > 62s on same slot should NOT block the Short
    { id: 'doc1', contentDetails: { duration: 'PT7M30S' }, status: { publishAt: '2026-12-22T15:00:00Z' }, snippet: { title: 'Doc' } },
    // Manual catch-up Short > 2h earlier should NOT block the regular 15:00 slot
    { id: 'catchup', contentDetails: { duration: 'PT46S' }, status: { publishAt: '2026-12-22T07:15:00Z' }, snippet: { title: 'Catchup' } },
    // Rescheduled future Short on Dec 25 should NOT block Dec 22
    { id: 'future', contentDetails: { duration: 'PT20S' }, status: { publishAt: '2026-12-25T15:00:00Z' }, snippet: { title: 'Future' } },
  ];
  assert.equal(findMatchingShortForSlot(videos, target), null);

  // Run 1 already scheduled today's 15:00 UTC Short -> Run 2 sees and skips it
  const withToday = [
    ...videos,
    { id: 'dup1', contentDetails: { duration: 'PT50S' }, status: { publishAt: '2026-12-22T15:00:00Z', privacyStatus: 'private' }, snippet: { title: 'Akbar Ka Challenge' } },
  ];
  const hit = findMatchingShortForSlot(withToday, target);
  assert.equal(hit?.videoId, 'dup1');
  assert.equal(hit?.title, 'Akbar Ka Challenge');

  // Public Short published 24s after slot also matches
  const pubHit = findMatchingShortForSlot(
    [{ id: 'pub1', contentDetails: { duration: 'PT38S' }, status: { privacyStatus: 'public' }, snippet: { publishedAt: '2026-12-22T15:00:24Z', title: 'Live' } }],
    target,
  );
  assert.equal(pubHit?.videoId, 'pub1');
});

test('recentUploadSlotVideos fetches uploads and fails open on API error', async () => {
  const okYt = {
    channels: { list: async () => ({ data: { items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU1' } } }] } }) },
    playlistItems: { list: async () => ({ data: { items: [{ snippet: { resourceId: { videoId: 'v1' } } }] } }) },
    videos: { list: async () => ({ data: { items: [{ id: 'v1', snippet: { title: 'S1' }, status: { publishAt: '2026-12-22T15:00:00Z' }, contentDetails: { duration: 'PT40S' } }] } }) },
  };
  const items = await recentUploadSlotVideos(okYt);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, 'v1');

  const brokenYt = { channels: { list: async () => { throw new Error('quota'); } } };
  assert.deepEqual(await recentUploadSlotVideos(brokenYt), []);
});
