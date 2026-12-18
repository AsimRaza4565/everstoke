import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDocDay, docDaysOf, isShortDay, nextDocSlot } from '../lib/doc-days.mjs';

test('docDaysOf: docDays array wins, docDay single falls back, neither means no docs', () => {
  assert.deepEqual(docDaysOf({ docDays: ['Tue', 'Fri'], docDay: 'Tue' }), ['Tue', 'Fri']);
  assert.deepEqual(docDaysOf({ docDay: 'Tue' }), ['Tue']);
  assert.deepEqual(docDaysOf({}), []);
  assert.deepEqual(docDaysOf({ docDays: [] }), []);
});

test('isDocDay matches UTC weekday names against the kit', () => {
  const tue = new Date('2026-10-20T12:00:00Z'); // a Tuesday
  const wed = new Date('2026-10-21T12:00:00Z');
  assert.equal(isDocDay({ docDays: ['Tue', 'Fri'] }, tue), true);
  assert.equal(isDocDay({ docDays: ['Tue', 'Fri'] }, wed), false);
  assert.equal(isDocDay({ docDay: 'Tue' }, tue), true, 'legacy single docDay keeps working');
  assert.equal(isDocDay({ docDay: 'Tue' }, wed), false);
  assert.equal(isDocDay({}, tue), false, 'no doc day configured = docs never scheduled here');
});

// 12-08 (diffday Mon-Fri): shortDays gate the generated Shorts lane
test('isShortDay: kit shortDays decide; no shortDays means every day', () => {
  const fri = new Date('2026-12-11T12:00:00Z');
  const sat = new Date('2026-12-12T12:00:00Z');
  const weekdays = { shortDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] };
  assert.equal(isShortDay(weekdays, fri), true);
  assert.equal(isShortDay(weekdays, sat), false);
  assert.equal(isShortDay({}, sat), true, 'kits without shortDays are unchanged');
  assert.equal(isShortDay({ shortDays: [] }, sat), true);
  assert.equal(isShortDay(null, sat), true);
});

test('isShortDay: the live channels keep producing on their usual days', async () => {
  const { resolveBrand } = await import('../lib/brand-resolve.mjs');
  const days = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'].map((d) => new Date(d + 'T12:00:00Z')); // Mon-Sat
  for (const d of days) {
    assert.equal(isShortDay(resolveBrand('everstoke'), d), true, `everstoke ${d.toISOString()}`);
    assert.equal(isShortDay(resolveBrand('ankahi-tareekh'), d), true, `ankahi-tareekh ${d.toISOString()}`);
  }
  const diffday = resolveBrand('diffday');
  assert.equal(isShortDay(diffday, days[4]), true, 'diffday Friday');
  assert.equal(isShortDay(diffday, days[5]), false, 'diffday has no Saturday Short');
});

test('nextDocSlot picks the upcoming weekly Sunday slot for pre-scheduling and Sunday runs', () => {
  const ank = { docDays: ['Sun'], longSlot: '15:00' };
  assert.equal(nextDocSlot(ank, new Date('2026-12-18T08:00:00Z')), '2026-12-20T15:00:00Z', 'Friday pre-schedules Sunday');
  assert.equal(nextDocSlot(ank, new Date('2026-12-20T01:07:00Z')), '2026-12-20T15:00:00Z', 'Sunday morning picks today');
  assert.equal(nextDocSlot(ank, new Date('2026-12-20T14:40:00Z')), '2026-12-27T15:00:00Z', 'within 35m moves to next Sunday');
});
