import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compressPauses, buildKeepAudioFilter, igSection, planIgShots, clipStartOffset, buildIgSegmentFilter } from '../lib/ig-short.mjs';
import { igHandle } from '../lib/ig-format.mjs';
import { buildUrduHeadings, buildAssCaptions } from '../youtube-engine.mjs';

// the Dec 5 hook, roughly: speech, then the long pauses the YouTube cut keeps
const W = [
  { w: 'Why', s: 0.10, d: 0.20 }, { w: 'did', s: 0.32, d: 0.15 }, { w: 'it', s: 0.50, d: 0.10 },
  { w: 'One.', s: 1.40, d: 0.30 },            // 0.80 s pause before
  { w: 'Voluntary', s: 2.55, d: 0.50 },       // 0.85 s pause before
  { w: 'hardship.', s: 3.10, d: 0.50 },
];

test('pauses longer than 0.3 s shrink to 0.3 s; short ones are untouched', () => {
  const r = compressPauses(W);
  assert.equal(r.words.length, W.length);
  for (let i = 0; i < r.words.length - 1; i++) {
    const gap = r.words[i + 1].s - (r.words[i].s + r.words[i].d);
    assert.ok(gap <= 0.31, `gap ${i} is ${gap}`);
  }
  // 'Why'->'did' gap was 0.02 s and stays
  assert.ok(Math.abs((r.words[1].s - r.words[0].s) - 0.22) < 0.02);
  // kept 0.05..3.85 s = 3.80 s; the two pauses (0.80, 0.85 s) lose 0.50 + 0.55 s
  assert.ok(Math.abs(r.duration - 2.75) < 0.03, `duration ${r.duration}`);
});

test('word lengths and order are kept, so caption offsets (capSkip) still line up', () => {
  const r = compressPauses(W);
  r.words.forEach((w, i) => {
    assert.equal(w.w, W[i].w);
    assert.ok(Math.abs(w.d - W[i].d) < 0.02);
  });
});

test('kept spans never run past the audio and cover every word', () => {
  const r = compressPauses(W, { duration: 3.62 });
  assert.ok(r.keep[r.keep.length - 1][1] <= 3.62);
  for (const w of W) assert.ok(r.keep.some(([a, b]) => w.s >= a && w.s < b), `${w.w} kept`);
});

test('no timed words → null (the IG cut is skipped, YouTube unaffected)', () => {
  assert.equal(compressPauses([]), null);
  assert.equal(compressPauses(null), null);
  assert.equal(compressPauses([{ w: 'x', s: NaN, d: 1 }]), null);
});

test('audio filter joins every kept span in order', () => {
  const f = buildKeepAudioFilter([[0, 1], [1.5, 2.2]]);
  assert.match(f, /atrim=start=0:end=1,/);
  assert.match(f, /atrim=start=1.5:end=2.2,/);
  assert.match(f, /\[k0\]\[k1\]concat=n=2:v=0:a=1\[out\]$/);
});

test('hook: no kicker and no captions; other sections are the YouTube section unchanged', () => {
  const hook = { text: 'Why?', kicker: 'WATCH TILL THE END', big: 'Why?' };
  const h = igSection(hook, 0);
  assert.equal(h.card.kicker, '');
  assert.equal(h.card.big, 'Why?');
  assert.equal(h.captions, false);
  assert.equal(hook.kicker, 'WATCH TILL THE END', 'the YouTube section object is not modified');
  const p = { text: '1. A. b', num: '1', big: 'A', capSkip: 2 };
  assert.deepEqual(igSection(p, 1), { card: p, captions: true });
});

test('point 1 cuts to the first scenery clip; the YouTube plan is not modified', () => {
  const B = { id: 'b' }, S1 = { id: 's1' }, S2 = { id: 's2' }, S3 = { id: 's3' };
  const yt = [B, B, S1, S2, S3, S3];
  const igShots = planIgShots(yt, [S1, S2, S3]);
  assert.deepEqual(igShots.map((c) => c.id), ['b', 's1', 's1', 's2', 's3', 's3']);
  assert.deepEqual(yt.map((c) => c.id), ['b', 'b', 's1', 's2', 's3', 's3']);
  assert.deepEqual(planIgShots(yt, [null]).map((c) => c.id), yt.map((c) => c.id), 'no scenery clip → same as YouTube');
});

test('a shot used again continues from where it stopped, wrapping inside the clip', () => {
  const clip = { start: 1, duration: 12 };
  assert.equal(clipStartOffset(clip, 0), 1);
  assert.equal(clipStartOffset(clip, 3.5), 4.5);
  assert.ok(clipStartOffset(clip, 30) < 12);
});

test('IG segment filter: no fade from black, hook pushes in, captions + voice wired', () => {
  const hook = buildIgSegmentFilter({ index: 0, dur: 3.2, assFile: 'b/ig-cap-0.ass' });
  const pt = buildIgSegmentFilter({ index: 1, dur: 5, assFile: 'b/ig-cap-1.ass' });
  for (const f of [hook, pt]) {
    assert.doesNotMatch(f, /fade=t=in/);
    assert.match(f, /\[v\];\[2:a\]apad,atrim=0:/);
  }
  assert.match(hook, /zoompan=/);
  assert.doesNotMatch(pt, /zoompan=/);
  assert.match(pt, /ass=b\/ig-cap-1\.ass/);
});

test('only channels with an Instagram account get the IG cut', () => {
  assert.equal(igHandle('everstoke'), '@everstoke_a5h');
  assert.equal(igHandle('ankahi-tareekh'), '@ankahi_tareekh_a5h');
  assert.equal(igHandle('diffday'), '');
});

test('Urdu IG hook strips kicker, falls back to thumbHeadlineUr, and renders frame 0 without fade-in', () => {
  const hook = { text: 'یہ وہ لمحہ تھا', kicker: 'AAKHIR TAK DEKHEIN', big: 'Yeh woh lamha tha', ur: { kicker: 'آخر تک دیکھیں', big: '' } };
  const h = igSection(hook, 0, { fallbackUrHook: 'بغداد کی گمشدہ کتاب' });
  assert.equal(h.card.ur.kicker, '');
  assert.equal(h.card.ur.big, 'بغداد کی گمشدہ کتاب');
  assert.equal(h.captions, false);
  assert.equal(hook.ur.kicker, 'آخر تک دیکھیں', 'YouTube section object is not mutated');

  // When both screenHookUr and thumbHeadlineUr are empty, captions stay enabled so hook is not blank
  const bare = igSection(hook, 0, { fallbackUrHook: '' });
  assert.equal(bare.card.ur.big, '');
  assert.equal(bare.captions, true);

  // IG hook heading disables pop fade-in so frame 0 has no \fad(180,0); YouTube keeps pop: true
  const igHeadings = buildUrduHeadings(h.card.ur, { accent: '#C9A227' }, { pop: false });
  assert.equal(igHeadings.length, 1);
  assert.equal(igHeadings[0].pop, false);
  const igAss = buildAssCaptions([], { urdu: true, headings: igHeadings, dur: 4 });
  assert.doesNotMatch(igAss, /\\fad\(/);
  assert.match(igAss, /بغداد کی گمشدہ کتاب/);

  const ytBare = buildUrduHeadings(hook.ur, { accent: '#C9A227' }, { pop: true });
  assert.equal(ytBare.length, 1);

  const hookWithScreen = { text: 'یہ وہ لمحہ تھا', ur: { kicker: 'آخر تک دیکھیں', big: 'بغداد کا راز' } };
  const hScreen = igSection(hookWithScreen, 0, { fallbackUrHook: 'fallback' });
  assert.equal(hScreen.card.ur.big, 'بغداد کا راز', 'keeps screenHookUr when present');
  const ytHeadings = buildUrduHeadings(hookWithScreen.ur, { accent: '#C9A227' }, { pop: true });
  assert.equal(ytHeadings.length, 2);
  const ytAss = buildAssCaptions([], { urdu: true, headings: ytHeadings, dur: 4 });
  assert.match(ytAss, /\\fad\(180,0\)/);
});
