// 12-05 TITLE VARIETY — Everstoke's real titles (Nov 2026) as fixtures: the
// word-overlap dup gate let a run of "Marcus' …" template siblings through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { titleAnchor, findShapeRepeat, findDup } from '../lib/dup-gate.mjs';
import { languageFields } from '../lib/brand-resolve.mjs';

test('titleAnchor finds the leading subject, skipping openers and possessives', () => {
  assert.equal(titleAnchor("Marcus' Comeback Code | Discipline & Stoicism"), 'marcus');
  assert.equal(titleAnchor("Marcus Aurelius' Rule For Pain | Discipline & Stoicism"), 'marcus');
  assert.equal(titleAnchor("Samurai's Code | Discipline & Stoicism"), 'samurai');
  assert.equal(titleAnchor('Do This Dopamine Detox | Discipline & Stoicism'), 'dopamine');
  assert.equal(titleAnchor('Why Discipline Beats Motivation'), 'discipline');
  assert.equal(titleAnchor('The Hardest Thing Is Starting'), 'hardest');
  assert.equal(titleAnchor(''), '');
});

test('template siblings the word gate misses are caught by the shape gate', () => {
  const recent = ["Marcus' Kindness Code | Discipline & Stoicism", 'Samurai Discipline Daily | Discipline & Stoicism'];
  assert.equal(findDup("Marcus' Morning Cure | Discipline & Stoicism", recent), null);
  assert.equal(findShapeRepeat("Marcus' Morning Cure", recent), recent[0]);
  assert.equal(findShapeRepeat("Samurai's Code", recent), recent[1]);
});

test('a fresh subject passes, and only the last `window` titles count', () => {
  const recent = ['Rise After Failure', 'Stoic Discipline Daily', 'How Stoics Turn Pain Into Power', 'Mental Toughness Hack', 'Bushido Rule For Devastating Failure', 'Iron Will Routine', "Marcus' Rebirth Code"];
  assert.equal(findShapeRepeat('What Seneca Did When He Felt Lazy', recent), null);
  assert.equal(findShapeRepeat("Marcus' Focus Reboot", recent), null); // 7th back, outside window 6
  assert.equal(findShapeRepeat("Marcus' Focus Reboot", recent, { window: 7 }), recent[6]);
});

test('kit title switches pass through only when set (false is kept)', () => {
  assert.deepEqual(languageFields({ titleSuffix: false, titleVariety: true }), { titleSuffix: false, titleVariety: true });
  assert.deepEqual(languageFields({ niche: 'x' }), {});
});
