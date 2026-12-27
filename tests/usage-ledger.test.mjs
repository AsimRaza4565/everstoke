import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ptDateKey,
  resolveGeminiKeyName,
  extractRateLimitHeaders,
  classifyQuotaError,
  makeKeyUsageWriter,
  recordKeyUsage,
  wrapYouTubeClient,
} from '../lib/usage-ledger.mjs';

test('ptDateKey formats YYYY-MM-DD in America/Los_Angeles', () => {
  // 2026-12-27 07:30 UTC is still 2026-12-26 23:30 PST
  assert.equal(ptDateKey(new Date('2026-12-27T07:30:00Z')), '2026-12-26');
  // 2026-12-27 08:30 UTC is 2026-12-27 00:30 PST
  assert.equal(ptDateKey(new Date('2026-12-27T08:30:00Z')), '2026-12-27');
});

test('resolveGeminiKeyName resolves dedicated channel keys and GEMINI_API_KEY_SOURCE cleanly', () => {
  const env = {
    GEMINI_API_KEY: 'key-ankahi-1',
    GEMINI_API_KEY_SOURCE: 'GEMINI_API_KEY_ANKAHI_TAREEKH',
    GEMINI_API_KEY_ANKAHI_TAREEKH: 'key-ankahi-1',
    GEMINI_API_KEY_ANKAHI_TAREEKH_2: 'key-ankahi-2',
    GEMINI_API_KEY_DIFFDAY: 'key-diffday',
  };
  assert.equal(resolveGeminiKeyName('key-ankahi-2', env), 'GEMINI_API_KEY_ANKAHI_TAREEKH_2');
  assert.equal(resolveGeminiKeyName('key-ankahi-1', env), 'GEMINI_API_KEY_ANKAHI_TAREEKH');
  assert.equal(resolveGeminiKeyName('key-diffday', env), 'GEMINI_API_KEY_DIFFDAY');
  assert.equal(resolveGeminiKeyName('key-shared', { GEMINI_API_KEY: 'key-shared' }), 'GEMINI_API_KEY');
});

test('extractRateLimitHeaders parses Groq and Pixabay rate-limit headers', () => {
  const groqRes = new Response('{}', {
    headers: {
      'x-ratelimit-limit-requests': '1000',
      'x-ratelimit-remaining-requests': '987',
      'x-ratelimit-reset-requests': '2m30s',
    },
  });
  assert.deepEqual(extractRateLimitHeaders(groqRes), {
    rate_limit_limit: 1000,
    rate_limit_remaining: 987,
    rate_limit_reset: '2m30s',
  });

  const pxRes = new Response('{}', {
    headers: { 'x-ratelimit-limit': '100', 'x-ratelimit-remaining': '91', 'x-ratelimit-reset': '42' },
  });
  assert.deepEqual(extractRateLimitHeaders(pxRes), {
    rate_limit_limit: 100,
    rate_limit_remaining: 91,
    rate_limit_reset: '42',
  });
});

test('classifyQuotaError distinguishes daily quota, 429 rate limits, and http errors', () => {
  assert.equal(classifyQuotaError(429, 'GenerateRequestsPerDayPerProjectPerModel exceeded'), 'daily_quota');
  assert.equal(classifyQuotaError(403, 'quotaExceeded'), 'daily_quota');
  assert.equal(classifyQuotaError(429, 'Rate limit reached, try again in 10s'), 'rate_limited');
  assert.equal(classifyQuotaError(503, 'Service Unavailable'), 'http_error');
  assert.equal(classifyQuotaError(null, ''), 'network_error');
});

test('makeKeyUsageWriter creates schema once and inserts parameterized events fail-softly', async () => {
  const calls = [];
  const dbClient = async (sql, params) => {
    calls.push({ sql, params });
    return [];
  };
  const writer = makeKeyUsageWriter(dbClient);
  const r1 = await writer.record({
    key_name: 'GEMINI_API_KEY_ANKAHI_TAREEKH',
    provider: 'gemini',
    channel_id: 'ankahi-tareekh',
    action: 'tts',
    model: 'gemini-3.8-flash-tts',
    tokens: 120,
    ok: true,
    http_status: 200,
    pt_day: '2026-12-26',
  });
  assert.deepEqual(r1, { ok: true });
  assert.ok(calls.some((c) => /CREATE TABLE IF NOT EXISTS key_usage_events/i.test(c.sql)));
  const insert = calls.find((c) => /INSERT INTO key_usage_events/i.test(c.sql));
  assert.ok(insert);
  assert.equal(insert.params[0], 'GEMINI_API_KEY_ANKAHI_TAREEKH');
  assert.equal(insert.params[2], 'ankahi-tareekh');
  assert.equal(insert.params[3], 'tts');

  // Second write skips DDL
  const beforeCount = calls.filter((c) => /CREATE TABLE/i.test(c.sql)).length;
  await writer.record({ key_name: 'GROQ_API_KEY', provider: 'groq', action: 'query' });
  const afterCount = calls.filter((c) => /CREATE TABLE/i.test(c.sql)).length;
  assert.equal(beforeCount, afterCount);

  // Throwing DB never rejects
  const broken = makeKeyUsageWriter(async () => { throw new Error('db down'); });
  const bad = await broken.record({ key_name: 'PIXABAY_API_KEY', provider: 'pixabay', action: 'search' });
  assert.equal(bad.ok, false);
});

test('recordKeyUsage skips cleanly inside node --test or without DATABASE_URL', async () => {
  const skipped = await recordKeyUsage({ key_name: 'GEMINI_API_KEY', provider: 'gemini', action: 'text' });
  assert.deepEqual(skipped, { ok: true, skipped: true });
});

test('wrapYouTubeClient logs quota units on success and daily_quota while rethrowing on failure', async () => {
  const logged = [];
  const fakeYt = {
    videos: {
      insert: async () => ({ status: 200, data: { id: 'vid-123' } }),
      list: async () => ({ status: 200, data: { items: [] } }),
    },
    search: {
      list: async () => {
        const err = new Error('The request cannot be completed because you have exceeded your quota.');
        err.code = 403;
        err.errors = [{ reason: 'quotaExceeded' }];
        throw err;
      },
    },
  };
  const wrapped = wrapYouTubeClient(fakeYt, 'ankahi-tareekh', {
    record: async (ev) => { logged.push(ev); return { ok: true }; },
    skip: false,
  });

  const ins = await wrapped.videos.insert({ part: ['snippet'] });
  assert.equal(ins.data.id, 'vid-123');
  await wrapped.videos.list({ part: ['id'] });
  await assert.rejects(() => wrapped.search.list({ q: 'history' }), /exceeded your quota/);

  assert.equal(logged.length, 3);
  assert.equal(logged[0].key_name, 'YOUTUBE_DATA_API');
  assert.equal(logged[0].quota_units, 1600);
  assert.equal(logged[0].channel_id, 'ankahi-tareekh');
  assert.equal(logged[1].quota_units, 1);
  assert.equal(logged[2].ok, false);
  assert.equal(logged[2].error_class, 'daily_quota');
  assert.equal(logged[2].quota_units, 0);
});
