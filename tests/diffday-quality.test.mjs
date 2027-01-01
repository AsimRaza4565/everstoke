// 12-09 Diffday quality fixes, from the owner's review of the first two Shorts:
// numbers spelled out in the captions ("ZEROPOINTNINETEEN"), the caption
// keyword in Everstoke's yellow instead of the channel colour, and footage off
// the niche (a campfire, cows, a mountain lake under dev news).
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.PIXABAY_API_KEY ||= 'test-key';
const { getTopicClip, hasRequiredTag } = await import('../youtube-clips.mjs');
const { speakableNumbers, joinSpokenNumbers, speakableUnits, joinSpokenUnits, buildShortConcatFilter, buildAssCaptions } = await import('../youtube-engine.mjs');
const { resolveBrand } = await import('../lib/brand-resolve.mjs');

const kit = resolveBrand('diffday');
const dialogue = (ass) => ass.split('\n').filter((l) => l.startsWith('Dialogue'));

test('diffday kit: required clip tags, accent captions and digit numbers are on', () => {
  assert.ok(Array.isArray(kit.brollTags) && kit.brollTags.length >= 10);
  assert.equal(kit.captionAccent, true);
  assert.equal(kit.script.digitNumbers, true);
  for (const q of ['typing on keyboard dark', 'server room lights', 'laptop code night']) {
    assert.ok(!kit.brollQueries.includes(q), `"${q}" returned a campfire/cows/lake and is gone`);
  }
});

test('the other channels keep their captions, footage and numbers unchanged', () => {
  for (const slug of ['everstoke', 'ankahi-tareekh']) {
    const b = resolveBrand(slug);
    assert.equal(b.brollTags, undefined, slug);
    assert.equal(b.captionAccent, undefined, slug);
    assert.notEqual(b.script?.digitNumbers, true, slug);
  }
});

// tags of the clips the two first Diffday Shorts really used (Pixabay, 12-08)
const OFF_NICHE = [
  'fire, sparks, forest, night, dark, heat, glare, flame, camp, mountain, trip, holiday, spark, wood, coal, nature, background',
  'cow, ruminant, pasture, meadow, nature, animals on the farm, dairy cows, group, landscape',
  'mountains, lake, autumn, autumnal leaves, reflection, water surface, morning light, tranquility, majestic, mt togakushi, japan, landscape, timelapse',
  'ink, underwater, smoke, plume, abstract, macro, pink, blue, purple, black, swirl, diffusion, fluid, pigment, cloud, flow, texture, background, motion, art',
  'woman, portrait, close-up, indoors, home, resting, crossed-arms, thoughtful, pensive, staring, off-screen, solitude, loneliness, contemplation, screen-light, colored-light, dim-light, changing-light, sweatshirt, face',
  'wine, red wine, decanter, pouring, wine glass, glassware, beverage, drink, server, catering, hospitality',
  'moving-walkway, travelator, airport, terminal, corridor, transport, passenger, traveler, motion, perspective',
];
const ON_NICHE = [
  'source code, development, code, programming, typing, screen, developing, software, developer, coding',
  'computer, terminal, command-line, code, source-code, programming, software, developer, server',
  'keyboard, typing, finger, hand, computer, laptop, close-up, technology, office, work',
  'motherboard, printed circuit board, electronics, microchip, processor, capacitor',
  'network, ethernet cable, network switch, data center, server rack, internet, data',
];

test('hasRequiredTag: dev footage passes, the off-niche clips of the first Shorts do not', () => {
  for (const tags of ON_NICHE) assert.equal(hasRequiredTag({ tags }, kit.brollTags), true, tags);
  for (const tags of OFF_NICHE) assert.equal(hasRequiredTag({ tags }, kit.brollTags), false, tags);
});

test('requireTags (regression): a search that returns only off-niche clips gives no clip, never the pool or "any hit"', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (!String(url).includes('pixabay.com/api/videos')) throw new Error('unexpected network call');
    return { ok: true, json: async () => ({ hits: OFF_NICHE.map((tags, i) => ({ id: i + 1, duration: 30, downloads: 1000, tags, videos: { large: { url: 'https://example.invalid/x.mp4', width: 3840 } } })) }) };
  };
  try {
    const page = { id: 'yt-diffday', ytBrand: kit };
    const clip = await getTopicClip(page, { headline: 'x', insight_body: 'y' }, 15, [], { preferBrandQuery: true, requireTags: kit.brollTags });
    assert.equal(clip, null);
    assert.ok(calls.length >= kit.brollQueries.length, 'every channel search was tried');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('speakableNumbers: versions and decimals become "N point M"; money and plain numbers stay', () => {
  assert.equal(speakableNumbers('Updating to GTK 0.19 bumps MSRV to 1.92.'), 'Updating to GTK 0 point 19 bumps MSRV to 1 point 92.');
  assert.equal(speakableNumbers('Tauri v2.13 ships, Node 22.11.0 too'), 'Tauri 2 point 13 ships, Node 22 point 11 point 0 too');
  assert.equal(speakableNumbers('It costs $2.50 and is 45% faster, 3x.'), 'It costs $2.50 and is 45% faster, 3x.');
});

test('joinSpokenNumbers: the spoken "0 point 19" shows as 0.19 again, timing spans all three words', () => {
  const words = ['GTK', '0', 'point', '19', 'fixes', '1', 'point', '92.'].map((w, i) => ({ w, s: i, d: 0.5 }));
  const out = joinSpokenNumbers(words);
  assert.deepEqual(out.map((w) => w.w), ['GTK', '0.19', 'fixes', '1.92.']);
  assert.equal(out[1].s, 1);
  assert.equal(out[1].d, 2.5);
  // a word count that matches the display text keeps capSkip right
  assert.equal(out.length, 'GTK 0.19 fixes 1.92.'.split(/\s+/).length);
  // "point" that is not between two numbers is left alone
  assert.deepEqual(joinSpokenNumbers([{ w: 'the', s: 0, d: 1 }, { w: 'point', s: 1, d: 1 }, { w: '5', s: 2, d: 1 }]).map((w) => w.w), ['the', 'point', '5']);
});

test('captions keep the point inside a number (was "019")', () => {
  const ass = buildAssCaptions([{ w: 'GTK', s: 0, d: 0.3 }, { w: '0.19', s: 0.3, d: 0.4 }, { w: 'fixes.', s: 0.7, d: 0.3 }], { clean: true });
  assert.match(dialogue(ass).join('\n'), /0\.19/);
  assert.doesNotMatch(dialogue(ass).join('\n'), /\b019\b/);
});

test('caption keyword colour: channel accent when given, Everstoke yellow by default', () => {
  const words = [{ w: 'Target', s: 0, d: 0.3 }, { w: 'generates', s: 0.3, d: 0.4 }, { w: 'PKGBUILD', s: 0.7, d: 0.5 }];
  // #22D3EE in ASS (BGR) order
  assert.match(dialogue(buildAssCaptions(words, { keyColor: '&HEED322&' })).join('\n'), /\{\\c&HEED322&\}/);
  assert.match(dialogue(buildAssCaptions(words)).join('\n'), /\{\\c&H3DD9FF&\}/);
});

// ---- 12-09 (owner go): single-story format + Gemini voice with Edge backup ----
const { validStoryScript, normalizeStoryScript, generateYouTubeScript, buildScriptMeta } = await import('../youtube-engine.mjs');

const STORY = {
  hook: 'Tauri 2.13 just made shipping to Arch Linux painless.',
  thumb_headline: 'TAURI JUST CHANGED LINUX BUILDS',
  subject: 'tauri 2.13',
  points: [
    { line: 'Updating to GTK 0.19 fixes a glib soundness bug and raises the minimum Rust version to 1.92.' },
    { line: 'A new pacman target writes PKGBUILD files for you, ready to publish on the AUR.' },
    { line: 'Mobile plugins can now run commands on behalf of a webview, so less glue code.' },
  ],
  closing: 'Would you ship your desktop app to Arch now?',
};

test('diffday kit: story format, Gemini voice Puck, Edge Andrew as backup, acronyms kept', () => {
  assert.equal(kit.script.format, 'story');
  assert.equal(kit.ttsEngine, 'gemini');
  assert.equal(kit.voice, 'Puck');
  assert.equal(kit.ttsFallbackVoice, 'en-US-AndrewMultilingualNeural');
  assert.equal(kit.ttsKeepCaps, true);
  assert.ok(kit.ttsStyle.length > 20);
  // Ankahi must stop on a voice failure; Everstoke uses Edge Andrew as backup for Gemini TTS
  assert.equal(resolveBrand('ankahi-tareekh').ttsFallbackVoice, undefined, 'ankahi-tareekh: no backup voice (Ankahi must stop on a voice failure)');
  assert.equal(resolveBrand('everstoke').ttsFallbackVoice, 'en-US-AndrewMultilingualNeural');
  assert.notEqual(resolveBrand('ankahi-tareekh').script?.format, 'story');
  // 12-09: Everstoke tells stories too, but with its own prompt (storyKind
  // 'moment'), never Diffday's 3-beat dev-news prompt
  assert.equal(resolveBrand('everstoke').script.storyKind, 'moment');
  assert.equal(kit.script.storyKind, undefined);
});

test('validStoryScript: needs hook, subject, 3+ spoken beats and a closing question', () => {
  assert.equal(validStoryScript(STORY), true);
  assert.equal(validStoryScript({ ...STORY, subject: '' }), false);
  assert.equal(validStoryScript({ ...STORY, points: STORY.points.slice(0, 2) }), false);
  assert.equal(validStoryScript({ ...STORY, points: [...STORY.points.slice(0, 2), { title: 'X' }] }), false);
  assert.equal(validStoryScript({ ...STORY, closing: '' }), false);
});

test('normalizeStoryScript: beats have no titles, subject in capitals, thumb headline kept', () => {
  const s = normalizeStoryScript(STORY, 'gemini');
  assert.equal(s.format, 'story');
  assert.equal(s.subject, 'TAURI 2.13');
  assert.equal(s.thumbHeadline, 'TAURI JUST CHANGED LINUX BUILDS');
  assert.ok(s.points.every((p) => p.title === '' && p.line));
});

test('story prompt: one story in beats, never numbered points (fake AI, no network)', async () => {
  const prompts = [];
  const fetchStub = async (url, init) => {
    prompts.push(String(init?.body || ''));
    const content = JSON.stringify(STORY);
    const body = { choices: [{ message: { content } }] };
    return { ok: true, status: 200, statusText: '', json: async () => body, text: async () => JSON.stringify(body) };
  };
  const page = { id: 'yt-diffday', ytSlug: 'diffday', name: 'Diffday', niche: kit.niche, ytBrand: kit };
  const script = await generateYouTubeScript(page, 'Today\'s developer news story: Tauri 2.13', {
    injected: {
      realRouting: { resolveCapability: async () => [{ providerId: 'groq', priority: 1, source: 'channel' }] },
      keys: (slug, env) => { env.GROQ_API_KEY = 'gsk_x'; return ['groq']; },
      writer: { writeUsageEvent: async () => ({ ok: true }), ensureUsageSchema: async () => ({ ok: true }) },
      fetch: fetchStub,
      env: {},
    },
  });
  assert.equal(script.format, 'story');
  assert.equal(script.points.length, 3);
  const prompt = prompts.join('\n');
  assert.match(prompt, /Tell ONE story, not a list/);
  assert.match(prompt, /subject.{1,6}1-3 word ALL CAPS on-screen tag/);
  assert.doesNotMatch(prompt, /numbered points/);
});

test('story description: the beats read as one paragraph, no "1." list', () => {
  const s = normalizeStoryScript(STORY, 'gemini');
  const meta = buildScriptMeta({ id: 'yt-diffday', ytSlug: 'diffday', name: 'Diffday', ytBrand: kit }, s);
  assert.doesNotMatch(meta.description, /^\d\. /m);
  assert.match(meta.description, /fixes a glib soundness bug.*ready to publish on the AUR/);
});

// 12-09 preview render: the Gemini voice read a comma without pausing, and
// every caption after the comma got NaN times (the captions stopped at "FOUR")
test('speechWordTimings (regression): a comma with no pause still times every word', async () => {
  const { speechWordTimings } = await import('../lib/voice-split.mjs');
  const text = 'But its four efficiency‑cores, single‑channel RAM and limited PCIe lanes forced SSD swapping during multitask bursts.';
  const w = speechWordTimings(text, 7.0, [], { splitWithoutPause: true });
  assert.equal(w.length, text.split(/\s+/).length);
  for (const x of w) assert.ok(Number.isFinite(x.s) && Number.isFinite(x.d) && x.d > 0, `${x.w}: ${x.s}+${x.d}`);
  for (let i = 1; i < w.length; i++) assert.ok(w[i].s >= w[i - 1].s, 'in order');
  assert.ok(w[w.length - 1].s + w[w.length - 1].d <= 7.0001, 'inside the section');
});

test('captions keep the hyphen inside a word (was "MINIPC", "EFFICIENCYCORES")', () => {
  const ass = buildAssCaptions([{ w: 'mini‑PC', s: 0, d: 0.4 }, { w: 'single-channel', s: 0.4, d: 0.5 }, { w: 'RAM —', s: 0.9, d: 0.3 }], { clean: true });
  const text = dialogue(ass).join('\n');
  assert.match(text, /MINI-PC/);
  assert.match(text, /SINGLE-CHANNEL/);
  assert.doesNotMatch(text, /—/);
});

test('an English caption cue stays one readable line (≤24 characters, Urdu unchanged)', () => {
  const words = ['With', 'only', 'four', 'efficiency', 'cores,', 'no', 'hyper-threading,', 'single-channel', 'RAM'].map((w, i) => ({ w, s: i * 0.3, d: 0.28 }));
  for (const l of dialogue(buildAssCaptions(words, { clean: true }))) {
    const text = l.split('}').slice(1).join('}').replace(/\{[^}]*\}/g, '');
    assert.ok(text.length <= 24 || !text.includes(' '), text);
  }
});

test('story title keeps the acronyms the script writes in capitals', () => {
  const s = normalizeStoryScript({ ...STORY, thumb_headline: 'N100 MINI PC LIMITS?', hook: 'Can an N100 mini PC handle your dev workload?' }, 'x');
  const meta = buildScriptMeta({ id: 'yt-diffday', ytSlug: 'diffday', name: 'Diffday', ytBrand: kit }, s);
  assert.equal(meta.title, 'N100 Mini PC Limits?');
  const ever = buildScriptMeta({ id: 'yt-everstoke', ytSlug: 'everstoke', name: 'Everstoke', ytBrand: resolveBrand('everstoke') }, { hook: 'Start NOW', thumbHeadline: 'START NOW', points: [1, 2, 3, 4].map((n) => ({ title: `P${n}`, line: `l${n}` })), closing: 'Go.' });
  assert.match(ever.title, /^Start Now/, 'Everstoke titles unchanged');
});

// 12-09 (owner): the caption, timing and description fixes are Diffday-only
// (kit cleanText); every other channel keeps the original behaviour exactly
test('cleanText is on for Diffday only', () => {
  assert.equal(kit.cleanText, true);
  for (const slug of ['everstoke', 'ankahi-tareekh']) assert.equal(resolveBrand(slug).cleanText, undefined, slug);
});

test('default captions (other channels) keep the original cleaning and grouping', () => {
  const words = ['1.5', 'self-doubt', 'single-channel', 'hyper-threading'].map((w, i) => ({ w, s: i * 0.3, d: 0.28 }));
  const text = dialogue(buildAssCaptions(words)).map((l) => l.split('}').slice(1).join('}').replace(/\{[^}]*\}/g, '')).join(' | ');
  assert.equal(text, '15 SELFDOUBT SINGLECHANNEL | HYPERTHREADING');
});

test('caption timing never emits NaN on multi-phrase sections without inner pauses (Ankahi & Diffday)', async () => {
  const { speechWordTimings } = await import('../lib/voice-split.mjs');
  const w = speechWordTimings('One two, three four.', 4.0, []);
  assert.equal(w.length, 4);
  for (const x of w) assert.ok(Number.isFinite(x.s) && Number.isFinite(x.d) && x.d > 0, `${x.w}: ${x.s}+${x.d}`);
  for (let i = 1; i < w.length; i++) assert.ok(w[i].s >= w[i - 1].s, 'in order');
});

test('default description (Everstoke) keeps the original first line', () => {
  const ever = buildScriptMeta({ id: 'yt-everstoke', ytSlug: 'everstoke', name: 'Everstoke', ytBrand: resolveBrand('everstoke') },
    { hook: 'Discipline beats talent.', thumbHeadline: 'DISCIPLINE', points: [1, 2, 3, 4].map((n) => ({ title: `P${n}`, line: `l${n}` })), closing: 'Go.' });
  assert.ok(ever.description.startsWith('Discipline Beats Talent..'), 'unchanged (owner: Diffday-only fix)');
  const dd = buildScriptMeta({ id: 'yt-diffday', ytSlug: 'diffday', name: 'Diffday', ytBrand: kit }, normalizeStoryScript({ ...STORY, hook: 'Tauri shipped 2.13.' }, 'x'));
  assert.ok(dd.description.startsWith('Tauri Shipped 2.13.\n'), dd.description.slice(0, 30));
});

test('diffday opening music fade-in and gentler volume are Diffday-only', () => {
  assert.equal(kit.musicVolume, 0.06);
  assert.equal(kit.musicFadeIn, 1.5);
  assert.equal(resolveBrand('everstoke').musicFadeIn, undefined);
  assert.equal(resolveBrand('everstoke').musicVolume, 0.14);
  assert.equal(resolveBrand('ankahi-tareekh').musicFadeIn, undefined);
  assert.equal(resolveBrand('ankahi-tareekh').musicVolume, 0.12);

  const ddFilter = buildShortConcatFilter({ segmentCount: 4, total: 30, musicVolume: kit.musicVolume, duck: true, musicFadeIn: kit.musicFadeIn });
  assert.ok(ddFilter.includes('volume=0.06,equalizer=f=2500:t=q:w=1.2:g=-4,afade=t=in:st=0:d=1.5,atrim=0:30,afade=t=out:st=28.8:d=1.2[am0]'));

  const ankahiFilter = buildShortConcatFilter({ segmentCount: 4, total: 30, musicVolume: 0.12, duck: true });
  assert.ok(!ankahiFilter.includes('afade=t=in'));
});

test('speakableUnits and joinSpokenUnits expand slash units for Edge fallback and restore them in captions', () => {
  assert.equal(speakableUnits('Marlin-4B hit 114.9 tok/s and 50 MB/s.'), 'Marlin-4B hit 114.9 tokens per second and 50 megabytes per second.');
  const expanded = ['Marlin-4B', 'hit', '114.9', 'tokens', 'per', 'second', 'fast.'].map((w, i) => ({ w, s: i, d: 0.5 }));
  const restored = joinSpokenUnits(expanded, 'Marlin-4B hit 114.9 tok/s fast.');
  assert.deepEqual(restored.map((w) => w.w), ['Marlin-4B', 'hit', '114.9', 'tok/s', 'fast.']);
  assert.equal(restored[3].s, 3);
  assert.equal(restored[3].d, 2.5);
  // If the script literally wrote "tokens per second", captions keep it as written
  const literal = joinSpokenUnits(expanded, 'Marlin-4B hit 114.9 tokens per second fast.');
  assert.deepEqual(literal.map((w) => w.w), expanded.map((w) => w.w));
  // Trailing punctuation preserved
  const punct = ['114.9', 'tokens', 'per', 'second.'].map((w, i) => ({ w, s: i, d: 0.4 }));
  assert.deepEqual(joinSpokenUnits(punct, '114.9 tok/s.').map((w) => w.w), ['114.9', 'tok/s.']);
});
