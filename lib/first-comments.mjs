// First comments (12-05): YouTube refuses comments on private videos, and every
// upload goes up PRIVATE with a publishAt. So uploads only SAVE the comment text
// (state lastVideos[].comment / deepdiveVideo.comment) and first-comments.mjs
// posts it once the video is public.
// 12-29: lastVideos only holds the most recent run and keeps its upload-time
// publishAt — overwritten runs and Studio reschedules silently skipped videos.
// mergeDueLiveVideos also checks the channel's recent public uploads directly.

export const COMMENT_WINDOW_HOURS = 36; // a video older than this is left alone
export const SHORT_MAX_SECONDS = 62;

/** Parse an ISO-8601 duration like "PT46S" or "PT6M13S" into seconds (0 if invalid). */
export function parseIsoSeconds(iso) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(iso || ''));
  if (!m) return 0;
  return (Number(m[1] || 0) * 86400) + (Number(m[2] || 0) * 3600) + (Number(m[3] || 0) * 60) + Number(m[4] || 0);
}

/** Map videoId -> saved comment text from state.lastVideos / state.deepdiveVideo. */
export function savedCommentsById(state) {
  const out = {};
  for (const v of [...(state?.lastVideos || []), state?.deepdiveVideo].filter(Boolean)) {
    if (v.videoId && v.comment && !out[v.videoId]) out[v.videoId] = v.comment;
  }
  return out;
}

/** Videos whose publish time has passed (within the window) and that carry a saved comment. */
export function dueComments(state, now = new Date()) {
  const videos = [...(state?.lastVideos || []), state?.deepdiveVideo].filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const v of videos) {
    if (!v.videoId || !v.comment || seen.has(v.videoId)) continue;
    const age = now.getTime() - Date.parse(v.publishAt || '');
    if (age >= 0 && age <= COMMENT_WINDOW_HOURS * 3600 * 1000) {
      out.push({ videoId: v.videoId, text: v.comment });
      seen.add(v.videoId);
    }
  }
  return out;
}

/**
 * Merge state-derived due comments with recent live YouTube uploads so videos
 * overwritten in state.lastVideos or rescheduled in Studio still get their
 * first comment. Saved comments always win; fallbackShortComment applies only
 * to Shorts (duration <= 62s) without a saved comment.
 */
export function mergeDueLiveVideos(stateDue = [], liveItems = [], {
  commentById = {},
  fallbackShortComment = '',
  now = new Date(),
  windowHours = COMMENT_WINDOW_HOURS,
} = {}) {
  const out = [];
  const seen = new Set();
  for (const item of stateDue) {
    if (!item?.videoId || !item?.text || seen.has(item.videoId)) continue;
    out.push({ videoId: item.videoId, text: item.text });
    seen.add(item.videoId);
  }
  const maxAgeMs = windowHours * 3600 * 1000;
  for (const v of liveItems || []) {
    const videoId = v?.id;
    if (!videoId || seen.has(videoId)) continue;
    if (v?.status?.privacyStatus !== 'public') continue;
    const pubMs = Date.parse(v?.snippet?.publishedAt || '');
    const age = now.getTime() - pubMs;
    if (!Number.isFinite(pubMs) || age < 0 || age > maxAgeMs) continue;
    const saved = commentById?.[videoId];
    const durSec = parseIsoSeconds(v?.contentDetails?.duration);
    const isShort = durSec > 0 && durSec <= SHORT_MAX_SECONDS;
    const text = saved || (isShort ? fallbackShortComment : '');
    if (!text) continue;
    out.push({ videoId, text });
    seen.add(videoId);
  }
  return out;
}

/** True when the channel itself already commented (a second run must never post twice). */
export function hasOwnComment(threads = []) {
  return threads.some((t) => {
    const own = t?.snippet?.channelId;
    return Boolean(own) && t?.snippet?.topLevelComment?.snippet?.authorChannelId?.value === own;
  });
}
