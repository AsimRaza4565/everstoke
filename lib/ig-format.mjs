// Instagram Reels formatting and outbox eligibility helpers.
// Keeps YouTube-specific suffixes, truncated YT hashtags, music attribution
// URLs (incompetech.com), and oversized landscape documentaries out of IG Reels.

export const MAX_IG_HOST_BYTES = 100 * 1024 * 1024; // temp hosting safety cap (100 MB)
export const DEFAULT_IG_LEAD_MS = 2 * 60 * 60 * 1000; // allow IG slot up to 2h before YT publishAt (22:20 vs 22:35 UTC)
export const ANKAHI_FALLBACK_THUMB_OFFSET_MS = 1500; // skip 0.4s black fade-in on pre-IG-cut Ankahi Shorts

const IG_HANDLES = {
  everstoke: '@everstoke_a5h',
  'ankahi-tareekh': '@ankahi_tareekh_a5h',
};

const IG_CTAS = {
  'ankahi-tareekh': (handle) => (handle
    ? `Tareekh ki aur ankahi kahaniyon ke liye ${handle} ko follow karein.`
    : 'Tareekh ki aur ankahi kahaniyon ke liye follow karein.'),
};

/** The channel's Instagram handle, or '' when it has no IG account. */
export function igHandle(slug) {
  return IG_HANDLES[slug] || '';
}

/**
 * Return false for landscape documentary episodes (`ep-*.json` or `kind: 'episode'`)
 * or files too large for public IG Reels hosting.
 */
export function isIgReelEligible({ filename = '', meta = null, fileBytes = null } = {}) {
  const base = String(filename || '').split(/[\\/]/).pop();
  if (base.startsWith('ep-')) return false;
  if (meta && meta.kind === 'episode') return false;
  if (Number.isFinite(fileBytes) && fileBytes > MAX_IG_HOST_BYTES) return false;
  return true;
}

/**
 * Return true when a queued Reel is due for Instagram (already live on YT,
 * within `leadMs` of `publishAt`, or lacking a valid `publishAt`).
 */
export function isReadyForIgSlot(meta = null, nowMs = Date.now(), leadMs = DEFAULT_IG_LEAD_MS) {
  const raw = meta?.publishAt;
  if (!raw) return true;
  const pubMs = Date.parse(raw);
  if (!Number.isFinite(pubMs)) return true;
  return pubMs - nowMs <= leadMs;
}

/**
 * Order outbox candidates chronologically by `publishAt` (falling back to the
 * leading filename timestamp) so overdue Reels always post before newer ones.
 */
export function slotSortTime(meta = null, filename = '') {
  const pubMs = meta?.publishAt ? Date.parse(meta.publishAt) : NaN;
  if (Number.isFinite(pubMs)) return pubMs;
  const stamp = Number.parseInt(String(filename || '').split(/[\\/]/).pop().split('-')[0], 10);
  return Number.isFinite(stamp) ? stamp : Number.MAX_SAFE_INTEGER;
}

/**
 * Pick the next eligible, ready-to-publish Reel from outbox candidates while
 * deferring future-scheduled YouTube Shorts that are not yet within `leadMs`.
 */
export function selectNextIgSlot(entries = [], postedSet = new Set(), {
  nowMs = Date.now(),
  leadMs = DEFAULT_IG_LEAD_MS,
  force = false,
  skipTitles = [], // 12-10: titles the owner removed (e.g. the YouTube video was deleted) — never posted
  // TEMP (ankahi-backfill, 2026-12-14): remove once Ankahi's 7 pre-IG Shorts finish draining
  newest = false,
} = {}) {
  const skip = new Set((skipTitles || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean));
  const skippedTitle = [];
  const skippedIneligible = [];
  const missingVideo = [];
  const deferred = [];
  const ready = [];

  for (const entry of entries) {
    const base = String(entry?.filename || '').split(/[\\/]/).pop();
    if ((!base.endsWith('.json') && !base.endsWith('.fb-done')) || base.endsWith('.done')) continue;
    const stampKey = base.replace(/\.json.*$/, '');
    if (postedSet.has(stampKey)) continue;
    if (skip.size && skip.has(String(entry?.meta?.title || '').trim().toLowerCase())) {
      skippedTitle.push({ filename: base, stampKey });
      continue;
    }

    if (!isIgReelEligible({ filename: base, meta: entry.meta, fileBytes: entry.fileBytes })) {
      skippedIneligible.push(base);
      continue;
    }
    if (!entry.videoExists) {
      missingVideo.push(base);
      continue;
    }
    if (!force && !isReadyForIgSlot(entry.meta, nowMs, leadMs)) {
      deferred.push({ filename: base, publishAt: entry.meta?.publishAt || null });
      continue;
    }
    ready.push({ ...entry, filename: base, stampKey });
  }

  ready.sort((a, b) => {
    const diff = slotSortTime(a.meta, a.filename) - slotSortTime(b.meta, b.filename);
    return diff !== 0 ? diff : a.filename.localeCompare(b.filename);
  });

  // TEMP (ankahi-backfill, 2026-12-14): when `newest` is true, pick latest due reel (remove after backfill)
  const chosen = ready.length ? (newest ? ready[ready.length - 1] : ready[0]) : null;
  return { chosen, skippedIneligible, missingVideo, deferred, skippedTitle };
}

/**
 * TEMP (ankahi-backfill, 2026-12-14): Route `ankahi-tareekh` across two daily IG slots
 * 12h apart until its 7 pre-IG Shorts (Dec 7-14) finish draining:
 *   - 03:05 UTC (8:05 AM PKT, window 02:00-08:59 UTC): post 1 old backlog Short (`newest: false`)
 *   - 15:05 UTC (8:05 PM PKT, window 13:00-19:59 UTC): post today's new Short (`newest: true`)
 *   - Other UTC hours (e.g. Everstoke's 22:20 UTC slot): skip unless `force` is true
 * Remove this function and its call in `ig-crosspost.mjs` once the 7-reel backlog finishes.
 */
export function ankahiBackfillSlotPolicy(slug, { nowMs = Date.now(), force = false } = {}) {
  if (slug !== 'ankahi-tareekh') return { skip: false, newest: false };
  const utcHour = new Date(nowMs).getUTCHours();
  if (utcHour >= 13 && utcHour <= 19) return { skip: false, newest: true };
  if (utcHour >= 2 && utcHour <= 8) return { skip: false, newest: false };
  return { skip: !force, newest: false };
}

/**
 * Build a clean Instagram Reels caption from outbox metadata, stripping
 * YouTube pipe suffixes, truncated `#...` fragments, external music URLs,
 * and duplicate CTA lines.
 */
export function buildIgCaption(meta = {}, defaultHashtags = '#motivation #mindset #success') {
  const cleanTitle = String(meta.title || '')
    .replace(/\s*\|\s*[^|]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  const rawLines = String(meta.description || '').split(/\r?\n/);
  const kept = [];
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (/^🎵/.test(trimmed)) continue; // drop YouTube CC-BY incompetech.com URL line
    if (/^follow\b/i.test(trimmed) || /\bko follow karein\.?$/i.test(trimmed)) continue; // replaced with one clean IG CTA below
    if (/^(?:#[a-z0-9_]+\s*)+$/i.test(trimmed)) continue; // drop truncated YT hashtag line (e.g. #discipli)
    const fixed = trimmed.replace(/([?!])\.+/g, '$1').replace(/\s+[—–-]\s*$/, '').trim();
    if (!kept.length && cleanTitle && fixed.toLowerCase() === cleanTitle.toLowerCase()) continue;
    kept.push(fixed);
  }

  const body = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const handle = IG_HANDLES[meta.slug];
  const customCta = IG_CTAS[meta.slug];
  const cta = customCta
    ? customCta(handle)
    : (handle ? `Follow ${handle} for daily discipline.` : 'Follow for daily content.');
  const footer = `${cta}\n\n${defaultHashtags}`.trimEnd();

  const headerAndBody = [cleanTitle, body].filter(Boolean).join('\n\n');
  const maxBodyLen = Math.max(0, 2100 - footer.length - 2);
  const clipped = headerAndBody.length <= maxBodyLen
    ? headerAndBody
    : headerAndBody.slice(0, maxBodyLen).replace(/\s+\S*$/, '').trim();

  return (clipped ? `${clipped}\n\n${footer}` : footer).slice(0, 2100);
}

/**
 * 12-10: reels handed to the IG poster by hand (yt-mcp/ig-inject.json), e.g. a
 * Short uploaded outside the nightly run. Each entry names a YouTube videoId
 * whose Instagram cut is archived as the Release asset "<videoId>.ig.mp4".
 * Returns the entries still to fetch: not posted yet and not already queued.
 */
export const IG_INJECT_MAX_AGE_MS = 7 * 24 * 3600 * 1000; // older entries are never fetched (the posted list only keeps 12)
export function pendingIgInjects(list = [], postedSet = new Set(), queuedStamps = new Set(), nowMs = Date.now()) {
  return (Array.isArray(list) ? list : []).filter((e) => e && e.stamp && e.videoId && e.title
    && !postedSet.has(String(e.stamp)) && !queuedStamps.has(String(e.stamp))
    && !(Date.parse(e.publishAt) < nowMs - IG_INJECT_MAX_AGE_MS));
}

/**
 * Build the Meta container payload for IG publishing. When posting an Ankahi
 * Reel from the legacy YouTube `.mp4` fallback (no `.ig.mp4` cut), pick a cover
 * frame past the 0.4s black fade-in and headline fade.
 */
export function buildIgMediaPayload({
  slug = '',
  mediaType = 'REELS',
  caption = '',
  videoUrl = null,
  resumable = false,
  usedIgCut = false,
} = {}) {
  const payload = {
    media_type: mediaType,
    ...(resumable ? { upload_type: 'resumable' } : { video_url: videoUrl }),
    caption,
    share_to_feed: true,
  };
  if (slug === 'ankahi-tareekh' && mediaType === 'REELS' && !usedIgCut) {
    payload.thumb_offset = ANKAHI_FALLBACK_THUMB_OFFSET_MS;
  }
  return payload;
}
