// 12-17 Ankahi Tareekh Shorts visual & SFX revamp:
// per-beat Urdu visuals, relaxed historical filter (statues/modern still blocked),
// museum art searchers (Wikimedia/Met v1.1/CMA/AIC), Cloudflare flux-1-schnell
// painted fallback, Ken Burns / pan art filters, letterbox bar removal, and CC0 SFX.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveBinary } from '../lib/ffmpeg.mjs';

const NO_FF = spawnSync(resolveBinary('ffmpeg'), ['-version']).error
  ? 'needs ffmpeg (not installed on this machine)'
  : false;

import { resolveBrand } from '../lib/brand-resolve.mjs';
import { buildUrduShortsPrompt, buildUrduReviewPrompt, normalizeUrduScript, urduVisualSpecs } from '../lib/urdu-script.mjs';
import {
  isHistoryVideoHit, visionGeminiKey, planHistorySegments, historyVisionRules, historyArtCheckPrompt,
  isWikimediaPublicDomain, searchWikimediaArt, searchMetArt, searchClevelandArt, searchChicagoArt,
  normArtUrlKey, computeImageDHash, dHashDistance, isNearDuplicateHash, searchHistoryArtPool,
  simplifyHistoryScene, buildCloudflareArtPrompt, generateCloudflareHistoryArt, parseBarCropFilter, buildArtAnimationFilter,
  renderArtToClip, findHistoryPartClip, collectHistoryFootage, CF_MIN_SCORE, MAX_DOC_VISION_CALLS, historyMomentPrompt,
} from '../lib/history-footage.mjs';
import {
  DEFAULT_URDU_HIGHLIGHT, buildUrduHighlightSteps, writeUrduHighlightOverlay,
} from '../lib/urdu-captions.mjs';
import { alignKey, alignWords, snapWordsToSpeech, groqUrduWords } from '../lib/word-align.mjs';
import { buildIgSegmentFilter } from '../lib/ig-short.mjs';
import { isCc0AudioItem, selectSfxSchedule, buildSfxTrackFilter, buildHistorySfxTrack } from '../lib/sfx.mjs';
import { shortsFootageMode, buildShortConcatFilter, buildShortSegmentFilter, buildUrduHeadings, MOMENT_REVIEW_MODELS } from '../youtube-engine.mjs';
import { DEFAULT_URDU_MODELS, responseText } from '../lib/gemini-text.mjs';
import { HISTORY_VISION_MODELS } from '../lib/history-footage.mjs';
import { VISION_MODELS } from '../lib/clip-vision.mjs';
import { TRANSCRIBE_MODELS } from '../lib/voice-check.mjs';

test('ankahi-tareekh routes to history mode; retentionFeedback and English retention fields stay unset', () => {
  const b = resolveBrand('ankahi-tareekh');
  assert.equal(b.brollMode, 'history');
  assert.equal(shortsFootageMode(b), 'history');
  assert.equal(b.aiDisclosure, false);
  assert.equal(b.retentionFeedback, undefined);
});

test('Urdu prompts ask for per-beat visuals, split shots, and SFX tags cleanly', () => {
  const prompt = buildUrduShortsPrompt({ brand: resolveBrand('ankahi-tareekh'), themeLine: 'Topic: Mohacs 1526' });
  assert.match(prompt, /"visual2"/);
  assert.match(prompt, /"queries2"/);
  assert.match(prompt, /"sfx"/);
  assert.match(prompt, /FRAME 0/);

  const raw = {
    thumb_headline: 'MOHACS 1526 KI JANG',
    thumb_ur: 'موہاکس 1526 کی جنگ',
    hook: { ur: 'یہ جنگ صرف دو گھنٹے چلی۔', roman: 'Yeh jang sirf do ghante chali.', visual: 'Ottoman cavalry charging in battle smoke', queries: ['cavalry charge', 'ottoman battle'], sfx: 'drums' },
    points: [
      { title: 'Nizam', title_ur: 'نظم', ur: 'سلطان سلیمان نے توپیں زنجیروں سے باندھ دیں۔', roman: 'Sultan ne topein bandh dein.', visual: 'ancient cannons in fog', queries: ['medieval cannon', 'smoke battle'], sfx: 'battle', visual2: 'medieval map strategy', queries2: ['old battle map'], sfx2: 'scroll' },
      { title: 'Hamlah', title_ur: 'حملہ', ur: 'دشمن کی فوج جال میں پھنس گئی۔', roman: 'Dushman ki fauj phans gayi.', visual: 'archers firing arrows', queries: ['medieval archers'], sfx: 'sword' },
      { title: 'Shikast', title_ur: 'شکست', ur: 'بادشاہ میدان چھوڑ کر بھاگ نکلا۔', roman: 'Badshah maidan chor gaya.', visual: 'stormy castle ruins', queries: ['castle storm'], sfx: 'wind' },
      { title: 'Fatah', title_ur: 'فتح', ur: 'یوں سلطنت عثمانیہ یورپ میں پھیل گئی۔', roman: 'Saltanat phail gayi.', visual: 'ottoman battle miniature', queries: ['ottoman miniature'], sfx: 'tension' },
    ],
    closing: { ur: 'فیصلے تاریخ بدل دیتے ہیں۔', roman: 'Faisle tareekh badal dete hain.', visual: 'flickering lamp on map', queries: ['oil lamp map'], sfx: 'none' },
    broll_query: 'ottoman battle',
    religious: false,
    tags: ['mohacs 1526'],
    facts: ['Battle of Mohacs took place in 1526.'],
  };
  const revPrompt = buildUrduReviewPrompt(raw);
  assert.match(revPrompt, /"visual2"/);

  const norm = normalizeUrduScript(raw);
  assert.deepEqual(Object.keys(norm.points[0]).sort(), ['line', 'title', 'titleUr', 'ur'], 'points[0] legacy contract preserved');
  const specs = urduVisualSpecs(norm);
  assert.equal(specs.length, 6);
  assert.equal(specs[0].sfx, 'drums');
  assert.deepEqual(specs[1].split.queries, ['old battle map']);
  assert.equal(specs[1].split.sfx, 'scroll');

  // Legacy script without shotPlan falls back cleanly to brollQuery
  const legacySpecs = urduVisualSpecs({ hook: 'A', points: [{ line: 'B' }], closing: 'C', brollQuery: 'desert fortress' });
  assert.equal(legacySpecs[0].queries[0], 'desert fortress');
});

test('planHistorySegments splits beats >4.2s on word boundaries when split visual exists', () => {
  const script = {
    hook: 'Hook line',
    points: [{ line: 'Point one spans seven seconds cleanly.' }],
    closing: 'Closing line',
    shotPlan: [
      { visual: 'cavalry', queries: ['cavalry'], sfx: 'horses' },
      { visual: 'cannons', queries: ['cannons'], sfx: 'battle', split: { visual: 'map', queries: ['old map'], sfx: 'scroll' } },
      { visual: 'lamp', queries: ['lamp'], sfx: 'none' },
    ],
  };
  const voices = [
    { words: [{ s: 0.1, d: 0.5 }, { s: 1.0, d: 0.5 }] },
    { words: [{ s: 0.2, d: 0.4 }, { s: 1.8, d: 0.5 }, { s: 3.4, d: 0.6 }, { s: 5.5, d: 0.8 }] },
    { words: [{ s: 0.2, d: 0.4 }] },
  ];
  const segs = planHistorySegments(script, voices, [3.2, 7.2, 3.0]);
  assert.equal(segs[0].parts.length, 1);
  assert.equal(segs[1].parts.length, 2, '7.2s beat with split plan breaks into 2 shots');
  assert.equal(segs[1].parts[0].seconds, 3.4);
  assert.equal(segs[1].parts[1].visual, 'map');
});

test('isHistoryVideoHit and vision rules permit battles/cavalry while blocking statues and modern gear', () => {
  const okHit = (tags) => ({ id: 9, duration: 12, tags, videos: { large: { url: 'u', width: 1920, height: 1080 } } });
  assert.equal(isHistoryVideoHit(okHit('medieval knight sword warrior horse'), 4, new Set(), { religious: false }), true);
  assert.equal(isHistoryVideoHit(okHit('roman marble statue sculpture'), 4, new Set(), { religious: false }), false);
  assert.equal(isHistoryVideoHit(okHit('student laptop modern office'), 4, new Set(), { religious: false }), false);
  assert.equal(isHistoryVideoHit(okHit('medieval knight sword warrior'), 4, new Set(), { religious: true }), false);
  assert.equal(isHistoryVideoHit(okHit('mosque islamic dome arches'), 4, new Set(), { religious: true }), true);

  assert.match(historyVisionRules(false), /Mughal\/Ottoman\/Persian miniatures/);
  assert.match(historyVisionRules(true), /NO|ANY human face/i);
  assert.match(historyArtCheckPrompt({ text: 'H', visual: 'V' }, 'S', { isHook: true }), /OPENING HOOK \(Frame 0 & Thumbnail\)/);
  assert.doesNotMatch(historyArtCheckPrompt({ text: 'H', visual: 'V' }, 'S', { isHook: false }), /OPENING HOOK \(Frame 0 & Thumbnail\)/);
  assert.match(historyArtCheckPrompt({ text: 'H', visual: 'V' }, 'S', { isHook: false }), /folio borders/);
});

test('visionGeminiKey prefers GEMINI_API_KEY_ANKAHI_TAREEKH_2 and keeps BACKUP_KEY out of production', () => {
  assert.equal(visionGeminiKey({ GEMINI_API_KEY_ANKAHI_TAREEKH_2: 'ank2', GEMINI_API_KEY_ANKAHI_VISION: 'vis', BACKUP_KEY: 'bak', GEMINI_API_KEY: 'ch' }), 'ank2');
  assert.equal(visionGeminiKey({ GEMINI_API_KEY_ANKAHI_VISION: 'vis', BACKUP_KEY: 'bak', GEMINI_API_KEY: 'ch' }), 'vis');
  assert.equal(visionGeminiKey({ BACKUP_KEY: 'bak', GEMINI_API_KEY_ANKAHI_TAREEKH: 'ank', GEMINI_API_KEY: 'ch' }), 'ank');
  assert.equal(visionGeminiKey({ BACKUP_KEY: 'bak', GEMINI_API_KEY: 'ch' }), 'ch');
});

test('isWikimediaPublicDomain and museum searchers enforce Public Domain / CC0 cleanly', async () => {
  assert.equal(isWikimediaPublicDomain({ LicenseShortName: { value: 'Public domain' } }), true);
  assert.equal(isWikimediaPublicDomain({ LicenseShortName: { value: 'CC0' } }), true);
  assert.equal(isWikimediaPublicDomain({ LicenseShortName: { value: 'CC BY-SA 4.0' } }), false);
  assert.equal(isWikimediaPublicDomain({ LicenseShortName: { value: 'Fair use' } }), false);

  const mockFetch = async (url) => {
    if (url.includes('commons.wikimedia.org')) {
      return {
        ok: true,
        json: async () => ({
          query: {
            pages: {
              1: { title: 'File:Mohacs.jpg', pageid: 1, imageinfo: [{ url: 'https://upload/mohacs.jpg', thumburl: 'https://upload/mohacs-t.jpg', width: 1600, height: 1000, extmetadata: { LicenseShortName: { value: 'PD-Old' } } }] },
              2: { title: 'File:Modern.jpg', pageid: 2, imageinfo: [{ url: 'https://upload/mod.jpg', width: 1600, height: 1000, extmetadata: { LicenseShortName: { value: 'CC BY-NC-SA 4.0' } } }] },
            },
          },
        }),
      };
    }
    if (url.includes('/v1.1/search')) return { ok: true, json: async () => ({ objectIDs: [101, 102] }) };
    if (url.includes('/objects/101')) return { ok: true, json: async () => ({ title: 'Mughal Siege', isPublicDomain: true, primaryImage: 'https://met/101.jpg' }) };
    if (url.includes('/objects/102')) return { ok: true, json: async () => ({ title: 'Protected', isPublicDomain: false, primaryImage: 'https://met/102.jpg' }) };
    if (url.includes('clevelandart.org')) return { ok: true, json: async () => ({ data: [{ id: 7, title: 'Akbar', images: { web: { url: 'https://cma/7.jpg' } } }] }) };
    if (url.includes('artic.edu')) return { ok: true, json: async () => ({ data: [{ id: 8, title: 'Shield', image_id: 'img-8' }] }) };
    return { ok: false, status: 404 };
  };

  const w = await searchWikimediaArt('mohacs_test_q', { fetchImpl: mockFetch });
  assert.equal(w.length, 1);
  assert.equal(w[0].source, 'wikimedia');

  const m = await searchMetArt('mughal_test_q', { fetchImpl: mockFetch });
  assert.equal(m.length, 1);
  assert.equal(m[0].id, 'met:101');

  const c = await searchClevelandArt('akbar_test_q', { fetchImpl: mockFetch });
  assert.equal(c[0].url, 'https://cma/7.jpg');

  const a = await searchChicagoArt('shield_test_q', { fetchImpl: mockFetch });
  assert.match(a[0].url, /\/iiif\/2\/img-8\/full\/1200/);
});

test('Cloudflare flux-1-schnell painted fallback caches output and builds simplified oil backup prompts', async () => {
  assert.match(buildCloudflareArtPrompt('Ottoman charge', { religious: false }), /Ottoman and Mughal miniature/);
  assert.match(buildCloudflareArtPrompt('Cordoba mosque', { religious: true }), /zero people, zero figures/);

  assert.equal(simplifyHistoryScene({ visual: 'Huge multi word sentence about rockets', queries: ['cannon fire impact'] }), 'cannon fire impact');
  assert.equal(simplifyHistoryScene({ visual: 'Ottoman "sailors" launching heavy bronze artillery shells across bay' }), 'Ottoman sailors launching heavy bronze artillery');
  const simpleHist = buildCloudflareArtPrompt('cannon fire impact', { religious: false, simple: true });
  assert.match(simpleHist, /Borderless classical historical oil painting, wide dramatic shot of cannon fire impact/);
  assert.doesNotMatch(simpleHist, /miniature/);
  const simpleRel = buildCloudflareArtPrompt('historic mosque courtyard', { religious: true, simple: true });
  assert.match(simpleRel, /Borderless classical Islamic architectural oil painting, peaceful historic mosque courtyard/);
  assert.doesNotMatch(simpleRel, /calligraphy/i);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-art-'));
  let calls = 0;
  const fakePng = Buffer.concat([Buffer.from('89504e47', 'hex'), Buffer.alloc(24000, 1)]);
  const fetchImpl = async (url, init) => {
    calls++;
    assert.match(url, /\/ai\/run\/@cf\/black-forest-labs\/flux-1-schnell$/);
    const body = JSON.parse(init.body);
    assert.equal(body.steps, 4);
    return {
      ok: true,
      headers: { get: () => 'application/json' },
      json: async () => ({ success: true, result: { image: fakePng.toString('base64') } }),
    };
  };
  const r1 = await generateCloudflareHistoryArt('Baghdad observatory 1577', { accountId: 'acc', apiToken: 'tok', cacheDir: dir, fetchImpl });
  const r2 = await generateCloudflareHistoryArt('Baghdad observatory 1577', { accountId: 'acc', apiToken: 'tok', cacheDir: dir, fetchImpl });
  assert.equal(calls, 1, 'second call reads cached painted PNG');
  assert.ok(fs.existsSync(r1.file) && r1.file === r2.file);
  assert.equal(await generateCloudflareHistoryArt('x', { accountId: '', apiToken: '' }), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('parseBarCropFilter strips cinema letterbox bars cleanly and ignores full-frame video', () => {
  const boxed = 'Stream #0:0: Video: h264, yuv420p, 1920x1080\n[Parsed_cropdetect] crop=1920:816:0:132';
  assert.equal(parseBarCropFilter(boxed), 'crop=iw:812:0:134,');
  const full = 'Stream #0:0: Video: h264, yuv420p, 1920x1080\n[Parsed_cropdetect] crop=1920:1080:0:0';
  assert.equal(parseBarCropFilter(full), '');
});

test('findHistoryPartClip and collectHistoryFootage execute Stock -> Art -> Cloudflare (primary + simplified backup) without library', async () => {
  const budget = { vision: 0, max: 20 };
  const artDeps = {
    searchVideos: async () => [],
    searchArt: async () => [{ id: 'met:55', source: 'met', title: 'Siege', url: 'https://x/s.jpg', thumbUrl: 'https://x/s.jpg' }],
    artSheet: async (arts) => ({ image: Buffer.from('img'), hits: arts }),
    shortlist: async () => [{ id: 'met:55', source: 'met', title: 'Siege', url: 'https://x/s.jpg' }],
    downloadArt: async () => 'art.jpg',
    checkArtImage: async () => ({ score: 8, focus: 'left', shows: 'Ottoman cannons' }),
    animateArt: async (f, s) => ({ file: 'anim.mp4', duration: s + 0.5 }),
    suggest: async () => [],
  };
  const m = await findHistoryPartClip({ text: 'Topein', visual: 'Ottoman cannons', queries: ['ottoman cannon'] }, { isHook: true, seconds: 3.5, scriptText: 'Mohacs', taken: new Set(), budget, deps: artDeps });
  assert.equal(m.status, 'match');
  assert.equal(m.kind, 'art');
  assert.equal(m.file, 'anim.mp4');

  // When museum art misses too, falls back to Cloudflare painted art
  const cfDeps = {
    ...artDeps,
    searchArt: async () => [],
    generateAiArt: async () => ({ id: 'cf:1', file: 'cf.png', source: 'cloudflare' }),
    checkArtImage: async () => ({ score: 8, focus: 'center', shows: 'painted siege' }),
    animateArt: async (f, s) => ({ file: 'cf-anim.mp4', duration: s + 0.5 }),
  };
  const cf = await findHistoryPartClip({ text: 'Topein', visual: 'Ottoman cannons', queries: ['ottoman cannon'] }, { isHook: true, seconds: 3.5, scriptText: 'Mohacs', taken: new Set(), budget, deps: cfDeps });
  assert.equal(cf.status, 'match');
  assert.equal(cf.kind, 'cf-art');

  // When primary Cloudflare painting fails check (< 4), simplified backup prompt retries on simple query and wins
  const seenCfCalls = [];
  const cfRetry = await findHistoryPartClip({ text: 'Pollilur', visual: 'Complex rocket barricade scene', queries: ['cannon fire impact'] }, {
    isHook: false,
    seconds: 3.5,
    scriptText: 'Tipu',
    taken: new Set(),
    budget,
    deps: {
      ...cfDeps,
      generateAiArt: async (visual, opts) => {
        seenCfCalls.push({ visual, simple: !!opts.simple });
        return opts.simple
          ? { id: 'cf:v2', file: 'cf2.png', source: 'cloudflare' }
          : { id: 'cf:v1', file: 'cf1.png', source: 'cloudflare' };
      },
      checkArtImage: async (_p, _s, file) => (file === 'cf1.png'
        ? { score: 2, focus: 'center', shows: 'broken borders' }
        : { score: 7, focus: 'center', shows: 'clean oil painting of cannon fire' }),
    },
  });
  assert.deepEqual(seenCfCalls, [
    { visual: 'Complex rocket barricade scene', simple: false },
    { visual: 'cannon fire impact', simple: true },
  ]);
  assert.equal(cfRetry.status, 'match');
  assert.equal(cfRetry.kind, 'cf-art');

  // If primary Attempt 1 passes CF_MIN_SCORE (score 4-6 on non-hook), skip backup retry and keep spare
  let cf4Calls = 0;
  const cf4 = await findHistoryPartClip({ text: 'Pollilur', visual: 'Battle rockets', queries: ['rockets'] }, {
    isHook: false,
    seconds: 3.5,
    scriptText: 'Tipu',
    taken: new Set(),
    budget,
    deps: { ...cfDeps, generateAiArt: async () => ({ id: `cf:score4-${++cf4Calls}`, file: 'cf4.png', source: 'cloudflare' }), checkArtImage: async () => ({ score: 4, focus: 'center', shows: 'painted rockets' }) },
  });
  assert.equal(cf4Calls, 1, 'non-hook score >= 4 keeps first CF painting without an extra generation');
  assert.equal(cf4.status, 'spare');
  assert.equal(cf4.kind, 'cf-art');
  const cf3 = await findHistoryPartClip({ text: 'Modern', visual: 'Modern rocket', queries: ['modern'] }, {
    isHook: false,
    seconds: 3.5,
    scriptText: 'Tipu',
    taken: new Set(),
    budget,
    deps: { ...cfDeps, generateAiArt: async (_v, opts) => ({ id: opts.simple ? 'cf:s3b' : 'cf:s3a', file: 'cf3.png', source: 'cloudflare' }), checkArtImage: async () => ({ score: 3, focus: 'center', shows: 'modern rocket' }) },
  });
  assert.equal(cf3.status, 'none');

  // When hook misses across 3 beats (no clip-library fallback), hook never borrows Beat 1 (i=1) — skips to Beat 2+ and re-animates cleanly
  let reanimated = 0;
  const gapTags = [];
  const colNoLib = await collectHistoryFootage({
    segments: [
      { text: 'Hook', dur: 3, parts: [{ visual: 'H', queries: ['missing'], sfx: 'drums', seconds: 3 }] },
      { text: 'Beat 1', dur: 3, parts: [{ visual: 'B1', queries: ['b1'], sfx: 'sword', seconds: 3 }] },
      { text: 'Beat 2', dur: 3, parts: [{ visual: 'B2', queries: ['b2'], sfx: 'wind', seconds: 3 }] },
      { text: 'Beat 3', dur: 3, parts: [{ visual: 'B3', queries: ['missing'], sfx: 'none', seconds: 3 }] },
    ],
    scriptText: 'Hook Beat 1 Beat 2 Beat 3',
    deps: {
      ...artDeps,
      searchArt: async (qs) => {
        if (qs.includes('b1')) return [{ id: 'met:1', source: 'met', title: 'B1', url: 'https://x/b1.jpg' }];
        if (qs.includes('b2')) return [{ id: 'met:2', source: 'met', title: 'B2', url: 'https://x/b2.jpg' }];
        return [];
      },
      animateArt: async (f, s, tag) => {
        if (tag === 'hook-alt') reanimated++;
        if (String(tag).startsWith('gap-')) gapTags.push(tag);
        return { file: `anim-${tag}.mp4`, duration: s + 0.5 };
      },
    },
    budget: { vision: 0, max: 20 },
    log: () => {},
  });
  assert.equal(colNoLib.stats.library, undefined, 'legacy library fallback removed from history Shorts');
  assert.equal(colNoLib.stats.borrowed, 1);
  assert.equal(reanimated, 1, 'borrowed hook re-animates cleanly instead of restarting zoompan clip');
  assert.deepEqual(gapTags, ['gap-3-0'], 'extreme missing beat re-animates cleanly instead of using old clip library');
  assert.notEqual(colNoLib.shots[0][0].id, colNoLib.shots[1][0].id, 'hook must never use the same artwork as sentence 1');
});

test('artwork URL normalization, perceptual dHash dedupe, and Urdu yellow word-highlight overlay work cleanly', async () => {
  assert.equal(
    normArtUrlKey('https://upload.wikimedia.org/wikipedia/commons/thumb/a/b/1200px-Battle_Mohacs.jpg?x=1'),
    normArtUrlKey('https://upload.wikimedia.org/wikipedia/commons/thumb/a/b/800px-Battle_Mohacs.png')
  );

  const sharp = (await import('sharp')).default;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankahi-dedupe-'));
  const imgA = path.join(dir, 'a.png');
  const imgB = path.join(dir, 'b.jpg');
  const imgC = path.join(dir, 'c.png');
  await sharp({
    create: { width: 120, height: 120, channels: 3, background: '#302010' },
  }).composite([{ input: await sharp({ create: { width: 60, height: 120, channels: 3, background: '#e0b040' } }).png().toBuffer(), left: 60, top: 0 }]).png().toFile(imgA);
  await sharp(imgA).resize(80, 80).jpeg({ quality: 75 }).toFile(imgB);
  await sharp({
    create: { width: 120, height: 120, channels: 3, background: '#d0d0d0' },
  }).composite([{ input: await sharp({ create: { width: 120, height: 60, channels: 3, background: '#101010' } }).png().toBuffer(), left: 0, top: 60 }]).png().toFile(imgC);

  const hA = await computeImageDHash(imgA);
  const hB = await computeImageDHash(imgB);
  const hC = await computeImageDHash(imgC);
  assert.ok(typeof hA === 'bigint');
  assert.ok(dHashDistance(hA, hB) <= 6, 'resized/recompressed copy detects as duplicate');
  assert.equal(isNearDuplicateHash(hB, [hA]), true);
  assert.equal(isNearDuplicateHash(hC, [hA]), false, 'distinct composition is not flagged');

  // Search pool removes duplicate URLs across queries
  const pool = await searchHistoryArtPool(['q1', 'q2'], {
    fetchImpl: async (url) => {
      if (url.includes('artic.edu')) {
        return {
          ok: true,
          json: async () => ({
            data: url.includes('q1')
              ? [{ id: 1, title: 'Art 1', image_id: 'same-img' }]
              : [{ id: 2, title: 'Art 1 dup', image_id: 'same-img' }],
          }),
        };
      }
      return { ok: false, status: 404 };
    },
  });
  assert.equal(pool.length, 1, 'identical image URL across museum searches kept once');

  // Urdu word-by-word highlight overlay (uses chapter title yellow #FFD93D)
  assert.equal(DEFAULT_URDU_HIGHLIGHT, '#FFD93D');
  const words = [
    { w: 'سَن', s: 0.2, d: 0.3 },
    { w: '1526', s: 0.5, d: 0.7 },
    { w: 'میں', s: 1.2, d: 0.3 },
    { w: 'جنگ', s: 1.5, d: 0.4 },
  ];
  const steps = buildUrduHighlightSteps(words, 2.2);
  const activeSteps = steps.filter((s) => s.activeIdx >= 0);
  assert.equal(activeSteps.length, 4, 'every word gets its own yellow highlight interval');
  assert.deepEqual(activeSteps[0].words, ['سَن', '1526', 'میں', 'جنگ']);
  assert.equal(activeSteps[1].activeIdx, 1);

  const overlay = await writeUrduHighlightOverlay(words, { dur: 2.2, buildDir: dir, tag: 't0' });
  assert.ok(overlay && fs.existsSync(overlay.file));
  assert.equal(overlay.y, 1060);
  const ffconcat = fs.readFileSync(overlay.file, 'utf8');
  assert.match(ffconcat, /^ffconcat version 1\.0/m);
  const word1Png = path.join(dir, 'urcap-t0', 'c-1.png');
  assert.ok(fs.existsSync(word1Png), 'rendered active-word PNG exists');
  const raw = await sharp(word1Png).ensureAlpha().raw().toBuffer();
  let yellowPixels = 0;
  let whitePixels = 0;
  for (let p = 0; p < raw.length; p += 4) {
    if (raw[p + 3] < 200) continue;
    if (raw[p] > 235 && raw[p + 1] > 195 && raw[p + 1] < 235 && raw[p + 2] < 100) yellowPixels++;
    if (raw[p] > 240 && raw[p + 1] > 240 && raw[p + 2] > 240) whitePixels++;
  }
  assert.ok(yellowPixels > 100 && whitePixels > 100, `cue PNG contains highlighted #FFD93D pixels (${yellowPixels}) and white glyphs (${whitePixels})`);

  const ytFilter = buildShortSegmentFilter({ index: 1, dur: 2.2, assFile: 'cap.ass', cut: true, capOverlay: true, capY: overlay.y });
  assert.match(ytFilter, /\[ov\]ass=cap\.ass:fontsdir=image-tools\/fonts\[va\];\[va\]\[4:v\]overlay=0:1060:/);
  const igFilter = buildIgSegmentFilter({ index: 1, dur: 2.2, assFile: 'ig.ass', cut: true, capOverlay: true, capY: overlay.y });
  assert.match(igFilter, /\[4:v\]overlay=0:1060:/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Ankahi spacing prevents line overlap, audio reverts Openverse SFX, and Groq Urdu aligns captions cleanly', async () => {
  // 1. Multiline hook heading gives >= 0.85 * size line spacing so Nastaliq ascenders never touch the line above
  const heads = buildUrduHeadings({ kicker: '', big: 'میسور کے اڑتے ہوئے شعلوں نے برطانوی فوج کو کیسے شکست دی؟', multiline: true }, resolveBrand('ankahi-tareekh'), { pop: false, shadow: 6 });
  assert.equal(heads.length, 3);
  const stepGap = heads[1].y - heads[0].y;
  assert.ok(stepGap >= Math.round(heads[0].size * 0.85), `spacing ${stepGap} vs size ${heads[0].size}`);

  // 2. Openverse SFX reverted from YouTube/IG pipeline; Ankahi uses pure slow curated music bed
  const engSrc = fs.readFileSync('youtube-engine.mjs', 'utf8');
  assert.doesNotMatch(engSrc, /buildHistorySfxTrack/);
  assert.equal(resolveBrand('ankahi-tareekh').captionAlign, 'groq-ur');

  // 3. Groq Urdu align strips harakat, snaps away leading breath silences, and skips when key missing
  assert.equal(alignKey('سَن'), alignKey('سن'));
  const scriptWords = ['سَن', 'سترہ', 'سو', 'اسی', 'میں'];
  const aligned = alignWords(scriptWords, [
    { w: 'سن', s: 0.2, e: 0.5 },
    { w: '1780', s: 0.5, e: 1.4 },
    { w: 'میں', s: 1.4, e: 1.7 },
  ], { start: 0, end: 2.0, minMatch: 0.4 });
  assert.ok(aligned && aligned.length === 5);
  const snapped = snapWordsToSpeech([{ s: 1.38, e: 2.1 }], [{ start: 1.35, end: 1.62 }]);
  assert.equal(snapped[0].s, 1.62, 'leading breath silence trimmed so highlight starts on real voice');
  assert.equal(await groqUrduWords('nonexistent.wav', { apiKey: '' }), null);

  const tmpWav = path.join(os.tmpdir(), `ur-groq-${process.pid}.wav`);
  fs.writeFileSync(tmpWav, Buffer.alloc(64));
  const mockHeard = await groqUrduWords(tmpWav, {
    apiKey: 'gsk_test',
    ff: 'missing-ffmpeg',
    execImpl: () => { throw new Error('skip'); },
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ words: [{ word: 'میسور', start: 0.1, end: 0.55 }] }),
    }),
  });
  fs.rmSync(tmpWav, { force: true });
  assert.deepEqual(mockHeard, [{ w: 'میسور', s: 0.1, e: 0.55 }]);
});

test('Gemini model chains follow best > normal > lite order across script, review, vision, and transcribe', async () => {
  const { PROVIDERS } = await import('../studio/lib/provider-catalog.js');
  const ank = resolveBrand('ankahi-tareekh');
  assert.equal(ank.scriptModels[0], 'gemini-4-hydrogen');
  assert.ok(ank.scriptModels.indexOf('gemini-3-flash-preview') < ank.scriptModels.indexOf('gemini-3.5-flash-lite'));
  assert.ok(ank.scriptModels.indexOf('gemini-3.5-flash-lite') < ank.scriptModels.indexOf('gemini-3.8-flash'));
  assert.equal(PROVIDERS.gemini.models[0], 'gemini-4-hydrogen');
  assert.ok(PROVIDERS.gemini.models.indexOf('gemini-3.5-flash-lite') < PROVIDERS.gemini.models.indexOf('gemini-3.8-flash'));
  assert.equal(DEFAULT_URDU_MODELS[0], 'gemini-4-hydrogen');
  assert.ok(DEFAULT_URDU_MODELS.indexOf('gemini-3.5-flash-lite') < DEFAULT_URDU_MODELS.indexOf('gemini-3.8-flash'));
  assert.equal(MOMENT_REVIEW_MODELS[0], 'gemini-4-hydrogen');
  assert.equal(HISTORY_VISION_MODELS[0], 'gemini-3-flash-preview');
  assert.ok(HISTORY_VISION_MODELS.indexOf('gemini-3-flash-preview') < HISTORY_VISION_MODELS.indexOf('gemini-flash-lite-latest'));
  assert.equal(VISION_MODELS[0], 'gemini-3-flash-preview');
  assert.ok(VISION_MODELS.indexOf('gemini-3.5-flash-lite') < VISION_MODELS.indexOf('gemini-3.7-flash'));
  assert.equal(TRANSCRIBE_MODELS[0], 'gemini-3-flash-preview');
  assert.ok(TRANSCRIBE_MODELS.indexOf('gemini-3.5-flash-lite') < TRANSCRIBE_MODELS.indexOf('gemini-3.8-flash'));

  // responseText skips hidden thought parts when parsing reasoning models
  const parsed = responseText({ candidates: [{ content: { parts: [{ thought: true, text: 'thinking' }, { text: '{"ok":true}' }] } }] });
  assert.equal(parsed, '{"ok":true}');
});

test('SFX license filter, schedule spacing, and FFmpeg filter strings build cleanly', () => {
  assert.equal(isCc0AudioItem({ url: 'u', license: 'cc0', duration: 2000 }), true);
  assert.equal(isCc0AudioItem({ url: 'u', license: 'pdm', duration: 1500 }), true);
  assert.equal(isCc0AudioItem({ url: 'u', license: 'by', duration: 2000 }), false);
  assert.equal(isCc0AudioItem({ url: 'u', license: 'cc0', duration: 90000 }), false);

  const sched = selectSfxSchedule(
    [
      { at: 0, category: 'drums', dur: 2 },
      { at: 1.0, category: 'sword', dur: 2 }, // skipped: inside 2.6s minGap
      { at: 3.5, category: 'drums', dur: 2 },
      { at: 7.0, category: 'drums', dur: 2 },
    ],
    { drums: ['d1.wav', 'd2.wav'], sword: ['s1.wav'] },
    { minGapSec: 2.6, rand: () => 0.1 }
  );
  assert.equal(sched.length, 3);
  assert.ok(sched[1].file !== sched[2].file, 'never repeats same SFX variant back-to-back');

  const concatDefault = buildShortConcatFilter({ segmentCount: 2, total: 10, duck: true });
  assert.doesNotMatch(concatDefault, /asfx/);
  const concatSfx = buildShortConcatFilter({ segmentCount: 2, total: 10, duck: true, hasSfx: true });
  assert.match(concatSfx, /\[3:a\].*\[asfx\]/);
  assert.match(concatSfx, /amix=inputs=3/);
  assert.match(buildArtAnimationFilter({ seconds: 4, mode: 0 }), /zoompan=/);
  assert.equal(MAX_DOC_VISION_CALLS, 72);
  assert.match(buildCloudflareArtPrompt('Ottoman fleet', { landscape: true }), /wide horizontal 16:9 composition/);
  assert.doesNotMatch(buildCloudflareArtPrompt('Ottoman fleet', { landscape: false }), /wide horizontal 16:9/);
  assert.match(historyMomentPrompt({ text: 'T', visual: 'V' }, 'S', true, { landscape: true }), /16:9 widescreen shot/);
  assert.match(historyArtCheckPrompt({ text: 'T', visual: 'V' }, 'S', { landscape: true }), /16:9 widescreen framing/);
  assert.match(buildArtAnimationFilter({ seconds: 16, mode: 0, orientation: 'landscape' }), /s=1920x1080/);
  assert.match(buildArtAnimationFilter({ seconds: 16, mode: 0, orientation: 'landscape' }), /1\+0\.20\*on\//);
  assert.match(buildArtAnimationFilter({ seconds: 16, mode: 2, orientation: 'landscape' }), /scale='max\(3200,.*crop=2880:1620:/);
});

test('buildUrduHighlightSteps stays strictly contiguous without drift across long 55s chapters, and gap fill rotates unique visuals', async () => {
  // Long chapter simulation (~140 words across 55s with inter-word micro-pauses): zero dropped ms
  const longWords = [];
  let cursor = 0.5;
  for (let i = 0; i < 140; i++) {
    const dur = 0.24 + (i % 3) * 0.06;
    const isEnd = i % 14 === 13;
    longWords.push({ w: isEnd ? `لفظ۔` : `لفظ`, s: +cursor.toFixed(3), d: dur });
    cursor += dur + (isEnd ? 0.55 : 0.05);
  }
  const totalDur = +(cursor + 0.9).toFixed(3);
  const longSteps = buildUrduHighlightSteps(longWords, totalDur);
  assert.equal(longSteps[0].start, 0);
  for (let i = 1; i < longSteps.length; i++) {
    assert.equal(longSteps[i].start, longSteps[i - 1].end, `contiguous boundary at step ${i}`);
  }
  const stepSum = longSteps.reduce((a, s) => a + s.dur, 0);
  assert.ok(Math.abs(stepSum - totalDur) <= 0.002, `caption sum ${stepSum} matches wav ${totalDur}`);

  // Gap fill rotates unique episode visuals rather than repeating previous segment starter 3x
  const segs = Array.from({ length: 4 }, (_, s) => ({
    text: `Seg ${s}`,
    parts: [
      { visual: `v-${s}-0`, queries: [`q-${s}-0`], seconds: 10 },
      { visual: `v-${s}-1`, queries: [`q-${s}-1`], seconds: 10 },
    ],
  }));
  let calls = 0;
  const { shots } = await collectHistoryFootage({
    segments: segs,
    scriptText: 'test script',
    deps: {
      searchVideos: async () => [],
      searchArt: async () => [],
      generateAiArt: async (visual) => {
        calls++;
        // Segment 3 misses both parts (calls 7 & 8) while earlier segments matched unique art
        if (String(visual).startsWith('v-3-')) return null;
        return { file: `f-${calls}.png`, id: `cf:${calls}` };
      },
      artHash: async () => null,
      checkArtImage: async () => ({ score: 8, focus: 'center', shows: 'ok' }),
      animateArt: async (file, _sec, tag) => ({ file: `${file}-${tag}.mp4`, duration: 10 }),
      shortlist: async () => [],
    },
    budget: { vision: 0, max: 50, requests: 0 },
    log: () => {},
  });
  const counts = {};
  for (const seg of shots) for (const clip of seg) counts[clip.id] = (counts[clip.id] || 0) + 1;
  assert.ok(Object.values(counts).every((n) => n <= 2), `no clip appears 3 times (${JSON.stringify(counts)})`);
  assert.notEqual(shots[3][0].id, shots[3][1].id, 'two gaps in the same chapter pick different visuals');
});

test('writeUrduHighlightOverlay supports 1920x260 widescreen documentary geometry without touching Shorts defaults', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ur-doc-cap-'));
  try {
    const out = await writeUrduHighlightOverlay(
      [{ w: 'میسور', s: 0.1, d: 0.4 }, { w: 'کی', s: 0.5, d: 0.3 }, { w: 'جنگ', s: 0.8, d: 0.4 }],
      { dur: 1.5, buildDir: dir, tag: 'doc-1', width: 1920, height: 260, centerY: 755, fontSize: 64, outline: 7 }
    );
    assert.ok(out && fs.existsSync(out.file));
    assert.equal(out.y, 625);
    assert.ok(out.steps.some((s) => s.activeIdx >= 0 && fs.existsSync(s.file)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FFmpeg offline SFX mix + portrait & landscape 16:9 Ken Burns art clips render cleanly', { skip: NO_FF }, async () => {
  // Real FFmpeg test: synthesize offline SFX track + render portrait 9:16 & landscape 16:9 clips
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankahi-ff-'));
  try {
    const sfxOut = path.join(dir, 'sfx.wav');
    const mix = await buildHistorySfxTrack(
      [{ at: 0.1, category: 'drums', dur: 1.2 }, { at: 3.0, category: 'wind', dur: 1.2 }],
      4.5,
      sfxOut,
      { dir, fetchImpl: async () => ({ ok: false, status: 503 }) }
    );
    assert.ok(mix && fs.statSync(mix.file).size > 20000, 'offline SFX mix WAV rendered');

    const sharp = (await import('sharp')).default;
    const srcImg = path.join(dir, 'battle.png');
    await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#3a2210' } }).png().toFile(srcImg);
    const vid = renderArtToClip(srcImg, 1.5, path.join(dir, 'pan.mp4'), { mode: 2, focus: 'center' });
    assert.ok(fs.statSync(vid.file).size > 20000, 'Ken Burns portrait pan video clip rendered');

    // Landscape 16:9 tests: square 1024x1024 CF image tilt + odd-dimension pan + zoompan
    const sqImg = path.join(dir, 'cf-square.png');
    const oddImg = path.join(dir, 'odd-museum.png');
    await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#261b12' } }).png().toFile(sqImg);
    await sharp({ create: { width: 1201, height: 799, channels: 3, background: '#1e2733' } }).png().toFile(oddImg);
    const lPanSq = renderArtToClip(sqImg, 1.6, path.join(dir, 'land-sq.mp4'), { mode: 2, orientation: 'landscape' });
    const lPanOdd = renderArtToClip(oddImg, 1.6, path.join(dir, 'land-odd.mp4'), { mode: 3, orientation: 'landscape' });
    const lZoom = renderArtToClip(sqImg, 1.6, path.join(dir, 'land-zoom.mp4'), { mode: 0, focus: 'top', orientation: 'landscape' });
    for (const f of [lPanSq.file, lPanOdd.file, lZoom.file]) {
      assert.ok(fs.statSync(f).size > 20000, `rendered 16:9 clip ${path.basename(f)}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
