// 10-05 DUPLICATE TITLE GATE — the mass near-duplicate uploads ("Stop Begging
// For Respect" 4x in 5 days, "Conquer Yourself First" 3x in one day) are the
// #1 "inauthentic/mass-produced content" signal, and the Oct-1 feed collapse
// hit ALL 4 channels the same day (research/qq-view-collapse-diagnosis… was
// recorded in session; state kept only the LAST run's titles, so cross-day
// dupes were invisible). This module gives every producer the same checks:
//   normTitle          — strips " | suffix", punctuation, stopwords, digits
//   isDupTitle(a, b)   — exact / containment / token-Jaccard >= 0.6, minus the
//                        #91 template-sibling carve-out
//   recentUploadTitles — last ~45 upload titles straight from YouTube (the
//                        state file can be stale or days thin — live wins)
//   findDup            — first conflicting title, or null

const STOP = new Set(['a','an','the','your','you','for','of','to','now','this','that','these','those','is','are','be','it','its']);

export function normTitle(s) {
  return String(s || '')
    .split('|')[0] // drop " | Stoicism Philosophy" style suffixes — every title shares one
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\b\d+\b/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w))
    .join(' ');
}

export function isDupTitle(a, b) {
  const A = normTitle(a);
  const B = normTitle(b);
  if (!A || !B) return false;
  if (A === B) return true;
  // #36 containment floor: a very short title must not flag every longer one
  // ("rule" would match anything containing "rule"). Both sides need >= 3
  // tokens before containment counts.
  const shorter = A.length <= B.length ? A : B;
  if (shorter.split(' ').length >= 3 && (A.includes(B) || B.includes(A))) return true;
  const ta = new Set(A.split(' '));
  const tb = new Set(B.split(' '));
  let inter = 0;
  for (const w of ta) if (tb.has(w)) inter++;
  const union = new Set([...ta, ...tb]).size;
  // #91 TEMPLATE SIBLINGS: one hook word swapped with >= 3 words still shared
  // ("Strictest Rule" vs "Ultimate Rule") is a fresh render with a fresh angle,
  // not a re-upload — it sat Investor's Compass dark for 5 days (Oct 13-15).
  // Exactly 2 differing tokens = one swap. Identical, containment and
  // multi-word reworks still block above.
  if (inter >= 3 && union === inter + 2) return false;
  return union > 0 && inter / union >= 0.6;
}

// yt = a google.youtube v3 client already authed for the channel.
// fallback = state.titleHistory titles — used when the live fetch fails
// (#36: an API error used to fail the gate OPEN, returning []; quota
// exhaustion — the exact correlated condition of the Oct-1 collapse —
// disabled dup checking entirely).
export async function recentUploadTitles(yt, { max = 45, fallback = [] } = {}) {
  try {
    const ch = await yt.channels.list({ part: 'contentDetails', mine: true });
    const up = ch.data.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
    if (!up) return fallback;
    const pi = await yt.playlistItems.list({ part: 'snippet', maxResults: max, playlistId: up });
    return (pi.data.items || []).map((i) => i.snippet?.title || '').filter(Boolean);
  } catch (e) {
    console.log(`  [dup-gate] live titles unavailable (${String(e.message).slice(0, 60)}) — falling back to titleHistory (${fallback.length})`);
    return fallback;
  }
}

// history = [{t, at}] from state.titleHistory (+ any plain strings). Returns
// the first existing title this one collides with, or null.
export function findDup(title, history = [], also = []) {
  for (const h of [...also, ...history]) {
    const t = typeof h === 'string' ? h : h?.t;
    if (t && isDupTitle(t, title)) return t;
  }
  return null;
}

// 12-05 TITLE SHAPE GATE — findDup compares words, so a run of template
// siblings slipped through: "Marcus' Code", "Marcus' Cure", "Marcus' Reboot"
// (7 "Marcus" titles, 4 "Samurai", 3 "Dopamine Detox" on Everstoke). A row of
// titles built on one subject is the "repetitive / mass-produced" pattern
// YouTube's monetisation review looks for. titleAnchor = the title's leading
// subject word, skipping question and filler openers ("Why", "How", "The").
const OPENERS = new Set(['why', 'how', 'what', 'when', 'where', 'who', 'can', 'do', 'does', 'did', 'will', 'would', 'should', 'stop', 'never', 'one', 'my', 'our', 'his', 'her', 'their', 'most', 'every', 'real', 'true', 'secret', 'hidden']);

export function titleAnchor(title) {
  const words = normTitle(title).split(' ').filter((w) => w.length > 2);
  return words.find((w) => !OPENERS.has(w)) || '';
}

// The recent title (newest first, only the last `window`) that shares this
// title's anchor, or null.
export function findShapeRepeat(title, recent = [], { window = 6 } = {}) {
  const a = titleAnchor(title);
  if (!a) return null;
  for (const h of (recent || []).slice(0, window)) {
    const t = typeof h === 'string' ? h : h?.t;
    if (t && titleAnchor(t) === a) return t;
  }
  return null;
}
