// 12-16 Everstoke retention feedback loop: metric ingestion, stay-rate proxy,
// weak-hook vs. weak-middle diagnosis, sub-niche ranking, and prompt steering.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { resolveBrand } from '../lib/brand-resolve.mjs';
import {
  durSeconds,
  buildShortLogEntry,
  appendShortsLog,
  mergeShortsMetrics,
  analyzeShortsRetention,
  pickFeedbackSubNiche,
  buildRetentionPromptBlock,
  refreshRetentionFeedback,
  extractRecentFigures,
} from '../lib/retention-feedback.mjs';

test('retentionFeedback flag is Everstoke-only; Ankahi and Diffday leave it unset', () => {
  assert.equal(resolveBrand('everstoke').retentionFeedback, true);
  assert.equal(resolveBrand('ankahi-tareekh').retentionFeedback, undefined);
  assert.equal(resolveBrand('diffday').retentionFeedback, undefined);
});

test('durSeconds and shortsLog builders keep compact metadata capped cleanly', () => {
  assert.equal(durSeconds('PT24S'), 24);
  assert.equal(durSeconds('PT1M2S'), 62);
  assert.equal(durSeconds('PT9M15S'), 555);

  const entry = buildShortLogEntry({
    videoId: 'v1',
    title: 'Why He Refused The Bribe',
    script: {
      figure: 'Cato',
      hook: 'He threw gold into the river.',
      points: [{ line: 'Line one here.' }, { line: 'Line two here.' }, { line: 'Line three here.' }, { line: 'Line four here.' }],
      closing: 'Keep your soul unbought.',
    },
    subNiche: 'stoic discipline & marcus aurelius',
    seed: 'Stoic seed',
    seconds: 21.44,
    publishAt: '2026-12-16T22:35:00Z',
  });
  assert.equal(entry.figure, 'Cato');
  assert.equal(entry.beats, 4);
  assert.equal(entry.words, 22);
  assert.equal(entry.seconds, 21.4);

  const many = Array.from({ length: 35 }, (_, i) => ({ videoId: `id${i}`, at: `2026-12-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z` }));
  assert.equal(appendShortsLog(many, [entry]).length, 30);
});

test('mergeShortsMetrics excludes documentaries, computes engagedViews stay %, and honors manual Studio override', () => {
  const merged = mergeShortsMetrics({
    shortsLog: [
      { videoId: 's1', title: 'Short 1', hook: 'Hook 1', subNiche: 'stoic', seed: 'seed1', seconds: 22, at: '2026-12-10T22:35:00Z' },
      { videoId: 'doc1', title: 'Doc 1', hook: 'Doc hook', subNiche: 'stoic', seed: 'doc', seconds: 540, at: '2026-12-13T21:00:00Z' },
    ],
    analyticsRows: [
      { videoId: 's1', views: 100, engagedViews: 66, avgSec: 19.8, avgPct: 90, subsGained: 2 },
      { videoId: 's_old', views: 80, engagedViews: 36, avgSec: 21.0, avgPct: 60, subsGained: 0 },
      { videoId: 'doc1', views: 400, engagedViews: 320, avgSec: 240, avgPct: 44, subsGained: 5 },
    ],
    videoDetails: {
      s1: { durationSec: 22, title: 'Short 1', publishedAt: '2026-12-10T22:35:00Z' },
      s_old: { durationSec: 35, title: 'Older Short', publishedAt: '2026-12-08T22:35:00Z' },
      doc1: { durationSec: 540, title: 'Doc 1', publishedAt: '2026-12-13T21:00:00Z' },
    },
    deepdiveId: 'doc1',
    manualStayedPct: { s_old: 45 },
  });

  assert.deepEqual(merged.map((m) => m.videoId), ['s_old', 's1']);
  assert.equal(merged[0].stayPct, 45, 'uses manual Studio stay % when provided');
  assert.equal(merged[1].stayPct, 66, 'computes engagedViews / views % automatically');
});

test('analyzeShortsRetention identifies winners, weak hooks, length signals, and cools weak seeds', () => {
  const records = [
    { videoId: 'w1', title: 'Winner One', hook: 'Fast hook one.', subNiche: 'samurai', seed: 'win-seed-1', seconds: 21, views: 200, stayPct: 72, avgPct: 88 },
    { videoId: 'w2', title: 'Winner Two', hook: 'Fast hook two.', subNiche: 'samurai', seed: 'win-seed-2', seconds: 23, views: 180, stayPct: 68, avgPct: 84 },
    { videoId: 'b1', title: 'Slow Intro', hook: 'In ancient times.', subNiche: 'morning', seed: 'bad-seed-1', seconds: 35, views: 90, stayPct: 41, avgPct: 58 },
    { videoId: 'b2', title: 'Dragged Middle', hook: 'Wait for this.', subNiche: 'morning', seed: 'bad-seed-2', seconds: 36, views: 70, stayPct: 60, avgPct: 52 },
    { videoId: 'new1', title: 'Brand New Short', hook: 'Just uploaded.', subNiche: 'morning', seed: 'new-seed', seconds: 20, views: 3, stayPct: 33, avgPct: 40 },
  ];

  const sum = analyzeShortsRetention(records);
  assert.equal(sum.analyzedCount, 4, 'ignores <15 views new Short');
  assert.deepEqual(sum.winners.map((w) => w.videoId), ['w1', 'w2']);
  assert.deepEqual(sum.weakHooks.map((w) => w.videoId), ['b1']);
  assert.deepEqual(sum.weakMiddles.map((w) => w.videoId), ['b2']);
  assert.deepEqual(sum.weakSeeds, ['bad-seed-1']);
  assert.equal(sum.lengthInsight, 'shorter', '21-23s Shorts beat 35-36s Shorts cleanly');
  assert.ok(sum.subNicheScores.samurai.avgScore > sum.subNicheScores.morning.avgScore);

  const block = buildRetentionPromptBlock(sum);
  assert.match(block, /WHAT STOPPED SWIPES RECENTLY/);
  assert.match(block, /Winner One/);
  assert.match(block, /WHAT LOST VIEWERS RECENTLY/);
  assert.match(block, /Slow Intro.*swiped in 1-2s/);
  assert.match(block, /Dragged Middle.*dropped mid-video/);
  assert.match(block, /Shorter Shorts retained viewers better/);
});

test('pickFeedbackSubNiche drops trailing sub-niche, skips yesterday, and preserves exploration of untested niches', () => {
  const niches = ['stoic', 'morning', 'samurai', 'focus'];
  const summary = {
    subNicheScores: {
      samurai: { count: 2, avgScore: 80 },
      stoic: { count: 2, avgScore: 76 },
      morning: { count: 2, avgScore: 46 }, // lagging by 34 pts
    },
  };
  const chosen = [];
  for (let d = 0; d < 6; d++) {
    chosen.push(pickFeedbackSubNiche({ niches, summary, recentSubNiches: ['samurai'], dayIdx: d }));
  }
  assert.ok(!chosen.includes('morning'), 'drops clearly lagging sub-niche');
  assert.ok(!chosen.includes('samurai'), 'never immediately repeats yesterday sub-niche');
  assert.ok(chosen.includes('focus'), 'still explores untested sub-niche');
});

test('refreshRetentionFeedback caches for 12h, falls back if engagedViews fails, and never throws on outage', async () => {
  const fakeAuth = { getAccessToken: async () => ({ token: 'tok' }) };
  const fakeYt = {
    videos: {
      list: async () => ({
        data: {
          items: [
            { id: 'v1', contentDetails: { duration: 'PT22S' }, snippet: { title: 'V1', publishedAt: '2026-12-15T22:35:00Z' } },
          ],
        },
      }),
    },
  };

  let calls = 0;
  const fallbackFetch = async (url) => {
    calls++;
    if (String(url).includes('engagedViews')) return new Response('bad metric', { status: 400 });
    return new Response(JSON.stringify({ rows: [['v1', 90, 18.0, 82, 1]] }), { status: 200 });
  };

  const now = Date.parse('2026-12-16T10:00:00Z');
  const first = await refreshRetentionFeedback({
    slug: 'everstoke',
    auth: fakeAuth,
    yt: fakeYt,
    channelState: { shortsLog: [{ videoId: 'v1', hook: 'Hook v1', subNiche: 'stoic', seconds: 22, at: '2026-12-15T22:35:00Z' }] },
    now,
    fetchImpl: fallbackFetch,
  });
  assert.equal(calls, 2, 'retries without engagedViews on HTTP 400');
  assert.equal(first.retentionSummary.analyzedCount, 1);
  assert.equal(first.retentionSummary.avgWatchPct, 82);

  // Within 12h cache window -> zero fetches
  const cached = await refreshRetentionFeedback({
    slug: 'everstoke',
    auth: fakeAuth,
    yt: fakeYt,
    channelState: first,
    now: now + 3600_000,
    fetchImpl: async () => { throw new Error('must not fetch when fresh'); },
  });
  assert.equal(cached.retentionSummary.analyzedCount, 1);

  // Outage -> preserves existing state silently without throwing
  const offline = await refreshRetentionFeedback({
    slug: 'everstoke',
    auth: fakeAuth,
    yt: fakeYt,
    channelState: first,
    now: now + 24 * 3600_000,
    fetchImpl: async () => { throw new Error('network down'); },
  });
  assert.equal(offline.shortsLog.length, 1);
  assert.equal(offline.retentionSummary.avgWatchPct, 82);
});

test('analyzeShortsRetention ignores legacy listicles once story-era records exist, and extractRecentFigures combines log + titles', () => {
  const mixed = [
    { videoId: 'l1', title: "Samurai's Code | Discipline & Stoicism", hook: '', seconds: 38, views: 200, stayPct: 48, avgPct: 119 },
    { videoId: 'l2', title: "Marcus' Comeback Code | Discipline & Stoicism", hook: '', seconds: 38, views: 209, stayPct: 40, avgPct: 97 },
    { videoId: 's1', title: 'Why Franklin Woke Up At Five', hook: '', seconds: 35, views: 115, stayPct: 42.6, avgPct: 70 },
    { videoId: 's2', title: 'Why Musashi Hid For Two Years', hook: '', seconds: 38, views: 485, stayPct: 42.3, avgPct: 58.7 },
    { videoId: 's3', title: 'Roosevelt Lost Everything Then Rebuilt His Life', hook: '', seconds: 43, views: 116, stayPct: 45.7, avgPct: 54.2 },
  ];
  const noLegacy = analyzeShortsRetention(mixed);
  assert.equal(noLegacy.version, 2);
  assert.equal(noLegacy.analyzedCount, 3);
  assert.ok(!noLegacy.winners.some((w) => w.title.includes(' | ')), 'excludes legacy listicles');

  const withHooks = [
    ...mixed,
    { videoId: 'h1', title: 'Why Seneca Refused Comfort', hook: 'Exile gave him focus.', seconds: 24, views: 90, stayPct: 68, avgPct: 86 },
    { videoId: 'h2', title: 'Why Cato Walked Barefoot', hook: 'He wore no shoes in winter.', seconds: 23, views: 85, stayPct: 66, avgPct: 84 },
    { videoId: 'h3', title: 'How Epictetus Outlasted Nero', hook: 'A slave outlived the emperor.', seconds: 25, views: 95, stayPct: 70, avgPct: 88 },
  ];
  const hookedOnly = analyzeShortsRetention(withHooks);
  assert.equal(hookedOnly.analyzedCount, 3);
  assert.ok(hookedOnly.winners.every((w) => w.hook.length > 0));

  const figs = extractRecentFigures(
    [{ figure: 'Seneca' }, { figure: 'Marcus Aurelius' }],
    ['Why Was Seneca Exiled To A Remote Island?', 'Why Musashi Hid For Two Years', 'Roosevelt Lost Everything Then Rebuilt His Life'],
    { limit: 5 },
  );
  assert.deepEqual(figs, ['Marcus Aurelius', 'Seneca', 'Miyamoto Musashi', 'Theodore Roosevelt']);
});
