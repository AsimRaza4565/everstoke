// 12-08 DIFFDAY: daily.dev topic source (lib/dailydev.mjs) — no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchDailyDevPosts, pickDevStories, devNewsTopic, storySeed, cleanTitle } from '../lib/dailydev.mjs';

const NOW = Date.parse('2026-12-08T01:10:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3600 * 1000).toISOString();
const SUMMARY = 'The team shipped a new release with faster builds, a rewritten bundler and better type checking for large projects.';
const post = (over = {}) => ({
  id: 'p1', title: 'Big framework release', url: 'https://example.com/a', summary: SUMMARY,
  type: 'article', createdAt: hoursAgo(5), numUpvotes: 10, tags: ['webdev', 'javascript'],
  source: { name: 'Example Blog' }, ...over,
});

test('fetchDailyDevPosts: bearer token, popular feed, data array', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, json: async () => ({ data: [post(), { id: 'x' }], pagination: { hasNextPage: false } }) };
  };
  const posts = await fetchDailyDevPosts({ token: 'dda_test', limit: 40, fetchImpl });
  assert.equal(posts.length, 1, 'posts without a title are dropped');
  assert.equal(calls[0].url, 'https://api.daily.dev/public/v1/feeds/popular?limit=40');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer dda_test');
});

test('fetchDailyDevPosts: missing token or HTTP error throws (caller falls back)', async () => {
  await assert.rejects(() => fetchDailyDevPosts({ token: '' }), /no DAILY_DEV_TOKEN/);
  const fetchImpl = async () => ({ ok: false, status: 429 });
  await assert.rejects(() => fetchDailyDevPosts({ token: 'dda_x', fetchImpl }), /HTTP 429/);
});

test('pickDevStories: fresh articles with a summary, unused, most upvoted first', () => {
  const posts = [
    post({ id: 'a', title: 'Low votes', numUpvotes: 3 }),
    post({ id: 'b', title: 'Top story', numUpvotes: 90 }),
    post({ id: 'c', title: 'Too old', createdAt: hoursAgo(60), numUpvotes: 500 }),
    post({ id: 'd', title: 'No summary', summary: null, numUpvotes: 400 }),
    post({ id: 'e', title: 'Community thread', type: 'freeform', numUpvotes: 300 }),
    post({ id: 'f', title: 'Already used', numUpvotes: 200 }),
    post({ id: 'g', title: 'No link', url: '', numUpvotes: 150 }),
  ];
  const picked = pickDevStories(posts, { usedSeeds: ['dd:f'], now: NOW });
  assert.deepEqual(picked.map((s) => s.id), ['b', 'a']);
  assert.equal(picked[0].seed, 'dd:b');
  assert.equal(picked[0].source, 'Example Blog');
  assert.deepEqual(picked[0].tags, ['webdev', 'javascript']);
});

test('pickDevStories: same title twice keeps one; publishedAt wins over createdAt', () => {
  const picked = pickDevStories([
    post({ id: 'a', title: 'Same news' }),
    post({ id: 'b', title: 'Same  news\nembed text' }),
    post({ id: 'c', title: 'Republished old post', publishedAt: hoursAgo(100), createdAt: hoursAgo(1) }),
  ], { now: NOW });
  assert.deepEqual(picked.map((s) => s.id), ['a']);
});

test('cleanTitle / storySeed', () => {
  assert.equal(cleanTitle('Line one\nline two'), 'Line one');
  assert.equal(storySeed({ id: '42' }), 'dd:42');
});

test('devNewsTopic: facts-only brief carrying headline, summary, tags and the avoid list', () => {
  const [story] = pickDevStories([post()], { now: NOW });
  const topic = devNewsTopic(story, { label: 'Diffday', avoidTitles: ['OLD TITLE ONE', '', 'OLD TITLE TWO'] });
  assert.match(topic, /HEADLINE: "Big framework release"/);
  assert.ok(topic.includes(SUMMARY));
  assert.match(topic, /TAGS: webdev, javascript/);
  assert.match(topic, /never invent version numbers/);
  assert.match(topic, /OLD TITLE ONE \| OLD TITLE TWO/);
  assert.match(topic, /originally from Example Blog/);
});
