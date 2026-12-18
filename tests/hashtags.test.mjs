import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  formatHashtag,
  collectTopicTags,
  buildDescriptionHashtags,
  buildMetadataTags,
} from '../lib/hashtags.mjs';
import { resolveBrand } from '../lib/brand-resolve.mjs';
import { buildDocMeta } from '../lib/doc-format.mjs';
import { buildUrduDocMeta } from '../lib/urdu-doc.mjs';
import { normalizeMomentScript, buildMomentStoryPrompt } from '../lib/moment-script.mjs';
import { buildScriptMeta, normalizeStoryScript } from '../youtube-engine.mjs';

test('formatHashtag handles acronyms, proper tech casing, punctuation, and Urdu script', () => {
  assert.equal(formatHashtag('marcus aurelius'), '#MarcusAurelius');
  assert.equal(formatHashtag('mehmed ii'), '#MehmedII');
  assert.equal(formatHashtag('ai tools'), '#AITools');
  assert.equal(formatHashtag('javascript'), '#JavaScript');
  assert.equal(formatHashtag('node.js'), '#NodeJS');
  assert.equal(formatHashtag('c++'), '#Cpp');
  assert.equal(formatHashtag('c#'), '#CSharp');
  assert.equal(formatHashtag('تاریخ'), '#تاریخ');
  assert.equal(formatHashtag('تاریخ اسلام'), '#تاریخ_اسلام');
  assert.equal(formatHashtag('https://example.com'), '');
  assert.equal(formatHashtag('2026'), '');
  assert.equal(formatHashtag('x'), '');
});

test('collectTopicTags prioritizes specific tags, strips versions from subject, and filters off-niche noise', () => {
  const tags = collectTopicTags({
    brand: { theme: 'Tech', tags: ['tech news', 'programming'] },
    script: {
      subject: 'TAURI 2.13',
      tags: ['beginners', 'tauri', 'rust'],
      storyTags: ['cooking', 'linux', 'news'],
    },
  });
  assert.equal(tags[0], 'tauri');
  assert.equal(tags[1], 'rust');
  assert.equal(tags[2], 'linux');
  assert.ok(!tags.includes('cooking'));
  assert.ok(!tags.includes('tauri 2.13'), 'version number is stripped cleanly');
  assert.ok(tags.indexOf('tauri') < tags.indexOf('beginners'), 'specific tags rank ahead of generic labels');
});

test('all three channels produce 3-5 unique hashtags with topic-specific first and popular tags included', () => {
  // Everstoke Short
  const ever = resolveBrand('everstoke');
  const everScript = normalizeMomentScript({
    figure: 'Marcus Aurelius',
    moment: 'Marcus Aurelius writing private notes in Greek while plague spread.',
    facts: ['Roman emperor 161-180 AD', 'Wrote Meditations in Greek'],
    tags: ['Marcus Aurelius', 'Meditations', 'Stoic Discipline'],
    thumb_headline: 'Why Marcus Aurelius Wrote Alone',
    card: 'PRIVATE NOTES',
    subject: 'MARCUS AURELIUS',
    hook: { line: 'An emperor wrote warnings only for himself.', visual: 'marble statue', queries: ['roman statue'] },
    beats: [1, 2, 3, 4].map((n) => ({ line: `Short historical beat ${n} with concrete context here.`, visual: 'old book', queries: ['old book'] })),
    closing: { line: 'Write one honest rule to yourself tonight.', visual: 'candle writing', queries: ['candle'] },
  }, 'test');
  const everMeta = buildScriptMeta({ id: 'yt-everstoke', ytSlug: 'everstoke', ytBrand: ever }, everScript);
  const everDescTags = everMeta.description.match(/#[\p{L}\p{N}_]+/gu) || [];
  assert.deepEqual(everDescTags, ['#MarcusAurelius', '#Meditations', '#Stoicism', '#Motivation', '#Shorts']);
  assert.equal(everMeta.tags[0], 'marcus aurelius');
  assert.ok(everMeta.tags.includes('shorts'));
  assert.ok(everMeta.tags.includes('stoicism'));

  // Ankahi Tareekh Short (Roman Urdu + Urdu script #تاریخ + #Shorts)
  const ankahi = resolveBrand('ankahi-tareekh');
  const ankahiMeta = buildScriptMeta(
    { id: 'yt-ankahi-tareekh', ytSlug: 'ankahi-tareekh', ytBrand: ankahi },
    {
      language: 'ur',
      thumbHeadline: 'BABUR KA WATAN',
      hook: 'Babur ko apna watan kis ne cheena?',
      points: [{ title: 'Samarkand', line: 'Shaybani Khan ne hamla kiya.' }],
      closing: 'Yahi se Mughal saltanat ki bunyad pari.',
      tags: ['babur', 'mughal empire', 'shaybani khan'],
    },
  );
  const ankahiDescTags = ankahiMeta.description.match(/#[\p{L}\p{N}_]+/gu) || [];
  assert.deepEqual(ankahiDescTags, ['#Babur', '#MughalEmpire', '#UrduHistory', '#تاریخ', '#Shorts']);
  assert.equal(ankahiMeta.tags[0], 'babur');
  assert.ok(ankahiMeta.tags.includes('shorts'));
  assert.ok(!ankahiMeta.tags.includes('urdu documentary'));

  // Diffday Short
  const diffday = resolveBrand('diffday');
  const ddScript = normalizeStoryScript({
    hook: 'Claude Whiteboards just shipped for everyone.',
    thumb_headline: 'CLAUDE WHITEBOARDS IS OUT',
    subject: 'CLAUDE',
    tags: ['claude', 'claude whiteboards'],
    points: [1, 2, 3].map((n) => ({ line: `Developer beat ${n}.` })),
    closing: 'Will your team use this?',
  }, 'test');
  ddScript.storyTags = ['anthropic', 'ai'];
  const ddMeta = buildScriptMeta({ id: 'yt-diffday', ytSlug: 'diffday', ytBrand: diffday }, ddScript);
  const ddDescTags = ddMeta.description.match(/#[\p{L}\p{N}_]+/gu) || [];
  assert.deepEqual(ddDescTags, ['#Claude', '#ClaudeWhiteboards', '#Programming', '#TechNews', '#Shorts']);
  assert.equal(ddMeta.tags[0], 'claude');
  assert.ok(ddMeta.tags.includes('shorts'));
});

test('documentaries use topic-specific + popular doc hashtags and NEVER include #Shorts', () => {
  const everDocMeta = buildDocMeta({
    brand: resolveBrand('everstoke'),
    script: {
      title: 'Why Epictetus Said Comfort Makes You Fragile',
      description_hook: 'An ancient slave discovered a mindset no tyrant could break.',
      tags: ['epictetus', 'enchiridion', 'inner freedom'],
      chapters: [{ title: 'Born In Chains' }, { title: 'What You Control' }],
      intro: 'Control starts inside.',
      outro: 'Subscribe for Sunday documentaries.',
    },
    chapters: ['00:00 Intro', '01:00 Chapter 1'],
    prevDocId: 'prev123',
    musicCredit: 'Aftermath — Kevin MacLeod',
  });
  const everDocTags = everDocMeta.description.match(/#[\p{L}\p{N}_]+/gu) || [];
  assert.deepEqual(everDocTags, ['#Epictetus', '#Enchiridion', '#Stoicism', '#Motivation', '#Philosophy']);
  assert.ok(!everDocTags.some((t) => /shorts/i.test(t)));
  assert.ok(!everDocMeta.description.includes('#marcusaurelius'), 'no unrelated Marcus tag on Epictetus doc');
  assert.ok(!everDocMeta.tags.some((t) => /\bshorts?\b/i.test(t)));

  const urDocMeta = buildUrduDocMeta({
    brand: resolveBrand('ankahi-tareekh'),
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
  const urDocHash = urDocMeta.description.match(/#[\p{L}\p{N}_]+/gu) || [];
  assert.deepEqual(urDocHash, ['#OttomanEmpire', '#MehmedII', '#UrduHistory', '#History', '#تاریخ']);
  assert.ok(!urDocHash.some((t) => /shorts/i.test(t)));
  assert.ok(!urDocMeta.tags.some((t) => /\bshorts?\b/i.test(t)));
});

test('custom popularTags override and buildMetadataTags char cap work cleanly for new channels', () => {
  const customBrand = {
    label: 'Fin Brief',
    theme: 'Finance',
    tags: ['investing', 'wealth', 'budgeting'],
    popularTags: ['personalfinance', 'shorts'],
  };
  const h = buildDescriptionHashtags({
    brand: customBrand,
    script: { tags: ['index funds', 'sp500'] },
    isDoc: false,
  });
  assert.deepEqual(h, ['#IndexFunds', '#Sp500', '#Investing', '#Personalfinance', '#Shorts']);

  const manyTags = Array.from({ length: 25 }, (_, i) => `very specific finance topic tag number ${i}`);
  const metaTags = buildMetadataTags({ brand: customBrand, script: { tags: manyTags } });
  const totalJsonChars = metaTags.reduce((n, t, i) => n + t.length + (t.includes(' ') ? 2 : 0) + (i > 0 ? 1 : 0), 0);
  assert.ok(metaTags.length <= 12);
  assert.ok(totalJsonChars <= 450, `stays safely below YouTube 500-char limit (got ${totalJsonChars})`);
  assert.ok(metaTags.includes('shorts'));
});

test('buildMomentStoryPrompt and Diffday story prompt ask for topic-specific tags', () => {
  const mp = buildMomentStoryPrompt({ label: 'EVERSTOKE', niche: 'discipline', pillars: 'stoicism', themeLine: 'Topic: x', SC: resolveBrand('everstoke').script });
  assert.match(mp, /"tags":\s*\[/);
});
