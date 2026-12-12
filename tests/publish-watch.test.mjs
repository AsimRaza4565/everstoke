import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueVideos, videoEvents, missingSlots, pruneNotified } from '../lib/publish-watch.mjs';

const at = (iso) => new Date(iso);

test('dueVideos: slot passed by the grace period, within 36h, Shorts and the documentary', () => {
  const state = {
    lastVideos: [
      { videoId: 'a', publishAt: '2026-12-10T22:35:00Z', title: 'A' },
      { videoId: null, publishAt: '2026-12-10T22:35:00Z', slotError: true },
    ],
    deepdiveVideo: { videoId: 'd', publishAt: '2026-12-08T21:00:00Z', title: 'Old doc' },
  };
  assert.deepEqual(dueVideos(state, at('2026-12-10T22:40:00Z')), [], 'inside the 10-min grace: not yet');
  const due = dueVideos(state, at('2026-12-10T22:50:00Z'));
  assert.deepEqual(due.map((v) => [v.videoId, v.kind]), [['a', 'Short']], 'error slots and old videos are left out');
  const doc = dueVideos({ deepdiveVideo: { videoId: 'd', publishAt: '2026-12-13T15:00:00Z' } }, at('2026-12-13T15:50:00Z'));
  assert.equal(doc[0].kind, 'Documentary');
});

test('dueVideos: a paused day stays quiet (owner deleted the video on purpose)', () => {
  const state = { pausedUntil: '2026-12-10', lastVideos: [{ videoId: 'gone', publishAt: '2026-12-10T13:00:00Z' }] };
  assert.deepEqual(dueVideos(state, at('2026-12-10T13:50:00Z')), []);
  // the day after the pause, videos are checked again
  const next = { pausedUntil: '2026-12-10', lastVideos: [{ videoId: 'v', publishAt: '2026-12-11T13:00:00Z' }] };
  assert.equal(dueVideos(next, at('2026-12-11T13:50:00Z')).length, 1);
});

test('dueVideos: a pause set for a later day does not silence an earlier video (12-12 fix)', () => {
  // Thu 10 Dec, pausedUntil 12-11 ("no Short on 11 Dec"): the 10 Dec Short the owner swapped in still gets its "published"
  const state = { pausedUntil: '2026-12-11', lastVideos: [{ videoId: 'thu', publishAt: '2026-12-10T22:35:00Z' }] };
  const due = dueVideos(state, at('2026-12-10T22:50:00Z'));
  assert.deepEqual(due.map((v) => v.videoId), ['thu']);
  assert.deepEqual(videoEvents(due, { thu: 'public' }, {}).map((e) => [e.type, e.key]), [['published', 'published:thu']]);
});

test('videoEvents: live once, missed once, a late publish after a miss says so', () => {
  const v = [{ videoId: 'a', kind: 'Short', title: 'A', publishAt: '2026-12-10T22:35:00Z' }];
  assert.deepEqual(videoEvents(v, { a: 'public' }, {}).map((e) => [e.type, e.key, e.late]), [['published', 'published:a', false]]);
  assert.deepEqual(videoEvents(v, { a: 'public' }, { 'published:a': 'x' }), []);
  assert.deepEqual(videoEvents(v, { a: 'private' }, {}).map((e) => [e.type, e.status]), [['missed', 'private']]);
  assert.deepEqual(videoEvents(v, {}, {}).map((e) => [e.type, e.status]), [['missed', 'missing']]);
  assert.deepEqual(videoEvents(v, { a: 'private' }, { 'missed:a': 'x' }), [], 'a miss is reported once');
  assert.equal(videoEvents(v, { a: 'public' }, { 'missed:a': 'x' })[0].late, true);
});

test('videoEvents: inside a paused stretch a removed video is not news, one that exists is reported', () => {
  // the owner removed the video and paused the channel for several days
  const state = { pausedUntil: '2026-12-31', lastVideos: [{ videoId: 'gone', publishAt: '2026-12-10T22:35:00Z' }] };
  const due = dueVideos(state, at('2026-12-10T22:50:00Z'));
  assert.deepEqual(videoEvents(due, {}, {}), [], 'removed by the owner: no message');
  assert.deepEqual(videoEvents(due, { gone: 'private' }, {}).map((e) => [e.type, e.status]), [['missed', 'private']], 'still there, not public: reported');
  assert.deepEqual(videoEvents(due, { gone: 'public' }, {}).map((e) => e.type), ['published']);
  // once the pause is over, a removed video is news again
  const later = { ...state, pausedUntil: '2026-12-09' };
  assert.deepEqual(videoEvents(dueVideos(later, at('2026-12-10T22:50:00Z')), {}, {}).map((e) => [e.type, e.status]), [['missed', 'missing']]);
});

const everstoke = { slots: ['22:35'], longSlot: '21:00', shortDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], docDays: ['Sun'] };
const diffday = { slots: ['13:00'], longSlot: null, shortDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], docDays: [] };

test('missingSlots: flags a passed slot with no upload, once', () => {
  // Thu 10 Dec 2026, 13:50 UTC: Diffday's 13:00 slot passed with nothing uploaded
  const now = at('2026-12-10T13:50:00Z');
  const got = missingSlots({ slug: 'diffday', kit: diffday, state: { lastVideos: [] }, now });
  assert.deepEqual(got, [{ key: 'noslot:diffday:Short:2026-12-10T13:00:00.000Z', kind: 'Short', slot: '2026-12-10T13:00:00.000Z' }]);
  assert.deepEqual(missingSlots({ slug: 'diffday', kit: diffday, state: {}, now, notified: { [got[0].key]: 'x' } }), []);
});

test('missingSlots: an upload for the slot (lastVideos or titleHistory) covers it', () => {
  const now = at('2026-12-10T13:50:00Z');
  assert.deepEqual(missingSlots({ slug: 'diffday', kit: diffday, state: { lastVideos: [{ videoId: 'v', publishAt: '2026-12-10T13:00:00Z' }] }, now }), []);
  assert.deepEqual(missingSlots({ slug: 'diffday', kit: diffday, state: { titleHistory: [{ t: 'x', at: '2026-12-10T13:00:00Z' }] }, now }), []);
  // a failed slot marker is NOT an upload
  assert.equal(missingSlots({ slug: 'diffday', kit: diffday, state: { lastVideos: [{ videoId: null, publishAt: '2026-12-10T13:00:00Z', slotError: true }] }, now }).length, 1);
});

test('missingSlots: Sunday break, kit off-days, pause and future slots stay quiet', () => {
  // Sunday 13 Dec: no Shorts anywhere (engine break), but Everstoke's Sunday doc is due at 21:00
  const sun = at('2026-12-13T23:00:00Z');
  const ev = missingSlots({ slug: 'everstoke', kit: everstoke, state: {}, now: sun });
  assert.deepEqual(ev.map((e) => e.kind), ['Documentary']);
  assert.deepEqual(missingSlots({ slug: 'everstoke', kit: everstoke, state: { deepdiveVideo: { videoId: 'd', publishAt: '2026-12-13T21:10:24Z' } }, now: sun }), [], 'a doc near the slot counts');
  // Saturday: Diffday is off
  assert.deepEqual(missingSlots({ slug: 'diffday', kit: diffday, state: {}, now: at('2026-12-12T14:00:00Z') }), []);
  // paused channel
  assert.deepEqual(missingSlots({ slug: 'diffday', kit: diffday, state: { pausedUntil: '2026-12-31' }, now: at('2026-12-10T14:00:00Z') }), []);
  // slot not reached yet today, and yesterday's was covered
  const thu = at('2026-12-10T13:50:00Z');
  const st = { lastVideos: [{ videoId: 'y', publishAt: '2026-12-09T22:35:00Z' }] };
  assert.deepEqual(missingSlots({ slug: 'everstoke', kit: everstoke, state: st, now: thu }), []);
});

test('missingSlots: yesterday\'s missed slot is still caught by a later run (within 24h)', () => {
  // the 22:50 run never happened; the next morning run still reports Wed 22:35
  const got = missingSlots({ slug: 'everstoke', kit: everstoke, state: {}, now: at('2026-12-10T13:50:00Z') });
  assert.deepEqual(got.map((e) => e.slot), ['2026-12-09T22:35:00.000Z']);
});

test('pruneNotified drops notices older than 14 days and junk', () => {
  const now = at('2026-12-20T00:00:00Z');
  const kept = pruneNotified({ 'published:new': '2026-12-19T00:00:00Z', 'published:old': '2026-11-01T00:00:00Z', bad: 'x' }, now);
  assert.deepEqual(Object.keys(kept), ['published:new']);
});
