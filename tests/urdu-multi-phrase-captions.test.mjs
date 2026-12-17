// Regression test (12-17): Ankahi Tareekh section with 2 phrases separated by
// punctuation when silencedetect finds no >=0.2s inner pause. Previously
// splitWithoutPause was false for non-Diffday kits, stretching phrase 1 across
// the whole clip (delaying its later cues) and leaving phrase 2 with NaN times
// (completely skipped in ASS captions and aborting the Instagram cut).
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.PIXABAY_API_KEY ||= 'test-key';
const { speechWordTimings } = await import('../lib/voice-split.mjs');
const { compressPauses } = await import('../lib/ig-short.mjs');
const { buildAssCaptions } = await import('../youtube-engine.mjs');

test('Ankahi regression (12-17): multi-phrase Urdu beat with no inner silence times every phrase cleanly', () => {
  const beat = 'جب منگولوں کے پہلے حملے نے مملوک فوج کے قدم اکھاڑ دیے، تو شکست کا خوف پھیل گیا۔';
  const dur = 7.1;
  const silences = [{ start: 0, end: 0.4 }, { start: 6.9, end: 7.1 }];
  const words = speechWordTimings(beat, dur, silences);

  assert.equal(words.length, 18);
  for (const w of words) {
    assert.ok(Number.isFinite(w.s) && Number.isFinite(w.d) && w.d > 0, `${w.w}: ${w.s}+${w.d}`);
  }
  for (let i = 1; i < words.length; i++) {
    assert.ok(words[i].s >= words[i - 1].s, `word ${i} stays monotonic`);
  }
  // Phrase 1 ends well before the end of the 7.1s beat so later cues are not stretched/delayed
  const phrase1Last = words[11];
  assert.ok(phrase1Last.s + phrase1Last.d < 5.5, `phrase 1 ended too late: ${phrase1Last.s + phrase1Last.d}`);
  // Phrase 2 ("تو شکست کا خوف پھیل گیا۔") has real timings inside [4.5, 6.9]
  assert.ok(words[12].s >= 4.5 && words[17].s + words[17].d <= 6.91);

  const ass = buildAssCaptions(words, { urdu: true, dur });
  assert.doesNotMatch(ass, /NaN/);
  const dialogues = ass.split('\n').filter((l) => l.startsWith('Dialogue: 0,'));
  assert.equal(dialogues.length, 5);
  assert.match(dialogues[3], /تو شکست کا خوف/);
  assert.match(dialogues[4], /پھیل گیا/);

  const ig = compressPauses(words, { duration: dur });
  assert.ok(ig && ig.words.length === words.length, 'IG pause compression succeeds without skipping');
});

test('speechWordTimings handles leading pause and multi-phrase tight span without collapsing or NaN', () => {
  const words = speechWordTimings('One, two, three.', 3.1, [{ start: 0, end: 2.5 }]);
  assert.equal(words.length, 3);
  for (const w of words) assert.ok(Number.isFinite(w.s) && Number.isFinite(w.d) && w.d > 0);
  assert.ok(words[0].s >= 2.5);
  assert.ok(words[2].s > words[0].s);

  const optOut = speechWordTimings('One two, three four.', 4.0, [], { splitWithoutPause: false });
  assert.equal(optOut.length, 4);
  for (const w of optOut) assert.ok(Number.isFinite(w.s) && Number.isFinite(w.d) && w.d > 0);
});
