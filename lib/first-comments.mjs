// First comments (12-05): YouTube refuses comments on private videos, and every
// upload goes up PRIVATE with a publishAt. So uploads only SAVE the comment text
// (state lastVideos[].comment / deepdiveVideo.comment) and first-comments.mjs
// posts it once the video is public. Pure logic here, unit-tested.

export const COMMENT_WINDOW_HOURS = 36; // a video older than this is left alone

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

/** True when the channel itself already commented (a second run must never post twice). */
export function hasOwnComment(threads = []) {
  return threads.some((t) => {
    const own = t?.snippet?.channelId;
    return Boolean(own) && t?.snippet?.topLevelComment?.snippet?.authorChannelId?.value === own;
  });
}
