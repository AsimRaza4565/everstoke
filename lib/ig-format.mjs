// Instagram Reels formatting and outbox eligibility helpers.
// Keeps YouTube-specific suffixes, truncated YT hashtags, music attribution
// URLs (incompetech.com), and oversized landscape documentaries out of IG Reels.
import { OFF_NICHE_TAG_RE } from './niche-guard.mjs';

export const MAX_IG_HOST_BYTES = 100 * 1024 * 1024; // temp hosting safety cap (100 MB)
export const MAX_IG_HASHTAGS = 5; // Instagram hard cap per Reel/post
export const DEFAULT_IG_LEAD_MS = 2 * 60 * 60 * 1000; // allow IG slot up to 2h before YT publishAt (22:20 vs 22:35 UTC)
export const ANKAHI_FALLBACK_THUMB_OFFSET_MS = 1500; // skip 0.4s black fade-in on pre-IG-cut Ankahi Shorts
const YT_THUMB_ORDER = ['maxres', 'standard', 'high', 'medium', 'default'];

const EVERSTOKE_PREFERRED_CORE_TAGS = ['stoicism', 'discipline'];
const EVERSTOKE_CORE_STEMS = [
  'motivation', 'discipline', 'stoicism', 'mindset', 'selfimprovement',
  'selfmastery', 'mentaltoughness', 'consistency',
];
const EVERSTOKE_GENERIC_TAGS = new Set([
  'motivation', 'discipline', 'stoicism', 'mindset', 'selfimprovement',
  'dailymotivation', 'dailydiscipline', 'stoicdiscipline', 'stoicphilosophy',
  'selfdiscipline', 'historicalmotivation', 'everstoke', 'everstokea5h',
  'short', 'shorts', 'youtubeshort', 'youtubeshorts', 'ytshort', 'ytshorts',
  'reel', 'reels', 'viral', 'trending', 'fyp', 'video', 'videos',
  'hard', 'things', 'thing', 'life', 'lifelessons', 'daily', 'today',
  'story', 'stories', 'facts', 'tips', 'tricks', 'guide', 'lessons',
  'time', 'work', 'way', 'ways', 'how', 'why', 'what', 'when', 'who',
  'where', 'with', 'from', 'into', 'about', 'more', 'less', 'your',
  'you', 'their', 'they', 'them', 'this', 'that', 'just', 'only',
  'even', 'still', 'most', 'much', 'many', 'some', 'such',
]);

function normalizeIgTag(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^#+/, '')
    .replace(/['’]/g, '');
  if (!cleaned) return { key: '', words: 0, raw: '' };
  const parts = cleaned.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  if (!parts.length) return { key: '', words: 0, raw: '' };
  return { key: parts.join('').toLowerCase(), words: parts.length, raw: cleaned };
}

function isTruncatedEverstokeCore(key) {
  if (key.length < 4 || key === 'stoic') return false;
  return EVERSTOKE_CORE_STEMS.some((stem) => stem.startsWith(key) && key.length < stem.length && stem.length - key.length <= 2);
}

function isUsableEverstokeTopicTag(info, { maxWords = 2, maxLen = 20 } = {}) {
  const { key, words, raw } = info;
  if (!key || key.length < 3 || key.length > maxLen || words > maxWords) return false;
  if (/^\d+$/.test(key)) return false;
  if (EVERSTOKE_GENERIC_TAGS.has(key) || isTruncatedEverstokeCore(key)) return false;
  if (OFF_NICHE_TAG_RE.test(raw) || OFF_NICHE_TAG_RE.test(key)) return false;
  return true;
}

function isNearDuplicateTopic(key, pickedKeys) {
  return pickedKeys.some((prev) => (
    (key.length >= 5 && prev.length >= 5 && (key.includes(prev) || prev.includes(key)))
    || (prev.length >= 4 && key.startsWith(prev))
  ));
}

/**
 * Build up to 5 lowercase Instagram hashtags for Everstoke Reels:
 * up to 3 topic-specific tags (hand-picked YT description hashtags first, then
 * concise `meta.tags`), plus 2 core anchors (`#stoicism #discipline` when in
 * `defaultHashtags`). Falls back cleanly to `defaultHashtags` when no specific
 * tags are available. Does not run for Ankahi or other channels.
 */
export function buildEverstokeIgHashtags(meta = {}, defaultHashtags = '', descTags = null) {
  const fallbackKeys = [];
  for (const tok of String(defaultHashtags || '').split(/\s+/)) {
    const { key } = normalizeIgTag(tok);
    if (key && key.length >= 2 && !fallbackKeys.includes(key)) fallbackKeys.push(key);
  }

  const parsedDescTags = Array.isArray(descTags)
    ? descTags
    : String(meta?.description || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^(?:#[\p{L}\p{N}\p{M}_]+\s*)+$/u.test(l))
      .flatMap((l) => l.match(/#[\p{L}\p{N}\p{M}_]+/gu) || []);

  const metaTags = Array.isArray(meta?.tags) ? meta.tags : [];
  const topicKeys = [];
  const tryAddTopic = (raw, opts) => {
    if (topicKeys.length >= 3) return;
    const info = normalizeIgTag(raw);
    if (!isUsableEverstokeTopicTag(info, opts)) return;
    if (topicKeys.includes(info.key) || isNearDuplicateTopic(info.key, topicKeys)) return;
    topicKeys.push(info.key);
  };

  for (const raw of parsedDescTags) tryAddTopic(raw, { maxWords: 2, maxLen: 22 });
  for (const raw of metaTags) tryAddTopic(raw, { maxWords: 2, maxLen: 20 });
  for (const raw of metaTags) tryAddTopic(raw, { maxWords: 3, maxLen: 22 });

  if (!topicKeys.length) {
    return fallbackKeys.length
      ? fallbackKeys.slice(0, MAX_IG_HASHTAGS).map((k) => `#${k}`).join(' ')
      : String(defaultHashtags || '').trim();
  }

  const coreKeys = [];
  for (const preferred of EVERSTOKE_PREFERRED_CORE_TAGS) {
    if (coreKeys.length >= 2) break;
    if (fallbackKeys.includes(preferred) && !topicKeys.includes(preferred) && !coreKeys.includes(preferred)) {
      coreKeys.push(preferred);
    }
  }
  for (const k of fallbackKeys) {
    if (coreKeys.length >= 2) break;
    if (!topicKeys.includes(k) && !coreKeys.includes(k)) coreKeys.push(k);
  }

  const out = [...topicKeys, ...coreKeys];
  for (const k of fallbackKeys) {
    if (out.length >= MAX_IG_HASHTAGS) break;
    if (!out.includes(k)) out.push(k);
  }
  return out.slice(0, MAX_IG_HASHTAGS).map((k) => `#${k}`).join(' ');
}

/** Pick the highest-resolution HTTPS YouTube thumbnail URL available. */
export function pickBestYouTubeThumb(thumbnails = null) {
  if (!thumbnails || typeof thumbnails !== 'object') return null;
  for (const key of YT_THUMB_ORDER) {
    const url = String(thumbnails[key]?.url || '').trim();
    if (/^https?:\/\//i.test(url)) return url;
  }
  return null;
}

/** Pick YouTube's direct 9:16 Shorts cover URL (`shortsAspectRatio`), if present. */
export function pickShortsAspectRatioThumb(thumbnails = null) {
  const url = String(thumbnails?.shortsAspectRatio?.url || '').trim();
  return /^https?:\/\//i.test(url) ? url : null;
}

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

/** Return true when Instagram posting is paused globally or for `slug`. */
export function isIgPaused(igState = null, slug = '', today = new Date().toISOString().slice(0, 10)) {
  if (!igState || typeof igState !== 'object') return false;
  if (igState._allPaused === true) return true;
  const entry = slug ? igState[slug] : null;
  if (!entry || typeof entry !== 'object') return false;
  if (entry.paused === true) return true;
  return Boolean(entry.pausedUntil && String(entry.pausedUntil) >= today);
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
 * When live YouTube status is attached (`ytPrivacyStatus`), deleted videos and
 * unscheduled private drafts defer cleanly, and `ytRequirePublic` channels wait
 * until YouTube actually flips `public`.
 */
export function isReadyForIgSlot(meta = null, nowMs = Date.now(), leadMs = DEFAULT_IG_LEAD_MS) {
  if (meta?.ytDeleted) return false;
  if (meta?.ytPrivacyStatus) {
    if (meta.ytPrivacyStatus === 'public') return true;
    if (meta.ytRequirePublic && meta.ytPrivacyStatus !== 'public') return false;
    if (meta.ytPrivacyStatus !== 'public' && !meta.publishAt) return false;
  }
  const raw = meta?.publishAt;
  if (!raw) return true;
  const pubMs = Date.parse(raw);
  if (!Number.isFinite(pubMs)) return true;
  return pubMs - nowMs <= leadMs;
}

/**
 * Resolve the YouTube videoId for an outbox entry, using `meta.videoId` first
 * and falling back to matching `channelState.lastVideos` / `shortLogs` by
 * `publishAt` (`at`) or title.
 */
export function resolveOutboxVideoId(meta = null, channelState = null) {
  const direct = String(meta?.videoId || '').trim();
  if (direct) return direct;
  const list = [
    ...(Array.isArray(channelState?.lastVideos) ? channelState.lastVideos : []),
    ...(Array.isArray(channelState?.shortLogs) ? [...channelState.shortLogs].reverse() : []),
  ];
  if (!list.length) return null;
  const wantAt = String(meta?.publishAt || '').trim();
  if (wantAt) {
    const byAt = list.find((v) => v?.videoId && String(v.publishAt || v.at || '').trim() === wantAt);
    if (byAt?.videoId) return String(byAt.videoId).trim();
  }
  const norm = (s) => String(s || '').trim().toLowerCase();
  const wantTitle = norm(meta?.originalTitle || meta?.title);
  if (wantTitle) {
    const byTitle = list.find((v) => v?.videoId && norm(v.title) === wantTitle);
    if (byTitle?.videoId) return String(byTitle.videoId).trim();
  }
  return null;
}

/**
 * Merge live YouTube `snippet` + `status` into an outbox entry when a live
 * lookup ran (`hasLiveLookup: true`). Deleted videos get `ytDeleted: true`;
 * existing videos refresh title, description, tags, and live schedule/privacy.
 */
export function applyLiveYouTubeMeta(entry, ytVideo, { hasLiveLookup = false, slug = '' } = {}) {
  if (!hasLiveLookup || !entry) return entry;
  const meta = entry.meta || {};
  if (!ytVideo) {
    return { ...entry, meta: { ...meta, ytDeleted: true } };
  }
  const privacyStatus = String(ytVideo.status?.privacyStatus || '').trim();
  const isPublic = privacyStatus === 'public';
  const livePublishAt = isPublic
    ? (ytVideo.status?.publishAt || ytVideo.snippet?.publishedAt || meta.publishAt || null)
    : (ytVideo.status?.publishAt || null);
  const channelSlug = slug || meta.slug || '';
  return {
    ...entry,
    meta: {
      ...meta,
      videoId: ytVideo.id || meta.videoId || null,
      originalTitle: meta.originalTitle || meta.title || '',
      title: ytVideo.snippet?.title || meta.title || '',
      description: ytVideo.snippet?.description ?? meta.description ?? '',
      tags: Array.isArray(ytVideo.snippet?.tags) ? ytVideo.snippet.tags : (meta.tags || []),
      thumbnailUrl: pickBestYouTubeThumb(ytVideo.snippet?.thumbnails) || meta.thumbnailUrl || null,
      shortsThumbUrl: pickShortsAspectRatioThumb(ytVideo.snippet?.thumbnails) || meta.shortsThumbUrl || null,
      publishAt: livePublishAt,
      ytPrivacyStatus: privacyStatus || meta.ytPrivacyStatus || '',
      ytRequirePublic: channelSlug === 'ankahi-tareekh' || channelSlug === 'everstoke',
    },
  };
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
} = {}) {
  const skip = new Set((skipTitles || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean));
  const skippedTitle = [];
  const skippedDeleted = [];
  const skippedIneligible = [];
  const missingVideo = [];
  const deferred = [];
  const ready = [];

  for (const entry of entries) {
    const base = String(entry?.filename || '').split(/[\\/]/).pop();
    if ((!base.endsWith('.json') && !base.endsWith('.fb-done')) || base.endsWith('.done')) continue;
    const stampKey = base.replace(/\.json.*$/, '');
    if (postedSet.has(stampKey)) continue;
    const titleNow = String(entry?.meta?.title || '').trim().toLowerCase();
    const titleOrig = String(entry?.meta?.originalTitle || '').trim().toLowerCase();
    if (skip.size && ((titleNow && skip.has(titleNow)) || (titleOrig && skip.has(titleOrig)))) {
      skippedTitle.push({ filename: base, stampKey });
      continue;
    }
    if (entry?.meta?.ytDeleted) {
      skippedDeleted.push({ filename: base, stampKey, videoId: entry.meta?.videoId || null });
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
      deferred.push({ filename: base, publishAt: entry.meta?.publishAt || null, ytPrivacyStatus: entry.meta?.ytPrivacyStatus || null });
      continue;
    }
    ready.push({ ...entry, filename: base, stampKey });
  }

  ready.sort((a, b) => {
    const diff = slotSortTime(a.meta, a.filename) - slotSortTime(b.meta, b.filename);
    return diff !== 0 ? diff : a.filename.localeCompare(b.filename);
  });

  return { chosen: ready[0] || null, skippedIneligible, missingVideo, deferred, skippedTitle, skippedDeleted };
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
  const extractedDescTags = [];
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (/^🎵/.test(trimmed)) continue; // drop YouTube CC-BY incompetech.com URL line
    if (/^follow\b/i.test(trimmed) || /\bko follow karein\.?$/i.test(trimmed)) continue; // replaced with one clean IG CTA below
    if (/^(?:#[\p{L}\p{N}\p{M}_]+\s*)+$/u.test(trimmed)) {
      extractedDescTags.push(...(trimmed.match(/#[\p{L}\p{N}\p{M}_]+/gu) || []));
      continue; // drop YT hashtag line (Latin or Urdu, incl. truncated)
    }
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
  const hashtags = meta.slug === 'everstoke'
    ? buildEverstokeIgHashtags(meta, defaultHashtags, extractedDescTags)
    : defaultHashtags;
  const footer = `${cta}\n\n${hashtags}`.trimEnd();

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
  coverUrl = null,
  resumable = false,
  usedIgCut = false,
} = {}) {
  const payload = {
    media_type: mediaType,
    ...(resumable ? { upload_type: 'resumable' } : { video_url: videoUrl }),
    caption,
    share_to_feed: true,
  };
  if (mediaType === 'REELS' && coverUrl) {
    payload.cover_url = coverUrl;
  } else if (slug === 'ankahi-tareekh' && mediaType === 'REELS' && !usedIgCut) {
    payload.thumb_offset = ANKAHI_FALLBACK_THUMB_OFFSET_MS;
  }
  return payload;
}
