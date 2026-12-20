import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  formatHashtag,
  collectTopicTags,
  buildDescriptionHashtags,
  buildMetadataTags,
} from '../lib/hashtags.mjs';
import { resolveBrand } from '../lib/brand-resolve.mjs';
import { buildUrduDocMeta } from '../lib/urdu-doc.mjs';
import { normalizeMomentScript, buildMomentStoryPrompt } from '../lib/moment-script.mjs';
import { buildScriptMeta, normalizeStoryScript } from '../youtube-engine.mjs';

test('formatHashtag and dormant helper exports remain pure and valid', () => {
  assert.equal(formatHashtag('marcus aurelius'), '#MarcusAurelius');
  assert.equal(formatHashtag('c++'), '#Cpp');
  assert.equal(formatHashtag('تاریخ'), '#تاریخ');
  const tags = collectTopicTags({
    brand: { theme: 'Tech', tags: ['tech news', 'programming'] },
    script: { subject: 'TAURI 2.13', tags: ['beginners', 'tauri', 'rust'], storyTags: ['cooking', 'linux'] },
  });
  assert.equal(tags[0], 'tauri');
  assert.ok(!tags.includes('cooking'));

  const customBrand = {
    label: 'Fin Brief',
    theme: 'Finance',
    tags: ['investing', 'wealth', 'budgeting'],
    popularTags: ['personalfinance', 'shorts'],
  };
  assert.deepEqual(
    buildDescriptionHashtags({ brand: customBrand, script: { tags: ['index funds', 'sp500'] }, isDoc: false }),
    ['#IndexFunds', '#Sp500', '#Investing', '#Personalfinance', '#Shorts'],
  );
  const metaTags = buildMetadataTags({ brand: customBrand, script: { tags: ['index funds'] } });
  assert.ok(metaTags.includes('shorts'));
});

test('all three active channels stay on original 3 brand hashtags and brand-first tags (Dec 18 SEO change reverted)', () => {
  const ever = resolveBrand('everstoke');
  const everScript = normalizeMomentScript({
    figure: 'Marcus Aurelius',
    moment: 'Marcus Aurelius writing private notes in Greek while plague spread.',
    facts: ['Roman emperor 161-180 AD', 'Wrote Meditations in Greek'],
    thumb_headline: 'Why Marcus Aurelius Wrote Alone',
    card: 'PRIVATE NOTES',
    subject: 'MARCUS AURELIUS',
    hook: { line: 'An emperor wrote warnings only for himself.', visual: 'marble statue', queries: ['roman statue'] },
    beats: [1, 2, 3, 4].map((n) => ({ line: `Short historical beat ${n} with concrete context here.`, visual: 'old book', queries: ['old book'] })),
    closing: { line: 'Write one honest rule to yourself tonight.', visual: 'candle writing', queries: ['candle'] },
  }, 'test');
  const everMeta = buildScriptMeta({ id: 'yt-everstoke', ytSlug: 'everstoke', ytBrand: ever }, everScript);
  assert.deepEqual(everMeta.description.match(/#[\p{L}\p{N}_]+/gu) || [], ['#motivation', '#discipline', '#stoicism']);
  assert.equal(everMeta.tags[0], 'motivation');
  assert.ok(everMeta.tags.includes('life lessons'));

  const ankahi = resolveBrand('ankahi-tareekh');
  const ankahiMeta = buildScriptMeta(
    { id: 'yt-ankahi-tareekh', ytSlug: 'ankahi-tareekh', ytBrand: ankahi },
    {
      language: 'ur',
      thumbHeadline: 'BABUR KA WATAN',
      hook: 'Babur ko apna watan kis ne cheena?',
      points: [{ title: 'Samarkand', line: 'Shaybani Khan ne hamla kiya.' }],
      closing: 'Yahi se Mughal saltanat ki bunyad pari.',
      tags: ['babur', 'mughal empire'],
    },
  );
  assert.deepEqual(ankahiMeta.description.match(/#[\p{L}\p{N}_]+/gu) || [], ['#urduhistory', '#historyinurdu', '#tareekh']);
  assert.ok(!ankahiMeta.tags.includes('shorts'));

  const diffday = resolveBrand('diffday');
  const ddScript = normalizeStoryScript({
    hook: 'Claude Whiteboards just shipped for everyone.',
    thumb_headline: 'CLAUDE WHITEBOARDS IS OUT',
    subject: 'CLAUDE',
    points: [1, 2, 3].map((n) => ({ line: `Developer beat ${n}.` })),
    closing: 'Will your team use this?',
  }, 'test');
  ddScript.storyTags = ['anthropic', 'ai'];
  const ddMeta = buildScriptMeta({ id: 'yt-diffday', ytSlug: 'diffday', ytBrand: diffday }, ddScript);
  assert.equal((ddMeta.description.match(/#[\p{L}\p{N}_]+/gu) || []).length, 3);
  assert.ok(!ddMeta.tags.includes('shorts'));

  const urDocMeta = buildUrduDocMeta({
    brand: ankahi,
    ep: {
      title: 'Sultan Mehmed Ki Kahani',
      titleUr: 'سلطان محمد کی کہانی',
      descriptionHook: 'Qustuntunia ki fatah kaise mumkin hui?',
      tags: ['ottoman empire', 'mehmed ii'],
      intro: { roman: 'Qustuntunia' },
      chapters: [{ title: 'Baab 1' }],
      outro: { roman: 'Yeh sabak hai.' },
    },
    chapterStarts: [0],
  });
  assert.deepEqual(urDocMeta.description.match(/#[\p{L}\p{N}_]+/gu) || [], ['#urduhistory', '#historyinurdu', '#tareekh']);
  assert.ok(!urDocMeta.tags.some((t) => /\bshorts?\b/i.test(t)));

  const mp = buildMomentStoryPrompt({ label: 'EVERSTOKE', niche: 'discipline', pillars: 'stoicism', themeLine: 'Topic: x', SC: ever.script });
  assert.doesNotMatch(mp, /"tags":\s*\[/);
});
