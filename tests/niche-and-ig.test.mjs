import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveShortsOffNiche,
  hasOffNicheScript,
  filterOnNicheSeeds,
  fitsNiche,
  OFF_NICHE_TAG_RE,
} from '../lib/niche-guard.mjs';
import { buildScriptMeta } from '../youtube-engine.mjs';
import {
  ankahiBackfillSlotPolicy,
  ANKAHI_FALLBACK_THUMB_OFFSET_MS,
  buildIgCaption,
  buildIgMediaPayload,
  isIgReelEligible,
  isReadyForIgSlot,
  selectNextIgSlot,
  MAX_IG_HOST_BYTES,
} from '../lib/ig-format.mjs';
import { hostImagePublicly } from '../threads-publisher.mjs';

test('resolveShortsOffNiche enforces Everstoke guard even when fromRegistry is true', () => {
  const re = resolveShortsOffNiche('everstoke', true);
  assert.ok(re instanceof RegExp);
  assert.equal(re.test('Speak Swamiye Saranam Ayyappa three times'), true);
  assert.equal(re.test('Play 432Hz sitar and flute'), true);
  assert.equal(re.test('repeat Aurelius mantra daily'), false);

  assert.equal(resolveShortsOffNiche('custom-studio-channel', true), null);
  assert.ok(resolveShortsOffNiche('legacy-finance-kit', false)?.test('stoic discipline'));
});

test('hasOffNicheScript catches leaked devotional and flute copy without blocking Stoic mantra', () => {
  const re = resolveShortsOffNiche('everstoke', true);
  assert.equal(hasOffNicheScript({
    hook: 'What if your sunrise could erase doubts?',
    points: [{ title: 'AURORA AFFIRMATIONS', line: 'Speak Swamiye Saranam Ayyappa three times.' }],
    closing: 'Apply this before dawn.',
  }, re), true);

  assert.equal(hasOffNicheScript({
    hook: 'Reset your brain.',
    points: [{ title: 'BINAURAL BURN', line: 'Play 432Hz sitar and flute.' }],
    closing: 'Try now.',
  }, re), true);

  assert.equal(hasOffNicheScript({
    hook: 'What if Marcus taught you to crush weakness?',
    points: [{ title: 'OWN YOUR MORNING', line: "Wake before sunrise and repeat Aurelius' mantra." }],
    closing: 'Become unbreakable.',
  }, re), false);
});

test('filterOnNicheSeeds skips off-niche trend titles when clean Stoic alternatives exist', () => {
  const re = resolveShortsOffNiche('everstoke', true);
  const input = [
    { title: 'Flute Music for a Calm Mind | Dopamine Reset' },
    { title: 'A Morning Routine of Deep Peace #ayyappaswamy #swamiyesaranamayyappa' },
    { title: '5 Stoic Rules Marcus Aurelius Lived By' },
  ];
  assert.deepEqual(filterOnNicheSeeds(input, re), [{ title: '5 Stoic Rules Marcus Aurelius Lived By' }]);

  const allBad = [{ title: 'Roblox obby discipline' }];
  assert.deepEqual(filterOnNicheSeeds(allBad, re), allBad);
});

test('fitsNiche and buildScriptMeta reject devotional/flute tags cleanly', () => {
  assert.equal(fitsNiche('Play 432Hz sitar meditation'), false);
  assert.equal(fitsNiche('Swamiye Saranam Ayyappa morning mantra'), false);
  assert.equal(fitsNiche("Repeat Aurelius' mantra before sunrise"), true);
  assert.equal(OFF_NICHE_TAG_RE.test('binaural'), true);
  assert.equal(OFF_NICHE_TAG_RE.test('discipline'), false);

  const meta = buildScriptMeta(
    {
      ytSlug: 'everstoke',
      ytBrand: { label: 'Everstoke', niche: 'Motivation', authority: 'Discipline & Stoicism', tags: ['discipline', 'stoicism'] },
      trend: { hotKeywords: ['swamiye', 'sitar', '432hz', 'focus', 'willpower'] },
    },
    { hook: 'Stay sharp', points: [], closing: 'Act now', thumbHeadline: 'MARCUS RULE' },
  );
  assert.ok(!meta.tags.includes('swamiye'));
  assert.ok(!meta.tags.includes('sitar'));
  assert.ok(!meta.tags.includes('432hz'));
  assert.ok(meta.tags.includes('focus'));
  assert.ok(meta.tags.includes('willpower'));
});

test('buildIgCaption strips YouTube metadata artifacts, music URLs, and broken hashtags', () => {
  const caption = buildIgCaption({
    slug: 'everstoke',
    title: "Marcus' Focus Reboot | Discipline & Stoicism",
    description: [
      'What If 15 Minutes Could Reset Your Brain Forever?.',
      '',
      '1. Zero Screen Zone — Turn off every device for 15 minutes.',
      '',
      'Try the 15-minute reset now –',
      'Follow Everstoke for daily motivation.',
      '#motivation #discipli',
      '🎵 Skye Cuillin — "Skye Cuillin" by Kevin MacLeod (incompetech.com), Licensed under CC BY 4.0',
    ].join('\n'),
  }, '#motivation #discipline #stoicism #mindset #selfimprovement');

  assert.ok(!caption.includes('| Discipline & Stoicism'));
  assert.ok(!caption.includes('Forever?.'));
  assert.ok(caption.includes('Forever?'));
  assert.ok(caption.includes('Try the 15-minute reset now'));
  assert.ok(!caption.includes('incompetech.com'));
  assert.ok(!caption.includes('#discipli\n'));
  assert.ok(!caption.includes('Follow Everstoke'));
  assert.ok(caption.includes('Follow @everstoke_a5h for daily discipline.'));
  assert.ok(caption.includes('#motivation #discipline #stoicism #mindset #selfimprovement'));
  assert.ok(caption.length <= 2100);
});

test('isIgReelEligible skips landscape documentary episodes and >100 MB files', () => {
  assert.equal(isIgReelEligible({ filename: 'ep-1796001000.json', meta: { kind: 'episode' }, fileBytes: 50_000_000 }), false);
  assert.equal(isIgReelEligible({ filename: '1796001000-s0.json', meta: { kind: 'episode' }, fileBytes: 20_000_000 }), false);
  assert.equal(isIgReelEligible({ filename: '1796001000-s0.json', meta: { slug: 'everstoke' }, fileBytes: MAX_IG_HOST_BYTES + 1 }), false);
  assert.equal(isIgReelEligible({ filename: '1796001000-s0.json', meta: { slug: 'everstoke' }, fileBytes: 29_700_000 }), true);
  assert.equal(isIgReelEligible({ filename: 'clip-123.json', meta: { slug: 'ankahi-tareekh' }, fileBytes: 15_000_000 }), true);
});

test('buildScriptMeta + buildIgCaption keep complete >480-char script closing for Instagram Reels', () => {
  const meta = buildScriptMeta(
    { id: 'everstoke', slug: 'everstoke' },
    {
      thumbHeadline: 'CONTROL YOUR MIND',
      hook: 'What happens when you refuse to react?',
      points: [
        { title: 'Rule One', line: 'Stop defending your boundaries to people who profit from crossing them every day.' },
        { title: 'Rule Two', line: 'Reserve your energy for difficult work that compounds silently while others argue.' },
        { title: 'Rule Three', line: 'Walk away calmly before anger tricks you into saying something permanent.' },
      ],
      closing: 'Will you wield calm precision when chaos tests you tonight?',
    },
    'Aftermath — Kevin MacLeod',
  );
  const caption = buildIgCaption({ slug: 'everstoke', ...meta }, '#motivation #discipline #stoicism #mindset #selfimprovement');
  assert.ok(caption.includes('Will you wield calm precision when chaos tests you tonight?'));
  assert.ok(!caption.includes('?.'));
  assert.ok(caption.includes('Follow @everstoke_a5h for daily discipline.'));
});

test('hostImagePublicly falls back past ENOTFOUND/blocked hosts and verifies via HEAD or Range', async () => {
  const calls = [];
  const mockFetch = async (url, init = {}) => {
    calls.push(`${init.method || 'GET'} ${url}`);
    if (url.includes('uguu.se')) throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    if (url.includes('catbox.moe/user/api.php')) return new Response('https://files.catbox.moe/abc123.mp4', { status: 200 });
    if (url.includes('files.catbox.moe')) throw new Error('connect timeout');
    if (url === 'https://x0.at/') return new Response('https://x0.at/ok99.mp4\n', { status: 200 });
    if (url === 'https://x0.at/ok99.mp4' && init.method === 'HEAD') return new Response(null, { status: 405 });
    if (url === 'https://x0.at/ok99.mp4' && init.headers?.Range) {
      return new Response('x', { status: 206, headers: { 'content-type': 'video/mp4' } });
    }
    return new Response('<html>viewer</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  };

  const url = await hostImagePublicly(Buffer.from('mp4bytes'), 'video/mp4', 'reel.mp4', {
    fetchFn: mockFetch,
    sleepFn: async () => {},
  });
  assert.equal(url, 'https://x0.at/ok99.mp4');
  assert.ok(calls.includes('HEAD https://x0.at/ok99.mp4'));
  assert.ok(calls.some((c) => c === 'GET https://x0.at/ok99.mp4'));

  const htmlOnly = await hostImagePublicly(Buffer.from('mp4bytes'), 'video/mp4', 'reel.mp4', {
    fetchFn: async (u, init = {}) => (init.method === 'POST'
      ? new Response('https://tmpfiles.org/dl/1/reel.mp4', { status: 200 })
      : new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } })),
    sleepFn: async () => {},
    hosts: [{ name: 'html-host', upload: async () => 'https://tmpfiles.org/dl/1/reel.mp4' }],
    rounds: 1,
  });
  assert.equal(htmlOnly, null);
});

test('isReadyForIgSlot and selectNextIgSlot defer future YT Shorts and pick oldest due reel', () => {
  const manualRunAt = Date.parse('2026-12-03T06:21:00Z'); // 11:21 AM PKT
  const slotRunAt = Date.parse('2026-12-03T22:20:00Z'); // 3:20 AM next-day PKT (15m before YT publishAt)

  const todayMissed = {
    filename: '1796190000000-s0.json',
    meta: { slug: 'everstoke', publishAt: '2026-12-02T22:35:00Z', title: 'Today Missed' },
    fileBytes: 12_000_000,
    videoExists: true,
  };
  const tomorrowScheduled = {
    filename: '1796260272639-s0.json',
    meta: { slug: 'everstoke', publishAt: '2026-12-03T22:35:00Z', title: 'Tomorrow Scheduled' },
    fileBytes: 27_000_000,
    videoExists: true,
  };

  assert.equal(isReadyForIgSlot(todayMissed.meta, manualRunAt), true);
  assert.equal(isReadyForIgSlot(tomorrowScheduled.meta, manualRunAt), false);
  assert.equal(isReadyForIgSlot(tomorrowScheduled.meta, slotRunAt), true);
  assert.equal(isReadyForIgSlot({ title: 'No publishAt' }, manualRunAt), true);

  // When both missed today and tomorrow's scheduled reel exist, daytime run picks today and defers tomorrow
  const res1 = selectNextIgSlot([tomorrowScheduled, todayMissed], new Set(), { nowMs: manualRunAt });
  assert.equal(res1.chosen?.filename, '1796190000000-s0.json');
  assert.equal(res1.deferred.length, 1);
  assert.equal(res1.deferred[0].filename, '1796260272639-s0.json');

  // When only tomorrow's video exists during daytime, nothing leaks early
  const res2 = selectNextIgSlot([tomorrowScheduled], new Set(), { nowMs: manualRunAt });
  assert.equal(res2.chosen, null);
  assert.equal(res2.deferred.length, 1);

  // At the scheduled 22:20 UTC (3:20 AM PKT) slot, tomorrow's video is within 2h and posts cleanly
  const res3 = selectNextIgSlot([tomorrowScheduled], new Set(), { nowMs: slotRunAt });
  assert.equal(res3.chosen?.filename, '1796260272639-s0.json');
  assert.equal(res3.deferred.length, 0);

  // Explicit --force overrides early deferral when needed
  const res4 = selectNextIgSlot([tomorrowScheduled], new Set(), { nowMs: manualRunAt, force: true });
  assert.equal(res4.chosen?.filename, '1796260272639-s0.json');
});

test('buildIgCaption formats ankahi-tareekh captions without duplicating Roman Urdu follow line', () => {
  const caption = buildIgCaption({
    slug: 'ankahi-tareekh',
    title: 'Baghdad Ki Khoi Hui Kitab',
    description: [
      'San 1258 mein Baghdad ke andar kya hua tha?',
      '',
      'Bait-ul-Hikma ki tareekh aur woh raaz jo aaj bhi zinda hai.',
      '',
      'Tareekh ki aur ankahi kahaniyon ke liye Ankahi Tareekh ko follow karein.',
      '#urduhistory #tareekh #history',
    ].join('\n'),
  }, '#tareekh #urduhistory #historyinurdu #islamichistory #ankahitareekh');

  assert.ok(caption.includes('Baghdad Ki Khoi Hui Kitab'));
  assert.ok(!caption.includes('Ankahi Tareekh ko follow karein'));
  assert.ok(!caption.includes('#urduhistory #tareekh #history\n'));
  assert.ok(caption.includes('Tareekh ki aur ankahi kahaniyon ke liye'));
  assert.ok(caption.includes('#islamichistory #ankahitareekh'));
  assert.ok(!caption.includes('daily discipline'));
});

// TEMP (ankahi-backfill, 2026-12-14): remove with ankahiBackfillSlotPolicy once 7-reel backlog finishes
test('ankahiBackfillSlotPolicy splits 03:05 UTC (old) and 15:05 UTC (new) without touching other channels', () => {
  const oldSlotMs = Date.parse('2026-12-15T03:05:00Z'); // 8:05 AM PKT
  const newSlotMs = Date.parse('2026-12-15T15:05:00Z'); // 8:05 PM PKT
  const everstokeSlotMs = Date.parse('2026-12-14T22:20:00Z'); // 3:20 AM PKT

  // Other channels are completely untouched at every hour
  for (const slug of ['everstoke', 'diffday']) {
    for (const nowMs of [oldSlotMs, newSlotMs, everstokeSlotMs]) {
      assert.deepEqual(ankahiBackfillSlotPolicy(slug, { nowMs }), { skip: false, newest: false });
    }
  }

  // Ankahi skips Everstoke's 22:20 UTC slot unless forced, and picks oldest at 03:05 vs newest at 15:05
  assert.deepEqual(ankahiBackfillSlotPolicy('ankahi-tareekh', { nowMs: everstokeSlotMs }), { skip: true, newest: false });
  assert.deepEqual(ankahiBackfillSlotPolicy('ankahi-tareekh', { nowMs: everstokeSlotMs, force: true }), { skip: false, newest: false });
  assert.deepEqual(ankahiBackfillSlotPolicy('ankahi-tareekh', { nowMs: oldSlotMs }), { skip: false, newest: false });
  assert.deepEqual(ankahiBackfillSlotPolicy('ankahi-tareekh', { nowMs: newSlotMs }), { skip: false, newest: true });

  // End-to-end slot simulation: old backlog drains at 03:05 UTC while today's 15:00 UTC Short posts at 15:05 UTC
  const oldDec07 = { filename: '100-s0.json', meta: { slug: 'ankahi-tareekh', publishAt: '2026-12-07T15:00:00Z', title: 'Old 1' }, fileBytes: 9e6, videoExists: true };
  const oldDec08 = { filename: '200-s0.json', meta: { slug: 'ankahi-tareekh', publishAt: '2026-12-08T15:00:00Z', title: 'Old 2' }, fileBytes: 9e6, videoExists: true };
  const newDec15 = { filename: '300-s0.json', meta: { slug: 'ankahi-tareekh', publishAt: '2026-12-15T15:00:00Z', title: 'New Today' }, fileBytes: 9e6, videoExists: true };
  const queue = [newDec15, oldDec08, oldDec07];
  const posted = new Set();

  // 03:05 UTC (8:05 AM PKT): newDec15 is deferred (>2h ahead), so Old 1 (Dec 7) posts
  const amPol = ankahiBackfillSlotPolicy('ankahi-tareekh', { nowMs: oldSlotMs });
  const amRes = selectNextIgSlot(queue, posted, { nowMs: oldSlotMs, newest: amPol.newest });
  assert.equal(amRes.chosen?.filename, '100-s0.json');
  assert.equal(amRes.deferred.length, 1);
  posted.add(amRes.chosen.stampKey);

  // 15:05 UTC (8:05 PM PKT): New Today (Dec 15) posts ahead of Old 2 (Dec 8)
  const pmPol = ankahiBackfillSlotPolicy('ankahi-tareekh', { nowMs: newSlotMs });
  const pmRes = selectNextIgSlot(queue, posted, { nowMs: newSlotMs, newest: pmPol.newest });
  assert.equal(pmRes.chosen?.filename, '300-s0.json');
  posted.add(pmRes.chosen.stampKey);

  // Once backlog clears (only future Dec 22 Short queued), 03:05 UTC is a safe no-op
  const futureDec22 = { filename: '400-s0.json', meta: { slug: 'ankahi-tareekh', publishAt: '2026-12-22T15:00:00Z', title: 'Future' }, fileBytes: 9e6, videoExists: true };
  const idleRes = selectNextIgSlot([futureDec22], new Set(), { nowMs: Date.parse('2026-12-22T03:05:00Z'), newest: false });
  assert.equal(idleRes.chosen, null);
  assert.equal(idleRes.deferred.length, 1);
});

test('buildIgMediaPayload sets thumb_offset only for Ankahi Reels without a dedicated IG cut', () => {
  const ankahiFallback = buildIgMediaPayload({ slug: 'ankahi-tareekh', mediaType: 'REELS', caption: 'hi', videoUrl: 'https://x/v.mp4', usedIgCut: false });
  assert.equal(ankahiFallback.thumb_offset, ANKAHI_FALLBACK_THUMB_OFFSET_MS);

  const ankahiResumableFallback = buildIgMediaPayload({ slug: 'ankahi-tareekh', mediaType: 'REELS', caption: 'hi', resumable: true, usedIgCut: false });
  assert.equal(ankahiResumableFallback.thumb_offset, ANKAHI_FALLBACK_THUMB_OFFSET_MS);
  assert.equal(ankahiResumableFallback.upload_type, 'resumable');

  const ankahiWithIgCut = buildIgMediaPayload({ slug: 'ankahi-tareekh', mediaType: 'REELS', caption: 'hi', videoUrl: 'https://x/v.mp4', usedIgCut: true });
  assert.equal(ankahiWithIgCut.thumb_offset, undefined);

  const everstoke = buildIgMediaPayload({ slug: 'everstoke', mediaType: 'REELS', caption: 'hi', videoUrl: 'https://x/v.mp4', usedIgCut: false });
  assert.equal(everstoke.thumb_offset, undefined);
});
