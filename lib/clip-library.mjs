// Vetted clip library (12-06, owner go). History channels no longer search
// the stock site and ask the AI about each clip while a Short is being made:
// on the 12-05 Urdu test runs that loop rejected most clips and used up the
// Gemini quota. Instead each channel has a list of clips checked in advance
// (yt-brands/clip-library.json): the first 100 were looked at frame by frame
// before they went in, and clip-library-refill.mjs adds more every week with
// an AI check in batches. Making a Short then costs no AI calls for footage.
//
// Rules (owner, 12-06):
//   - every shot of one video is a different clip
//   - across videos, the clips used longest ago go first (usage file)
//   - Islamic clips (mosques, minarets, Islamic interiors) only when the story
//     is about religion; other stories never get them
import fs from 'node:fs';

export const LIBRARY_FILE = 'yt-brands/clip-library.json';
// committed by the autopilot workflow next to the daily state
export const USAGE_FILE = 'yt-mcp/clip-library-usage.json';

export function loadLibrary(file = LIBRARY_FILE) {
  try {
    const lib = JSON.parse(fs.readFileSync(file, 'utf8'));
    return lib && typeof lib === 'object' && lib.channels ? lib : { channels: {} };
  } catch { return { channels: {} }; }
}

export function saveLibrary(lib, file = LIBRARY_FILE) {
  fs.writeFileSync(file, JSON.stringify(lib, null, 2) + '\n');
}

/** The channel's clips (empty when the channel has no library). */
export function libraryClips(lib, slug) {
  const clips = lib?.channels?.[slug]?.clips;
  return Array.isArray(clips) ? clips.filter((c) => c && c.id && (c.cat === 'history' || c.cat === 'islamic')) : [];
}

export function loadUsage(file = USAGE_FILE) {
  try { const u = JSON.parse(fs.readFileSync(file, 'utf8')); return u && typeof u === 'object' ? u : {}; } catch { return {}; }
}

export function saveUsage(usage, file = USAGE_FILE) {
  fs.writeFileSync(file, JSON.stringify(usage, null, 2) + '\n');
}

/** Mark the clips as used on `date` (YYYY-MM-DD). Returns the same object. */
export function recordUsage(usage, slug, ids, date) {
  usage[slug] = usage[slug] || {};
  for (const id of ids) usage[slug][String(id)] = date;
  return usage;
}

// Fallback when the script does not say: words that mark a story about the
// religion itself. "caliph" and "sultan" are left out on purpose: most of
// those stories are about empires, wars and cities, not about faith.
const RELIGION_WORDS = /\b(islam|islamic|muslim faith|mosque|masjid|quran|hadith|imam|sufi|saint|shrine|dargah|hajj|prophet|sahaba|madrasa|fiqh|sharia|dawah|conversion to islam|spread of islam|religious|religion|faith|prayer|namaz|ramadan|eid)\b/i;

/**
 * Whether a story is about religion. The Urdu script writer answers this
 * itself ("religious": true/false); older scripts without the field fall
 * back to the words in their tags, facts and title.
 */
export function isReligiousStory(script) {
  if (typeof script?.religious === 'boolean') return script.religious;
  const text = [...(script?.tags || []), ...(script?.facts || []), script?.thumbHeadline || ''].join(' ');
  return RELIGION_WORDS.test(text);
}

const words = (s) => String(s || '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2);

/**
 * The library's clips in the order to try them for one video. The caller
 * downloads from the top until it has as many clips as the video needs, so a
 * clip the stock site has removed is simply skipped.
 *   - religious story: Islamic clips first, then history clips
 *   - any other story: history clips only
 *   - inside each group, the clips used longest ago (never used = first)
 *   - the opening shot: among the least-used clips, the one whose tags best
 *     match the script's footage words, so the first frame fits the story
 * @param {object[]} clips library entries {id, cat, tags}
 * @param {{religious?:boolean, usage?:Record<string,string>, exclude?:Array<string|number>, matchWords?:string, rand?:()=>number}} opts
 */
export function orderLibraryClips(clips, { religious = false, usage = {}, exclude = [], matchWords = '', rand = Math.random } = {}) {
  const skip = new Set(exclude.map(String));
  const lastUsed = (c) => usage[String(c.id)] || '';
  const sortGroup = (list) => list
    .map((c) => ({ c, r: rand() }))
    .sort((a, b) => (lastUsed(a.c) < lastUsed(b.c) ? -1 : lastUsed(a.c) > lastUsed(b.c) ? 1 : a.r - b.r))
    .map((x) => x.c);
  const usable = clips.filter((c) => !skip.has(String(c.id)));
  const history = sortGroup(usable.filter((c) => c.cat === 'history'));
  const islamic = religious ? sortGroup(usable.filter((c) => c.cat === 'islamic')) : [];
  const order = [...islamic, ...history];
  const want = new Set(words(matchWords));
  if (want.size && order.length > 1) {
    // only among the least-used part of the first group, so a good match
    // never means a repeat, and a religious story still opens on an Islamic clip
    const first = islamic.length || history.length;
    const window = order.slice(0, Math.min(first, Math.max(8, Math.ceil(first / 4))));
    let best = -1, bestScore = 0;
    window.forEach((c, i) => {
      const score = words(Array.isArray(c.tags) ? c.tags.join(' ') : c.tags).filter((w) => want.has(w)).length;
      if (score > bestScore) { best = i; bestScore = score; }
    });
    if (best > 0) order.unshift(order.splice(best, 1)[0]);
  }
  return order;
}

// ---------------------------------------------------------------------------
// Weekly refill (clip-library-refill.mjs): new clips are found by search,
// screened by their tags, then shown to an AI vision model as 2x2 grids of
// four frames from across the clip, several clips per request. The rules
// below are the owner's 12-06 review of the first library: generic nature
// (sky, sea, candles, empty desert), cartoon graphics, modern towns and
// statues were all turned down.

// tags that rule a clip out before any AI call
export const LIBRARY_BAD_TAGS = /\b(israel|judea|jerusalem|christmas|church|cathedral|chapel|temple|buddha|hindu|india|jaipur|taj mahal|wedding|tourists?|cartoon|animation|animated|illustration|greeting|vector|2d|flag|cross|jesus|kaaba|mecca|makkah|hajj|medina|madina|madinah|haram|quran|allah|muhammad|ramadan|eid|frame|wallpaper|green screen|chroma|dinosaur|halloween|ghost|zombie|game|pirate|skull|viking|samurai|knight|sphinx|pharaoh|statue|warrior|soldier|army|pagoda|japan|korea)\b/i;

/** Tag-level screen for a stock search hit (the AI check comes after). */
export function isRefillCandidate(hit, known = new Set(), { isTimelessHit = () => true } = {}) {
  if (!hit || known.has(String(hit.id))) return false;
  if ((hit.duration || 0) < 8) return false;
  const w = hit.videos?.large?.width || hit.videos?.medium?.width || 0;
  if (w && w < 1280) return false;
  if (!(hit.videos?.large?.url || hit.videos?.medium?.url) || !hit.videos?.tiny?.url) return false;
  if (LIBRARY_BAD_TAGS.test(String(hit.tags || ''))) return false;
  return isTimelessHit(hit);
}

export function libraryVisionPrompt(n) {
  return `Each image is a 2x2 grid of four frames taken from across one stock video clip. There are ${n} clips, numbered 1 to ${n} in the order the images are given. The clips would play behind a true history story (empires, rulers, battles, medieval and Islamic history) on a YouTube channel for a Pakistani audience.

A clip is "ok" only if EVERY frame passes ALL of these:
- no person, face, hand, rider or human figure, even small, far away or in silhouette; no statue, sculpture or carved face of a person (sphinx and pharaoh faces included), no idol, no painting of people
- nothing modern: cars, roads with markings, power lines, modern buildings or towns, modern windows, signs, flags, scaffolding, canopies, motorboats, yachts, street lamps, phones, screens
- no text, letters, logos, watermarks, or maps with modern place names
- realistic footage or a realistic AI-made scene; not a cartoon, flat illustration, greeting card, screensaver or abstract graphic
- it clearly shows something historical: ruins, a fort, castle or city wall, an ancient city, a monument, an old interior (torches, a dungeon, a tomb), historic Islamic architecture, or old objects (brass lamps, incense burners, tents, a wooden ship). Plain nature with nothing built (sky, clouds, a sunset, the sea, a forest, an empty desert, a candle, flowers) is NOT ok
- no church, cross, temple, six-pointed star, idol or symbol of another religion; no alcohol; nothing gory
Also give "cat": "islamic" when the clip shows a mosque, minaret, mihrab or an Islamic religious interior, otherwise "history".
Return ONLY a JSON array with one object per clip, in order: [{"n":1,"ok":true,"cat":"history","reason":"a few words"}]`;
}

/**
 * The model's verdicts as an array of length n; an entry is null when the
 * model did not answer for that clip (it is then neither added nor rejected).
 */
export function parseBatchVerdicts(text, n) {
  const out = Array.from({ length: n }, () => null);
  let arr;
  try {
    const parsed = JSON.parse(String(text || '').replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim());
    arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.clips) ? parsed.clips : Array.isArray(parsed?.verdicts) ? parsed.verdicts : null;
  } catch { return out; }
  if (!arr) return out;
  arr.forEach((v, i) => {
    const idx = Number.isInteger(v?.n) ? v.n - 1 : i;
    if (idx < 0 || idx >= n || typeof v?.ok !== 'boolean') return;
    out[idx] = { ok: v.ok, cat: v.cat === 'islamic' ? 'islamic' : 'history', reason: String(v.reason || '').slice(0, 120) };
  });
  return out;
}
