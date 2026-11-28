import { test } from 'node:test';
import assert from 'node:assert/strict';
import { geminiClipQuery, documentaryClipQuery } from '../youtube-clips.mjs';

// The clip-query step asks Groq first and Gemini second. These tests fake both
// so no network is touched. `calls` records which model was asked, in order.
// Regression guard (2026-11-28): a refactor briefly returned ANY parsed reply
// from the first model, so an unusable phrase never reached the second model
// and a Short lost its topical footage query.
async function withFakeModels({ groq, gemini }, fn) {
  const realFetch = globalThis.fetch;
  const saved = { GROQ_API_KEY: process.env.GROQ_API_KEY, GEMINI_API_KEY: process.env.GEMINI_API_KEY };
  const calls = [];
  process.env.GROQ_API_KEY = 'test-key';
  process.env.GEMINI_API_KEY = 'test-key';
  globalThis.fetch = async (url) => {
    const isGroq = String(url).includes('api.groq.com');
    calls.push(isGroq ? 'groq' : 'gemini');
    const replies = isGroq ? groq : gemini;
    // consecutive replies are consumed in order; the last one repeats
    return replies.length > 1 ? replies.shift() : replies[0];
  };
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}
// one fake response carrying both providers' reply shapes
const reply = (content) => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }], candidates: [{ content: { parts: [{ text: content }] } }] }) });
const down = { ok: false, status: 503, json: async () => ({}) };
const beat = { headline: 'Rise Like A Samurai', insight_body: 'Record the loss, then reset.' };
const GOOD_FIRST = reply('{"clip_query": "misty mountain peak"}');
const GOOD_SECOND = reply('{"clip_query": "dark storm clouds"}');

test('Shorts clip query: a usable first answer is used and the second model is never asked', async () => {
  const out = await withFakeModels({ groq: [GOOD_FIRST], gemini: [GOOD_SECOND] }, async (calls) => {
    const q = await geminiClipQuery(beat);
    assert.deepEqual(calls, ['groq']);
    return q;
  });
  assert.equal(out, 'misty mountain peak');
});

test('Shorts clip query (regression): an unusable first answer falls through to the second model', async () => {
  const comma = reply('{"clip_query": "storm clouds, dark and moody"}');
  const tooLong = reply('{"clip_query": "dark moody misty mountain peak under heavy storm clouds at twilight"}');
  const endsWithPeriod = reply('{"clip_query": "lone silhouette sunset."}');
  for (const bad of [comma, tooLong, endsWithPeriod]) {
    const out = await withFakeModels({ groq: [bad], gemini: [GOOD_SECOND] }, async (calls) => {
      const q = await geminiClipQuery(beat);
      assert.deepEqual(calls, ['groq', 'gemini'], 'the second model must be asked');
      return q;
    });
    assert.equal(out, 'dark storm clouds');
  }
});

test('Shorts clip query: a reply that is not JSON, or a model that is down, also falls through', async () => {
  for (const bad of [reply('Sorry, here is the phrase you asked for: misty mountain peak'), down]) {
    const out = await withFakeModels({ groq: [bad], gemini: [GOOD_SECOND] }, async () => geminiClipQuery(beat));
    assert.equal(out, 'dark storm clouds');
  }
});

test('Shorts clip query: nothing usable from either model returns null', async () => {
  const out = await withFakeModels({ groq: [reply('{"clip_query": "a, b"}')], gemini: [reply('{"other": 1}')] }, async (calls) => {
    const q = await geminiClipQuery(beat);
    // the second model is tried under two model names, as it always was
    assert.equal(calls[0], 'groq');
    assert.ok(calls.includes('gemini'));
    return q;
  });
  assert.equal(out, null);
});

test('Shorts clip query: a fenced JSON reply is accepted', async () => {
  const out = await withFakeModels({ groq: [reply('```json\n{"clip_query": "ocean waves twilight"}\n```')], gemini: [] }, async () => geminiClipQuery(beat));
  assert.equal(out, 'ocean waves twilight');
});

test('documentary clip query: same fallback, and key words come back with the phrase', async () => {
  const bad = reply('{"clip_query": "man checking his phone at night in a dark room alone", "key_tags": ["phone"]}');
  const good = reply('{"clip_query": "person scrolling phone night", "key_tags": ["Phone", "smartphone", "cold", "man"]}');
  const out = await withFakeModels({ groq: [bad], gemini: [good] }, async (calls) => {
    const d = await documentaryClipQuery(beat);
    assert.deepEqual(calls, ['groq', 'gemini']);
    return d;
  });
  assert.deepEqual(out, { q: 'person scrolling phone night', keyTags: ['phone', 'smartphone'] });
});
