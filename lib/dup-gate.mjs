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

export function isDupTitle(a, b, { allowTemplateSiblings = true } = {}) {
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
  // Exactly 2 differing tokens = one swap. Documentaries disable this carve-out
  // so 1-word swaps ("Failure" vs "Weakness") are caught as template dupes.
  if (allowTemplateSiblings && inter >= 3 && union === inter + 2) return false;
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
export function findDup(title, history = [], also = [], opts = {}) {
  for (const h of [...also, ...history]) {
    const t = typeof h === 'string' ? h : h?.t;
    if (t && isDupTitle(t, title, opts)) return t;
  }
  return null;
}

function isoDurSec(iso) {
  const m = String(iso || '').match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return 0;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
}

/**
 * Fetch titles of past long-form documentaries (duration > 62s) across up to
 * `maxPages` pages of the channel's uploads playlist so older docs don't age
 * out behind daily Shorts. Falls back to `fallback` on API error.
 */
export async function recentDocTitles(yt, { maxPages = 4, minSeconds = 62, fallback = [] } = {}) {
  try {
    const ch = await yt.channels.list({ part: 'contentDetails', mine: true });
    const up = ch.data.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
    if (!up) return fallback;
    const ids = [];
    let pageToken;
    for (let p = 0; p < maxPages; p++) {
      const pi = await yt.playlistItems.list({
        part: 'snippet',
        maxResults: 50,
        playlistId: up,
        ...(pageToken ? { pageToken } : {}),
      });
      for (const item of pi.data.items || []) {
        const id = item.snippet?.resourceId?.videoId;
        if (id) ids.push(id);
      }
      pageToken = pi.data.nextPageToken;
      if (!pageToken) break;
    }
    if (!ids.length) return fallback;
    const titles = [];
    for (let i = 0; i < ids.length; i += 50) {
      const vr = await yt.videos.list({ part: 'contentDetails,snippet', id: ids.slice(i, i + 50).join(',') });
      for (const v of vr.data.items || []) {
        if (isoDurSec(v.contentDetails?.duration) > minSeconds && v.snippet?.title) {
          titles.push(v.snippet.title);
        }
      }
    }
    return titles.length ? titles : fallback;
  } catch (e) {
    console.log(`  [dup-gate] doc titles unavailable (${String(e.message).slice(0, 60)}) — falling back (${fallback.length})`);
    return fallback;
  }
}

const PRONOUN_OPENER_RE = /^(?:why|how|what|when|where|who)\s+(?:did\s+|was\s+|were\s+|can\s+|does\s+|would\s+|is\s+)?(?:he|she|they|this\s+(?:man|woman|guy)|that\s+(?:man|woman|guy))\b/i;
const VAGUE_PRONOUN_RE = /\b(?:he|him|his|she|her|hers|they|them|their|this man|this woman|this guy|someone|somebody)\b/i;
const NAMELESS_ROLE_RE = /\b(?:the|a|an)\s+(?:(?:defeated|forgotten|broken|exiled|lone|young|old|ancient|famous|great)\s+)?(?:emperor|general|king|queen|warrior|soldier|philosopher|monk|writer|ruler|man|woman|leader|boy|girl)\b/i;
const FIGURE_SKIP = new Set(['the', 'and', 'admiral', 'general', 'emperor', 'king', 'queen', 'saint', 'sir', 'president', 'doctor', 'great']);

/**
 * Return a plain reason if a Shorts title hides its figure behind a vague
 * pronoun or generic role ("Why He Wrote...", "The Emperor Who...",
 * "How A Defeated General..."), or null when the subject is named/clear.
 */
export function findVagueTitleReason(title, { figure = '', subject = '' } = {}) {
  const t = String(title || '').trim();
  if (!t) return null;
  if (PRONOUN_OPENER_RE.test(t)) return `title opens with vague pronoun ("${t}")`;
  const figTokens = `${figure} ${subject}`
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !FIGURE_SKIP.has(w));
  const norm = ` ${t.toLowerCase().replace(/[^a-z0-9\s]/g, ' ')} `;
  const namesFigure = figTokens.some((tok) => norm.includes(` ${tok} `));
  if (!namesFigure && (VAGUE_PRONOUN_RE.test(t) || NAMELESS_ROLE_RE.test(t))) {
    return `title hides the figure behind a vague pronoun or role ("${t}")`;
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

const DEFAULT_SUBJECT_STOPWORDS = new Set(
  `the a an and or of for to in on with your you my our their his her its this that these those is are was were be been being do does did doing have has had how what why when where which who whom not no never stop start every day days week weeks month year today now here there new top best most more less than then so such very much many some each all any about after before again between through during without within over under out up down off from into onto against also just even still always already per another because while if then else as at by like from into shorts short video videos marcus aurelius seneca epictetus stoic stoics stoicism discipline motivation mindset mental daily rule code secret hack wisdom philosophy keep going keepgoing history tareekh tareekhi kahani kahaniyan urdu documentary developer tech news programming coding software tools diffday`
    .split(/\s+/)
);

const GENERIC_UPLOAD_TAGS = new Set([
  'shorts', 'youtube shorts', 'life lessons', 'history', 'history shorts',
  'history in urdu', 'urdu history', 'tareekh', 'tareekhi kahaniyan',
  'urdu documentary', 'tareekhi documentary', 'history documentary',
  'world history', 'historical documentary', 'developer news', 'tech news',
  'programming', 'coding', 'software development', 'ai tools', 'diffday',
  'motivation', 'daily motivation', 'discipline', 'stoicism', 'mindset',
  'self improvement', 'mental toughness', 'consistency', 'habits', 'self mastery',
]);

const entryTitleText = (entry) => (typeof entry === 'string' ? entry : (entry?.t || entry?.title || ''));

/**
 * Merge live YouTube upload titles with durable locally stored titles (`titleHistory` /
 * `docTitleHistory` / `subjectHistory`), deduplicating case-insensitively while
 * preserving live YT Studio titles first so both edited titles and original
 * generated topics block repeats.
 */
export function mergeHistoryTitles(liveTitles = [], storedHistory = [], { max = 60 } = {}) {
  const out = [];
  const seen = new Set();
  const add = (raw) => {
    const t = String(raw || '').trim();
    if (!t) return;
    const key = t.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(t);
  };
  for (const t of liveTitles || []) add(entryTitleText(t));
  // Stored histories often append chronologically, so walk newest-first when objects carry timestamps/append order.
  const stored = Array.isArray(storedHistory) ? [...storedHistory] : [];
  if (stored.some((x) => x && typeof x === 'object' && x.at)) {
    stored.sort((a, b) => String(b?.at || '').localeCompare(String(a?.at || '')));
  } else {
    stored.reverse();
  }
  for (const item of stored) add(entryTitleText(item));
  return out.slice(0, max);
}

/**
 * Best-effort fetch of non-brand `snippet.tags` from the channel's most recent
 * YouTube uploads (`uploads` playlist), including private/scheduled videos.
 * Never throws; returns [] if YouTube metadata is unavailable.
 */
export async function recentUploadSubjectTags(yt, { max = 20, brandTags = [] } = {}) {
  try {
    const ch = await yt.channels.list({ part: 'contentDetails', mine: true });
    const up = ch.data.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
    if (!up) return [];
    const pi = await yt.playlistItems.list({ part: 'snippet', maxResults: Math.min(50, Math.max(1, max)), playlistId: up });
    const ids = (pi.data.items || []).map((i) => i.snippet?.resourceId?.videoId).filter(Boolean).slice(0, max);
    if (!ids.length) return [];
    const vr = await yt.videos.list({ part: 'snippet', id: ids.join(',') });
    const brandSet = new Set((brandTags || []).map((t) => String(t || '').toLowerCase().trim()).filter(Boolean));
    const seen = new Set();
    const out = [];
    for (const v of vr.data.items || []) {
      for (const raw of v.snippet?.tags || []) {
        const tag = String(raw || '').toLowerCase().trim();
        if (!tag || tag.length < 3 || /^\d+$/.test(tag) || brandSet.has(tag) || GENERIC_UPLOAD_TAGS.has(tag) || seen.has(tag)) continue;
        seen.add(tag);
        out.push(tag);
      }
    }
    return out;
  } catch (e) {
    console.log(`  [dup-gate] live subject tags unavailable (${String(e?.message || e).slice(0, 60)})`);
    return [];
  }
}

/**
 * Build a compact durable subject record stored in `state[slug].subjectHistory`
 * at upload time so later YT Studio edits to title/description/tags cannot erase
 * memory of the underlying topic.
 */
export function buildSubjectEntry({ title = '', script = null, story = null, publishAt = '', isDoc = false } = {}) {
  const subject = String(
    script?.figure
    || script?.subject
    || story?.title
    || script?.storyTitle
    || script?.brollQuery
    || ''
  ).replace(/\s+/g, ' ').trim();
  const rawTags = [
    ...(Array.isArray(script?.tags) ? script.tags : []),
    ...(Array.isArray(script?.storyTags) ? script.storyTags : []),
    ...(Array.isArray(story?.tags) ? story.tags : []),
  ];
  const tags = [...new Set(
    rawTags
      .map((t) => String(t || '').toLowerCase().trim())
      .filter((t) => t.length >= 2 && !GENERIC_UPLOAD_TAGS.has(t))
  )].slice(0, 8);
  return {
    t: String(title || '').trim(),
    ...(subject ? { subject } : {}),
    ...(tags.length ? { tags } : {}),
    ...(isDoc ? { kind: 'doc' } : {}),
    at: publishAt || new Date().toISOString(),
  };
}

/** Append subject entries into `state[slug].subjectHistory`, deduplicated by title+subject and capped at `max`. */
export function appendSubjectHistory(existing = [], additions = [], { max = 60 } = {}) {
  const list = [...(Array.isArray(existing) ? existing : []), ...(Array.isArray(additions) ? additions : [])]
    .filter((x) => x && (x.t || x.subject || (Array.isArray(x.tags) && x.tags.length)));
  const seen = new Set();
  const out = [];
  for (let i = list.length - 1; i >= 0; i--) {
    const item = list[i];
    const key = `${String(item.t || '').toLowerCase()}|${String(item.subject || '').toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.unshift(item);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Extract distinctive subject keywords across merged titles, persisted `subjectHistory`,
 * and live non-brand YouTube `extraTags`, filtering channel boilerplate words.
 */
export function extractCoveredSubjects({
  titles = [],
  subjectHistory = [],
  extraTags = [],
  brandTags = [],
  extraStopWords = [],
  limit = 28,
} = {}) {
  const stop = new Set(DEFAULT_SUBJECT_STOPWORDS);
  for (const t of [...(brandTags || []), ...(extraStopWords || [])]) {
    for (const w of String(t || '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/)) {
      if (w) stop.add(w);
    }
  }
  const words = new Set();
  const collectText = (raw) => {
    const base = String(raw || '').split('|')[0];
    for (const w of base.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/)) {
      if (w.length > 3 && !stop.has(w)) words.add(w);
    }
  };
  for (const t of titles || []) collectText(entryTitleText(t));
  for (const s of [...(subjectHistory || [])].reverse()) {
    collectText(s?.t);
    collectText(s?.subject);
    for (const tag of s?.tags || []) collectText(tag);
  }
  for (const tag of extraTags || []) collectText(tag);
  return [...words].slice(0, limit);
}

/**
 * Extract multi-word topic/subject phrases from persisted `subjectHistory` and `shortsLog`
 * (newest first) so prompts can avoid specific figures/events even if titles were rewritten.
 */
export function extractAvoidSubjects({ subjectHistory = [], shortsLog = [], limit = 12 } = {}) {
  const out = [];
  const seen = new Set();
  const add = (raw) => {
    const val = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!val || val.length < 3) return;
    const key = val.toLowerCase();
    if (GENERIC_UPLOAD_TAGS.has(key) || seen.has(key)) return;
    seen.add(key);
    out.push(val);
  };
  for (const row of [...(subjectHistory || [])].reverse()) {
    if (row?.subject) add(row.subject);
    for (const tag of row?.tags || []) add(tag);
    if (out.length >= limit) return out.slice(0, limit);
  }
  for (const row of [...(shortsLog || [])].reverse()) {
    if (row?.figure) add(row.figure);
    if (out.length >= limit) return out.slice(0, limit);
  }
  return out.slice(0, limit);
}
