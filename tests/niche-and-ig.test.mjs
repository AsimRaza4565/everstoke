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
import { buildIgCaption, isIgReelEligible, MAX_IG_HOST_BYTES } from '../lib/ig-format.mjs';

test('resolveShortsOffNiche enforces Everstoke guard even when fromRegistry is true', () => {
  const re = resolveShortsOffNiche('everstoke', true);
  assert.ok(re instanceof RegExp);
  assert.equal(re.test('Speak Swamiye Saranam Ayyappa three times'), true);
  assert.equal(re.test('Play 432Hz sitar and flute'), true);
  assert.equal(re.test('repeat Aurelius mantra daily'), false);

  assert.equal(resolveShortsOffNiche('quotequarry', false), null);
  assert.equal(resolveShortsOffNiche('custom-studio-channel', true), null);
  assert.ok(resolveShortsOffNiche('investors-compass', false)?.test('stoic discipline'));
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
  assert.equal(isIgReelEligible({ filename: 'clip-123.json', meta: { slug: 'quotequarry' }, fileBytes: 15_000_000 }), true);
});
