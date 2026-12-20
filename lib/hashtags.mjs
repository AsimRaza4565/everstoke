// Dormant module (reverted 2026-12-20 per owner request): kept unimported by
// active production pipelines so channels retain their original 3-hashtag and
// brand-first tag behavior. See AGENTS.md Rule 2 (no file deletion without approval).
//
// Unified tag & visible description-hashtag builder across all channels
// (Shorts + Documentaries). Prioritizes 1-2 specific topic tags FIRST
// (YouTube displays the first 3 above the title), followed by niche/audience
// tags and 1-2 popular discovery tags (#Shorts on Shorts only, never on docs).
import { OFF_NICHE_TAG_RE, HISTORY_OFF_NICHE_RE } from './niche-guard.mjs';

const TECH_ACRONYMS = new Set([
  'AI', 'API', 'CLI', 'CPU', 'CSS', 'DB', 'GPU', 'HTML', 'II', 'III', 'IV',
  'VI', 'VII', 'VIII', 'IX', 'IO', 'JS', 'JSON', 'LLM', 'LLMS', 'MCP', 'ML',
  'OS', 'PC', 'PR', 'QA', 'RAG', 'REST', 'RPC', 'SDK', 'SEO', 'SQL', 'SSH',
  'TS', 'UI', 'UX', 'VM', 'VS', 'YAML',
]);

const KNOWN_COMPOUND_CASING = {
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  github: 'GitHub',
  gitlab: 'GitLab',
  openai: 'OpenAI',
  chatgpt: 'ChatGPT',
  youtube: 'YouTube',
  youtubeshorts: 'YouTubeShorts',
  devops: 'DevOps',
  nextjs: 'NextJS',
  nodejs: 'NodeJS',
  reactjs: 'ReactJS',
  vuejs: 'VueJS',
  threejs: 'ThreeJS',
  dotnet: 'DotNet',
  cpp: 'Cpp',
  csharp: 'CSharp',
  macos: 'macOS',
  ios: 'iOS',
  technews: 'TechNews',
  webdev: 'WebDev',
  devnews: 'DevNews',
};

const GENERIC_TOPIC_TAGS = new Set([
  'news', 'beginners', 'career', 'discuss', 'watercooler', 'showdev',
  'tips', 'tricks', 'video', 'videos', 'short', 'shorts', 'update', 'updates',
  'guide', 'tutorial', 'life', 'general', 'story', 'stories', 'facts',
  'daily', 'today', 'viral', 'trending', 'fyp',
]);

const NON_ASCII_RE = /[^\x00-\x7F]/;
const URL_RE = /^(?:https?:\/\/|www\.)/i;
const VERSION_SUFFIX_RE = /\s+\bv?\d+(?:\.\d+)+\b/gi;
const DOC_WORD_RE = /\bdocumentar(?:y|ies)\b/i;
const SHORTS_WORD_RE = /\bshorts?\b/i;

function isWordOffNiche(tag, extraRe = null) {
  const s = String(tag || '').trim();
  if (!s) return true;
  if (OFF_NICHE_TAG_RE.test(s)) return true;
  if (extraRe && extraRe.test(s)) return true;
  const words = s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return words.some((w) => OFF_NICHE_TAG_RE.test(w));
}

function cleanRawTag(raw, { isDoc = false, isHistory = false, asciiOnly = false, extraFilter = null } = {}) {
  const t = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!t || t.length < 2 || URL_RE.test(t)) return '';
  if (asciiOnly && NON_ASCII_RE.test(t)) return '';
  const extraRe = isHistory ? HISTORY_OFF_NICHE_RE : null;
  if (isWordOffNiche(t, extraRe)) return '';
  if (isDoc && SHORTS_WORD_RE.test(t)) return '';
  if (!isDoc && DOC_WORD_RE.test(t)) return '';
  if (typeof extraFilter === 'function' && !extraFilter(t)) return '';
  return t.toLowerCase();
}

/** Format a tag phrase as a clean YouTube #Hashtag (Unicode & tech-punctuation safe). */
export function formatHashtag(raw) {
  let s = String(raw || '').trim().replace(/^#+/, '');
  if (!s || URL_RE.test(s)) return '';

  // Non-Latin scripts (e.g. Urdu تاریخ -> #تاریخ, spaces -> underscore).
  if (/[\u0600-\u06FF\p{Script=Arabic}]/u.test(s)) {
    const cleaned = s
      .replace(/\s+/g, '_')
      .replace(/[^\p{L}\p{N}\p{M}_]/gu, '')
      .replace(/^_+|_+$/g, '');
    return cleaned.length >= 2 && cleaned.length <= 32 ? `#${cleaned}` : '';
  }

  s = s
    .replace(/\bc\+\+/gi, 'cpp')
    .replace(/\bc#/gi, 'csharp')
    .replace(/(^|\s)\.net\b/gi, '$1dotnet')
    .replace(/([a-z0-9])\.(js|ts|py|rs|dev|io|ai)\b/gi, '$1$2')
    .replace(/['’]/g, '');

  const parts = s.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  if (!parts.length) return '';

  const formatted = parts
    .map((part) => {
      const lower = part.toLowerCase();
      if (KNOWN_COMPOUND_CASING[lower]) return KNOWN_COMPOUND_CASING[lower];
      if (TECH_ACRONYMS.has(part.toUpperCase())) return part.toUpperCase();
      return lower[0].toUpperCase() + lower.slice(1);
    })
    .join('');

  if (formatted.length < 2 || formatted.length > 32 || /^\d+$/.test(formatted)) return '';
  return `#${formatted}`;
}

function normalizeEntitySubject(subject) {
  const raw = String(subject || '').trim();
  if (!raw) return '';
  const stripped = raw.replace(VERSION_SUFFIX_RE, '').replace(/\s+/g, ' ').trim();
  return stripped.length >= 2 ? stripped : raw;
}

/**
 * Collect filtered, deduplicated, specific-first topic tags from a script object.
 */
export function collectTopicTags({ script, brand, isDoc = false, asciiOnly = false, extraFilter = null } = {}) {
  const isHistory = brand?.theme === 'History' || brand?.language === 'ur';
  const opts = { isDoc, isHistory, asciiOnly, extraFilter };
  const brandSet = new Set((brand?.tags || []).map((t) => String(t || '').toLowerCase().trim()).filter(Boolean));

  const primary = [];
  const secondary = [];
  const seen = new Set();

  const pushTag = (raw, { allowGeneric = false } = {}) => {
    const clean = cleanRawTag(raw, opts);
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    if (!allowGeneric && (GENERIC_TOPIC_TAGS.has(clean) || brandSet.has(clean))) {
      secondary.push(clean);
    } else {
      primary.push(clean);
    }
  };

  if (Array.isArray(script?.tags)) {
    for (const t of script.tags) pushTag(t);
  }
  if (Array.isArray(script?.storyTags)) {
    for (const t of script.storyTags) pushTag(t);
  }
  if (script?.figure) pushTag(script.figure);
  if (script?.subject) pushTag(normalizeEntitySubject(script.subject));

  return [...primary, ...secondary];
}

function resolveTagProfile(brand = {}, { isDoc = false } = {}) {
  const isUrdu = brand?.language === 'ur';
  const isHistory = isUrdu || /^history$/i.test(String(brand?.theme || '').trim());
  const isTech = brand?.topicSource === 'dailydev' || /^(tech|ai|dev)/i.test(String(brand?.theme || '').trim());
  const isMotivation = /^motivation$/i.test(String(brand?.theme || '').trim()) || /\bstoic/i.test(String(brand?.niche || ''));

  const overridePopular = isDoc ? brand?.docPopularTags : brand?.popularTags;
  const brandTags = (brand?.tags || []).map((t) => String(t || '').toLowerCase().trim()).filter(Boolean);

  if (isUrdu || isHistory) {
    const rawNiche = isDoc
      ? ['urdu history', 'urdu documentary', 'tareekh', ...brandTags]
      : ['urdu history', 'history', 'tareekh', ...brandTags.filter((t) => t !== 'history in urdu')];
    const popularTags = Array.isArray(overridePopular) && overridePopular.length
      ? overridePopular
      : (isDoc ? ['تاریخ', 'history'] : ['shorts', 'تاریخ', 'history']);
    return { nicheTags: [...new Set(rawNiche)], popularTags };
  }

  if (isTech) {
    const preferred = ['tech news', 'programming', 'coding', 'ai'];
    const rawNiche = [
      ...preferred,
      ...brandTags.filter((t) => !preferred.includes(t) && t !== 'developer news' && t !== 'software development'),
    ];
    const popularTags = Array.isArray(overridePopular) && overridePopular.length
      ? overridePopular
      : (isDoc ? ['tech news', 'programming'] : ['shorts', 'tech news', 'programming']);
    return { nicheTags: [...new Set(rawNiche)], popularTags };
  }

  if (isMotivation) {
    const preferred = ['stoicism', 'discipline', 'mindset'];
    const rawNiche = [
      ...preferred,
      ...brandTags.filter((t) => !preferred.includes(t) && t !== 'daily motivation'),
    ];
    const popularTags = Array.isArray(overridePopular) && overridePopular.length
      ? overridePopular
      : (isDoc ? ['motivation', 'philosophy', 'self improvement'] : ['shorts', 'motivation']);
    return { nicheTags: [...new Set(rawNiche)], popularTags };
  }

  const themeTag = String(brand?.theme || brand?.kwShort || '').toLowerCase().trim();
  const popularTags = Array.isArray(overridePopular) && overridePopular.length
    ? overridePopular
    : (isDoc
      ? [themeTag, 'documentary'].filter(Boolean)
      : ['shorts', themeTag, 'youtube shorts'].filter(Boolean));
  return { nicheTags: brandTags, popularTags: [...new Set(popularTags)] };
}

function appendUniqueHashtag(list, seenLower, raw, opts) {
  const clean = cleanRawTag(raw, opts);
  if (!clean) return false;
  const tag = formatHashtag(clean);
  if (!tag) return false;
  const key = tag.toLowerCase();
  if (seenLower.has(key)) return false;
  seenLower.add(key);
  list.push(tag);
  return true;
}

/**
 * Build 3-5 visible hashtags for a video description:
 * 1-2 specific topic tags FIRST (displayed above title), 1-2 niche/audience tags,
 * and 1-2 popular YouTube tags (#Shorts on Shorts, never on Docs).
 */
export function buildDescriptionHashtags({ script = {}, brand = {}, isDoc = false, max = 5, storyTagFilter = null } = {}) {
  const limit = Math.max(3, Math.min(5, Number(max) || 5));
  const isHistory = brand?.theme === 'History' || brand?.language === 'ur';
  const filterOpts = { isDoc, isHistory, asciiOnly: false, extraFilter: storyTagFilter };

  const topicTags = collectTopicTags({ script, brand, isDoc, asciiOnly: false, extraFilter: storyTagFilter });
  const { nicheTags, popularTags } = resolveTagProfile(brand, { isDoc });

  const specific = [];
  const niche = [];
  const popular = [];
  const seen = new Set();

  // Specific topic tags lead because YouTube displays the first 3 above the title.
  const maxSpecific = 2;
  for (const t of topicTags) {
    if (specific.length >= maxSpecific) break;
    appendUniqueHashtag(specific, seen, t, filterOpts);
  }

  // Reserve up to 2 popular slots (#Shorts / broad discovery) so niche tags cannot crowd them out.
  const popularTarget = Math.min(2, limit - specific.length);
  for (const t of popularTags) {
    if (popular.length >= popularTarget) break;
    appendUniqueHashtag(popular, seen, t, filterOpts);
  }

  const nicheSlots = Math.max(0, limit - specific.length - popular.length);
  for (const t of nicheTags) {
    if (niche.length >= nicheSlots) break;
    appendUniqueHashtag(niche, seen, t, filterOpts);
  }

  // Top up if the profile was narrower than `limit`.
  const extra = [];
  for (const pool of [topicTags.slice(maxSpecific), popularTags, nicheTags]) {
    for (const t of pool) {
      if (specific.length + niche.length + popular.length + extra.length >= limit) break;
      appendUniqueHashtag(extra, seen, t, filterOpts);
    }
  }

  // Order cleanly: [Specific..., Niche/Audience..., Popular (with #Shorts / #تاریخ last)].
  const tail = [...popular].sort((a, b) => {
    const rank = (x) => (x.toLowerCase() === '#shorts' ? 2 : /[^\x00-\x7F]/.test(x) ? 1 : 0);
    return rank(a) - rank(b);
  });
  return [...specific, ...niche, ...extra, ...tail].slice(0, limit);
}

/**
 * Build YouTube `snippet.tags` array (up to `maxCount` items and `maxChars` JSON length).
 * Specific topic tags come FIRST, followed by niche `brand.tags`, optional `trendTags`
 * (non-Urdu Shorts), and popular discovery tags at the tail.
 */
export function buildMetadataTags({
  script = {},
  page = null,
  brand = {},
  isDoc = false,
  maxCount = isDoc ? 15 : 12,
  maxChars = 450,
  storyTagFilter = null,
} = {}) {
  const isUrdu = brand?.language === 'ur';
  const isHistory = isUrdu || /^history$/i.test(String(brand?.theme || '').trim());
  const filterOpts = { isDoc, isHistory, asciiOnly: isUrdu, extraFilter: storyTagFilter };

  const topicTags = collectTopicTags({ script, brand, isDoc, asciiOnly: isUrdu, extraFilter: storyTagFilter }).slice(0, 5);
  const brandTags = (brand?.tags || [])
    .map((t) => cleanRawTag(t, filterOpts))
    .filter(Boolean);

  const brandAndTopic = new Set([...topicTags, ...brandTags]);
  const trendTags = (!isUrdu && !isDoc && Array.isArray(page?.trend?.hotKeywords))
    ? page.trend.hotKeywords
      .map((t) => cleanRawTag(t, filterOpts))
      .filter((t) => t && !brandAndTopic.has(t))
    : [];

  const requiredTail = isDoc
    ? (isUrdu ? ['urdu documentary', 'tareekhi documentary', 'history documentary'] : [String(brand?.theme || '').toLowerCase(), 'documentary'])
    : [
        ...(isUrdu ? ['history', 'shorts'] : ['shorts']),
        ...(brand?.topicSource !== 'dailydev' && !isUrdu ? ['life lessons'] : []),
        ...(brand?.topicSource === 'dailydev' || isUrdu ? ['youtube shorts'] : []),
      ];

  const cleanTail = [...new Set(requiredTail.map((t) => cleanRawTag(t, filterOpts)).filter(Boolean))];

  const headPool = [];
  const headSeen = new Set();
  for (const t of [...topicTags, ...brandTags, ...trendTags]) {
    if (!t || headSeen.has(t)) continue;
    headSeen.add(t);
    headPool.push(t);
  }

  // Reserve room inside maxCount so tail popular tags are preserved alongside topic/brand tags.
  const tailUnique = cleanTail.filter((t) => !headSeen.has(t));
  const reservedTailCount = Math.min(tailUnique.length, isDoc ? 3 : 2);
  const headLimit = Math.max(0, maxCount - reservedTailCount);

  const candidates = [...headPool.slice(0, headLimit), ...cleanTail];
  const out = [];
  const outSeen = new Set();
  let usedChars = 0;

  for (const t of candidates) {
    if (out.length >= maxCount) break;
    if (!t || outSeen.has(t)) continue;
    const cost = t.length + (t.includes(' ') ? 2 : 0) + (out.length ? 1 : 0);
    if (usedChars + cost > maxChars) continue;
    outSeen.add(t);
    out.push(t);
    usedChars += cost;
  }

  return out;
}
