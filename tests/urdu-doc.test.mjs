import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  URDU_DOC_CHAPTERS, buildUrduDocPrompt, buildUrduDocReviewPrompt, validUrduEpisode, validUrduDocReview,
  normalizeUrduEpisode, docSections, docTakes, cutPlan, docVisualSpecs, urduDocThumbLayout, buildUrduDocMeta,
} from '../lib/urdu-doc.mjs';
import { applyChannelGeminiKey, applyChannelKeys, channelGeminiEnvName, dropChannelKeys, resetSharedKeyStash } from '../lib/channel-keys.mjs';
import { resolveBrand } from '../lib/brand-resolve.mjs';

const UR = Array.from({ length: 125 }, () => 'سلطنت').join(' ');
const episode = (over = {}) => ({
  title: 'Sultan Ki Ankahi Kahani',
  title_ur: 'سلطان کی ان کہی کہانی',
  thumb_headline: 'sultan ka raaz',
  description_hook: 'Yeh kahani sach hai.',
  pinned_comment: 'Aap ke khayal mein kya hota?',
  religious: 'false',
  tags: ['Ottoman Empire', 'mehmed ii', 'bad tag!'],
  intro: { ur: 'سَن چودہ سو ترپن میں', roman: 'San 1453 mein' },
  chapters: Array.from({ length: URDU_DOC_CHAPTERS }, (_, i) => ({ title: `Baab ${i + 1}`, title_ur: 'باب', ur: UR, roman: 'roman line' })),
  outro: { ur: 'اگلے اتوار', roman: 'Agle itwar' },
  facts: ['Constantinople fell in 1453'],
  ...over,
});

test('validUrduEpisode: needs 6 full chapters with Urdu and Roman text', () => {
  assert.equal(validUrduEpisode(episode()), true);
  assert.equal(validUrduEpisode(episode({ chapters: episode().chapters.slice(0, 5) })), false, 'too few chapters');
  const short = episode();
  short.chapters[2] = { ...short.chapters[2], ur: 'بہت مختصر' };
  assert.equal(validUrduEpisode(short), false, 'a truncated chapter');
  assert.equal(validUrduEpisode(episode({ intro: { ur: 'only latin', roman: 'x' } })), false, 'intro must be Urdu script');
  assert.equal(validUrduDocReview({ verdict: 'reject' }), true);
  assert.equal(validUrduDocReview({ verdict: 'fixed', script: episode() }), true);
  assert.equal(validUrduDocReview({ verdict: 'fixed', script: {} }), false);
});

test('normalizeUrduEpisode: cleans tags, the religious flag, the year word and the headline', () => {
  const ep = normalizeUrduEpisode(episode({ intro: { ur: 'سن چودہ سو ترپن میں', roman: 'San 1453 mein' } }));
  assert.equal(ep.religious, false);
  assert.deepEqual(ep.tags, ['ottoman empire', 'mehmed ii']);
  assert.equal(ep.thumbHeadline, 'SULTAN KA RAAZ');
  assert.match(ep.intro.ur, /^سَن /, 'bare سن gets the zabar for the voice');
  assert.equal(ep.chapters.length, URDU_DOC_CHAPTERS);
  assert.equal(ep.titleUr, 'سلطان کی ان کہی کہانی');
});

test('docTakes: 6 voice requests for intro + 6 chapters + outro, every section once, in order', () => {
  const sections = docSections(normalizeUrduEpisode(episode()));
  assert.equal(sections.length, 8);
  const takes = docTakes(sections.length);
  assert.equal(takes.length, 6);
  assert.deepEqual(takes.flat(), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(takes[0], [0, 1]);
  assert.deepEqual(takes[5], [6, 7]);
});

test('cutPlan: a cut about every 14s; fewer cuts when the library is short; null below one per segment', () => {
  assert.deepEqual(cutPlan([12, 70, 70], 100), [1, 5, 5]);
  const scaled = cutPlan([12, 70, 70], 7);
  assert.equal(scaled.reduce((a, b) => a + b, 0), 7);
  assert.ok(scaled.every((n) => n >= 1));
  assert.equal(cutPlan([12, 70, 70], 2), null);
});

test('buildUrduDocMeta: Roman Urdu title, chapter list from 00:00, AI note, story tags first', () => {
  const brand = resolveBrand('ankahi-tareekh');
  const ep = normalizeUrduEpisode(episode());
  const meta = buildUrduDocMeta({ brand, ep, chapterStarts: [0, 61, 125, 190, 250, 318], musicCredit: 'Track — Artist', prevVideoId: 'abc123' });
  assert.match(meta.title, /^Sultan Ki Ankahi Kahani/);
  assert.ok(meta.title.length <= 95);
  assert.match(meta.description, /^Yeh kahani sach hai\./);
  assert.match(meta.description, /\n00:00 Baab 1\n01:01 Baab 2\n/);
  assert.doesNotMatch(meta.description, /AI se tayyar/, 'no AI-voice line (owner 12-06)');
  assert.match(meta.description, /watch\?v=abc123/);
  assert.equal(meta.tags[0], 'ottoman empire');
  assert.ok(meta.tags.length <= 15);
});

test('prompts: the documentary prompt carries the fact, safety and year rules; the review returns a verdict', () => {
  const p = buildUrduDocPrompt({ brand: resolveBrand('ankahi-tareekh'), themeLine: 'Topic: X', avoid: ['Old Title'] });
  assert.match(p, /Exactly 6 chapters/);
  assert.match(p, /Sahaba/);
  assert.match(p, /سَن/);
  assert.match(p, /"Old Title"/);
  assert.match(buildUrduDocReviewPrompt(episode()), /"verdict":"ok\|fixed\|reject"/);
});

test('channel config: Ankahi Tareekh documentaries on Sunday 15:00 UTC; Everstoke unchanged', () => {
  const a = resolveBrand('ankahi-tareekh');
  assert.deepEqual(a.docDays, ['Sun']);
  assert.equal(a.longSlot, '15:00');
  assert.ok(!a.shortDays.includes('Sun'), 'Sunday stays Short-free: the doc gets the whole voice quota');
  const e = resolveBrand('everstoke');
  assert.equal(e.longSlot, '21:00');
  assert.notEqual(e.language, 'ur');
});

test('own Gemini key: GEMINI_API_KEY_<SLUG> replaces the shared key for that channel only, and is restored', () => {
  resetSharedKeyStash();
  const env = { GEMINI_API_KEY: 'shared', GEMINI_API_KEY_ANKAHI_TAREEKH: 'own' };
  assert.equal(channelGeminiEnvName('ankahi-tareekh'), 'GEMINI_API_KEY_ANKAHI_TAREEKH');
  assert.equal(applyChannelGeminiKey('everstoke', env), false);
  assert.equal(env.GEMINI_API_KEY, 'shared');
  assert.equal(applyChannelGeminiKey('ankahi-tareekh', env), true);
  assert.equal(env.GEMINI_API_KEY, 'own');
  dropChannelKeys(['gemini'], env);
  assert.equal(env.GEMINI_API_KEY, 'shared');
  // applyChannelKeys applies it too (deepdive, sweeper and the AI adapter call that)
  resetSharedKeyStash();
  applyChannelKeys('ankahi-tareekh', env);
  assert.equal(env.GEMINI_API_KEY, 'own');
  dropChannelKeys(['gemini'], env);
  assert.equal(env.GEMINI_API_KEY, 'shared');
  resetSharedKeyStash();
});

test('no tiny-whys key or path anywhere in the project code', () => {
  const files = ['lib/channel-keys.mjs', 'lib/gemini-text.mjs', 'lib/gemini-tts.mjs', 'yt-daily.mjs', 'yt-deepdive-ur.mjs', 'channel-pipeline.mjs', 'clip-library-refill.mjs'];
  for (const f of files) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /tiny-?whys/i, f);
});

test('on-screen Urdu (owner 12-06): chapter labels are Urdu ordinal words; the band and end card carry no English but the channel name', async () => {
  const { urduChapterLabel, URDU_DOC_TAGLINE } = await import('../lib/urdu-doc.mjs');
  assert.equal(urduChapterLabel(1), 'باب 1');
  assert.equal(urduChapterLabel(6), 'باب 6');
  assert.match(URDU_DOC_TAGLINE, /^[؀-ۿ\s]+$/);
  const src = fs.readFileSync('yt-deepdive-ur.mjs', 'utf8');
  for (const english of ['HAR ITWAR', 'BAAB', 'DASTAAN', '// URDU', 'b.eyebrow']) assert.ok(!src.includes(english), english);
});

test('buildAssCaptions: a heading can be right-aligned at its own x; the default stays centred', async () => {
  const { buildAssCaptions } = await import('../youtube-engine.mjs');
  const words = [{ w: 'ایک', s: 0, d: 0.4 }];
  const right = buildAssCaptions(words, { urdu: true, w: 1920, h: 1080, headings: [{ text: 'پہلا باب', x: 1860, y: 935, align: 'right' }] });
  assert.ok(right.includes(String.raw`{\an6\q0\pos(1860,935)}پہلا باب`));
  const centred = buildAssCaptions(words, { urdu: true, headings: [{ text: 'عنوان', y: 600 }] });
  assert.ok(centred.includes(String.raw`{\an5\q0\pos(540,600)}عنوان`));
});

test('on-screen years stay digits (owner 12-06): Urdu numerals in titles become 1638; spoken lines keep their words', async () => {
  const { toLatinDigits } = await import('../lib/urdu-doc.mjs');
  assert.equal(toLatinDigits('۱۶۳۸ کی سچائی'), '1638 کی سچائی');
  assert.equal(toLatinDigits('٢٠٢٠'), '2020');
  const ep = normalizeUrduEpisode(episode({ title_ur: 'لال قلعہ ۱۶۳۸', intro: { ur: 'سَن سولہ سو اڑتیس میں', roman: 'San 1638 mein' } }));
  assert.equal(ep.titleUr, 'لال قلعہ 1638');
  assert.equal(ep.chapters[0].titleUr, 'باب');
  assert.match(ep.intro.ur, /سولہ سو اڑتیس/, 'the voice line is untouched');
  assert.match(buildUrduDocPrompt({ brand: resolveBrand('ankahi-tareekh'), themeLine: 'x' }), /in digits \(1638\)/);
});

test('urduThumbLines: the thumbnail title in even lines, digits kept, no word lost', async () => {
  const { urduThumbLines } = await import('../lib/urdu-doc.mjs');
  const t = 'شاہجہان نے لال قلعہ کیوں بنوایا؟ ۱۶۳۸ کی سچائی';
  const lines = urduThumbLines(t);
  assert.equal(lines.length, 3);
  assert.equal(lines.join(' '), t.replace('۱۶۳۸', '1638'));
  assert.deepEqual(urduThumbLines('مختصر عنوان'), ['مختصر عنوان']);
  assert.equal(urduThumbLines('سلطان محمد فاتح کی کہانی').length, 2);
});

test('documentary screens (owner 12-06): yellow chapter titles, Urdu keyword thumbnail without captions or band', async () => {
  const src = fs.readFileSync('yt-deepdive-ur.mjs', 'utf8');
  assert.match(src, /toLatinDigits\(sections\[i\]\.titleUr\), x: 1860, y: 1022, size: 116, color: ASS_YELLOW/);
  assert.match(src, /(?:const\s+)?thumb = (?:await\s+)?renderUrduThumb\(frameFile, ep\.titleUr/);
  assert.match(src, /renderUrduKeywordThumb/);
  assert.ok(!src.includes('renderYouTubeThumbnail'), 'the Roman-headline thumbnail is gone');
});

test('outro (owner 12-06): the lesson, then the fixed closing line; the model own "aglay Itwar" invitation is removed', async () => {
  const { withFixedClosing, URDU_DOC_CLOSING } = await import('../lib/urdu-doc.mjs');
  const o = withFixedClosing({
    ur: 'لال قلعہ ایک تہذیب کی علامت ہے۔ ایسے ہی واقعات کے لیے اگلے اتوار ان کہی تاریخ کے ساتھ جڑے رہیے۔',
    roman: 'Lal Qila aik tehzeeb ki alamat hai. Aise hi waqiat ke liye aglay Itwar Ankahi Tareekh ke sath juray rahiye.',
  });
  assert.equal(o.ur, `لال قلعہ ایک تہذیب کی علامت ہے۔ ${URDU_DOC_CLOSING.ur}`);
  assert.equal(o.roman, `Lal Qila aik tehzeeb ki alamat hai. ${URDU_DOC_CLOSING.roman}`);
  assert.doesNotMatch(o.ur, /اتوار/);
  assert.doesNotMatch(o.roman, /itwar/i);
  const ep = normalizeUrduEpisode(episode());
  assert.ok(ep.outro.ur.endsWith('ان کہی تاریخ کے ساتھ جڑے رہیے۔'), 'every episode ends on the fixed line');
  assert.ok(ep.outro.roman.endsWith('Ankahi Tareekh ke sath jurray rahiye.'));
});

test('AI-use option (owner 12-06): uploads never touch it — no code sends containsSyntheticMedia false, and true only for aiDisclosure kits', () => {
  const files = ['yt-daily.mjs', 'yt-deepdive-ur.mjs', 'yt-deepdive.mjs', 'channel-pipeline.mjs', 'sweeper.mjs'];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /containsSyntheticMedia:\s*false/, `${f} must not set the AI-use option to No`);
    for (const m of src.matchAll(/containsSyntheticMedia/g)) {
      const around = src.slice(Math.max(0, m.index - 60), m.index);
      assert.match(around, /b\.aiDisclosure \? \{ $/, `${f}: the AI-use field is sent only when the kit asks for it`);
    }
  }
  assert.equal(resolveBrand('ankahi-tareekh').aiDisclosure, false, 'Ankahi uploads leave the option unselected');
});

test('titles (owner 12-06): no " | Ankahi Tareekh" ending on documentaries', () => {
  const meta = buildUrduDocMeta({ brand: resolveBrand('ankahi-tareekh'), ep: normalizeUrduEpisode(episode()) });
  assert.equal(meta.title, 'Sultan Ki Ankahi Kahani');
});

test('documentary visual upgrade: scene plan prompt/normalizer, fallback beats, widescreen captions/thumb layout, no legacy library', async () => {
  const p = buildUrduDocPrompt({ brand: resolveBrand('ankahi-tareekh'), themeLine: 'Topic: Mohacs' });
  assert.match(p, /"scenes"/);
  assert.match(p, /"visual"/);
  assert.match(buildUrduDocReviewPrompt(episode()), /Visual scenes/);

  const withScenes = normalizeUrduEpisode(episode({
    intro: { ur: 'سَن چودہ سو ترپن میں', roman: 'San 1453 mein', visual: 'Ottoman cannons facing stone walls', queries: ['ottoman cannon', 'ancient fortress'] },
    chapters: Array.from({ length: URDU_DOC_CHAPTERS }, (_, i) => ({
      title: `Baab ${i + 1}`,
      title_ur: 'باب',
      ur: UR,
      roman: 'First event happened here. Second event moved fast. Third event ended the siege.',
      scenes: [
        { visual: 'wide siege camp at dawn', queries: ['siege camp', 'ottoman tents'] },
        { visual: 'heavy cannons firing at stone wall', queries: ['cannon smoke', 'stone wall'] },
        { visual: 'wooden ships dragged over hill', queries: ['wooden warship', 'ancient harbor'] },
      ],
    })),
  }));
  assert.equal(withScenes.introVisual, 'Ottoman cannons facing stone walls');
  assert.deepEqual(withScenes.introQueries, ['ottoman cannon', 'ancient fortress']);
  assert.equal(withScenes.chapters[0].scenes.length, 3);

  const segs = docVisualSpecs(withScenes, [12, 60, 60, 60, 60, 60, 60]);
  assert.equal(segs.length, 7);
  assert.equal(segs[0].parts.length, 1);
  assert.equal(segs[1].parts.length, 3);
  assert.equal(segs[1].parts[2].visual, 'wooden ships dragged over hill');
  assert.equal(segs[1].parts[1].seconds, 20);

  // Legacy episode JSON without `scenes` falls back smoothly to chapter sentence beats
  const legacyEp = normalizeUrduEpisode(episode());
  const legacySegs = docVisualSpecs(legacyEp, [10, 60, 60, 60, 60, 60, 60]);
  assert.equal(legacySegs.length, 7);
  assert.ok(legacySegs[1].parts.length >= 1 && legacySegs[1].parts[0].queries.length >= 1);

  // Widescreen thumbnail layout never collapses spacing on long 3-line titles
  const lay = urduDocThumbLayout('سلطان محمد فاتح نے 1453 میں قسطنطنیہ کی مضبوط فصیلوں کو کیسے گرایا');
  assert.equal(lay.length, 3);
  assert.ok(lay[1].y - lay[0].y >= Math.round(lay[0].size * 0.72));
  assert.equal(lay[2].last, true);

  // yt-deepdive-ur uses historyDocShots + Pango yellow highlights instead of legacy clip-library
  const src = fs.readFileSync('yt-deepdive-ur.mjs', 'utf8');
  assert.ok(!src.includes('clip-library'), 'yt-deepdive-ur detached from legacy clip-library');
  assert.match(src, /historyDocShots/);
  assert.match(src, /writeUrduHighlightOverlay/);

  // segmentArgs keeps English yt-deepdive untouched by default and supports optional capOverlay for Urdu docs
  const { segmentArgs } = await import('../lib/doc-format.mjs');
  const enArgs = segmentArgs({ clips: [{ file: 'a.mp4', frames: 30 }], audio: 'a.wav', overlay: 'ov.png', assFile: 'c.ass', outFile: 'o.mp4', dur: 1 });
  assert.ok(!enArgs.includes('-f'), 'English doc args stay untouched when capOverlay omitted');
  const urArgs = segmentArgs({ clips: [{ file: 'a.mp4', frames: 30 }], audio: 'a.wav', overlay: 'ov.png', assFile: 'c.ass', capOverlay: { file: 'cap.ffconcat', y: 625 }, outFile: 'o.mp4', dur: 1 });
  assert.ok(urArgs.includes('cap.ffconcat'));
  assert.match(urArgs.join(' '), /overlay=0:625/);

  // Long ~30s intro automatically splits into multiple moving shots (no 30s single static frame)
  const { introFirstSentenceEnd } = await import('../lib/urdu-doc.mjs');
  const longIntroSegs = docVisualSpecs(legacyEp, [30, 60, 60, 60, 60, 60, 60]);
  assert.ok(longIntroSegs[0].parts.length >= 3, '30s intro splits into multiple cuts');
  const multiSceneIntro = normalizeUrduEpisode(episode({
    intro: {
      ur: UR,
      roman: 'First line.',
      scenes: [
        { visual: 'wide siege cannon line', queries: ['ottoman cannon'] },
        { visual: 'cavalry crossing valley', queries: ['cavalry valley'] },
        { visual: 'torchlit citadel walls', queries: ['fortress torches'] },
      ],
    },
  }));
  assert.equal(docVisualSpecs(multiSceneIntro, [28, 60, 60, 60, 60, 60, 60])[0].parts.length, 3);

  // Intro screen cleanup (owner 12-18): no top channel name, no handle on end card, big timed title until sentence 1 ends
  assert.equal(introFirstSentenceEnd([
    { w: 'پہلا', s: 0.2, d: 0.4 },
    { w: 'جملہ۔', s: 0.6, d: 0.5 },
    { w: 'دوسرا', s: 1.5, d: 0.4 },
  ], 20), 2.5);
  assert.equal(introFirstSentenceEnd([
    { w: 'دوسرا', s: 0.2, d: 0.4 },
    { w: 'پہلا', s: 4.5, d: 0.3 },
    { w: 'جملہ۔', s: 4.8, d: 0.35 },
  ], 30), 5.3);
  const { buildAssCaptions } = await import('../youtube-engine.mjs');
  const timedAss = buildAssCaptions([{ w: 'ایک', s: 0, d: 0.4 }], {
    urdu: true, w: 1920, h: 1080, dur: 30,
    headings: [{ text: 'عنوان', y: 335, size: 185, start: 0, end: 5.3, fadeOut: 350, pop: true }],
  });
  assert.match(timedAss, /Dialogue: 1,0:00:00\.00,0:00:05\.30,Head0/);
  assert.match(timedAss, /\\fad\(180,350\)/);
  assert.ok(!src.includes('y="225"'), 'intro overlay drops duplicate top channel header');
  assert.ok(!src.includes('b.handle'), 'end card removes @handle footer');
  assert.match(src, /end: introTitleEnd,[\s\S]*fadeOut: 350/);
  assert.match(src, /nextDocSlot\(b\)/);
  assert.match(src, /--upload-saved/);
  assert.match(src, /st\[slug\]\.deepdiveDate = publishAt\.slice\(0, 10\)/);
});

test('Urdu doc thumbnail keyword highlights select main subject/impact words cleanly and render yellow+white pixels via Pango', async () => {
  const { selectUrduThumbHighlights, urduDocThumbSpec, urduThumbLines } = await import('../lib/urdu-doc.mjs');
  const { renderUrduKeywordThumb } = await import('../lib/urdu-captions.mjs');
  const sharp = (await import('sharp')).default;
  const os = await import('node:os');
  const path = await import('node:path');

  // 1. Prompt & normalizer preserve thumb_keywords_ur cleanly
  const prompt = buildUrduDocPrompt({ brand: resolveBrand('ankahi-tareekh'), themeLine: 'Topic: Ranikot' });
  assert.match(prompt, /thumb_keywords_ur/);
  const ep = normalizeUrduEpisode(episode({
    title_ur: 'رانی کوٹ: دنیا کا سب سے بڑا قلعہ کس نے بنوایا؟',
    thumb_keywords_ur: ['رانی کوٹ', 'سب سے بڑا قلعہ'],
  }));
  assert.deepEqual(ep.thumbKeywordsUr, ['رانی کوٹ', 'سب سے بڑا قلعہ']);

  // 2. Fallback heuristic (without explicit keywords) still picks key subject & superlative noun phrase cleanly
  const titleLines = urduThumbLines('رانی کوٹ: دنیا کا سب سے بڑا قلعہ کس نے بنوایا؟');
  const segsAuto = selectUrduThumbHighlights(titleLines);
  assert.equal(segsAuto[0].some((s) => s.highlight && s.text.includes('رانی کوٹ')), true);
  assert.equal(segsAuto[1].some((s) => s.highlight && s.text.includes('سب سے بڑا قلعہ')), true);
  assert.equal(segsAuto[2].every((s) => !s.highlight), true, 'question tail stays white instead of whole last line yellow');

  // 3. Rendered 1280x720 thumbnail contains both yellow (#FFD93D) and white (#FFFFFF) text pixels
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ur-kw-thumb-'));
  try {
    const bg = path.join(dir, 'bg.jpg');
    await sharp({ create: { width: 1280, height: 720, channels: 3, background: '#3a2a18' } }).jpeg().toFile(bg);
    const buf = await renderUrduKeywordThumb(bg, urduDocThumbSpec(ep.titleUr, ep.thumbKeywordsUr));
    const meta = await sharp(buf).metadata();
    assert.equal(meta.width, 1280);
    assert.equal(meta.height, 720);
    const raw = await sharp(buf).raw().toBuffer();
    let yellowPx = 0;
    let whitePx = 0;
    for (let i = 0; i < raw.length; i += 3) {
      if (raw[i] > 235 && raw[i + 1] > 195 && raw[i + 1] < 235 && raw[i + 2] < 100) yellowPx++;
      if (raw[i] > 240 && raw[i + 1] > 240 && raw[i + 2] > 240) whitePx++;
    }
    assert.ok(yellowPx > 500 && whitePx > 500, `expected yellow (${yellowPx}) and white (${whitePx}) text pixels`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Urdu doc normalizer converts spelled-out ages, counts, and distances to math digits in titles while keeping voice in words', () => {
  const ep = normalizeUrduEpisode(episode({
    title: 'Sola Saala Fateh Aur Battees Kilometer Lambi Deewar',
    title_ur: 'سولہ سالہ فاتح اور بتیس کلومیٹر لمبی دیوار',
    thumb_keywords_ur: ['سولہ سالہ فاتح', 'بتیس کلومیٹر'],
    chapters: Array.from({ length: URDU_DOC_CHAPTERS }, (_, i) => ({
      title: i === 0 ? 'Do Ghante Ki Jang' : `Baab ${i + 1}`,
      title_ur: i === 0 ? 'دو گھنٹے کی جنگ' : 'باب',
      ur: UR,
      roman: 'Teen sau sipahi qile mein dakhil huye.',
    })),
  }));
  assert.equal(ep.title, '16 Saala Fateh Aur 32 Kilometer Lambi Deewar');
  assert.equal(ep.titleUr, '16 سالہ فاتح اور 32 کلومیٹر لمبی دیوار');
  assert.deepEqual(ep.thumbKeywordsUr, ['16 سالہ فاتح', '32 کلومیٹر']);
  assert.equal(ep.chapters[0].title, '2 Ghante Ki Jang');
  assert.equal(ep.chapters[0].titleUr, '2 گھنٹے کی جنگ');
  assert.equal(ep.chapters[0].roman, '300 sipahi qile mein dakhil huye.');
});

test('bilingual doc thumbnails: Roman/English badge specs, layout reservation, and pixel rendering without altering defaults', async () => {
  const { normalizeUrduDocBadge, urduDocThumbSpec } = await import('../lib/urdu-doc.mjs');
  const { renderUrduKeywordThumb } = await import('../lib/urdu-captions.mjs');
  const sharp = (await import('sharp')).default;
  const os = await import('node:os');
  const path = await import('node:path');

  assert.equal(normalizeUrduDocBadge('sultan mehmed 1453!!'), 'SULTAN MEHMED 1453');
  assert.equal(normalizeUrduDocBadge(''), '');
  assert.equal(normalizeUrduDocBadge('رانی کوٹ'), '');
  const capped = normalizeUrduDocBadge('SULTAN MEHMED FATAH QUSTUNTUNIA AUR TAREEKH');
  assert.ok(capped.length <= 28);

  const plain = urduDocThumbSpec('رانی کوٹ: دنیا کا سب سے بڑا قلعہ کس نے بنوایا؟', ['رانی کوٹ']);
  assert.equal(plain.badge, undefined);
  assert.equal(plain.centerY, 355);

  const bilingual = urduDocThumbSpec('رانی کوٹ: دنیا کا سب سے بڑا قلعہ کس نے بنوایا؟', ['رانی کوٹ'], { thumbHeadline: 'RANIKOT FORT MYSTERY' });
  assert.equal(bilingual.badge, 'RANIKOT FORT MYSTERY');
  assert.ok(bilingual.centerY > 380, 'shifts Urdu title down below the top badge');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ur-bilingual-thumb-'));
  try {
    const bg = path.join(dir, 'bg.jpg');
    await sharp({ create: { width: 1280, height: 720, channels: 3, background: '#3a2a18' } }).jpeg().toFile(bg);
    const buf = await renderUrduKeywordThumb(bg, bilingual);
    const meta = await sharp(buf).metadata();
    assert.equal(meta.width, 1280);
    assert.equal(meta.height, 720);

    // Top badge region (y: 25..135) must contain gold badge text (#FFD93D) pixels
    const topBand = await sharp(buf).extract({ left: 200, top: 25, width: 880, height: 110 }).raw().toBuffer();
    let badgeYellow = 0;
    for (let i = 0; i < topBand.length; i += 3) {
      if (topBand[i] > 230 && topBand[i + 1] > 190 && topBand[i + 1] < 235 && topBand[i + 2] < 100) badgeYellow++;
    }
    assert.ok(badgeYellow > 300, `expected gold badge text pixels in top band (${badgeYellow})`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('documentary demand selection & topic classification: filters Shorts/vlogs, scores real docs, anchors English entity tags', async () => {
  const {
    parseIsoDurationSec, buildUrduDocDemandQueries, scoreUrduDocSeed, pickUrduDocSeed, deriveUrduDocEntityTags,
  } = await import('../lib/urdu-doc.mjs');

  assert.equal(parseIsoDurationSec('PT6M42S'), 402);
  assert.equal(parseIsoDurationSec('PT1H2M5S'), 3725);
  assert.equal(parseIsoDurationSec(''), 0);

  const brand = resolveBrand('ankahi-tareekh');
  const qs0 = buildUrduDocDemandQueries(brand, 0);
  const qs1 = buildUrduDocDemandQueries(brand, 1);
  assert.notEqual(qs0[0], qs1[0]);
  assert.ok(qs0.includes('mughal empire history urdu'));

  const candidates = [
    { title: 'The 400-Year-Old Temple Built on a Cliff #Shibaozhai', views: 900000, durationSec: 45 },
    { title: 'Ranikot Fort Vlog | Camping & Night Trip', views: 800000, durationSec: 600 },
    { title: 'Hazrat Hud Alaihissalam – Qaum-e-Aad Ki Tabahi | Complete Urdu Islamic Movie', views: 950000, durationSec: 3600 },
    { title: 'Aurangzeb VS Hindus ? Communal Clash', views: 990000, durationSec: 2100 },
    { title: 'Frugal Woman vs Big Spender | Urdu Moral Stories', views: 850000, durationSec: 450 },
    { title: 'Kurulus Osman Episode 180 Trailer Urdu', views: 700000, durationSec: 400 },
    { title: 'Shah Jahan Ne Lal Qila Kaise Banwaya', views: 500000, durationSec: 480 },
    { title: 'Fall of Baghdad 1258: Hulaku Khan & Abbasid Caliphate Documentary', views: 250000, durationSec: 540 },
    { title: 'Local Fort Visit Review', views: 400000, durationSec: 320 },
  ];
  assert.equal(scoreUrduDocSeed(candidates[0]), null, 'drops <90s Short');
  assert.equal(scoreUrduDocSeed(candidates[1]), null, 'drops camping/trip vlog');
  assert.equal(scoreUrduDocSeed(candidates[2]), null, 'drops prophet/movie safety risk');
  assert.equal(scoreUrduDocSeed(candidates[3]), null, 'drops communal conflict bait');
  assert.equal(scoreUrduDocSeed(candidates[4]), null, 'drops moral stories');
  assert.equal(scoreUrduDocSeed(candidates[5]), null, 'drops TV drama trailer');
  assert.equal(scoreUrduDocSeed(candidates[6], { usedLong: ['Shah Jahan Ne Lal Qila Kaise Banwaya? Tareekh Ka Sach'] }), null, 'drops already covered doc');
  const picked = pickUrduDocSeed(candidates, { usedLong: ['Shah Jahan Ne Lal Qila Kaise Banwaya? Tareekh Ka Sach'] });
  assert.equal(picked?.title, 'Fall of Baghdad 1258: Hulaku Khan & Abbasid Caliphate Documentary');

  const meta = buildUrduDocMeta({
    brand,
    ep: normalizeUrduEpisode(episode({ tags: ['mehmed ii', 'constantinople 1453'] })),
    chapterStarts: [0],
  });
  assert.equal(meta.tags[0], 'mehmed ii');
  assert.ok(meta.tags.includes('ottoman empire'));
  assert.ok(meta.tags.includes('history documentary'));
  assert.ok(meta.tags.includes('world history'));
  assert.deepEqual(meta.description.match(/#[\p{L}\p{N}_]+/gu) || [], ['#urduhistory', '#historyinurdu', '#tareekh']);

  const entityTags = deriveUrduDocEntityTags({ title: 'Aurangzeb aur Mughal Empire', tags: ['aurangzeb'] });
  assert.ok(entityTags.includes('mughal history'));
  assert.ok(entityTags.includes('indian history'));

  const urSrc = fs.readFileSync('yt-deepdive-ur.mjs', 'utf8');
  assert.match(urSrc, /buildUrduDocDemandQueries/);
  assert.match(urSrc, /pickUrduDocSeed/);
  assert.match(urSrc, /--thumb-only/);
  assert.match(urSrc, /ep\.thumbHeadline\)/);
  assert.ok(!urSrc.includes("import('./trend-research.mjs')"), 'doc demand lookup keeps Shorts trend-research separate');
});
