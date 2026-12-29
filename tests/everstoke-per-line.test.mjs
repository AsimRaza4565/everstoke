// 12-09 (owner go): Everstoke story Shorts + one matching clip per spoken line.
// Reach fell from 200-300 views per Short to 30-80 after Nov 25 while viewers
// who started a Short mostly stayed: the first seconds lost them (4 numbered
// tips over the same dark mountain). These tests pin the new path to Everstoke
// only, the story-script contract, and the never-lose-a-day footage fallback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.PIXABAY_API_KEY ||= 'test-key';
const { resolveBrand } = await import('../lib/brand-resolve.mjs');
const { shortsFootageMode, perLineDuration, buildShortSegmentFilter, generateYouTubeScript, buildScriptMeta } = await import('../youtube-engine.mjs');
const { momentScriptProblems, validMomentScript, normalizeMomentScript, momentLines, buildMomentStoryPrompt, buildMomentReviewPrompt, momentReviewProblems } = await import('../lib/moment-script.mjs');
const {
  collectLineFootage, findLineClip, cachedSearch, splitPoint, parsePicks, parseProblems, momentStarts, momentOptions,
  isUsableHit, pickFile, cropFilter, MIN_HOOK_SCORE, MAX_VISION_CALLS, makeAskVision, LINE_VISION_MODELS, RULES, reviewPrompt,
} = await import('../lib/line-footage.mjs');
const { buildIgSegmentFilter, planIgShots } = await import('../lib/ig-short.mjs');

// ---------------------------------------------------------------- routing
test('footage mode: everstoke takes per-line; ankahi-tareekh takes history, diffday motion', () => {
  assert.equal(shortsFootageMode(resolveBrand('everstoke')), 'per-line');
  assert.equal(shortsFootageMode(resolveBrand('ankahi-tareekh')), 'history');
  assert.equal(shortsFootageMode({ ...resolveBrand('ankahi-tareekh'), brollMode: undefined }), 'library');
  assert.equal(shortsFootageMode(resolveBrand('diffday')), 'motion');
  assert.equal(shortsFootageMode({ brollMode: 'brand' }), 'brand');
  // an Urdu kit never takes English per-line mode, even if set by mistake
  assert.notEqual(shortsFootageMode({ ...resolveBrand('ankahi-tareekh'), brollMode: 'per-line' }), 'per-line');
  assert.equal(shortsFootageMode({ niche: 'x' }), 'scenery');
});

test('everstoke kit: story script with its own prompt kind; the other channels keep theirs', () => {
  const ever = resolveBrand('everstoke');
  assert.equal(ever.script.format, 'story');
  assert.equal(ever.script.storyKind, 'moment');
  assert.equal(ever.voice, 'Charon');
  assert.equal(ever.ttsEngine, 'gemini');
  assert.deepEqual(ever.slots, ['22:35']);
  assert.equal(resolveBrand('diffday').script.storyKind, undefined);
  assert.equal(resolveBrand('ankahi-tareekh').script.storyKind, undefined);
  assert.equal(resolveBrand('ankahi-tareekh').brollMode, 'history');
});

// ---------------------------------------------------------------- story script
const shot = (line, visual, queries) => ({ line, visual, queries });
const MOMENT = {
  figure: 'Marcus Aurelius',
  moment: 'Marcus Aurelius writing private notes in Greek on campaign by the Danube while a plague spread through the empire.',
  facts: [
    'Marcus Aurelius was Roman emperor from 161 to 180 AD',
    'He wrote the Meditations in Greek as private notes to himself',
    'Parts of it were written on campaign near the Danube frontier',
    'The Antonine Plague spread through the empire during his reign',
  ],
  thumb_headline: 'What Did Marcus Aurelius Write During a Plague?',
  card: 'WRITTEN DURING A PLAGUE',
  subject: 'Marcus Aurelius',
  hook: shot("The emperor's diary was never meant for you.", 'marble bust of a Roman emperor, close up', ['roman emperor statue', 'marble bust']),
  beats: [
    shot('Marcus Aurelius ruled Rome, the largest empire of its time.', 'ancient Roman ruins and columns', ['roman ruins', 'roman forum']),
    shot('But he spent years in cold army camps by the Danube.', 'soldiers in a camp by a river', ['roman soldiers', 'army camp']),
    shot('A plague was killing soldiers and citizens across the empire.', 'sick man lying in bed by candlelight', ['sick man bed', 'candle dark room']),
    shot('At night, alone in his tent, he wrote to himself.', 'a man writing by candlelight', ['writing candlelight', 'quill writing']),
    shot('Not speeches. Private notes, in Greek, reminding himself how to behave.', 'old handwritten pages', ['old manuscript', 'handwriting ink']),
    shot('Be patient with difficult people. Do the work in front of you.', 'a man working calmly at a desk', ['man working desk', 'hands working']),
    shot('He never published them. The title we use came later.', 'an old closed book on a table', ['old book', 'antique book']),
    shot('Today we call those notes the Meditations.', 'a person reading an old book', ['reading book', 'book pages']),
  ],
  closing: shot('Tonight, write one honest line to yourself, like an emperor did.', 'a man writing in a notebook at night', ['writing notebook night', 'journal writing']),
};

test('story validator: a well-formed Everstoke moment script passes', () => {
  assert.deepEqual(momentScriptProblems(MOMENT), []);
  assert.equal(validMomentScript(MOMENT), true);
});

test('story validator: numbered lists, long hooks/titles, missing pictures, invented quotes and scenery openings fail', () => {
  const bad = (patch) => momentScriptProblems({ ...MOMENT, ...patch });
  const beats = (i, patch) => MOMENT.beats.map((b, k) => (k === i ? { ...b, ...patch } : b));
  assert.match(bad({ beats: beats(0, { line: 'First, Marcus Aurelius ruled Rome as its emperor.' }) }).join(), /numbered-list/);
  assert.match(bad({ beats: beats(2, { line: 'Rule number one: be patient with the people around you.' }) }).join(), /numbered-list/);
  assert.match(bad({ hook: { ...MOMENT.hook, line: 'This is the secret diary of the most powerful man in the ancient world.' } }).join(), /hook has/);
  assert.match(bad({ thumb_headline: "Marcus Aurelius' Secret Plague Diary Code That Changed Everything" }).join(), /title has/);
  assert.match(bad({ beats: beats(3, { visual: '' }) }).join(), /beat 4: no "visual"/);
  assert.match(bad({ beats: beats(3, { queries: [] }) }).join(), /beat 4: no "queries"/);
  assert.match(bad({ beats: MOMENT.beats.slice(0, 5) }).join(), /5 beats/);
  assert.match(bad({ facts: ['one fact'] }).join(), /fewer than 2 facts/);
  assert.match(bad({ beats: beats(5, { line: 'He wrote "the obstacle is the way forward" by the fire.' }) }).join(), /quote not in facts/);
  assert.match(bad({ hook: { ...MOMENT.hook, visual: 'dark misty mountains at dawn' } }).join(), /empty scenery/);
  // a concrete subject in a landscape is fine
  assert.deepEqual(bad({ hook: { ...MOMENT.hook, visual: 'a samurai drawing a katana on a misty mountain' } }), []);
  assert.match(bad({ beats: MOMENT.beats.map((b) => ({ ...b, line: 'He wrote.' })) }).join(), /spoken words/);
});

test('normalizeMomentScript: engine story shape, title in thumbHeadline, short card line, pictures kept per line', () => {
  const s = normalizeMomentScript(MOMENT, 'groq');
  assert.equal(s.format, 'story');
  assert.equal(s.storyKind, 'moment');
  assert.equal(s.subject, 'MARCUS AURELIUS');
  assert.equal(s.thumbHeadline, 'What Did Marcus Aurelius Write During a Plague?');
  assert.equal(s.cardHeadline, 'WRITTEN DURING A PLAGUE');
  assert.equal(s.points.length, 8);
  assert.ok(s.points.every((p) => p.title === '' && p.line && p.visual && p.queries.length));
  assert.equal(s.facts.length, 4);
  const lines = momentLines(s);
  assert.equal(lines.length, 10, 'hook + 8 beats + closing');
  assert.equal(lines[0].visual, 'marble bust of a Roman emperor, close up');
  assert.deepEqual(lines[0].queries, ['roman emperor statue', 'marble bust']);
  // the YouTube title is the question, without a " | authority" suffix
  const meta = buildScriptMeta({ id: 'yt-everstoke', ytSlug: 'everstoke', name: 'Everstoke', ytBrand: resolveBrand('everstoke') }, s);
  assert.equal(meta.title, 'What Did Marcus Aurelius Write During A Plague?');
  assert.doesNotMatch(meta.description, /^\d\. /m);
});

test('Everstoke prompt: one real moment with facts and a picture per line; not Diffday wording, no "Code" title steering', () => {
  const p = buildMomentStoryPrompt({ label: 'EVERSTOKE', niche: 'discipline', pillars: 'stoicism', themeLine: 'Topic: x', SC: resolveBrand('everstoke').script });
  assert.match(p, /ONE true, specific moment/);
  assert.match(p, /"facts"/);
  assert.match(p, /"visual"/);
  assert.match(p, /"queries"/);
  assert.match(p, /Never invent a quote/);
  assert.match(p, /never the "Name's Code/i);
  assert.doesNotMatch(p, /developer/i);
});

test('generateYouTubeScript: everstoke uses the moment prompt; an unusable reply falls back (fake AI, no network)', async () => {
  const kit = resolveBrand('everstoke');
  const run = async (reply, review = async (p, o) => ({ ok: true, model: 'fake-gemini', parsed: { verdict: 'ok', issues: [], script: reply } })) => {
    const prompts = [];
    const fetchStub = async (url, init) => {
      prompts.push(String(init?.body || ''));
      const body = { choices: [{ message: { content: JSON.stringify(reply) } }] };
      return { ok: true, status: 200, statusText: '', json: async () => body, text: async () => JSON.stringify(body) };
    };
    const script = await generateYouTubeScript({ id: 'yt-everstoke', ytSlug: 'everstoke', name: 'EVERSTOKE', niche: kit.niche, ytBrand: kit }, 'Sub-niche focus: stoic discipline', {
      geminiJson: review,
      injected: {
        realRouting: { resolveCapability: async () => [{ providerId: 'groq', priority: 1, source: 'channel' }] },
        keys: (slug, env) => { env.GROQ_API_KEY = 'gsk_x'; return ['groq']; },
        writer: { writeUsageEvent: async () => ({ ok: true }), ensureUsageSchema: async () => ({ ok: true }) },
        fetch: fetchStub,
        env: {},
      },
    });
    return { script, prompt: prompts.join('\n') };
  };
  const ok = await run(MOMENT);
  assert.equal(ok.script.storyKind, 'moment');
  assert.equal(ok.script.hookShot.queries[0], 'roman emperor statue');
  assert.match(ok.prompt, /ONE true, specific moment/);
  assert.doesNotMatch(ok.prompt, /Tell ONE story, not a list/, 'Diffday prompt not used');
  const listy = await run({ ...MOMENT, beats: MOMENT.beats.map((b, i) => ({ ...b, line: `Step ${i + 1}: ${b.line}` })) });
  assert.equal(listy.script.source, 'fallback', 'a numbered list is never published as a story');
  globalThis.__momentRun = run;
});

test('fact check: a fixed script replaces the draft; a rejected story is redrafted, then falls back; no checker -> unreviewed draft, logged', async () => {
  const run = globalThis.__momentRun;
  const fixedHook = { ...MOMENT.hook, line: 'He ruled an empire and wrote to himself.' };
  const fixed = await run(MOMENT, async (p, o) => {
    assert.match(p, /strict fact-checking editor/);
    assert.ok(o.models.length >= 3, 'several Gemini models, so a busy one (503) hands over');
    const parsed = { verdict: 'fixed', issues: ['wrong year'], script: { ...MOMENT, hook: fixedHook } };
    assert.ok(o.accept(parsed));
    return { ok: true, model: 'fake-gemini', parsed };
  });
  assert.equal(fixed.script.hook, fixedHook.line);
  assert.deepEqual(fixed.script.review, { verdict: 'fixed', issues: ['wrong year'] });
  let reviews = 0;
  const rejected = await run(MOMENT, async () => { reviews++; return { ok: true, model: 'fake-gemini', parsed: { verdict: 'reject', issues: ['invented story'] } }; });
  assert.equal(reviews, 2, 'two drafts at most');
  assert.equal(rejected.script.source, 'fallback');
  const down = await run(MOMENT, async () => ({ ok: false, errors: ['gemini-3.8-flash: HTTP 503'] }));
  assert.equal(down.script.storyKind, 'moment', 'never lose a day: the draft is used');
  assert.equal(down.script.review.verdict, 'unavailable');
});

test('fact check contract: a fixed script must still pass the story checks', () => {
  assert.deepEqual(momentReviewProblems({ verdict: 'reject' }), []);
  assert.deepEqual(momentReviewProblems({ verdict: 'ok', script: MOMENT }), []);
  assert.ok(momentReviewProblems({ verdict: 'fixed', script: { ...MOMENT, beats: MOMENT.beats.slice(0, 3) } }).length > 0);
  assert.ok(momentReviewProblems({ verdict: 'maybe' }).length > 0);
  const p = buildMomentReviewPrompt(MOMENT);
  assert.match(p, /every morning/);
  assert.match(p, /"verdict":"ok\|fixed\|reject"/);
});

// ---------------------------------------------------------------- footage picking
const hit = (id, extra = {}) => ({ id, duration: 20, tags: 'man, writing', videos: { large: { url: `https://x/${id}.mp4`, width: 3840, height: 2160, size: 40e6 }, tiny: { thumbnail: 't' } }, ...extra });
const LINES = [
  { text: 'The emperor wrote at night.', visual: 'bust', queries: ['roman bust'], seconds: 3 },
  { text: 'A plague was spreading.', visual: 'sick man', queries: ['sick man'], seconds: 3 },
  { text: 'He kept writing.', visual: 'writing', queries: ['writing'], seconds: 3 },
];
// fake I/O: scores per line text; every AI look counts against the budget
function fakeDeps(scoreFor, budget, calls = { search: 0, suggest: 0 }) {
  let next = 100;
  return {
    calls,
    search: async () => { calls.search++; return [hit(next++), hit(next++), hit(next++)]; },
    sheet: async (hits) => ({ image: Buffer.from('jpg'), hits }),
    shortlist: async (line, script, sheet) => { budget.vision++; return sheet.hits.slice(0, 3); },
    download: async (h) => `clip-${h.id}.mp4`,
    moment: async (line) => { budget.vision++; return { start: 1, focusX: 0.5, score: scoreFor(line), shows: `shows ${line.text}` }; },
    suggest: async () => { calls.suggest++; return [`new query ${calls.suggest}`]; },
  };
}
const quiet = () => {};

test('per-line footage: every line gets its own matching clip, no clip twice', async () => {
  const budget = { vision: 0, max: MAX_VISION_CALLS };
  let fb = 0;
  const r = await collectLineFootage({ lines: LINES, script: 'x', deps: fakeDeps(() => 9, budget), fallback: async () => { fb++; return null; }, budget, log: quiet });
  assert.equal(fb, 0);
  assert.deepEqual(r.stats, { match: 3, spare: 0, fallback: 0, kept: 0 });
  const ids = r.shots.flat().map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(budget.vision <= 6, `2 looks per line (sheet + moment), got ${budget.vision}`);
});

test('fallback: nothing reaches 7 -> the best clip at 6 is used and no scenery fallback is needed', async () => {
  const budget = { vision: 0, max: MAX_VISION_CALLS };
  const logs = [];
  let fb = 0;
  const r = await collectLineFootage({ lines: LINES, script: 'x', deps: fakeDeps(() => 6, budget), fallback: async () => { fb++; return null; }, budget, log: (m) => logs.push(m) });
  assert.equal(fb, 0);
  assert.equal(r.stats.spare, 3);
  assert.ok(r.shots.flat().every((c) => c.status === 'spare' && c.score === 6));
  assert.ok(logs.some((m) => /best clip at 6\/10 used/.test(m)));
});

test('fallback: no clip at 6 or above after the retries -> scenery-pool clip for that line, logged', async () => {
  const budget = { vision: 0, max: MAX_VISION_CALLS };
  const calls = { search: 0, suggest: 0 };
  const logs = [];
  const asked = [];
  const r = await collectLineFootage({
    lines: LINES, script: 'x', deps: fakeDeps(() => 4, budget, calls), budget, log: (m) => logs.push(m),
    fallback: async (i) => { asked.push(i); return { file: `scenery-${i}.mp4`, start: 2, id: 900 + i, query: 'dark misty mountains', duration: 30 }; },
  });
  // no real match anywhere: each line takes scenery (a scenery shot never runs on);
  // the opening has nothing to borrow -> scenery last
  assert.deepEqual(asked, [1, 2, 0]);
  const [hook, two, three] = r.shots.map((s) => s[0]);
  assert.equal(two.status, 'fallback');
  assert.equal(three.status, 'fallback');
  assert.equal(hook.status, 'fallback');
  assert.ok(hook.file.startsWith('scenery-'));
  assert.ok(calls.suggest >= 2, 'new searches were asked for before giving up');
  assert.ok(logs.some((m) => /scenery-pool fallback/.test(m)));
});

test('fallback: no scenery clip either -> the previous shot continues; a lost opening borrows the next shot', async () => {
  const budget = { vision: 0, max: MAX_VISION_CALLS };
  // only line 2 finds a clip
  const r = await collectLineFootage({ lines: LINES, script: 'x', deps: fakeDeps((l) => (l === LINES[1] ? 8 : 2), budget), fallback: async () => null, budget, log: quiet });
  const [hook, two, three] = r.shots.map((s) => s[0]);
  assert.equal(two.status, 'match');
  assert.equal(three.status, 'kept');
  assert.equal(three.file, two.file);
  assert.equal(three.start, two.start + two.seconds, 'continues where the previous shot stopped');
  assert.equal(hook.file, two.file, 'the opening borrows the best later shot');
  assert.equal(hook.status, 'borrowed');
  assert.equal(hook.start, two.start, 'exactly the moment the vision check approved');
  await assert.rejects(
    collectLineFootage({ lines: LINES, script: 'x', deps: fakeDeps(() => 0, { vision: 0, max: 99 }), fallback: async () => null, budget: { vision: 0, max: 99 }, log: quiet }),
    /no footage for any line/,
  );
});

test('the opening shot needs 8: a 7 there is only a best-at-6+ spare, a 7 elsewhere is a match', async () => {
  const budget = { vision: 0, max: MAX_VISION_CALLS };
  const r = await collectLineFootage({ lines: LINES, script: 'x', deps: fakeDeps(() => 7, budget), fallback: async () => null, budget, log: quiet });
  assert.equal(MIN_HOOK_SCORE, 8);
  assert.equal(r.shots[0][0].status, 'spare');
  assert.equal(r.shots[1][0].status, 'match');
});

test('vision calls are capped per video; once used up, lines go straight to the fallback', async () => {
  const budget = { vision: 0, max: 4 };
  let fb = 0;
  const r = await collectLineFootage({ lines: LINES, script: 'x', deps: fakeDeps(() => 9, budget), fallback: async (i) => { fb++; return { file: `s${i}`, id: i, start: 0 }; }, budget, log: quiet });
  assert.ok(budget.vision <= 4);
  assert.equal(r.stats.match, 2);
  assert.equal(r.stats.kept, 1, 'the last good shot runs on before any scenery');
  assert.equal(fb, 0);
});

test('a long line takes two different clips', async () => {
  const budget = { vision: 0, max: MAX_VISION_CALLS };
  const lines = [{ ...LINES[0], seconds: 6, split: 3.1 }];
  const r = await collectLineFootage({ lines, script: 'x', deps: fakeDeps(() => 9, budget), budget, log: quiet });
  assert.equal(r.shots[0].length, 2);
  assert.notEqual(r.shots[0][0].id, r.shots[0][1].id);
  assert.equal(r.shots[0][0].seconds, 3.1);
  assert.equal(Math.round(r.shots[0][1].seconds * 10) / 10, 2.9);
});

test('findLineClip: clips used by earlier Shorts or unfit tags are never offered', async () => {
  const taken = new Set(['1']);
  assert.equal(isUsableHit(hit(1), 3, taken), false);
  assert.equal(isUsableHit(hit(2, { tags: 'cartoon, man' }), 3), false);
  assert.equal(isUsableHit(hit(8, { tags: 'statue, sculpture, nude sculpture, garden' }), 3), false, 'no nude statues');
  assert.equal(isUsableHit(hit(3, { duration: 3 }), 3), false);
  assert.equal(isUsableHit(hit(4), 3), true);
  assert.equal(isUsableHit(hit(5, { videos: { small: { url: 'u', width: 1280, height: 720 } } }), 3), false, 'too small for a vertical crop');
  assert.equal(pickFile(hit(6, { videos: { large: { url: 'L', width: 3840, height: 2160, size: 200e6 }, medium: { url: 'M', width: 1920, height: 1080 } } })).url, 'M', 'a huge 4K file is skipped for the 1080p one');
  const budget = { vision: 0, max: 10 };
  const r = await findLineClip(LINES[0], { seconds: 3, script: 'x', taken: new Set(), budget, deps: fakeDeps(() => 9, budget), log: quiet });
  assert.equal(r.status, 'match');
});

test('AI reply parsing: picks below 6 are dropped; review problems map to lines', () => {
  const hits = [hit(1), hit(2), hit(3)];
  assert.deepEqual(parsePicks({ picks: [{ number: 2, score: 5 }, { number: 3, score: 8 }, { number: 9, score: 9 }, { number: 1, score: 7 }] }, hits).map((h) => h.id), [3, 1]);
  assert.deepEqual(parsePicks(null, hits), []);
  assert.deepEqual([...parseProblems({ problems: [{ frame: 2, problem: 'a car' }, { frame: 99, problem: 'x' }] }, 3)], [[1, 'a car']]);
  const starts = momentStarts(20, 3.4);
  assert.deepEqual(starts, [0, 5.47, 10.93, 16.4]);
  assert.equal(momentOptions(starts).length, 12);
  assert.deepEqual(momentOptions(starts)[5], { start: 5.47, focusX: 0.5, c: 1, row: 1 });
});

// ---------------------------------------------------------------- search cache
test('cachedSearch: caches normalized query for 24 h without hitting Pixabay again', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'everstoke-search-'));
  try {
    let fetched = 0;
    const fetchImpl = async () => { fetched++; return { ok: true, json: async () => ({ hits: [hit(7)] }), headers: { get: () => '99' } }; };
    assert.equal((await cachedSearch('Roman Bust', { key: 'k', dir, fetchImpl }))[0].id, 7);
    assert.equal((await cachedSearch('  roman   bust ', { key: 'k', dir, fetchImpl }))[0].id, 7, 'cached: normalized query served from disk');
    assert.equal(fetched, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- render helpers
test('splitPoint: lines over 5 s split at the word nearest the middle, 2 s or more each side', () => {
  const w = (s) => ({ s, d: 0.3 });
  assert.equal(splitPoint([w(0), w(1), w(2), w(3.1), w(4.2), w(5.3)], 6), 3.1);
  assert.equal(splitPoint([w(0), w(1), w(2), w(3)], 4.5), null, 'short line: one clip');
  assert.equal(splitPoint([w(0), w(0.5), w(5.5), w(5.8)], 6.2), null, 'no word boundary leaves 2 s on both sides');
});

test('perLineDuration: 0.45 s after the last word, never under 1.8 s; a one-take voice keeps its length', () => {
  assert.equal(perLineDuration({ words: [{ s: 0.1, d: 0.4 }, { s: 2.0, d: 0.5 }] }), 3);
  assert.equal(perLineDuration({ words: [{ s: 0, d: 0.5 }] }), 1.8);
  assert.equal(perLineDuration({ duration: 2.71 }), 2.8);
  assert.equal(perLineDuration(null), 3);
});

test('hard cuts only on the per-line path: classic segments and the Instagram cut keep their fades', () => {
  const classic = buildShortSegmentFilter({ index: 0, dur: 4, assFile: 'a.ass' });
  assert.match(classic, /fade=t=in:st=0:d=0\.4/);
  assert.match(classic, /fade=t=out/);
  const cut = buildShortSegmentFilter({ index: 0, dur: 4, assFile: 'a.ass', cut: true });
  assert.doesNotMatch(cut, /fade=/);
  assert.doesNotMatch(cut, /,\[bv\]/);
  assert.match(buildIgSegmentFilter({ index: 1, dur: 3, assFile: 'a.ass' }), /fade=t=out/);
  const igCut = buildIgSegmentFilter({ index: 1, dur: 3, assFile: 'a.ass', cut: true });
  assert.doesNotMatch(igCut, /fade=/);
  assert.doesNotMatch(igCut, /,\[bv\]/);
});

test('Instagram cut: on the per-line path it plays the same per-line shots', () => {
  const shots = [{ file: 'a' }, { file: 'b' }, { file: 'c' }, { file: 'd' }];
  assert.deepEqual(planIgShots(shots, []), shots);
});

test('cropFilter: the chosen vertical window, clamped inside the frame', () => {
  assert.equal(cropFilter(0.2), "crop='min(iw,ih*9/16)':'min(ih,iw*16/9)':'max(0,min(iw-ow,iw*0.2-ow/2))':'(ih-oh)/2'");
  assert.match(cropFilter(undefined), /iw\*0\.5-ow/);
  assert.match(cropFilter(7), /iw\*1-ow/);
});

// ---------------------------------------------------------------- Gemini quota (12-10)
// The free tier allows 20 requests a day per flash model; two dry runs used
// them all up and every later look came back 429 on all four models.
const quietLog = () => {};
test('vision models: best -> normal -> flash-lite fallback order', () => {
  assert.equal(LINE_VISION_MODELS[0], 'gemini-3-flash-preview');
  assert.ok(LINE_VISION_MODELS.includes('gemini-flash-lite-latest'));
  assert.ok(LINE_VISION_MODELS.includes('gemini-3.8-flash'));
});

test('makeAskVision: a model out of quota is dropped after two 429s and never asked again', async () => {
  const asked = [];
  const geminiJson = async (prompt, { models, onRequest }) => {
    asked.push([...models]);
    for (const m of models) {
      onRequest(m);
      if (m === 'b') return { ok: true, parsed: { pick: 1 }, model: 'b', errors: models.filter((x) => x !== 'b').map((x) => `${x}: HTTP 429`) };
    }
    return { ok: false, errors: models.map((m) => `${m}: HTTP 429`) };
  };
  const budget = { vision: 0, max: 48, requests: 0 };
  const ask = makeAskVision({ geminiJson, models: ['a', 'b'], budget, waitMs: 0, spacingMs: 0, log: quietLog });
  for (let i = 0; i < 4; i++) assert.deepEqual(await ask('p', []), { pick: 1 });
  assert.deepEqual(asked.slice(0, 2), [['a', 'b'], ['a', 'b']]);
  assert.deepEqual(asked.slice(2), [['b'], ['b']], '"a" is skipped once it hit its daily cap twice');
  assert.equal(budget.requests, 6);

  // Timeout errors also count toward dropping stalled models after two strikes.
  const askedTimeout = [];
  const timeoutBudget = { vision: 0, max: 48, requests: 0 };
  const askTimeout = makeAskVision({
    geminiJson: async (_prompt, { models, onRequest }) => {
      askedTimeout.push([...models]);
      for (const m of models) {
        onRequest(m);
        if (m === 'b') {
          return {
            ok: true,
            parsed: { pick: 2 },
            model: 'b',
            errors: models.filter((x) => x !== 'b').map((x) => `${x}: aborted due to timeout`),
          };
        }
      }
      return { ok: false, errors: models.map((m) => `${m}: aborted due to timeout`) };
    },
    models: ['a', 'b'],
    budget: timeoutBudget,
    waitMs: 0,
    spacingMs: 0,
    log: quietLog,
  });
  for (let i = 0; i < 4; i++) assert.deepEqual(await askTimeout('p', []), { pick: 2 });
  assert.deepEqual(askedTimeout.slice(0, 2), [['a', 'b'], ['a', 'b']]);
  assert.deepEqual(askedTimeout.slice(2), [['b'], ['b']], '"a" is skipped once it timed out twice');
});

test('makeAskVision: every model out of quota -> budget.down, no more requests, no waits', async () => {
  let calls = 0;
  const geminiJson = async (prompt, { models, onRequest }) => { calls++; models.forEach(onRequest); return { ok: false, errors: models.map((m) => `${m}: HTTP 429`) }; };
  const budget = { vision: 0, max: 48, requests: 0 };
  const logs = [];
  const ask = makeAskVision({ geminiJson, models: ['a', 'b'], budget, waitMs: 60000, spacingMs: 0, log: (m) => logs.push(m) });
  const t0 = Date.now();
  assert.equal(await ask('p', []), null);
  assert.equal(await ask('p', []), null);
  assert.ok(Date.now() - t0 < 5000, 'no 60 s wait on a quota error');
  assert.equal(calls, 2);
  assert.match(budget.down, /out of quota/);
  assert.equal(logs.filter((m) => /vision check unavailable/.test(m)).length, 1, 'logged once');
});

test('vision down: the picker skips its searches and the line goes straight to the fallback', async () => {
  const budget = { vision: 0, max: 48, down: 'every vision model is out of quota (HTTP 429)' };
  const calls = { search: 0, suggest: 0 };
  const r = await collectLineFootage({
    lines: LINES, script: 'x', deps: fakeDeps(() => 9, budget, calls), budget, log: quiet,
    fallback: async (i) => ({ file: `s${i}`, id: 500 + i, start: 0 }),
  });
  assert.equal(calls.search, 0, 'no Pixabay searches spent on clips nobody can check');
  assert.equal(r.stats.fallback, 3);
  assert.equal(r.stats.kept, 0);
});

test('fallback order (12-10): the opening borrows the BEST later match, never mood scenery while one exists', async () => {
  const budget = { vision: 0, max: MAX_VISION_CALLS };
  let fb = 0;
  const scores = new Map([[LINES[0], 2], [LINES[1], 7], [LINES[2], 9]]);
  const r = await collectLineFootage({ lines: LINES, script: 'x', deps: fakeDeps((l) => scores.get(l), budget), fallback: async () => { fb++; return { file: 'mood.mp4', id: 1, start: 0 }; }, budget, log: quiet });
  const [hook, , three] = r.shots.map((s) => s[0]);
  assert.equal(fb, 0);
  assert.equal(hook.status, 'borrowed');
  assert.equal(hook.file, three.file, 'the 9/10 clip, not the 7/10 one');
  assert.equal(r.stats.borrowed, 1);
});

test('fallback order (12-10): a missed line continues a real match once, then scenery (scenery never runs on)', async () => {
  const budget = { vision: 0, max: MAX_VISION_CALLS };
  const lines = [...LINES, { text: 'Rome burned.', visual: 'fire', queries: ['fire'], seconds: 3 }];
  const asked = [];
  const r = await collectLineFootage({
    lines, script: 'x', deps: fakeDeps((l) => (l === lines[0] ? 9 : 2), budget), budget, log: quiet,
    fallback: async (i) => { asked.push(i); return { file: `s${i}`, id: 700 + i, start: 0, duration: 30 }; },
  });
  const st = r.shots.map((s) => s[0].status);
  assert.deepEqual(st, ['match', 'kept', 'fallback', 'fallback']);
  assert.deepEqual(asked, [2, 3]);
  assert.equal(r.shots[1][0].score, null, 'a continued shot carries no score of its own');
});

test('picker rules: stories before 1900 reject modern people and streets on every line', () => {
  assert.match(RULES, /before 1900/);
  assert.match(RULES, /sailors/);
  assert.match(RULES, /sunglasses/);
  assert.match(RULES, /Christian cross/);
  assert.match(reviewPrompt(LINES), /before 1900/);
  assert.match(reviewPrompt(LINES), /anachronistic religious symbols/);
});

test('moment script validator rejects vague pronoun/role titles, cliche hooks, and generic closings while keeping named titles', () => {
  const bad = (patch) => momentScriptProblems({ ...MOMENT, ...patch });
  assert.match(bad({ thumb_headline: 'Why He Wrote On The Frontlines' }).join(), /vague pronoun/);
  assert.match(bad({ thumb_headline: 'The Emperor Who Reminded Himself He Was Nobody' }).join(), /vague pronoun or role/);
  assert.match(bad({ figure: 'Admiral Coligny', subject: 'COLIGNY', thumb_headline: 'How A Defeated General Rose After Total Failure' }).join(), /vague pronoun or role/);
  assert.match(bad({ hook: { ...MOMENT.hook, line: 'Your worst failure is just a setup to rise again.' } }).join(), /cliche/);
  assert.match(bad({ closing: { ...MOMENT.closing, line: 'This French story proves true motivation means you rise after every fall.' } }).join(), /generic summary/);

  // Named-figure titles pass even when containing "His" or referring to others
  assert.deepEqual(bad({ figure: 'Miyamoto Musashi', subject: 'MUSASHI', thumb_headline: 'Musashi Wrote His Last Book In A Cave' }), []);
  assert.deepEqual(bad({ figure: 'Seneca', subject: 'SENECA', thumb_headline: 'Why Was Seneca Exiled To A Remote Island?' }), []);

  const prompt = buildMomentStoryPrompt({
    label: 'EVERSTOKE',
    niche: 'stoicism',
    pillars: 'stoicism',
    themeLine: 'Topic: resilience',
    avoidFigures: ['Marcus Aurelius', 'Seneca'],
  });
  assert.match(prompt, /RECENTLY COVERED FIGURES.*Marcus Aurelius, Seneca/);
  assert.match(prompt, /NEVER hide them behind "He", "She", "They"/);
});
