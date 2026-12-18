// 12-08 DIFFDAY: registry + cadence wiring. Switched ON 12-08 after the owner's
// channel cleanup (renamed, handle claimed); resumed 12-12 after video fixes.
// Other channels resolve exactly as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolveBrand } from '../lib/brand-resolve.mjs';

const reg = JSON.parse(fs.readFileSync('yt-mcp/studio-channels.json', 'utf8'));
const cad = JSON.parse(fs.readFileSync('yt-mcp/cadence.json', 'utf8'));

test('diffday: registry entry in the shared 01:07 window, Mon-Fri, no docs', () => {
  const e = reg.channels.find((c) => c.slug === 'diffday');
  assert.ok(e, 'diffday registered');
  assert.equal(e.active, true, 'diffday switched on');
  assert.equal(e.autopilot, true, 'diffday autopilot on');
  assert.equal(e.handle, '@diffday-a5h', 'claimed handle');
  assert.equal(e.cron, '07 1 * * *');
  assert.deepEqual(e.slots, ['13:00']);
  assert.deepEqual(cad.diffday.shortDays, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  assert.deepEqual(cad.diffday.docDays, []);
});

test('diffday: 13:00 UTC slot is clear of every other channel publish time', () => {
  const others = reg.channels.filter((c) => c.slug !== 'diffday' && c.active !== false).flatMap((c) => [...(c.slots || []), c.kit?.longSlot].filter(Boolean));
  const mins = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  for (const t of others) assert.ok(Math.abs(mins(t) - mins('13:00')) >= 120, `13:00 vs ${t}`);
});

test('diffday: resolves with its own topic source, footage mode and title rules', async () => {
  const { buildThumbnailSvg } = await import('../youtube-engine.mjs');
  const b = resolveBrand('diffday');
  assert.equal(b.topicSource, 'dailydev');
  assert.equal(b.brollMode, 'motion');
  assert.equal(b.eyebrow, 'DAILY LATEST DEV NEWS');
  assert.equal(b.thumbLabel, undefined);
  assert.equal(b.language, undefined, 'English channel');
  // 12-09 (owner go): one story in 3 beats, no numbered points
  assert.ok(b.script.titleRules);
  assert.equal(b.script.format, 'story');
  assert.equal(b.script.beats, 3);
  assert.ok(b.brollQueries.length >= 6);
  const thumbSvg = buildThumbnailSvg('CLAUDE CODE JUST SHIPPED', 'AAAA', { accent: b.accent, eyebrow: b.eyebrow, vertical: true, ...(b.thumbLabel === false ? { label: false } : {}) });
  assert.ok(thumbSvg.includes('DAILY LATEST DEV NEWS'));
  assert.ok(thumbSvg.includes('font-size="58"'));
  assert.ok(!thumbSvg.includes('DEV NEWS // DIFFDAY'));
  assert.ok(thumbSvg.includes('CLAUDE CODE'));
});

test('live channels pick up none of the diffday-only fields', () => {
  for (const slug of ['everstoke', 'ankahi-tareekh']) {
    const b = resolveBrand(slug);
    assert.equal(b.topicSource, undefined, slug);
    // 12-09: Everstoke has 'per-line'; 12-17: Ankahi has 'history' (never Diffday's 'brand')
    assert.equal(b.brollMode, slug === 'everstoke' ? 'per-line' : 'history', slug);
    assert.equal(b.script?.titleRules, undefined, slug);
  }
});

// 12-08 video settings from the dev-channel research: Science & Technology,
// 3-5 topic-first + popular hashtags, source link, story tags, no motivational filler tag
test('diffday: video metadata — category 28, specific + popular hashtags, source link, story tags', async () => {
  const { buildScriptMeta } = await import('../youtube-engine.mjs');
  const b = resolveBrand('diffday');
  assert.equal(b.categoryId, '28');
  assert.equal(b.hashtags, '', 'no extra static hashtag block appended on top of description hashtags');
  const script = {
    hook: 'Your builds just got faster', thumbHeadline: 'VITE GOT FASTER',
    points: [1, 2, 3, 4].map((n) => ({ title: `POINT ${n}`, line: `line ${n}` })),
    closing: 'Upgrade this week.', sourceUrl: 'https://example.com/story', storyTags: ['Vite', 'javascript', 'cooking'],
  };
  const meta = buildScriptMeta({ id: 'yt-diffday', ytSlug: 'diffday', name: 'Diffday', ytBrand: b }, script);
  assert.equal(meta.title, 'Vite Got Faster', 'no " | authority" suffix');
  assert.match(meta.description, /\nSource: https:\/\/example\.com\/story\n/);
  const descTags = meta.description.match(/#[\p{L}\p{N}_]+/gu) || [];
  assert.deepEqual(descTags, ['#Vite', '#JavaScript', '#Programming', '#TechNews', '#Shorts']);
  assert.ok(meta.tags.includes('vite') && meta.tags.includes('javascript'), 'story tags added');
  assert.ok(meta.tags.includes('shorts'), 'popular shorts discovery tag added');
  assert.ok(!meta.tags.includes('cooking'), 'off-niche story tags filtered');
  assert.ok(!meta.tags.includes('life lessons'));
});

test('everstoke: video metadata unchanged (no source line, filler tag kept, category default)', async () => {
  const { buildScriptMeta } = await import('../youtube-engine.mjs');
  const b = resolveBrand('everstoke');
  assert.equal(b.categoryId, undefined, 'yt-daily keeps uploading Everstoke as 27');
  const script = { hook: 'Start now', thumbHeadline: 'START NOW', points: [1, 2, 3, 4].map((n) => ({ title: `P${n}`, line: `l${n}` })), closing: 'Go.' };
  const meta = buildScriptMeta({ id: 'yt-everstoke', ytSlug: 'everstoke', name: 'Everstoke', ytBrand: b }, script);
  assert.ok(!meta.description.includes('Source:'));
  assert.ok(meta.tags.includes('life lessons'));
  assert.ok(b.hashtags.startsWith('#motivation'));
});
