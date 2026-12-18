import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  cleanIntro, splitBeats, frameSplit, segmentArgs, clipCount, thumbHeadlineFor, balancedLines, fitsNiche,
  findDocDup, buildLongPrompt,
} from '../lib/doc-format.mjs';
import { isDocSafeHit, isMoodCleanHit, tagMatches } from '../youtube-clips.mjs';
import { wrapTextToLines } from '../youtube-engine.mjs';

const sum = (a) => a.reduce((x, y) => x + y, 0);

// ---- opening ----

test('cleanIntro drops announcement sentences and keeps the hook (Nov 22 intro)', () => {
  const out = cleanIntro('Every day we trade deep work for cheap dopamine hits and the cost is our potential. In this episode we expose the hidden mechanisms and give you a Stoic-tested blueprint to regain laser focus.');
  assert.equal(out, 'Every day we trade deep work for cheap dopamine hits and the cost is our potential.');
});

test('cleanIntro drops "Today we" openers (Nov 15 intro)', () => {
  const out = cleanIntro('What if every setback was a secret blueprint for greatness? Today we crack the stoic code that turns collapse into unstoppable momentum.');
  assert.equal(out, 'What if every setback was a secret blueprint for greatness?');
});

test('cleanIntro never returns an empty string', () => {
  assert.equal(cleanIntro('In this episode we explain everything. Today we begin.'), 'In this episode we explain everything. Today we begin.');
  assert.equal(cleanIntro(''), '');
  assert.equal(cleanIntro(null), '');
});

test('cleanIntro leaves a real hook untouched', () => {
  const intro = 'You will check your phone 96 times today, and you will remember none of it. The Stoics saw this trap two thousand years ago.';
  assert.equal(cleanIntro(intro), intro);
});

test('splitBeats yields n consecutive groups covering the whole text', () => {
  const text = 'One sentence here. Two sentence here! Three sentence here? Four sentence here. Five sentence here. Six sentence here.';
  const beats = splitBeats(text, 3);
  assert.equal(beats.length, 3);
  assert.equal(beats.join(' ').replace(/\s+/g, ' ').trim(), text);
  assert.equal(splitBeats(text, 5).length, 5);
  assert.deepEqual(splitBeats('Only one.', 4), ['Only one.']);
});

// ---- clips ----

test('frameSplit: parts are whole frames that sum to the audio length', () => {
  for (const [dur, n] of [[41.3, 4], [10, 1], [8.45, 2], [0.05, 3], [61.7, 4]]) {
    const parts = frameSplit(dur, 30, new Array(n).fill(1));
    assert.equal(parts.length, n);
    // a very short duration still gives every clip at least one frame
    assert.equal(sum(parts), Math.max(n, Math.round(dur * 30)));
    assert.ok(parts.every((p) => Number.isInteger(p) && p >= 1), `every clip gets at least one frame (${dur}s / ${n})`);
  }
});

test('frameSplit: weights give longer clips a larger share', () => {
  assert.deepEqual(frameSplit(30, 30, [3, 1]), [675, 225]);
  const uneven = frameSplit(40, 30, [12, 8]);
  assert.equal(sum(uneven), 1200);
  assert.ok(uneven[0] > uneven[1]);
});

test('clipCount: a cut about every maxLen seconds, capped', () => {
  assert.equal(clipCount(8, 10), 1);
  assert.equal(clipCount(40, 13), 4);
  assert.equal(clipCount(14, 10), 2);
  assert.equal(clipCount(90, 13), 4);
});

test('segmentArgs: n looped clips, exact frame trims, overlay last, audio index n', () => {
  const args = segmentArgs({
    clips: [{ file: 'a.mp4', frames: 300 }, { file: 'b.mp4', frames: 150 }, { file: 'c.mp4', frames: 451 }],
    audio: 'narr.mp3', overlay: 'lt.png', outFile: 'seg.mp4', dur: 26.7,
  });
  const filter = args[args.indexOf('-filter_complex') + 1];
  assert.equal(args.filter((a) => a === '-stream_loop').length, 3, 'every clip is a looped input');
  assert.equal(args[args.indexOf('-i', args.indexOf('c.mp4')) + 1], 'narr.mp3');
  assert.match(filter, /\[0:v\][^;]*trim=end_frame=300,/);
  assert.match(filter, /\[2:v\][^;]*trim=end_frame=451,/);
  assert.match(filter, /concat=n=3:v=1:a=0\[bg\];\[bg\]\[4:v\]overlay=0:0\[v\]$/);
  // two "-map" arguments: the picture label, then the narration audio index
  const secondMap = args.indexOf('-map', args.indexOf('-map') + 1);
  assert.equal(args[secondMap + 1], '3:a');
  assert.ok(args.includes('[v]'));
});

test('segmentArgs: captions are burned in with the brand font directory', () => {
  const args = segmentArgs({ clips: [{ file: 'a.mp4', frames: 300 }], audio: 'narr.mp3', overlay: 'lt.png', assFile: 'work/cap-1.ass', outFile: 'seg.mp4', dur: 10 });
  const filter = args[args.indexOf('-filter_complex') + 1];
  assert.match(filter, /;\[v\]ass=work\/cap-1\.ass:fontsdir=image-tools\/fonts\[vc\]$/);
  assert.equal(args[args.indexOf('-map') + 1], '[vc]');
  const secondMap = args.indexOf('-map', args.indexOf('-map') + 1);
  assert.equal(args[secondMap + 1], '1:a');
});

// ---- thumbnail headline ----

test('thumbHeadlineFor: the model headline wins when it fits three lines', () => {
  const script = { title: 'Why Your Phone Is Killing Your Focus (And How to Reclaim It)', thumb_headline: 'Your Phone Is Killing Focus' };
  assert.equal(thumbHeadlineFor(script, wrapTextToLines), 'Your Phone Is Killing Focus');
});

test('thumbHeadlineFor: a long documentary title is shortened to what fits (Nov 22 thumbnail said "…KILLING YOUR")', () => {
  const out = thumbHeadlineFor({ title: 'Why Your Phone Is Killing Your Focus (And How to Reclaim It)' }, wrapTextToLines);
  assert.ok(wrapTextToLines(out.toUpperCase(), 13).length <= 3, `"${out}" fits`);
  assert.ok(!out.endsWith(' '));
  for (const title of ['What Stoics Know About Failure That You Don\'t', 'How Failure Fuels the Unbreakable Mind', 'The Ancient Blueprint For Unshakeable Self-Discipline']) {
    const h = thumbHeadlineFor({ title }, wrapTextToLines);
    assert.ok(wrapTextToLines(h.toUpperCase(), 13).length <= 3, `"${h}" fits`);
  }
});

test('thumbHeadlineFor: a title that already fits is kept whole', () => {
  assert.equal(thumbHeadlineFor({ title: 'The Stoic Cure For Anxiety' }, wrapTextToLines), 'The Stoic Cure For Anxiety');
  assert.equal(thumbHeadlineFor({}, wrapTextToLines), 'DAILY DISCIPLINE');
});

// ---- thumbnail line breaks ----

test('balancedLines: the Nov 29 headline breaks evenly instead of stranding "YOU" (owner-approved thumbnail)', () => {
  assert.deepEqual(balancedLines('Avoiding Hard Work Destroys You', wrapTextToLines), ['Avoiding', 'Hard Work', 'Destroys You']);
  assert.deepEqual(balancedLines('Why Avoiding Hard Work Is Secretly', wrapTextToLines), ['Why Avoiding', 'Hard Work', 'Is Secretly']);
  assert.deepEqual(balancedLines('The Cost Of Avoiding Hard Work', wrapTextToLines), ['The Cost', 'Of Avoiding', 'Hard Work']);
});

test('balancedLines: same line count as the plain wrap, same words in order, never wider than the line', () => {
  for (const text of ['The Stoic Cure For Anxiety', 'Hard Work', 'Your Phone Is Killing Focus', '5 Principles That Separate You From 99', 'One Two Three Four Five Six Seven Eight', 'Extraordinarily Hard Work', 'A']) {
    const plain = wrapTextToLines(text.toUpperCase(), 13);
    const even = balancedLines(text, wrapTextToLines);
    assert.equal(even.length, plain.length, `"${text}": line count`);
    assert.equal(even.join(' ').toUpperCase(), plain.join(' '), `"${text}": same words, same order`);
    for (const line of even) assert.ok(line.length <= 13 || !line.includes(' '), `"${text}": "${line}" fits`);
  }
  // more than three lines is left to the plain wrap, as before
  const long = 'The Ancient Blueprint For Unshakeable Self-Discipline';
  assert.deepEqual(balancedLines(long, wrapTextToLines), wrapTextToLines(long, 13));
  assert.deepEqual(balancedLines('', wrapTextToLines), []);
  assert.deepEqual(balancedLines('Focus', wrapTextToLines), ['Focus']);
});

test('yt-deepdive renders its thumbnail without the channel label and with evenly broken lines', () => {
  const src = fs.readFileSync(new URL('../yt-deepdive.mjs', import.meta.url), 'utf8');
  const at = src.indexOf('renderYouTubeThumbnail(headline, thumbFrame');
  const call = src.slice(at, at + 260);
  assert.ok(call.includes('label: false'), 'no channel label');
  assert.ok(call.includes('balancedLines('), 'even line breaks');
  assert.ok(!call.includes('eyebrow'), 'the label text is not passed');
});

// ---- topic guard ----

test('fitsNiche rejects off-niche and non-English trend titles', () => {
  for (const t of ['Roblox discipline challenge', 'Powerful morning bhakti song', 'Stoic motivation hindi explained', 'Crypto discipline: holding through the crash', 'सुबह की प्रेरणा', 'محرک صبح', 'Bhojpuri motivation status']) {
    assert.equal(fitsNiche(t), false, t);
  }
  for (const t of ['Marcus Aurelius Morning Routine 🗡️', 'Samurai Discipline Code', 'Why Your Phone Is Killing Your Focus', 'Motivation vs Discipline vs Obsession']) {
    assert.equal(fitsNiche(t), true, t);
  }
});

test('fitsNiche is not tripped by ordinary English a stoic script may use', () => {
  assert.equal(fitsNiche('You are trading your attention for cheap rewards. Write your thoughts in a journal like Marcus Aurelius did.'), true);
  // "Zeno, the founder of Stoicism, shares three lessons" is exactly what a real episode says
  assert.equal(fitsNiche('Zeno, the founder of Stoicism, shares three lessons with his students.'), true);
  assert.equal(fitsNiche('A Silicon Valley founder watched his valuation evaporate.'), false);
  assert.equal(fitsNiche(''), false);
});

// ---- clip tag filters ----

test('isDocSafeHit rejects drink, swimwear and food clips; the Shorts filter is unchanged', () => {
  assert.equal(isDocSafeHit({ tags: 'drink, lime, water, glass, lemon' }), false);
  assert.equal(isDocSafeHit({ tags: 'beach, woman, bikini, summer' }), false);
  assert.equal(isDocSafeHit({ tags: 'food, cooking, kitchen' }), false);
  assert.equal(isDocSafeHit({ tags: 'man, smartphone, night, screen' }), true);
  assert.equal(isDocSafeHit({ tags: 'notebook, desk, writing' }), true);
  // the Shorts lane keeps its existing behavior: a drink clip is not filtered there
  assert.equal(isMoodCleanHit({ tags: 'drink, lime, water, glass, lemon' }), true);
  assert.equal(isMoodCleanHit({ tags: 'food, cooking, kitchen' }), false);
});

test('tagMatches: a search result is on-topic only when its tags contain a key word', () => {
  // real tag strings returned by the stock site for the live test queries
  const phone = { tags: 'phone, smartphone, mobile, portable, screen, digital, communication, texting, business, work' };
  assert.equal(tagMatches(phone, ['phone', 'smartphone', 'texting']), true);
  // "person taking cold shower" returned snow and penguins
  assert.equal(tagMatches({ tags: 'sunrise, horizon, winter, snow, cold, season, winter landscape, landscape' }, ['shower', 'water', 'bath']), false);
  // a rain clip does carry "shower"
  assert.equal(tagMatches({ tags: 'rain, heavy rain, country rain, downpour, cloudburst, raindrop, rainy season, rain shower' }, ['shower', 'water', 'bath']), true);
  // a popular house-and-motorbike clip that surfaces under unrelated searches
  assert.equal(tagMatches({ tags: 'house, stone, street, motorbike, old, person, architecture, building, travel' }, ['phone', 'writing']), false);
  // whole words only; no key words means no match
  assert.equal(tagMatches({ tags: 'keypad, telephone' }, ['phone']), false);
  assert.equal(tagMatches(phone, []), false);
});

// ---- documentary title variety & pre-render dup gate ----

test('findDocDup rejects banned templates, 1-word swaps, and repeated anchors while allowing fresh doc titles', () => {
  const past = [
    "What Stoics Know About Failure That You Don't",
    'Why Your 4 AM Ritual Is Killing Your Focus (Stoic Truth)',
    'Why Marcus Aurelius Called Weakness a Choice',
  ];
  assert.ok(findDocDup("What Stoics Know About Weakness That You Don't", past), 'catches banned template / 1-word swap');
  assert.ok(findDocDup('Why Your Phone Is Killing Your Focus', past), 'catches banned focus template');
  assert.ok(findDocDup('Why Marcus Aurelius Kept A Journal', past), 'catches repeated leading subject within window');
  assert.equal(findDocDup("Seneca's Letter on Wasted Time Still Hits Harder Today", past), null);
});

test('buildLongPrompt injects past doc titles and yt-deepdive checks dupes pre-render without DAILY EPISODES wording', () => {
  const prompt = buildLongPrompt(
    { label: 'Everstoke', niche: 'stoicism', authority: 'Stoicism', niches: ['stoic discipline'] },
    'discipline',
    { recentDocTitles: ['Why Marcus Aurelius Called Weakness a Choice'], bannedTitles: ['Bad Template Title'] },
  );
  assert.match(prompt, /EXISTING DOCUMENTARY TITLES/);
  assert.match(prompt, /Why Marcus Aurelius Called Weakness a Choice/);
  assert.match(prompt, /Bad Template Title/);
  assert.match(prompt, /BANNED repetitive templates/);

  const src = fs.readFileSync(new URL('../yt-deepdive.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /DAILY EPISODES/);
  assert.doesNotMatch(src, /tomorrow, same time/);
  assert.ok(src.indexOf('findDocDup(cand?.title') < src.indexOf('narrate(introText'), 'dup gate runs before TTS/render');
});
