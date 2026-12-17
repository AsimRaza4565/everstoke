// 12-16 Ankahi Tareekh frame-0 dramatic hook: conflict-first Urdu prompt,
// exact spoken hook shown large on frame 0 without black fade-in, caption
// duplication, or "WATCH TILL THE END" bait kicker. Scoped to ankahi-tareekh.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { resolveBrand } from '../lib/brand-resolve.mjs';
import { buildUrduShortsPrompt } from '../lib/urdu-script.mjs';
import { igSection } from '../lib/ig-short.mjs';
import {
  buildShortSections,
  buildUrduHeadings,
  buildAssCaptions,
  buildShortSegmentFilter,
} from '../youtube-engine.mjs';

test('frame0Hook is scoped strictly to ankahi-tareekh; other channels are untouched', () => {
  const ank = resolveBrand('ankahi-tareekh');
  assert.equal(ank.frame0Hook, true);
  assert.equal(ank.cardKickers.hookUr, '');
  assert.equal(ank.cardKickers.hook, '');
  assert.equal(ank.cardKickers.closing, '');
  assert.equal(ank.cardKickers.closingUr, '');

  for (const slug of ['everstoke', 'diffday']) {
    const b = resolveBrand(slug);
    assert.equal(b.frame0Hook, undefined, `${slug}.frame0Hook must be unset`);
  }
});

test('Urdu prompt enforces dramatic conflict-first hooks with zero setup', () => {
  const p = buildUrduShortsPrompt({
    brand: resolveBrand('ankahi-tareekh'),
    themeLine: 'Topic: Babur early struggles',
  });
  assert.match(p, /HOOK RULES/);
  assert.match(p, /ZERO setup/);
  assert.match(p, /بابر کو اپنا وطن کس نے چھینا؟/);
  assert.match(p, /BANNED hook openers/);
});

test('Ankahi hook section puts exact hookUr on frame 0 without duplicate captions, bait kicker, or fade-in', () => {
  const ank = resolveBrand('ankahi-tareekh');
  const script = {
    language: 'ur',
    hook: 'Babur ko apna watan kis ne cheena?',
    hookUr: 'بابر کو اپنا وطن کس نے چھینا؟',
    screenHookUr: 'کس نے چھینا؟',
    points: [
      { title: 'Kam Umar Badshah', titleUr: 'کم عمر بادشاہ', line: 'Gyarah saal ki umar mein takht mila.', ur: 'گیارہ سال کی عمر میں تخت ملا۔' },
    ],
    closing: 'Wahi shakhs baad mein Hindustan ka fatih bana.',
    closingUr: 'وہی شخص بعد میں ہندوستان کا فاتح بنا۔',
  };

  const secs = buildShortSections(script, ank);
  assert.equal(secs[0].ur.kicker, '');
  assert.equal(secs[0].ur.big, 'بابر کو اپنا وطن کس نے چھینا؟');
  assert.equal(secs[0].ur.multiline, true);
  assert.equal(secs[0].hideCaptions, true);
  assert.equal(secs[0].noPopFade, true);
  assert.equal(secs[1].hideCaptions, undefined, 'body points keep captions on');
  assert.equal(secs[2].ur.kicker, '', 'closing removes سوچیے kicker so viewers stay until the end');

  // When a brand leaves cardKickers.closingUr unset, backward-compatible default still applies
  const withDefault = buildShortSections(script, { ...ank, cardKickers: { hook: '', hookUr: '' } });
  assert.equal(withDefault[2].ur.kicker, 'سوچیے');

  // Headings split cleanly without \fad(180,0) so frame 0 is immediately readable
  const headings = buildUrduHeadings(secs[0].ur, ank, { pop: !secs[0].noPopFade, shadow: 6 });
  assert.equal(headings.length, 2, 'splits Babur hook into 2 balanced lines');
  assert.equal(headings[0].pop, false);
  const ass = buildAssCaptions([], { urdu: true, headings, dur: 4 });
  assert.doesNotMatch(ass, /\\fad\(/);
  assert.match(ass, /بابر کو اپنا/);
  assert.match(ass, /وطن کس نے چھینا؟/);

  // Video filter skips black fade-in on index 0 when noFadeIn is true; default keeps fade-in
  const ankFilter = buildShortSegmentFilter({ index: 0, dur: 4, assFile: 'a.ass', noFadeIn: true });
  assert.doesNotMatch(ankFilter, /fade=t=in/);
  assert.match(ankFilter, /fade=t=out/);
  const defaultFilter = buildShortSegmentFilter({ index: 0, dur: 4, assFile: 'a.ass' });
  assert.match(defaultFilter, /fade=t=in:st=0:d=0\.4/);

  // IG cut keeps captions off on the hook (heading already shows it) and skips kicker
  const igHook = igSection(secs[0], 0);
  assert.equal(igHook.captions, false);
  assert.equal(igHook.card.ur.big, 'بابر کو اپنا وطن کس نے چھینا؟');
});
