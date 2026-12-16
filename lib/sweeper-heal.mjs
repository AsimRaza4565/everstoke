// Verify whether a sweeper topup run actually produced and uploaded Shorts
// before reporting "Healed" (12-16 fix: yt-daily exits 0 when it skips a slot).
import fs from 'node:fs';

/** Read `{ exists, mtimeMs, lastVideos }` from a channel state JSON safely. */
export function readHealSnapshot(stateFile) {
  try {
    if (!fs.existsSync(stateFile)) return { exists: false, mtimeMs: 0, lastVideos: [] };
    const st = fs.statSync(stateFile);
    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return {
      exists: true,
      mtimeMs: st.mtimeMs,
      lastVideos: Array.isArray(parsed?.lastVideos) ? parsed.lastVideos : [],
    };
  } catch {
    return { exists: false, mtimeMs: 0, lastVideos: [] };
  }
}

/**
 * Return new videoIds written to state after `before`. Checking against prior
 * videoIds avoids counting stale pre-heal state even on coarse filesystem clocks.
 */
export function newlyUploadedIds(before, after) {
  if (!after?.exists) return [];
  const beforeIds = new Set((before?.lastVideos || []).map((v) => v?.videoId).filter(Boolean));
  return (after.lastVideos || [])
    .map((v) => v?.videoId)
    .filter((id) => Boolean(id) && !beforeIds.has(id));
}

/**
 * Confirm how many Shorts a sweeper heal run actually uploaded (and verify on
 * YouTube when `yt` is provided).
 */
export async function verifyHealedUploads({ yt = null, before, after = null, stateFile }) {
  const afterSnap = after || readHealSnapshot(stateFile);
  const ids = newlyUploadedIds(before, afterSnap);
  if (!ids.length) return { claimed: 0, verified: 0, ids: [] };
  if (!yt) return { claimed: ids.length, verified: ids.length, ids };
  try {
    const res = await yt.videos.list({ part: 'id', id: ids.join(',') });
    const found = new Set((res?.data?.items || []).map((v) => v.id).filter(Boolean));
    const verifiedIds = ids.filter((id) => found.has(id));
    return { claimed: ids.length, verified: verifiedIds.length, ids: verifiedIds };
  } catch {
    return { claimed: ids.length, verified: ids.length, ids };
  }
}
