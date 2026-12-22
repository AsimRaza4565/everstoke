// Slot scheduling helper — shared semantics with yt-daily's nextSlotISO
// (private today; this lib copy is what the clips lane (#98) uses so the
// publisher schedules at the channel's viewer-facing slot times).
// Slots are UTC 'HH:MM'. A slot nearer than 35 minutes — or already past —
// rolls to tomorrow, matching yt-daily's upload guard.

export function nextSlotISO(hhmm, now = new Date()) {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m, 0));
  if (d <= new Date(now.getTime() + 35 * 60 * 1000)) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().replace(/\.\d+Z$/, 'Z');
}

// #37: should a topup/heal run suppress tomorrow's cron? Only when tomorrow's
// slots are actually COVERED by healed reels. The old rule (any produced
// result suppresses the whole day) caused day-on/day-off oscillation: a reel
// landing TODAY covers today — tomorrow's cron must still run — and a
// partial tomorrow-coverage blanked the whole day anyway.
export function shouldSuppressNext(results, slotsCount, tomorrowStr) {
  if (!Array.isArray(results)) return false;
  const tomorrowReels = results.filter(
    (r) => r && r.videoId && String(r.publishAt || '').slice(0, 10) === String(tomorrowStr)
  ).length;
  return Number(slotsCount) > 0 && tomorrowReels >= Number(slotsCount);
}

/**
 * Determine the persisted lastRunDate after a yt-daily Shorts pass.
 * Never advances lastRunDate when zero Shorts uploaded so retries today are not skipped.
 */
export function resolveLastRunDate({ results, slotsCount, today, tomorrowStr, prevLastRunDate = null, topupCount = 0 }) {
  if (topupCount > 0 && shouldSuppressNext(results, slotsCount, tomorrowStr)) {
    return tomorrowStr;
  }
  const anyUploaded = Array.isArray(results) && results.some((r) => r && r.videoId);
  return anyUploaded ? today : (prevLastRunDate || null);
}

const parseIsoDurationSec = (iso) => {
  const m = String(iso || '').match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!m) return 0;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
};

/**
 * Return a matching existing Short (duration <= `maxDurationSec`) whose scheduled
 * `publishAt` or `publishedAt` falls within `maxDiffMs` (default ±2h) of
 * `targetPublishAt`, or null when the slot is still empty.
 */
export function findMatchingShortForSlot(videos = [], targetPublishAt, { maxDiffMs = 2 * 60 * 60 * 1000, maxDurationSec = 62 } = {}) {
  const targetMs = Date.parse(targetPublishAt || '');
  if (!Number.isFinite(targetMs)) return null;
  for (const v of videos || []) {
    if (!v) continue;
    const dur = Number.isFinite(Number(v.durationSec))
      ? Number(v.durationSec)
      : parseIsoDurationSec(v.contentDetails?.duration);
    if (dur > maxDurationSec) continue;
    const when = v.publishAt || v.status?.publishAt || v.publishedAt || v.snippet?.publishedAt || '';
    const whenMs = Date.parse(when);
    if (!Number.isFinite(whenMs)) continue;
    if (Math.abs(whenMs - targetMs) <= maxDiffMs) {
      return {
        videoId: v.videoId || v.id,
        title: v.title || v.snippet?.title || '',
        publishAt: when,
        privacyStatus: v.privacyStatus || v.status?.privacyStatus || '',
      };
    }
  }
  return null;
}

/**
 * Best-effort fetch of recent channel uploads (including private/scheduled) with
 * `status.publishAt` and duration so yt-daily avoids double-scheduling a slot
 * when git state lagged or a prior run's state push failed. Never throws.
 */
export async function recentUploadSlotVideos(yt, { max = 25 } = {}) {
  try {
    const ch = await yt.channels.list({ part: 'contentDetails', mine: true });
    const up = ch.data.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
    if (!up) return [];
    const pi = await yt.playlistItems.list({ part: 'snippet', maxResults: Math.min(50, Math.max(1, max)), playlistId: up });
    const ids = (pi.data.items || []).map((i) => i.snippet?.resourceId?.videoId).filter(Boolean).slice(0, max);
    if (!ids.length) return [];
    const vr = await yt.videos.list({ part: 'snippet,status,contentDetails', id: ids.join(',') });
    return vr.data.items || [];
  } catch (e) {
    console.log(`  [schedule] live slot check unavailable (${String(e?.message || e).slice(0, 60)}) — using local state`);
    return [];
  }
}
