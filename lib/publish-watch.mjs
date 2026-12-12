// Publish watch (12-10, owner go): after each slot, tell Slack whether every
// video really went public, and flag slots that got no video at all.
// Pure logic here (unit-tested in tests/publish-watch.test.mjs); the YouTube
// calls and Slack posts live in publish-watch.mjs.
//
// Each message is sent once: yt-mcp/slack-notified.json remembers what was
// already said (key -> ISO time sent), pruned after NOTIFIED_KEEP_DAYS.
import { isShortDay, isDocDay } from './doc-days.mjs';

export const GRACE_MIN = 10;          // YouTube needs a moment to flip a video public
export const LOOKBACK_HOURS = 36;     // same window as first comments
export const NOTIFIED_KEEP_DAYS = 14;

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

/** The UTC day of a video's slot ("2026-12-10T22:35:00Z" -> "2026-12-10"). */
const slotDay = (v) => String(v?.publishAt || '').slice(0, 10);

/**
 * Scheduled videos whose slot passed (by GRACE_MIN) within the lookback window.
 * The paused day itself (state.pausedUntil) is skipped: the owner switched the
 * channel off, e.g. after deleting that day's video, so silence is expected.
 * A pause set for a LATER day does not hide earlier videos (12-12: pausedUntil
 * 12-11 had also silenced the 12-10 Short the owner swapped in by hand). Each
 * due video carries `inPause`: the pause covers its day.
 */
export function dueVideos(state, now = new Date()) {
  const pausedUntil = state?.pausedUntil || '';
  const inPause = (v) => Boolean(pausedUntil && pausedUntil >= slotDay(v));
  const list = [
    ...(state?.lastVideos || []).map((v) => ({ ...v, kind: 'Short', inPause: inPause(v) })),
    ...(state?.deepdiveVideo ? [{ ...state.deepdiveVideo, kind: 'Documentary', inPause: inPause(state.deepdiveVideo) }] : []),
  ];
  const seen = new Set();
  return list.filter((v) => {
    if (!v || !v.videoId || seen.has(v.videoId)) return false;
    const age = now.getTime() - Date.parse(v.publishAt || '');
    if (!(age >= GRACE_MIN * MIN && age <= LOOKBACK_HOURS * HOUR)) return false;
    if (pausedUntil && pausedUntil === slotDay(v)) return false;
    seen.add(v.videoId);
    return true;
  });
}

/**
 * What to say about each due video, given its YouTube privacy status
 * ('public' | 'private' | 'unlisted' | undefined = not found).
 * A video that is gone from YouTube on a day the pause covers was removed by
 * the owner (video.inPause, see dueVideos) — not news; a video that exists is
 * always reported.
 * Returns [{ type: 'published'|'missed', key, video, status, late }].
 */
export function videoEvents(videos, statuses, notified = {}) {
  const out = [];
  for (const v of videos) {
    const status = statuses[v.videoId] || 'missing';
    const pubKey = `published:${v.videoId}`;
    const missKey = `missed:${v.videoId}`;
    if (status === 'public') {
      if (!notified[pubKey]) out.push({ type: 'published', key: pubKey, video: v, status, late: Boolean(notified[missKey]) });
    } else if (!notified[missKey]) {
      if (status === 'missing' && v.inPause) continue;
      out.push({ type: 'missed', key: missKey, video: v, status });
    }
  }
  return out;
}

function slotAt(day, hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h, m, 0));
}

/**
 * Slots in the last 24h (past their grace) that should have had a video and
 * have none. Mirrors the engines' rules: Sunday is the network-wide Shorts
 * break, kit shortDays/docDays gate the rest, pausedUntil pauses everything.
 * A video counts for a slot when its publishAt is within 90 min of it.
 * Returns [{ key, kind, slot }].
 */
export function missingSlots({ slug, kit, state, now = new Date(), notified = {} }) {
  const out = [];
  const shortTimes = [
    ...(state?.lastVideos || []).filter((v) => v && v.videoId).map((v) => Date.parse(v.publishAt)),
    ...(state?.titleHistory || []).map((t) => Date.parse(t?.at)),
  ].filter(Number.isFinite);
  const docTimes = state?.deepdiveVideo?.videoId ? [Date.parse(state.deepdiveVideo.publishAt)].filter(Number.isFinite) : [];
  const covered = (times, slot) => times.some((t) => Math.abs(t - slot.getTime()) <= 90 * MIN);

  for (const back of [1, 0]) {
    const day = new Date(now.getTime() - back * 24 * HOUR);
    const dayStr = day.toISOString().slice(0, 10);
    if ((state?.pausedUntil || '') >= dayStr) continue;
    const wanted = [];
    if (day.getUTCDay() !== 0 && isShortDay(kit, day)) {
      for (const hhmm of kit?.slots || []) wanted.push({ kind: 'Short', hhmm, times: shortTimes });
    }
    if (kit?.longSlot && isDocDay(kit, day)) wanted.push({ kind: 'Documentary', hhmm: kit.longSlot, times: docTimes });
    for (const w of wanted) {
      const slot = slotAt(day, w.hhmm);
      if (!slot) continue;
      const age = now.getTime() - slot.getTime();
      if (age < GRACE_MIN * MIN || age > 24 * HOUR) continue;
      const key = `noslot:${slug}:${w.kind}:${slot.toISOString()}`;
      if (notified[key] || covered(w.times, slot)) continue;
      out.push({ key, kind: w.kind, slot: slot.toISOString() });
    }
  }
  return out;
}

/** Drop remembered messages older than NOTIFIED_KEEP_DAYS. */
export function pruneNotified(notified = {}, now = new Date()) {
  const keep = {};
  for (const [k, at] of Object.entries(notified)) {
    const t = Date.parse(at);
    if (Number.isFinite(t) && now.getTime() - t <= NOTIFIED_KEEP_DAYS * 24 * HOUR) keep[k] = at;
  }
  return keep;
}
