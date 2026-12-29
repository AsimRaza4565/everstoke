// Shared off-niche filtering for Everstoke Shorts, Documentaries, and Trends.
// Keeps devotional, flute/binaural-music, cooking, gaming, and regional leak
// terms in one place so every lane stays in sync without bypassing Everstoke
// when resolved from yt-mcp/studio-channels.json (fromRegistry: true).

export const SHARED_OFF_NICHE_WORDS = [
  'kimchi', 'omelette', 'recipe', 'recipes', 'cooking', 'korean', 'food',
  'foodie', 'chef', 'baking', 'mukbang', 'asmr',
  'roblox', 'minecraft', 'fortnite', 'gaming', 'gamer', 'anime',
  'bansuri', 'flute', 'sitar', '432hz', 'binaural',
  'telugu', 'malayalam', 'tamil', 'bhakti', 'devotional', 'patalu',
  'swami', 'swamiye', 'saranam', 'ayyappa', 'deeksha', 'pooja', 'puja',
];

export const DOC_ONLY_OFF_NICHE_WORDS = [
  'hindi', 'urdu', 'punjabi', 'bhojpuri', 'bengali', 'marathi',
  'gujarati', 'nepali', 'pashto', 'sindhi', 'bollywood',
  'stocks?', 'cryptocurrency', 'crypto', 'valuation', 'venture capital',
  'burn rate', 'silicon valley',
];

export const TAG_ONLY_OFF_NICHE_WORDS = [
  'animation', 'animated', 'cartoon', 'cartoons', 'stickman',
  'meme', 'memes', 'status', 'whatsapp',
  'kannada', 'hindi', 'minutos', 'primeros', 'bitos', 'kasadara',
  'shamani', 'karka', 'biblia', 'estoicismo', 'disciplina', 'dopamina',
  'azmaik', 'songs?', 'singer', 'album', 'playlist', 'spotify', 'ambient',
  'vlog', 'haul', 'grwm', 'unboxing', 'travel', 'quibi', 'airlines',
  'kingfisher', 'nokia', 'upsc',
];

// 12-05 HISTORY (kit theme 'History', first: ankahi-tareekh). Trend seeds and
// prompt examples must be real history, not map cartoons, memes, games or
// TV dramas (copyright risk, and not true history): the first Urdu test was
// seeded by a "countryballs" cartoon. The Urdu words catch drama/episode titles.
export const HISTORY_OFF_NICHE_WORDS = [
  'countryballs?', 'polandball', 'mapping', 'mapper', 'map animation', 'edits?',
  'memes?', 'animation', 'animated', 'cartoons?', 'gaming', 'gameplay', 'games?',
  'roblox', 'minecraft', 'ai generated', 'what if', 'alternate history',
  'drama', 'episodes?', 'trailer', 'ertugrul', 'kurulus', 'dirilis', 'funny', 'comedy',
  'songs?', 'naat', 'status', 'whatsapp',
];
export const HISTORY_OFF_NICHE_RE = new RegExp(
  `\\b(${HISTORY_OFF_NICHE_WORDS.join('|')})\\b|ertuğrul|kuruluş|diriliş|ڈرام|قسط`,
  'i',
);

// Compound/hashtag-joined devotional markers that never appear in normal English words
const COMPOUND_DEVOTIONAL_RE = /(?:ayyappa|swamiye|saranam|bhakti|devotional|432hz)/i;

export const EVERSTOKE_OFF_NICHE_RE = new RegExp(
  `\\b(${SHARED_OFF_NICHE_WORDS.join('|')})\\b|${COMPOUND_DEVOTIONAL_RE.source}`,
  'i',
);

export const DOC_OFF_NICHE_RE = new RegExp(
  `\\b(${[...SHARED_OFF_NICHE_WORDS, ...DOC_ONLY_OFF_NICHE_WORDS].join('|')})\\b|${COMPOUND_DEVOTIONAL_RE.source}`,
  'i',
);

export const OFF_NICHE_TAG_RE = new RegExp(
  `^(${[...SHARED_OFF_NICHE_WORDS, ...TAG_ONLY_OFF_NICHE_WORDS].join('|')})$`,
  'i',
);

// Arabic, Devanagari, Bengali, Gurmukhi, Gujarati, Oriya, Tamil, Telugu, Kannada,
// Malayalam, Sinhala, Thai, Lao, Tibetan, Myanmar, Khmer, Hangul, CJK.
export const NON_ENGLISH_SCRIPT = /[\u0600-\u06FF\u0900-\u0FFF\u1000-\u109F\u1780-\u17FF\u1800-\u18AF\u0E00-\u0E7F\u0E80-\u0EFF\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF\u3040-\u30FF\u4E00-\u9FFF]/;

const LEGACY_FINANCE_OFF_NICHE_RE = /\bstoic\w*|manipulat\w*|toxic|calm your mind|dark psychology\b/i;

/**
 * Determine the off-niche script regex for a Shorts channel.
 * Checks Everstoke before `isFromRegistry` because active registry channels also set `fromRegistry: true`.
 * A kit with theme 'History' gets the history filter, whatever its slug.
 */
export function resolveShortsOffNiche(slug, isFromRegistry = false, { theme } = {}) {
  if (slug === 'everstoke') return EVERSTOKE_OFF_NICHE_RE;
  if (theme === 'History') return HISTORY_OFF_NICHE_RE;
  if (isFromRegistry) return null;
  return LEGACY_FINANCE_OFF_NICHE_RE;
}

/**
 * Return true when any spoken or headline field of a generated script hits the off-niche pattern.
 */
export function hasOffNicheScript(script, pattern) {
  if (!pattern || !script) return false;
  const text = [
    script.hook,
    script.thumbHeadline,
    script.thumb_headline,
    script.closing,
    JSON.stringify(script.points || []),
  ].filter(Boolean).join(' ');
  return pattern.test(text);
}

/**
 * Check whether documentary topic/script text fits Everstoke's English discipline/stoicism niche.
 */
export function fitsNiche(text) {
  const t = String(text || '');
  return Boolean(t.trim()) && !DOC_OFF_NICHE_RE.test(t) && !NON_ENGLISH_SCRIPT.test(t);
}

/**
 * Drop trend videos whose titles already contain off-niche terms when alternatives remain.
 * allowNonEnglish keeps titles in other scripts (an Urdu channel's own market).
 */
export function filterOnNicheSeeds(videos, pattern, { allowNonEnglish = false } = {}) {
  if (!Array.isArray(videos) || !videos.length || !pattern) return Array.isArray(videos) ? videos : [];
  const clean = videos.filter((v) => v?.title && !pattern.test(v.title) && (allowNonEnglish || !NON_ENGLISH_SCRIPT.test(v.title)));
  return clean.length ? clean : videos;
}

// Everstoke-only trend seed filter: removes Spanish/non-English Latin titles,
// festival/devotional bait, personal vlogs, and irrelevant company stories that
// pass generic keyword matching and steer scripts into motivational clichés.
export const EVERSTOKE_SEED_BLOCK_RE = new RegExp(
  [
    '[áéíóúñü¿¡]',
    '\\b(?:estoicismo|disciplina|filosofia|reflexiones|reglas|habitos|mañana|escribia|hombre|poderoso|mundo|elimina|como|para|regañarse|goberno)\\b',
    '\\b(?:diwali|karthikamasam|blessed home|god can|biblical|minivlog|vlog|vlogs|gymbreak|accident|push-?ups|24hourschallenge|indian army|2-year-old|kingfisher|nokia|temple run|slack|chaz|khan sir|raj shamani|back to school|classroom|boss rides|leader pulls|keep rising|finding hope)\\b',
    '(?:student[\'’]s\\s+resilience|father[\'’]s\\s+powerful|mother[\'’]s\\s+powerful|a\\s+student[\'’]s)',
  ].join('|'),
  'i',
);

export function isCleanEverstokeSeed(title) {
  const t = String(title || '').trim();
  if (!t) return false;
  return !EVERSTOKE_OFF_NICHE_RE.test(t) && !NON_ENGLISH_SCRIPT.test(t) && !EVERSTOKE_SEED_BLOCK_RE.test(t);
}

export function filterEverstokeSeeds(videos) {
  if (!Array.isArray(videos) || !videos.length) return [];
  const clean = videos.filter((v) => isCleanEverstokeSeed(v?.title));
  return clean.length ? clean : videos;
}
