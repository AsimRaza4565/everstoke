import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_TOPIC_LENGTH,
  OVERRIDE_KIND,
  overrideId,
  sanitizeTopicText,
  isValidOverrideSlug,
  buildShortOverridePrompt,
  buildDocOverridePrompt,
  peekTopicOverride,
  consumeTopicOverride,
} from '../lib/topic-override.mjs';

test('overrideId and isValidOverrideSlug', () => {
  assert.equal(overrideId('everstoke'), 'override:everstoke');
  assert.equal(overrideId('ankahi-tareekh'), 'override:ankahi-tareekh');
  assert.equal(isValidOverrideSlug('everstoke'), true);
  assert.equal(isValidOverrideSlug('ankahi-tareekh'), true);
  assert.equal(isValidOverrideSlug('diffday'), true);
  assert.equal(isValidOverrideSlug(''), false);
  assert.equal(isValidOverrideSlug('BAD SLUG'), false);
  assert.equal(isValidOverrideSlug('../evil'), false);
});

test('sanitizeTopicText trims, collapses whitespace, and caps length', () => {
  assert.equal(sanitizeTopicText('  Marcus\n  Aurelius\tletters  '), 'Marcus Aurelius letters');
  assert.equal(sanitizeTopicText(''), '');
  assert.equal(sanitizeTopicText('x'.repeat(MAX_TOPIC_LENGTH + 50)).length, MAX_TOPIC_LENGTH);
});

test('buildShortOverridePrompt covers standard and dailydev grounding', () => {
  const std = buildShortOverridePrompt('Seneca and anger', {
    label: 'Everstoke',
    avoidTitles: ['Why Seneca Stayed Calm'],
  });
  assert.match(std, /OWNER TOPIC OVERRIDE/);
  assert.match(std, /"Seneca and anger"/);
  assert.match(std, /For Everstoke\./);
  assert.match(std, /Why Seneca Stayed Calm/);

  const dd = buildShortOverridePrompt('Bun 2.0 release notes', {
    label: 'Diffday',
    topicSource: 'dailydev',
  });
  assert.match(dd, /news story or angle/);
  assert.match(dd, /Do NOT invent version numbers/);
});

test('buildDocOverridePrompt supports English and Urdu', () => {
  const en = buildDocOverridePrompt('Fall of Carthage', { label: 'Everstoke', language: 'en' });
  assert.match(en, /OWNER TOPIC OVERRIDE/);
  assert.match(en, /Fall of Carthage/);
  assert.match(en, /factual accuracy/);

  const ur = buildDocOverridePrompt('Siege of Vienna 1683', { label: 'Ankahi Tareekh', language: 'ur' });
  assert.match(ur, /OWNER TOPIC OVERRIDE/);
  assert.match(ur, /Siege of Vienna 1683/);
  assert.match(ur, /Urdu language rules/);
});

test('peekTopicOverride reads matching override row and fails soft', async () => {
  const seen = [];
  const fakeSql = async (strings, ...values) => {
    seen.push({ sql: strings.join('?'), values });
    return [{
      id: 'override:everstoke',
      slug: 'everstoke',
      text: '  Musashi before Ganryu Island  ',
      added_at: '2026-12-30T15:00:00.000Z',
    }];
  };
  const got = await peekTopicOverride('everstoke', { client: fakeSql });
  assert.deepEqual(got, {
    id: 'override:everstoke',
    slug: 'everstoke',
    text: 'Musashi before Ganryu Island',
    addedAt: '2026-12-30T15:00:00.000Z',
  });
  assert.deepEqual(seen[0].values, ['override:everstoke', OVERRIDE_KIND]);

  const throwingSql = async () => { throw new Error('db down'); };
  assert.equal(await peekTopicOverride('everstoke', { client: throwingSql }), null);
  assert.equal(await peekTopicOverride('BAD', { client: fakeSql }), null);
});

test('peekTopicOverride skips real DB access inside node --test when no client is injected', async () => {
  assert.equal(await peekTopicOverride('everstoke', { env: { DATABASE_URL: 'postgres://user:pass@localhost/db' } }), null);
  assert.equal(await consumeTopicOverride('everstoke', 'anything', { env: { DATABASE_URL: 'postgres://user:pass@localhost/db' } }), false);
});

test('consumeTopicOverride guards delete with expectedText', async () => {
  const seen = [];
  const fakeSql = async (strings, ...values) => {
    seen.push({ sql: strings.join('?'), values });
    return values[2] === 'old topic' ? [{ id: 'override:everstoke' }] : [];
  };
  assert.equal(await consumeTopicOverride('everstoke', 'old topic', { client: fakeSql }), true);
  assert.equal(await consumeTopicOverride('everstoke', 'different topic', { client: fakeSql }), false);
  assert.deepEqual(seen[0].values, ['override:everstoke', OVERRIDE_KIND, 'old topic']);
  assert.match(seen[0].sql, /AND text = /);
});
