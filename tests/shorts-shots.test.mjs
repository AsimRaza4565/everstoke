import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planShortShots, sceneryClipCount } from '../lib/shorts-shots.mjs';

// Sections in order: hook, point 1, point 2, point 3, point 4, closing.
const B = { id: 'base' }, S1 = { id: 's1' }, S2 = { id: 's2' }, S3 = { id: 's3' };
const ids = (shots) => shots.map((c) => c.id);

test('a normal Short: opening keeps the topic clip, each later point gets its own shot, closing continues', () => {
  const shots = planShortShots({ sectionCount: 6, baseClip: B, extraClips: [S1, S2, S3] });
  assert.deepEqual(ids(shots), ['base', 'base', 's1', 's2', 's3', 's3']);
});

test('the opening (hook + point 1) is never changed, whatever the scenery clips', () => {
  for (const extraClips of [[], [S1], [null, S2], [S1, S2, S3]]) {
    const shots = planShortShots({ sectionCount: 6, baseClip: B, extraClips });
    assert.equal(shots[0], B, 'hook plays over the topic clip');
    assert.equal(shots[1], B, 'point 1 plays over the topic clip');
  }
});

test('a missing scenery clip keeps the previous shot instead of failing', () => {
  assert.deepEqual(ids(planShortShots({ sectionCount: 6, baseClip: B, extraClips: [S1, null, S3] })), ['base', 'base', 's1', 's1', 's3', 's3']);
  assert.deepEqual(ids(planShortShots({ sectionCount: 6, baseClip: B, extraClips: [null, null, S3] })), ['base', 'base', 'base', 'base', 's3', 's3']);
  assert.deepEqual(ids(planShortShots({ sectionCount: 6, baseClip: B, extraClips: [] })), ['base', 'base', 'base', 'base', 'base', 'base']);
});

test('no shot is used twice in a row as a "new" shot when every scenery clip is found', () => {
  const shots = planShortShots({ sectionCount: 6, baseClip: B, extraClips: [S1, S2, S3] });
  const changed = shots.filter((c, i) => i > 0 && c !== shots[i - 1]);
  assert.deepEqual(changed, [S1, S2, S3], 'three cuts, each to a clip not shown before');
});

test('shorter scripts: a Short with fewer points needs fewer scenery clips', () => {
  assert.equal(sceneryClipCount(6), 3);
  assert.equal(sceneryClipCount(5), 2);
  assert.equal(sceneryClipCount(4), 1);
  assert.equal(sceneryClipCount(3), 0);
  assert.equal(sceneryClipCount(2), 0);
  assert.deepEqual(ids(planShortShots({ sectionCount: 4, baseClip: B, extraClips: [S1] })), ['base', 'base', 's1', 's1']);
  assert.deepEqual(ids(planShortShots({ sectionCount: 3, baseClip: B, extraClips: [] })), ['base', 'base', 'base']);
});
