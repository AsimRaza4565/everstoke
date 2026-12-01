// Instagram Reels formatting and outbox eligibility helpers.
// Keeps YouTube-specific suffixes, truncated YT hashtags, music attribution
// URLs (incompetech.com), and oversized landscape documentaries out of IG Reels.

export const MAX_IG_HOST_BYTES = 100 * 1024 * 1024; // uguu.se temp hosting safety cap (100 MB)

const IG_HANDLES = {
  everstoke: '@everstoke_a5h',
};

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
