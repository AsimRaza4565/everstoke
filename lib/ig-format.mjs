// Instagram Reels formatting and outbox eligibility helpers.
// Keeps YouTube-specific suffixes, truncated YT hashtags, music attribution
// URLs (incompetech.com), and oversized landscape documentaries out of IG Reels.

export const MAX_IG_HOST_BYTES = 100 * 1024 * 1024; // temp hosting safety cap (100 MB)
export const DEFAULT_IG_LEAD_MS = 2 * 60 * 60 * 1000; // allow IG slot up to 2h before YT publishAt (22:20 vs 22:35 UTC)

const IG_HANDLES = {
  everstoke: '@everstoke_a5h',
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
} = {}) {
  const skippedIneligible = [];
  const missingVideo = [];
  const deferred = [];
  const ready = [];

  for (const entry of entries) {
    const base = String(entry?.filename || '').split(/[\\/]/).pop();
    if ((!base.endsWith('.json') && !base.endsWith('.fb-done')) || base.endsWith('.done')) continue;
    const stampKey = base.replace(/\.json.*$/, '');
    if (postedSet.has(stampKey)) continue;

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

  return { chosen: ready[0] || null, skippedIneligible, missingVideo, deferred };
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
    if (/^follow\b/i.test(trimmed)) continue; // replaced with one clean IG CTA below
    if (/^(?:#[a-z0-9_]+\s*)+$/i.test(trimmed)) continue; // drop truncated YT hashtag line (e.g. #discipli)
    const fixed = trimmed.replace(/([?!])\.+/g, '$1').replace(/\s+[—–-]\s*$/, '').trim();
    if (!kept.length && cleanTitle && fixed.toLowerCase() === cleanTitle.toLowerCase()) continue;
    kept.push(fixed);
  }

  const body = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const handle = IG_HANDLES[meta.slug];
  const cta = handle
    ? `Follow ${handle} for daily discipline.`
    : 'Follow for daily content.';
  const footer = `${cta}\n\n${defaultHashtags}`.trimEnd();

  const headerAndBody = [cleanTitle, body].filter(Boolean).join('\n\n');
  const maxBodyLen = Math.max(0, 2100 - footer.length - 2);
  const clipped = headerAndBody.length <= maxBodyLen
    ? headerAndBody
    : headerAndBody.slice(0, maxBodyLen).replace(/\s+\S*$/, '').trim();

  return (clipped ? `${clipped}\n\n${footer}` : footer).slice(0, 2100);
}
