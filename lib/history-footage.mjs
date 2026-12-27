// History Shorts visual waterfall (12-17, ankahi-tareekh):
// Every spoken line (and mid-beat cut when a beat runs > 4.2s) runs through
// a 3-layer free visual pipeline:
//   1. Stock Video (Pixabay Video + Vision crop check + cinema-bar removal)
//   2. Public-Domain Museum Art (Wikimedia CC0/PD -> Met v1.1 CC0 -> Cleveland
//      Museum of Art CC0 -> Art Institute of Chicago CC0 -> Pixabay Illustrations)
//      rendered into smooth 30fps animated Ken Burns / pan / vignette clips
//   3. Cloudflare Workers AI (@cf/black-forest-labs/flux-1-schnell, free tier)
//      prompted in classical miniature/oil style, with a simplified borderless
//      oil-painting backup prompt when the first check fails (guaranteed fresh visual)
//   4. Previous-shot continuation / re-animated fallback (no old clip library)
//
// Policy boundary (owner-approved): for non-religious history stories, allows
// historical battle paintings, miniatures, period silhouettes, cavalry, swords
// and reenactment clips while still blocking statues/idols, modern clothing/
// gear, cartoons, watermarks, gore, and sacred figures. Religious stories stay
// strictly figure-free (Islamic architecture, calligraphy, manuscripts, lamps).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { envOf } from './env.mjs';
import { resolveBinary } from './ffmpeg.mjs';
import { geminiJson } from './gemini-text.mjs';
import { recordKeyUsage, extractRateLimitHeaders, classifyQuotaError } from './usage-ledger.mjs';
import {
  cachedSearch, normQuery, pickFile, splitPoint, momentStarts, momentOptions,
  cropFilter, frameAt, makeAskVision, LINE_VISION_MODELS, parsePicks, parseProblems,
  MIN_SCORE, MIN_HOOK_SCORE, LAST_RESORT_SCORE, MAX_VISION_CALLS,
} from './line-footage.mjs';
import { urduVisualSpecs } from './urdu-script.mjs';
import { docVisualSpecs } from './urdu-doc.mjs';
import { isTimelessHit, loadUsed, markClipsUsed, ensureClipFile, askQueryModel } from '../youtube-clips.mjs';
import { isReligiousStory } from './clip-library.mjs';

export const HISTORY_SPLIT_SECONDS = 4.2;
export const MAX_DOC_VISION_CALLS = 72;
export const CF_MIN_SCORE = 4;
export const HISTORY_VISION_MODELS = [
  'gemini-3-flash-preview',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-3.7-flash',
  'gemini-3.8-flash',
  'gemini-3.5-flash',
];
export const ART_SEARCH_CACHE_DIR = 'pixabay-pool/art-search-cache';
export const ART_FILE_CACHE_DIR = 'pixabay-pool/art-cache';
export const CF_ART_CACHE_DIR = 'pixabay-pool/cf-art-cache';
const DAY_MS = 24 * 3600 * 1000;
const UA = 'AnkahiTareekh/1.0 (https://github.com/AsimRaza4565/everstoke)';

// Rejects modern scenes, statues/idols, cartoons, and overlays, while allowing
// period cavalry, swords, soldiers, battles, and ships for non-religious history.
const HISTORY_STOCK_BAD_TAGS = /ai generated|generated ai|\bai\b|green ?screen|chroma|countdown|subscribe|\btext\b|cartoon|anime|animation|animated|3d render|\brender\b|illustration|wedding|selfie|makeup|bikini|lingerie|\bnude\b|nudity|naked|statues?|sculptures?|idols?|bust|sphinx|pharaoh|laptop|smartphone|computer|office|skyscraper|traffic|\bcar\b|\bcars\b|highway|neon|airplane|aircraft/i;
const RELIGIOUS_SOLDIER_TAGS = /\b(knight|warrior|soldier|army|gladiator|samurai|viking|battle|warfare|combat|swordfight)\b/i;

export function isHistoryVideoHit(hit, seconds, taken = new Set(), { religious = false } = {}) {
  if (!hit || taken.has(String(hit.id))) return false;
  if ((hit.duration || 0) < seconds + 0.4) return false;
  if (!pickFile(hit)) return false;
  const tags = String(hit.tags || '');
  if (HISTORY_STOCK_BAD_TAGS.test(tags)) return false;
  return religious ? (isTimelessHit(hit) && !RELIGIOUS_SOLDIER_TAGS.test(tags)) : true;
}

/**
 * Resolve the Gemini API key for Ankahi vision checks cleanly so daily visual
 * verification uses Ankahi's dedicated secondary key (`GEMINI_API_KEY_ANKAHI_TAREEKH_2`)
 * and never touches the owner's reserved dry-run/failure `BACKUP_KEY`.
 */
export function visionGeminiKey(env = process.env) {
  return String(
    env.GEMINI_API_KEY_ANKAHI_TAREEKH_2
    || env.GEMINI_API_KEY_ANKAHI_VISION
    || env.GEMINI_API_KEY_ANKAHI_TAREEKH
    || env.GEMINI_API_KEY
    || ''
  ).trim();
}

/** Split spoken Urdu sections (>4.2s) into 1 or 2 concrete visual shots. */
export function planHistorySegments(script, voices = [], durs = []) {
  const specs = urduVisualSpecs(script);
  return specs.map((spec, i) => {
    const dur = Number(durs[i]) || 4;
    const words = voices[i]?.words || [];
    const cutAt = splitPoint(words, dur, HISTORY_SPLIT_SECONDS);
    if (cutAt && spec.split) {
      return {
        text: spec.text,
        dur,
        parts: [
          { visual: spec.visual, queries: spec.queries, sfx: spec.sfx, seconds: cutAt, startInSec: 0 },
          { visual: spec.split.visual, queries: spec.split.queries, sfx: spec.split.sfx, seconds: Math.round((dur - cutAt) * 100) / 100, startInSec: cutAt },
        ],
      };
    }
    return {
      text: spec.text,
      dur,
      parts: [{ visual: spec.visual, queries: spec.queries, sfx: spec.sfx, seconds: dur, startInSec: 0 }],
    };
  });
}

// ---------------------------------------------------------------------------
// Vision rules & prompts (relaxed safely for historical battle paintings/clips)
// ---------------------------------------------------------------------------
export function historyVisionRules(religious = false) {
  if (religious) {
    return `Score 0-10: 9-10 = clearly depicts the scene respectfully; 7-8 = good historical architectural/object match; 5-6 = loose mood; 0-4 = wrong.
Score 0-4 for: ANY human face, person, figure, prophet, saint, statue, sculpture, idol, painting of people, modern clothes/cars/buildings/phones, readable signs/logos/watermarks, cartoons/anime, gore or alcohol.
Allowed: historic mosques, arches, calligraphy, manuscripts, oil lamps, desert horizons, clouds, dawn/dusk architecture.`;
  }
  return `Score 0-10: 9-10 = striking, historically fitting visual for this line; 7-8 = clearly matches the scene; 5-6 = loose mood only; 0-4 = wrong or off-era.
ALLOWED (this is pre-1950 history): historical battle paintings, Mughal/Ottoman/Persian miniatures, period maps, manuscripts, fortresses, wooden warships, flames, charging horses, cavalry silhouettes, armored warriors/soldiers in period clothing, swords, archers, and close-ups of hands on scrolls/maps/weapons.
STRICTLY SCORE 0-4 FOR:
- anything modern: modern clothing (hoodies, jeans, sneakers, t-shirts, tourists, modern military camo), cars, paved road markings, street lamps, modern glass buildings, scaffolding, phones, laptops, motorboats
- small inset artworks framed inside wide paper/book/manuscript margins, ornate carpet folio borders, gallery walls, or museum mats (only full-frame art belongs here)
- static seated portraits when the line describes movement, battle, strategy, armies, or action
- statues, carved stone busts, idols or sculptures of people (sphinx/pharaoh faces included)
- any depiction of a prophet or religious sacred figure
- cartoons, 2D vector clip-art, anime, 3D video games, readable modern text/watermarks/logos, gore or nudity.`;
}

export function historyShortlistPrompt(part, scriptText, { religious = false, kind = 'video' } = {}) {
  const mediaDesc = kind === 'art'
    ? 'numbered historical artworks, museum paintings, and archival illustrations'
    : 'numbered stock video clips';
  return `You pick visuals for an Urdu YouTube history Short (pre-1950 history).
Full story summary: "${scriptText}"
Line being narrated (Roman Urdu): "${part.text}"
Wanted visual: ${part.visual}

The contact sheet shows ${mediaDesc}. Pick up to 3 numbers that best show "${part.visual}" for this story, best first.
${historyVisionRules(religious)}
Return JSON: {"picks":[{"number":1,"score":0}]}`;
}

export function historyMomentPrompt(part, scriptText, isHook, { religious = false, landscape = false } = {}) {
  const frameShape = landscape
    ? 'Each numbered option shows two frames of the same 16:9 widescreen shot: clip start (left) and clip end (right).'
    : 'Each numbered option shows two frames of the same 9:16 crop: shot start (left) and shot end (right).';
  return `Full story (Roman Urdu): "${scriptText}"
Line being narrated: "${part.text}"
Wanted visual: ${part.visual}

${frameShape} Pick the single clearest option and score the WORSE of the two frames.${isHook ? '\nOPENING HOOK (Frame 0 + Thumbnail): must show dramatic historical action or an unmistakable historical subject immediately — empty sky, plain walls, or calm water scores 0-4 here.' : ''}
${historyVisionRules(religious)}
Return JSON: {"pick":1,"score":0,"shows":"what is visible"}`;
}

export function historySuggestPrompt(part, tried, { religious = false } = {}) {
  return `Searches ${JSON.stringify(tried)} returned nothing clean for historical visual "${part.visual}" (line: "${part.text}").
Suggest 3 simple 1-3 word English stock-or-archive search phrases that depict this moment cleanly${religious ? ' (strictly architecture, lamps, manuscripts, or timeless scenery — NO people)' : ' (e.g. "cavalry charge", "ottoman miniature battle", "ancient fortress fire", "old map compass", "knight sword dark")'}. No modern terms, no years, no full sentences.
Return ONLY JSON: {"queries":["","",""]}`;
}

export function historyArtCheckPrompt(part, scriptText, { religious = false, isHook = false, landscape = false } = {}) {
  const frameDesc = landscape
    ? 'a horizontal 16:9 Urdu history documentary'
    : 'a vertical Urdu history Short';
  const regionAsk = landscape
    ? 'best focal region ("top", "center", "bottom", "left", or "right") for 16:9 widescreen framing'
    : 'best horizontal crop region ("left", "center", or "right") for vertical 9:16 framing';
  return `You inspect one artwork image before animating it for ${frameDesc}.
Story context: "${scriptText}"
Line narrated: "${part.text}"
Wanted scene: ${part.visual}

Evaluate visual quality, era accuracy, absence of museum borders/folio margins/labels/watermarks/glitches, and ${regionAsk}.${isHook ? '\nOPENING HOOK (Frame 0 & Thumbnail): MUST show full-bleed dramatic action, battle, charging riders, cannons, fire, or intense tension. Score 0-4 for static seated portraits, calm rooms, or any image framed inside decorative book/manuscript borders.' : '\nScore 0-4 if the image is mostly wide book/manuscript margins or decorative folio borders around a small miniature.'}
${historyVisionRules(religious)}
Return JSON: {"score":0,"focus":"center","shows":"brief description"}`;
}

// ---------------------------------------------------------------------------
// Public-domain museum & archive fetchers (Wikimedia CC0/PD, Met v1.1, CMA, AIC, Pixabay Illus)
// ---------------------------------------------------------------------------
function readCache(dir, key) {
  try {
    const file = path.join(dir, `${crypto.createHash('sha1').update(key).digest('hex')}.json`);
    if (Date.now() - fs.statSync(file).mtimeMs < DAY_MS) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { /* cache miss */ }
  return null;
}

function writeCache(dir, key, value) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${crypto.createHash('sha1').update(key).digest('hex')}.json`);
    fs.writeFileSync(file, JSON.stringify(value));
  } catch { /* best effort */ }
}

/** Strict Wikimedia Public-Domain / CC0 check (avoids Fair Use, NC, ND, and ambiguous SA). */
export function isWikimediaPublicDomain(meta = {}) {
  const lic = String(meta.LicenseShortName?.value || '').toLowerCase();
  const terms = String(meta.UsageTerms?.value || '').toLowerCase();
  const joined = `${lic} ${terms}`;
  if (!joined.trim() || /fair use|noncommercial|by-nc|by-nd|copyrighted|all rights reserved/.test(joined)) return false;
  return /\b(public domain|pd-old|pd-art|pd-us|pd-1923|cc0)\b/i.test(joined);
}

const WIKI_STATE = { misses: 0 };

export async function searchWikimediaArt(query, { fetchImpl = fetch } = {}) {
  const q = normQuery(query);
  if (!q) return [];
  const cached = readCache(ART_SEARCH_CACHE_DIR, `wiki:${q}`);
  if (cached) return cached;
  if (fetchImpl === fetch && WIKI_STATE.misses >= 2) return [];
  try {
    const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q)}&gsrlimit=10&gsrnamespace=6&prop=imageinfo&iiprop=url|size|extmetadata&iiurlwidth=1600&format=json`;
    const res = await fetchImpl(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return [];
    WIKI_STATE.misses = 0;
    const data = await res.json();
    const out = Object.values(data?.query?.pages || {})
      .map((p) => {
        const ii = p.imageinfo?.[0];
        if (!ii || !/\.(jpe?g|png)$/i.test(ii.url || '')) return null;
        if ((ii.width || 0) < 800 || (ii.height || 0) < 500) return null;
        if (!isWikimediaPublicDomain(ii.extmetadata)) return null;
        return {
          id: `wiki:${p.pageid || p.title}`,
          source: 'wikimedia',
          title: String(p.title || '').replace(/^File:/i, '').slice(0, 80),
          url: ii.thumburl || ii.url,
          thumbUrl: ii.thumburl || ii.url,
          width: ii.width,
          height: ii.height,
        };
      })
      .filter(Boolean)
      .slice(0, 6);
    writeCache(ART_SEARCH_CACHE_DIR, `wiki:${q}`, out);
    return out;
  } catch {
    if (fetchImpl === fetch) WIKI_STATE.misses++;
    return [];
  }
}

export async function searchMetArt(query, { fetchImpl = fetch } = {}) {
  const q = normQuery(query);
  if (!q) return [];
  const cached = readCache(ART_SEARCH_CACHE_DIR, `met:${q}`);
  if (cached) return cached;
  try {
    const s = await fetchImpl(
      `https://collectionapi.metmuseum.org/public/collection/v1.1/search?q=${encodeURIComponent(q)}&hasImages=true&isPublicDomain=true`,
      { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(7000) }
    );
    if (!s.ok) return [];
    const ids = (await s.json())?.objectIDs || [];
    const details = await Promise.all(ids.slice(0, 6).map(async (id) => {
      try {
        const r = await fetchImpl(`https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(5000) });
        if (!r.ok) return null;
        const o = await r.json();
        const imgUrl = o.primaryImage || o.primaryImageSmall;
        if (o.isPublicDomain && imgUrl) {
          return {
            id: `met:${id}`,
            source: 'met',
            title: String(o.title || q).slice(0, 80),
            url: imgUrl,
            thumbUrl: o.primaryImageSmall || imgUrl,
          };
        }
      } catch { /* ignore */ }
      return null;
    }));
    const out = details.filter(Boolean).slice(0, 4);
    writeCache(ART_SEARCH_CACHE_DIR, `met:${q}`, out);
    return out;
  } catch {
    return [];
  }
}

export async function searchClevelandArt(query, { fetchImpl = fetch } = {}) {
  const q = normQuery(query);
  if (!q) return [];
  const cached = readCache(ART_SEARCH_CACHE_DIR, `cma:${q}`);
  if (cached) return cached;
  try {
    const r = await fetchImpl(
      `https://openaccess-api.clevelandart.org/api/artworks/?q=${encodeURIComponent(q)}&cc0=1&has_image=1&limit=6`,
      { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(9000) }
    );
    if (!r.ok) return [];
    const rows = (await r.json())?.data || [];
    const out = rows
      .map((x) => {
        const imgUrl = x.images?.print?.url || x.images?.web?.url;
        const thumbUrl = x.images?.web?.url || imgUrl;
        if (!imgUrl) return null;
        return {
          id: `cma:${x.id || x.accession_number}`,
          source: 'cleveland',
          title: String(x.title || q).slice(0, 80),
          url: imgUrl,
          thumbUrl,
        };
      })
      .filter(Boolean)
      .slice(0, 4);
    writeCache(ART_SEARCH_CACHE_DIR, `cma:${q}`, out);
    return out;
  } catch {
    return [];
  }
}

export async function searchChicagoArt(query, { fetchImpl = fetch } = {}) {
  const q = normQuery(query);
  if (!q) return [];
  const cached = readCache(ART_SEARCH_CACHE_DIR, `aic:${q}`);
  if (cached) return cached;
  try {
    const r = await fetchImpl(
      `https://api.artic.edu/api/v1/artworks/search?q=${encodeURIComponent(q)}&query[term][is_public_domain]=true&fields=id,title,image_id&limit=6`,
      { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(9000) }
    );
    if (!r.ok) return [];
    const rows = (await r.json())?.data || [];
    const out = rows
      .filter((x) => x.image_id)
      .map((x) => ({
        id: `aic:${x.id}`,
        source: 'aic',
        title: String(x.title || q).slice(0, 80),
        url: `https://www.artic.edu/iiif/2/${x.image_id}/full/1200,/0/default.jpg`,
        thumbUrl: `https://www.artic.edu/iiif/2/${x.image_id}/full/600,/0/default.jpg`,
      }))
      .slice(0, 4);
    writeCache(ART_SEARCH_CACHE_DIR, `aic:${q}`, out);
    return out;
  } catch {
    return [];
  }
}

export async function searchPixabayIllustrations(query, { key = envOf('PIXABAY_API_KEY'), fetchImpl = fetch } = {}) {
  const q = normQuery(query);
  if (!q || !key) return [];
  const cached = readCache(ART_SEARCH_CACHE_DIR, `pixart:${q}`);
  if (cached) return cached;
  try {
    const r = await fetchImpl(
      `https://pixabay.com/api/?key=${encodeURIComponent(key)}&q=${encodeURIComponent(q)}&image_type=illustration&per_page=8&safesearch=true`,
      { signal: AbortSignal.timeout(12000) }
    );
    if (!r.ok) return [];
    const hits = (await r.json())?.hits || [];
    const out = hits
      .filter((h) => !HISTORY_STOCK_BAD_TAGS.test(String(h.tags || '').replace(/\billustration\b/gi, '')))
      .filter((h) => (h.imageWidth || 0) >= 900 && (h.largeImageURL || h.webformatURL))
      .map((h) => ({
        id: `piximg:${h.id}`,
        source: 'pixabay-art',
        title: String(h.tags || q).slice(0, 80),
        url: h.largeImageURL || h.webformatURL,
        thumbUrl: h.previewURL || h.webformatURL || h.largeImageURL,
      }))
      .slice(0, 4);
    writeCache(ART_SEARCH_CACHE_DIR, `pixart:${q}`, out);
    return out;
  } catch {
    return [];
  }
}

/** Canonical artwork URL key so identical scans across queries/sources deduplicate cleanly. */
export function normArtUrlKey(url) {
  return String(url || '')
    .toLowerCase()
    .replace(/\?.*$/, '')
    .replace(/\/\d+px-/, '/')
    .replace(/\.[a-z0-9]+$/, '');
}

/** 64-bit difference hash (9x8 luminance gradient) to catch resized/cropped duplicate artworks. */
export async function computeImageDHash(imageFile, { sharpLib = null } = {}) {
  try {
    const sharp = sharpLib || (await import('sharp')).default;
    const raw = await sharp(imageFile).resize(9, 8, { fit: 'fill' }).grayscale().raw().toBuffer();
    if (!raw || raw.length < 72) return null;
    let hash = 0n;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        hash = (hash << 1n) | (raw[y * 9 + x] > raw[y * 9 + x + 1] ? 1n : 0n);
      }
    }
    return hash;
  } catch {
    return null;
  }
}

export function dHashDistance(a, b) {
  if (typeof a !== 'bigint' || typeof b !== 'bigint') return 64;
  let x = a ^ b;
  let bits = 0;
  while (x > 0n) { bits += Number(x & 1n); x >>= 1n; }
  return bits;
}

export function isNearDuplicateHash(hash, usedHashes = [], maxDist = 6) {
  if (typeof hash !== 'bigint') return false;
  return usedHashes.some((h) => dHashDistance(hash, h) <= maxDist);
}

/** Query all CC0/public-domain art sources for up to 3 query variants and deduplicate by id & URL. */
export async function searchHistoryArtPool(queries, { religious = false, taken = new Set(), fetchImpl = fetch, pixabayKey = envOf('PIXABAY_API_KEY') } = {}) {
  const pool = new Map();
  const seenUrls = new Set();
  const uniqueQs = [...new Set((queries || []).map(normQuery).filter(Boolean))].slice(0, 3);
  for (const q of uniqueQs) {
    const batches = await Promise.all([
      searchWikimediaArt(q, { fetchImpl }),
      searchMetArt(q, { fetchImpl }),
      searchClevelandArt(q, { fetchImpl }),
      searchChicagoArt(q, { fetchImpl }),
      ...(religious || !pixabayKey ? [] : [searchPixabayIllustrations(q, { key: pixabayKey, fetchImpl })]),
    ]);
    for (const item of batches.flat()) {
      const uKey = normArtUrlKey(item?.url);
      if (item && !taken.has(String(item.id)) && !(uKey && (taken.has(`url:${uKey}`) || seenUrls.has(uKey))) && !pool.has(item.id)) {
        if (uKey) seenUrls.add(uKey);
        pool.set(item.id, { ...item, _query: q });
      }
      if (pool.size >= 8) return [...pool.values()];
    }
    if (pool.size >= 4) break;
  }
  return [...pool.values()];
}

// ---------------------------------------------------------------------------
// Cloudflare Workers AI fallback (@cf/black-forest-labs/flux-1-schnell)
// ---------------------------------------------------------------------------
/** Pick the clearest 2-6 word core subject for a simplified Cloudflare backup painting. */
export function simplifyHistoryScene(part = {}) {
  const q = normQuery((part.queries || [])[0] || '');
  if (q) return q;
  const raw = String(part.visual || part.text || '')
    .replace(/["`()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return raw ? raw.split(' ').slice(0, 6).join(' ') : 'ancient stone fortress';
}

/** Build the primary or simplified borderless oil-painting prompt for Cloudflare FLUX. */
export function buildCloudflareArtPrompt(visual, { religious = false, variant = '', simple = false, landscape = false } = {}) {
  const fallbackScene = religious ? 'historic mosque courtyard at twilight' : 'ancient fortress under dramatic twilight';
  const scene = String(visual || fallbackScene).replace(/["`]/g, '').trim() || fallbackScene;
  const framing = landscape ? (variant ? `wide horizontal 16:9 composition, ${variant}` : 'wide horizontal 16:9 composition') : variant;
  const tail = framing ? ` (${framing})` : '';
  if (simple) {
    if (religious) {
      return `Borderless classical Islamic architectural oil painting, peaceful ${scene}, historic stone arches glowing under warm brass oil lamps, atmospheric shadows, ancient twilight courtyard, unframed empty sanctuary${tail}`;
    }
    return `Borderless classical historical oil painting, wide dramatic shot of ${scene}, moody warm firelight and drifting smoke, dark atmospheric museum canvas, rich chiaroscuro shadows, unframed full-bleed artwork${tail}`;
  }
  if (religious) {
    return `16th century Persian Islamic illuminated architectural painting, warm oil lamp candlelight, intricate calligraphy and historic mosque arches, timeless museum archive style, zero people, zero figures, zero readable text, Depicting: ${scene}${tail}`;
  }
  return `Classical 16th century Ottoman and Mughal miniature painting blended with dramatic historical oil painting style, full bleed edge-to-edge composition without borders or frames, rich warm brushwork, moody dusty chiaroscuro light, strictly no modern objects, no statues, no text, no watermarks. Scene: ${scene}${tail}`;
}

export async function generateCloudflareHistoryArt(visual, {
  religious = false,
  variant = '',
  simple = false,
  landscape = false,
  accountId = envOf('CLOUDFLARE_ACCOUNT_ID'),
  apiToken = envOf('CLOUDFLARE_API_TOKEN'),
  cacheDir = CF_ART_CACHE_DIR,
  fetchImpl = fetch,
} = {}) {
  if (!accountId || !apiToken) return null;
  const prompt = buildCloudflareArtPrompt(visual, { religious, variant, simple, landscape });
  const hash = crypto.createHash('sha1').update(prompt).digest('hex');
  fs.mkdirSync(cacheDir, { recursive: true });
  const out = path.join(cacheDir, `cf-${hash}.png`);
  try {
    if (fs.existsSync(out) && fs.statSync(out).size > 20 * 1024) {
      return { id: `cf:${hash.slice(0, 12)}`, file: path.resolve(out), source: 'cloudflare', prompt };
    }
  } catch { /* regenerate */ }
  const res = await fetchImpl(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/black-forest-labs/flux-1-schnell`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(45000),
      body: JSON.stringify({ prompt, steps: 4 }),
    }
  );
  const rl = extractRateLimitHeaders(res);
  if (!res.ok) {
    await recordKeyUsage({
      key_name: 'CLOUDFLARE_API_TOKEN', provider: 'cloudflare', channel_id: process.env.YT_CHANNEL_SLUG || 'ankahi-tareekh',
      action: 'image-gen', model: '@cf/black-forest-labs/flux-1-schnell', ok: false, http_status: res.status,
      error_class: classifyQuotaError(res.status), ...rl,
    }, { skip: fetchImpl !== fetch });
    throw new Error(`Cloudflare AI HTTP ${res.status}`);
  }
  const ct = String(res.headers?.get?.('content-type') || '');
  let buf = null;
  if (ct.includes('json')) {
    const json = await res.json();
    const b64 = json?.result?.image;
    if (!json?.success || !b64) {
      await recordKeyUsage({
        key_name: 'CLOUDFLARE_API_TOKEN', provider: 'cloudflare', channel_id: process.env.YT_CHANNEL_SLUG || 'ankahi-tareekh',
        action: 'image-gen', model: '@cf/black-forest-labs/flux-1-schnell', ok: false, http_status: res.status,
        error_class: 'parse_error', ...rl,
      }, { skip: fetchImpl !== fetch });
      throw new Error(`Cloudflare AI invalid payload`);
    }
    buf = Buffer.from(b64, 'base64');
  } else {
    buf = Buffer.from(await res.arrayBuffer());
  }
  if (!buf || buf.length < 20 * 1024) {
    await recordKeyUsage({
      key_name: 'CLOUDFLARE_API_TOKEN', provider: 'cloudflare', channel_id: process.env.YT_CHANNEL_SLUG || 'ankahi-tareekh',
      action: 'image-gen', model: '@cf/black-forest-labs/flux-1-schnell', ok: false, http_status: res.status,
      error_class: 'empty_response', ...rl,
    }, { skip: fetchImpl !== fetch });
    throw new Error('Cloudflare AI empty image');
  }
  await recordKeyUsage({
    key_name: 'CLOUDFLARE_API_TOKEN', provider: 'cloudflare', channel_id: process.env.YT_CHANNEL_SLUG || 'ankahi-tareekh',
    action: 'image-gen', model: '@cf/black-forest-labs/flux-1-schnell', ok: true, http_status: res.status, ...rl,
  }, { skip: fetchImpl !== fetch });
  fs.writeFileSync(out, buf);
  return { id: `cf:${hash.slice(0, 12)}`, file: path.resolve(out), source: 'cloudflare', prompt };
}

// ---------------------------------------------------------------------------
// FFmpeg helpers: black-bar stripper & animated Ken Burns painting renderer
// ---------------------------------------------------------------------------
/** Detect equal top/bottom letterbox bars on landscape stock footage cleanly. */
export function parseBarCropFilter(ffmpegStderr) {
  const log = String(ffmpegStderr || '');
  const size = log.match(/Video:.*?, (\d{3,5})x(\d{3,5})/);
  const matches = [...log.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)];
  const last = matches[matches.length - 1];
  if (!size || !last) return '';
  const height = Number(size[2]);
  const h = Number(last[2]);
  const top = Number(last[4]);
  const bottom = height - h - top;
  const isBar = top > height * 0.01 && top < height * 0.16 && Math.abs(top - bottom) <= Math.max(4, height * 0.008);
  return isBar && h > 200 ? `crop=iw:${h - 4}:0:${top + 2},` : '';
}

export function detectBarCrop(file, start = 0, { ff = resolveBinary('ffmpeg'), execImpl = execFileSync } = {}) {
  try {
    const stderr = execImpl(ff, [
      '-hide_banner', '-ss', String(Math.max(0, Number(start) || 0)), '-i', file,
      '-t', '1', '-an', '-vf', 'cropdetect=limit=20:round=2:reset=0', '-f', 'null', '-',
    ], { encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'], timeout: 15000 });
    return parseBarCropFilter(stderr);
  } catch {
    return '';
  }
}

const FOCUS_MAP = { left: 0.25, center: 0.5, right: 0.75 };
const FOCUS_Y_MAP = { top: 0.25, center: 0.5, bottom: 0.75 };
/**
 * Build an upscaled 30fps Ken Burns / pan / color-grade + vignette filtergraph
 * so still museum paintings and historical illustrations play as rich motion
 * clips rather than frozen slides (portrait 1080x1920 default, or landscape 1920x1080).
 */
export function buildArtAnimationFilter({ seconds, mode = 0, focus = 'center', fps = 30, orientation = 'portrait' } = {}) {
  const dur = Math.max(1.5, Number(seconds) || 4);
  const frames = Math.max(45, Math.ceil(dur * fps));
  const fx = typeof focus === 'number' ? Math.min(0.85, Math.max(0.15, focus)) : (FOCUS_MAP[focus] ?? 0.5);
  const fy = typeof focus === 'number' ? 0.5 : (FOCUS_Y_MAP[focus] ?? 0.5);
  const style = Math.abs(Number(mode) || 0) % 4;
  const isLandscape = orientation === 'landscape';
  let motion;
  if (isLandscape) {
    if (style === 2 || style === 3) {
      // Scale beyond 3200x1800 before cropping 2880x1620 -> 1920x1080 so even 16:9 paintings sweep smoothly
      const dir = style === 2 ? `t/${dur.toFixed(2)}` : `(1-t/${dur.toFixed(2)})`;
      motion = `scale='max(3200,ceil(iw*1800/ih))':'max(1800,ceil(ih*3200/iw))',crop=2880:1620:'(iw-2880)*min(1,max(0,${dir}))':'(ih-1620)*min(1,max(0,${dir}))',scale=1920:1080:flags=lanczos,fps=${fps}`;
    } else {
      const pre = `scale=2880:1620:force_original_aspect_ratio=increase,crop=2880:1620:'max(0,min(iw-2880,iw*${fx}-1440))':'max(0,min(ih-1620,ih*${fy}-810))'`;
      const zExpr = style === 0 ? `1+0.20*on/${frames}` : `1.21-0.20*on/${frames}`;
      const driftX = style === 0 ? `0.42+0.16*on/${frames}` : `0.58-0.16*on/${frames}`;
      motion = `${pre},zoompan=z='${zExpr}':x='(iw-iw/zoom)*(${driftX})':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=${fps}`;
    }
  } else if (style === 2 || style === 3) {
    // Wide smooth sweep across landscape/square paintings without stretching aspect ratio
    const dir = style === 2 ? `t/${dur.toFixed(2)}` : `(1-t/${dur.toFixed(2)})`;
    motion = `scale='max(1620,ceil(iw*2880/ih))':'max(2880,ceil(ih*1620/iw))',crop=1620:2880:'(iw-1620)*min(1,max(0,${dir}))':'(ih-2880)/2',scale=1080:1920:flags=lanczos,fps=${fps}`;
  } else {
    // Upscale cleanly to 1620x2880 canvas before zoompan so push-in / pull-out never jitters
    const pre = `scale=1620:2880:force_original_aspect_ratio=increase,crop=1620:2880:'max(0,min(iw-1620,iw*${fx}-810))':'(ih-2880)/2'`;
    const zExpr = style === 0 ? `1+0.14*on/${frames}` : `1.15-0.14*on/${frames}`;
    motion = `${pre},zoompan=z='${zExpr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1080x1920:fps=${fps}`;
  }
  return `${motion},eq=contrast=1.06:saturation=1.08,vignette=angle=PI/4.5,setsar=1,format=yuv420p`;
}

export function renderArtToClip(imageFile, seconds, outFile, { mode = 0, focus = 'center', orientation = 'portrait', ff = resolveBinary('ffmpeg'), execImpl = execFileSync } = {}) {
  const dur = Math.max(1.5, Number(seconds) || 4) + 0.6;
  const style = Math.abs(Number(mode) || 0) % 4;
  const isPan = style === 2 || style === 3;
  const vf = buildArtAnimationFilter({ seconds: dur, mode, focus, orientation });
  // Pan uses -loop 1 so timestamp `t` advances across the still; zoompan emits `d` frames from a single frame
  const inputArgs = isPan ? ['-loop', '1', '-i', imageFile, '-t', dur.toFixed(2)] : ['-i', imageFile];
  execImpl(ff, [
    '-y', ...inputArgs,
    '-vf', vf,
    '-an', '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', outFile,
  ], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 180000 });
  return { file: path.resolve(outFile), start: 0, duration: dur };
}

// ---------------------------------------------------------------------------
// I/O + Waterfall picker
// ---------------------------------------------------------------------------
async function downloadArtImage(cand, dir = ART_FILE_CACHE_DIR, { fetchImpl = fetch } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const key = crypto.createHash('sha1').update(String(cand.id || cand.url)).digest('hex').slice(0, 16);
  const ext = /\.png(\?|$)/i.test(cand.url) ? 'png' : 'jpg';
  const file = path.join(dir, `art-${key}.${ext}`);
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > 15 * 1024) return file;
  } catch { /* re-download */ }
  const res = await fetchImpl(cand.url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`Art download HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 15 * 1024) throw new Error('Art file too small');
  fs.writeFileSync(file, buf);
  return file;
}

export async function makeHistoryDeps({ budget, askVision, askText, fontsCss, orientation = 'portrait', fetchImpl = fetch, pixabayKey = envOf('PIXABAY_API_KEY'), workDir = 'pixabay-pool/yt-script-build', log = console.log }) {
  const { default: sharp } = await import('sharp');
  const isLandscape = orientation === 'landscape';
  const SHEET = { cols: 4, w: 320, h: 180 };
  const TILE = { w: 135, h: 240, gap: 14 };
  const LAND_TILE = { w: 240, h: 135, gap: 14 };
  const ff = resolveBinary('ffmpeg');
  const labelSvg = (width, height, labels, size = 26) => {
    const els = labels.map(({ x, y, n }) => `<rect x="${x}" y="${y}" width="${size * 1.75}" height="${size * 1.3}" fill="#000"/><text x="${x + 7}" y="${y + size}" font-family="'Anton', 'Impact', sans-serif" font-size="${size}" fill="#FFE600">${n}</text>`);
    return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><style>${fontsCss}</style></defs>${els.join('')}</svg>`);
  };
  const look = async (prompt, imgs) => {
    budget.vision++;
    return askVision(prompt, Array.isArray(imgs) ? imgs : [imgs]);
  };
  const buildSheet = async (items, thumbOf) => {
    const imgs = await Promise.all(items.map(async (item) => {
      const url = thumbOf(item);
      if (!url) return null;
      try {
        const res = await fetchImpl(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
        return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
      } catch { return null; }
    }));
    const usable = items.map((item, i) => ({ item, img: imgs[i] })).filter((x) => x.img);
    if (!usable.length) return null;
    const { cols, w, h } = SHEET;
    const width = cols * w;
    const height = Math.ceil(usable.length / cols) * h;
    const tiles = await Promise.all(usable.map(async ({ img }, i) => ({
      input: await sharp(img).resize(w, h, { fit: 'contain', background: '#000' }).jpeg().toBuffer(),
      left: (i % cols) * w, top: Math.floor(i / cols) * h,
    })));
    const labels = usable.map((_, i) => ({ x: (i % cols) * w, y: Math.floor(i / cols) * h, n: i + 1 }));
    const image = await sharp({ create: { width, height, channels: 3, background: '#000' } })
      .composite([...tiles, { input: labelSvg(width, height, labels), left: 0, top: 0 }]).jpeg({ quality: 85 }).toBuffer();
    return { image, hits: usable.map((u) => u.item) };
  };

  return {
    searchVideos: (q) => cachedSearch(q, { key: pixabayKey, fetchImpl }),
    searchArt: (queries, religious, taken) => searchHistoryArtPool(queries, { religious, taken, fetchImpl, pixabayKey }),
    async videoSheet(hits) {
      return buildSheet(hits, (h) => h.videos?.tiny?.thumbnail || h.videos?.small?.thumbnail || h.videos?.medium?.thumbnail);
    },
    async artSheet(arts) {
      return buildSheet(arts, (a) => a.thumbUrl || a.url);
    },
    async shortlist(part, scriptText, sheet, { religious = false, kind = 'video' } = {}) {
      const r = await look(historyShortlistPrompt(part, scriptText, { religious, kind }), sheet.image);
      return parsePicks(r, sheet.hits);
    },
    downloadVideo: (hit) => ensureClipFile(hit, hit._query || 'history', pickFile(hit).url),
    downloadArt: (cand) => downloadArtImage(cand, ART_FILE_CACHE_DIR, { fetchImpl }),
    async moment(part, scriptText, isHook, file, hit, seconds, { religious = false } = {}) {
      const starts = momentStarts(hit.duration, seconds);
      if (isLandscape) {
        const { w, h, gap } = LAND_TILE;
        const width = starts.length * (w * 2 + gap);
        const height = h + gap;
        const tiles = [];
        for (const [c, start] of starts.entries()) {
          for (const [half, at] of [0.1, 0.85].entries()) {
            let img;
            try { img = frameAt(file, start + seconds * at, 480, ff); } catch { continue; }
            tiles.push({
              input: await sharp(img).resize(w, h, { fit: 'cover', position: 'centre' }).jpeg().toBuffer(),
              left: c * (w * 2 + gap) + half * w, top: 0,
            });
          }
        }
        if (!tiles.length) return null;
        const labels = starts.map((_, c) => ({ x: c * (w * 2 + gap), y: 0, n: c + 1 }));
        const image = await sharp({ create: { width, height, channels: 3, background: '#FF00FF' } })
          .composite([...tiles, { input: labelSvg(width, height, labels, 22), left: 0, top: 0 }]).jpeg({ quality: 88 }).toBuffer();
        const r = await look(historyMomentPrompt(part, scriptText, isHook, { religious, landscape: true }), image);
        const s = starts[Number(r?.pick) - 1];
        if (s === undefined) return r ? { start: starts[0] ?? 0, focusX: 0.5, score: 0, shows: `no option fits: ${String(r.shows || '').slice(0, 80)}` } : null;
        return { start: s, focusX: 0.5, score: Number(r.score) || 0, shows: String(r.shows || '').slice(0, 120) };
      }
      const options = momentOptions(starts);
      const { w, h, gap } = TILE;
      const width = starts.length * (w * 2 + gap);
      const height = 3 * (h + gap);
      const tiles = [];
      for (const [c, start] of starts.entries()) {
        for (const [half, at] of [0.1, 0.85].entries()) {
          let img;
          try { img = frameAt(file, start + seconds * at, 480, ff); } catch { continue; }
          const meta = await sharp(img).metadata();
          const cropW = Math.round(Math.min(meta.width, meta.height * 9 / 16));
          for (const [row, focus] of [0.2, 0.5, 0.8].entries()) {
            const sx = Math.round(Math.min(Math.max(meta.width * focus - cropW / 2, 0), meta.width - cropW));
            tiles.push({
              input: await sharp(img).extract({ left: sx, top: 0, width: cropW, height: meta.height }).resize(w, h, { fit: 'fill' }).jpeg().toBuffer(),
              left: c * (w * 2 + gap) + half * w, top: row * (h + gap),
            });
          }
        }
      }
      if (!tiles.length) return null;
      const labels = options.map((o, i) => ({ x: o.c * (w * 2 + gap), y: o.row * (h + gap), n: i + 1 }));
      const image = await sharp({ create: { width, height, channels: 3, background: '#FF00FF' } })
        .composite([...tiles, { input: labelSvg(width, height, labels, 24), left: 0, top: 0 }]).jpeg({ quality: 88 }).toBuffer();
      const r = await look(historyMomentPrompt(part, scriptText, isHook, { religious }), image);
      const o = options[Number(r?.pick) - 1];
      if (!o) return r ? { start: options[0]?.start ?? 0, focusX: 0.5, score: 0, shows: `no option fits: ${String(r.shows || '').slice(0, 80)}` } : null;
      return { start: o.start, focusX: o.focusX, score: Number(r.score) || 0, shows: String(r.shows || '').slice(0, 120) };
    },
    async checkArtImage(part, scriptText, imageFile, { religious = false, isHook = false } = {}) {
      try {
        const buf = await sharp(imageFile).resize(720, 720, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
        const r = await look(historyArtCheckPrompt(part, scriptText, { religious, isHook, landscape: isLandscape }), buf);
        if (!r) return { score: 6, focus: 'center', shows: 'vision unavailable' };
        const validFocus = isLandscape ? ['top', 'center', 'bottom', 'left', 'right'] : ['left', 'center', 'right'];
        return {
          score: Number(r.score) || 0,
          focus: validFocus.includes(r.focus) ? r.focus : 'center',
          shows: String(r.shows || '').slice(0, 120),
        };
      } catch {
        return { score: 0, focus: 'center', shows: 'unreadable art image' };
      }
    },
    generateAiArt: (visual, opts) => generateCloudflareHistoryArt(visual, { ...opts, fetchImpl }),
    artHash: (imageFile) => computeImageDHash(imageFile, { sharpLib: sharp }),
    animateArt: (imageFile, seconds, tag, opts) => {
      fs.mkdirSync(workDir, { recursive: true });
      const out = path.join(workDir, `art-${tag}.mp4`);
      return renderArtToClip(imageFile, seconds, out, { orientation, ...opts, ff });
    },
    suggest: async (part, tried, { religious = false } = {}) => {
      budget.text = (budget.text || 0) + 1;
      const r = await askText(historySuggestPrompt(part, tried, { religious }));
      return Array.isArray(r?.queries) ? r.queries.map(String) : [];
    },
    askVision,
    log,
  };
}

/**
 * Find the visual clip for one history shot through the 3-step free waterfall:
 *   1. Stock video (Pixabay Video + Vision moment check)
 *   2. Public-domain Museum Art (Wikimedia / Met / CMA / AIC / Pixabay Illus)
 *   3. Cloudflare AI painted fallback (flux-1-schnell classical oil/miniature)
 */
export async function findHistoryPartClip(part, {
  isHook = false,
  seconds,
  scriptText,
  religious = false,
  taken,
  usedHashes = [],
  budget,
  deps,
  artIndex = 0,
  videoRounds = 2,
  maxVideoPicks = 2,
  maxArtPicks = 2,
  landscape = false,
  log = () => {},
}) {
  const wanted = isHook ? MIN_HOOK_SCORE : MIN_SCORE;
  let queries = (part.queries || []).map(normQuery).filter(Boolean);
  if (!queries.length) queries = [normQuery(part.visual || part.text).split(' ').slice(0, 3).join(' ')];
  const tried = new Set();
  let spare = null;

  const checkDupHash = async (file) => {
    const h = deps.artHash ? await deps.artHash(file).catch(() => null) : null;
    if (h !== null && isNearDuplicateHash(h, usedHashes)) return { dup: true, hash: h };
    return { dup: false, hash: h };
  };

  // --- Step 1: Stock video (exits immediately if Pixabay key unavailable) ---
  let videoUnavailable = false;
  for (let round = 0; round < videoRounds && !videoUnavailable; round++) {
    if (budget.down || budget.vision >= budget.max) break;
    const pool = new Map();
    for (const q of queries.filter((x) => !tried.has(x))) {
      tried.add(q);
      let hits = [];
      try { hits = await deps.searchVideos(q); } catch (e) {
        const msg = String(e?.message || e).slice(0, 70);
        log(`video search "${q}" failed: ${msg}`);
        if (/missing/i.test(msg)) { videoUnavailable = true; break; }
        continue;
      }
      hits.filter((h) => isHistoryVideoHit(h, seconds, taken, { religious }))
        .slice(0, 6)
        .forEach((h) => { if (!pool.has(h.id)) pool.set(h.id, { ...h, _query: q }); });
    }
    if (videoUnavailable) break;
    const hits = [...pool.values()].slice(0, 12);
    if (hits.length) {
      let picks = [];
      try {
        const sheet = await deps.videoSheet(hits);
        picks = sheet ? await deps.shortlist(part, scriptText, sheet, { religious, kind: 'video' }) : [];
      } catch (e) { log(`video contact sheet failed: ${String(e?.message || e).slice(0, 70)}`); }
      for (const hit of picks.slice(0, maxVideoPicks)) {
        if (budget.down || budget.vision >= budget.max) break;
        if (taken.has(String(hit.id))) continue;
        taken.add(String(hit.id));
        let file;
        try { file = await deps.downloadVideo(hit); } catch { continue; }
        let m = null;
        try { m = await deps.moment(part, scriptText, isHook, file, hit, seconds, { religious }); } catch { /* next */ }
        if (!m) continue;
        const clip = { kind: 'video', file, id: hit.id, duration: hit.duration || 0, query: hit._query || '', ...m };
        if (m.score >= wanted) return { status: 'match', ...clip };
        if (m.score >= LAST_RESORT_SCORE && m.score > (spare?.score ?? -1)) spare = clip;
      }
    }
    if (round + 1 < videoRounds && !budget.down && budget.vision < budget.max) {
      try {
        const more = (await deps.suggest(part, [...tried], { religious })) || [];
        queries = more.map(normQuery).filter((q) => q && !tried.has(q)).slice(0, 3);
        if (!queries.length) break;
      } catch { break; }
    }
  }

  // --- Step 2: Public-domain museum & historical art (animated Ken Burns) ---
  if (!budget.down && budget.vision < budget.max && deps.searchArt) {
    const artQueries = [...new Set([...(part.queries || []).map(normQuery), ...queries].filter(Boolean))];
    let arts = [];
    try { arts = await deps.searchArt(artQueries, religious, taken); } catch { arts = []; }
    if (arts.length) {
      let picks = arts.slice(0, maxArtPicks);
      if (arts.length > maxArtPicks) {
        try {
          const sheet = await deps.artSheet(arts);
          if (sheet) picks = await deps.shortlist(part, scriptText, sheet, { religious, kind: 'art' });
        } catch { /* fallback to top candidates */ }
      }
      for (const cand of picks.slice(0, maxArtPicks)) {
        const uKey = normArtUrlKey(cand.url);
        if (taken.has(String(cand.id)) || (uKey && taken.has(`url:${uKey}`))) continue;
        taken.add(String(cand.id));
        if (uKey) taken.add(`url:${uKey}`);
        let imgFile;
        try { imgFile = await deps.downloadArt(cand); } catch { continue; }
        const { dup, hash } = await checkDupHash(imgFile);
        if (dup) { log(`skipped visual duplicate artwork ${cand.id}`); continue; }
        const verdict = budget.vision < budget.max && !budget.down
          ? await deps.checkArtImage(part, scriptText, imgFile, { religious, isHook })
          : { score: 6, focus: 'center', shows: cand.title };
        if (verdict.score >= LAST_RESORT_SCORE) {
          try {
            const anim = await deps.animateArt(imgFile, seconds, `${artIndex}-${crypto.createHash('md5').update(String(cand.id)).digest('hex').slice(0, 6)}`, {
              mode: artIndex,
              focus: verdict.focus,
            });
            const clip = {
              kind: 'art',
              file: anim.file,
              sourceImg: imgFile,
              artHash: hash,
              id: cand.id,
              duration: anim.duration,
              start: 0,
              focusX: 0.5,
              score: verdict.score,
              shows: `${cand.source} art: ${verdict.shows || cand.title}`,
              query: cand._query || '',
            };
            if (verdict.score >= wanted) return { status: 'match', ...clip };
            if (verdict.score > (spare?.score ?? -1)) spare = clip;
          } catch (e) {
            log(`art animation failed (${cand.id}): ${String(e?.message || e).slice(0, 70)}`);
          }
        }
      }
    }
  }

  // --- Step 3: Cloudflare Workers AI classical painting fallback (primary -> simplified oil backup) ---
  if (deps.generateAiArt && (!spare || (isHook && spare.score < wanted))) {
    const simpleScene = simplifyHistoryScene(part);
    const aiTries = [
      { visual: part.visual || part.text, simple: false, variant: '', tag: 'v1' },
      { visual: simpleScene, simple: true, variant: isHook ? 'dramatic wide action composition, ember smoke' : '', tag: 'v2' },
    ];
    for (const attempt of aiTries) {
      try {
        if (attempt.simple) log(`retrying Cloudflare art with simplified prompt ("${attempt.visual}")`);
        const genOpts = {
          religious,
          ...(landscape ? { landscape: true } : {}),
          ...(attempt.simple ? { simple: true } : {}),
          ...(attempt.variant ? { variant: attempt.variant } : {}),
        };
        const gen = await deps.generateAiArt(attempt.visual, genOpts);
        if (!gen?.file || taken.has(String(gen.id))) continue;
        const { dup, hash } = await checkDupHash(gen.file);
        if (dup) continue;
        let ok = true;
        let focus = 'center';
        let score = 7;
        let shows = `painted scene: ${String(attempt.visual || '').slice(0, 70)}`;
        if (!budget.down && budget.vision < budget.max) {
          const v = await deps.checkArtImage(part, scriptText, gen.file, { religious, isHook });
          ok = v.score >= CF_MIN_SCORE;
          focus = v.focus;
          score = v.score;
          shows = `cf art: ${v.shows}`;
        }
        taken.add(String(gen.id));
        if (ok) {
          const anim = await deps.animateArt(gen.file, seconds, `cf-${artIndex}-${attempt.tag}`, { mode: artIndex, focus });
          const clip = { kind: 'cf-art', file: anim.file, sourceImg: gen.file, artHash: hash, id: gen.id, duration: anim.duration, start: 0, focusX: 0.5, score, shows, query: 'cloudflare-art' };
          if (score >= wanted) return { status: 'match', ...clip };
          if (!spare || score > spare.score) spare = clip;
          if (!isHook) break;
        }
      } catch (e) {
        log(`Cloudflare art skipped: ${String(e?.message || e).slice(0, 80)}`);
      }
    }
  }

  if (spare) return { status: 'spare', ...spare };
  return { status: 'none', why: 'no video, art, or painted fallback matched' };
}

/** Shift video offset or re-animate still art so an emergency reuse never replays frame 0 identically. */
async function reuseVisualWithMotion(srcClip, partSec, tag, mode, deps) {
  let file = srcClip.file;
  let start = srcClip.start || 0;
  if (srcClip.kind === 'video' && srcClip.duration && srcClip.duration > partSec + (srcClip.seconds || 0) + 0.5) {
    start = (srcClip.start || 0) + (srcClip.seconds || 0);
  } else if ((srcClip.kind === 'art' || srcClip.kind === 'cf-art') && srcClip.sourceImg && deps?.animateArt) {
    try { file = (await deps.animateArt(srcClip.sourceImg, partSec + 0.4, tag, { mode, focus: 'center' })).file; } catch { /* keep */ }
  }
  return { file, start };
}

/**
 * Collect the full shot list for one Ankahi history Short. Never repeats clips
 * or restarts a zoomed painting from frame 0 across consecutive shots, and never
 * pulls unrelated clips from the legacy clip-library or borrows Sentence 1 for Hook.
 */
export async function collectHistoryFootage({
  slug = 'ankahi-tareekh',
  segments,
  scriptText,
  religious = false,
  deps,
  taken = new Set(),
  budget = { vision: 0, max: MAX_VISION_CALLS },
  videoRounds = 2,
  maxVideoPicks = 2,
  maxArtPicks = 2,
  landscape = false,
  log = console.log,
}) {
  const stats = { video: 0, art: 0, cfArt: 0, spare: 0, kept: 0, borrowed: 0 };
  const shots = [];
  const usedFiles = new Set();
  const usedHashes = [];
  let prev = null;
  let artSeq = 0;

  for (const [i, seg] of segments.entries()) {
    const segParts = [];
    for (const [k, part] of seg.parts.entries()) {
      const isHook = i === 0 && k === 0;
      const r = await findHistoryPartClip({ ...part, text: seg.text }, {
        isHook,
        seconds: Math.max(1.5, part.seconds) + 0.4,
        scriptText,
        religious,
        taken,
        usedHashes,
        budget,
        deps,
        artIndex: artSeq++,
        videoRounds,
        maxVideoPicks,
        maxArtPicks,
        landscape,
        log: (m) => log(`  [broll] line ${i + 1}.${k + 1}: ${m}`),
      });
      let clip = null;
      const freshMatch = (r.status === 'match' || r.status === 'spare')
        && !usedFiles.has(r.file)
        && !(r.artHash && isNearDuplicateHash(r.artHash, usedHashes));
      if (freshMatch) {
        clip = { ...r, seconds: part.seconds, sfx: part.sfx || '' };
        usedFiles.add(clip.file);
        if (clip.id !== undefined) taken.add(String(clip.id));
        if (typeof clip.artHash === 'bigint') usedHashes.push(clip.artHash);
        if (r.kind === 'video') stats.video++;
        else if (r.kind === 'art') stats.art++;
        else if (r.kind === 'cf-art') stats.cfArt++;
        if (r.status === 'spare') stats.spare++;
      } else if (!isHook && prev && prev.kind === 'video' && (!prev.duration || prev.start + prev.seconds + part.seconds <= prev.duration - 0.25)) {
        // Advance stock video cleanly without restarting frames
        clip = { ...prev, start: prev.start + prev.seconds, seconds: part.seconds, status: 'kept', sfx: part.sfx || '', shows: `(continued) ${prev.shows || ''}` };
        stats.kept++;
      }
      if (clip) {
        log(`  [broll] shot ${i + 1}.${k + 1} [${clip.score ?? '-'}/10 ${clip.kind || clip.status}] -> ${clip.shows || clip.id}`);
        prev = clip;
      }
      segParts.push(clip);
    }
    shots.push(segParts);
  }

  // Opening hook must never stay empty or reuse Sentence 1: borrow from Beat 2+ (or later) and re-animate cleanly
  if (shots[0] && !shots[0][0]) {
    const firstSec = segments[0].parts[0].seconds;
    const distant = shots.slice(2).flat().filter((c) => c && c.status !== 'kept');
    const pool = distant.length ? distant : shots.slice(1).flat().filter((c) => c && c.status !== 'kept');
    const best = pool.reduce((a, c) => (!a || (c.score ?? 0) > (a.score ?? 0) ? c : a), null);
    if (best) {
      const { file: altFile, start: altStart } = await reuseVisualWithMotion(best, firstSec, 'hook-alt', 2, deps);
      shots[0][0] = { ...best, file: altFile, start: altStart, seconds: firstSec, status: 'borrowed', shows: `(borrowed) ${best.shows || ''}` };
      stats.borrowed++;
    }
  }

  const anyClip = shots.flat().find(Boolean);
  if (!anyClip) throw new Error('no history footage for any shot');
  const clipKeyOf = (c) => String(c?.id ?? c?.sourceImg ?? c?.file ?? '');
  const pickGapReuseSource = (i, k, candidates, reuseCounts) => {
    const segKeys = new Set((shots[i] || []).filter(Boolean).map(clipKeyOf));
    const prevClip = k > 0 ? shots[i]?.[k - 1] : shots[i - 1]?.[shots[i - 1].length - 1];
    const nextClip = shots[i]?.[k + 1] || shots[i + 1]?.[0];
    const adjKeys = new Set([prevClip, nextClip].filter(Boolean).map(clipKeyOf));
    const ranked = [...candidates].sort((a, b) => {
      const ka = clipKeyOf(a.clip);
      const kb = clipKeyOf(b.clip);
      const pa = (reuseCounts.get(ka) || 0) * 100 + (segKeys.has(ka) ? 40 : 0) + (adjKeys.has(ka) ? 20 : 0);
      const pb = (reuseCounts.get(kb) || 0) * 100 + (segKeys.has(kb) ? 40 : 0) + (adjKeys.has(kb) ? 20 : 0);
      if (pa !== pb) return pa - pb;
      return Math.abs(b.seg - i) - Math.abs(a.seg - i);
    });
    return ranked[0]?.clip || anyClip;
  };

  const uniquePool = [];
  const seenKeys = new Set();
  shots.forEach((seg, segIdx) => {
    seg.forEach((c) => {
      if (!c || c.status === 'kept' || c.status === 'borrowed') return;
      const key = clipKeyOf(c);
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      uniquePool.push({ clip: c, seg: segIdx });
    });
  });
  const candidates = uniquePool.length ? uniquePool : [{ clip: anyClip, seg: 0 }];
  const reuseCounts = new Map();
  let gapIdx = 0;
  for (let i = 0; i < shots.length; i++) {
    for (let k = 0; k < shots[i].length; k++) {
      if (!shots[i][k]) {
        const partSec = segments[i].parts[k].seconds;
        const src = pickGapReuseSource(i, k, candidates, reuseCounts);
        const key = clipKeyOf(src);
        reuseCounts.set(key, (reuseCounts.get(key) || 0) + 1);
        const { file: altFile, start: altStart } = await reuseVisualWithMotion(src, partSec, `gap-${i}-${k}`, (gapIdx++ + 1) % 4, deps);
        shots[i][k] = { ...src, file: altFile, start: altStart, seconds: partSec, status: 'kept' };
        stats.kept++;
      }
    }
  }
  return { shots, stats, budget };
}

async function makeHistoryRunner({ maxVision, orientation, workDir, fontsCss }) {
  const budget = { vision: 0, max: maxVision, requests: 0, text: 0 };
  const vKey = visionGeminiKey();
  const visionGemini = (prompt, opts = {}) => geminiJson(prompt, { timeoutMs: 25000, ...opts, apiKey: opts.apiKey || vKey });
  const askVision = makeAskVision({ geminiJson: visionGemini, models: HISTORY_VISION_MODELS, budget });
  const askText = (prompt) => askQueryModel(prompt, (o) => Array.isArray(o?.queries) && o.queries.some((q) => typeof q === 'string' && q.trim()));
  const deps = await makeHistoryDeps({ budget, askVision, askText, fontsCss, orientation, workDir });
  return { budget, deps };
}

/** End-to-end history Shorts shot generator called by youtube-engine.mjs. */
export async function historyShortsShots({ page, brand, script, voices, durs, buildDir, fontsCss }) {
  const segments = planHistorySegments(script, voices, durs);
  const scriptText = segments.map((s) => s.text).join(' ');
  const religious = isReligiousStory(script);
  const { budget, deps } = await makeHistoryRunner({
    maxVision: MAX_VISION_CALLS,
    orientation: 'portrait',
    workDir: buildDir,
    fontsCss,
  });
  const slug = page?.ytSlug || brand?.slug || 'ankahi-tareekh';

  const taken = new Set(loadUsed().map(String));
  console.log(`  [broll] history waterfall: ${segments.length} lines (${segments.reduce((n, s) => n + s.parts.length, 0)} shots), religious=${religious}, vision budget ${budget.max}`);
  const { shots, stats } = await collectHistoryFootage({
    slug,
    segments,
    scriptText,
    religious,
    deps,
    taken,
    budget,
  });

  const ff = resolveBinary('ffmpeg');
  const cutShot = (parts, dur, out) => {
    try {
      const args = ['-y'];
      const chains = [];
      let used = 0;
      parts.forEach((p, k) => {
        const last = k === parts.length - 1;
        const len = Math.round((last ? Math.max(0.5, dur - used) + 0.8 : p.seconds) * 100) / 100;
        used += p.seconds;
        const barCrop = p.kind === 'video' ? detectBarCrop(p.file, p.start, { ff }) : '';
        args.push('-ss', Math.max(0, Number(p.start) || 0).toFixed(2), '-t', (len + 1).toFixed(2), '-i', p.file);
        chains.push(`[${k}:v]${barCrop}${cropFilter(p.focusX)},scale=1080:1920,setsar=1,fps=30,format=yuv420p,tpad=stop_mode=clone:stop_duration=${len},trim=duration=${len},setpts=PTS-STARTPTS[v${k}]`);
      });
      const filter = `${chains.join(';')};${parts.map((_, k) => `[v${k}]`).join('')}concat=n=${parts.length}:v=1:a=0[v]`;
      execFileSync(ff, [...args, '-filter_complex', filter, '-map', '[v]', '-an', '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', out], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 90000 });
      return { file: path.resolve(out), start: 0, duration: Math.round((dur + 0.8) * 100) / 100 };
    } catch (e) {
      console.log(`  [broll] cutting ${path.basename(out)} failed (${String(e?.message || e).slice(0, 70)}) — first shot kept`);
      return { file: parts[0].file, start: Number(parts[0].start) || 0, duration: parts[0].duration || dur + 0.8 };
    }
  };

  const files = shots.map((parts, i) => cutShot(parts, durs[i], `${buildDir}/hshot-${i}.mp4`));
  const usedIds = shots.flat().filter((p) => p.kind === 'video' && /^\d+$/.test(String(p.id))).map((p) => p.id);
  if (usedIds.length) {
    try { markClipsUsed(usedIds); } catch { /* best effort */ }
  }
  console.log(`  [broll] history summary: ${stats.video} stock, ${stats.art} museum art, ${stats.cfArt} painted AI, ${stats.kept} continued (${budget.vision} vision calls, ${budget.requests} reqs${budget.down ? ` — ${budget.down}` : ''})`);

  // Compute exact timeline offsets for beat SFX triggers
  let cursor = 0;
  const sfxCues = [];
  segments.forEach((seg, i) => {
    seg.parts.forEach((p, k) => {
      const cat = shots[i]?.[k]?.sfx || p.sfx;
      if (cat && cat !== 'none') sfxCues.push({ at: Math.round(cursor * 100) / 100, category: cat, dur: p.seconds });
      cursor += p.seconds;
    });
  });

  const out = files.map((f, i) => ({
    file: f.file,
    start: f.start || 0,
    duration: f.duration,
    id: shots[i]?.[0]?.id,
    query: shots[i]?.[0]?.query || '',
    kind: shots[i]?.[0]?.kind || 'video',
    hasArt: (shots[i] || []).some((p) => p?.kind === 'art' || p?.kind === 'cf-art'),
  }));
  out.sfxCues = sfxCues;
  out.report = { stats, visionCalls: budget.vision, requests: budget.requests, sfxCues };
  return out;
}

/**
 * End-to-end 16:9 widescreen documentary visual collector for Urdu documentaries
 * (`yt-deepdive-ur.mjs`): per-scene stock video -> museum art -> Cloudflare AI
 * oil painting, zero repeats and zero legacy clip-library fallback.
 */
export async function historyDocShots({
  slug = 'ankahi-tareekh',
  ep,
  durs,
  workDir,
  fontsCss,
  preview = false,
  noUpload = false,
}) {
  const segments = docVisualSpecs(ep, durs);
  if (preview) {
    segments.forEach((seg) => { seg.parts = seg.parts.slice(0, 1); });
  }
  const scriptText = segments.map((s) => s.text).join(' ');
  const religious = isReligiousStory(ep);
  const { budget, deps } = await makeHistoryRunner({
    maxVision: preview ? 24 : MAX_DOC_VISION_CALLS,
    orientation: 'landscape',
    workDir,
    fontsCss,
  });

  const taken = new Set(loadUsed().map(String));
  const totalShots = segments.reduce((n, s) => n + s.parts.length, 0);
  console.log(`[long-ur] history waterfall (16:9): ${segments.length} segments (${totalShots} scenes), religious=${religious}, vision budget ${budget.max}`);
  const { shots, stats } = await collectHistoryFootage({
    slug,
    segments,
    scriptText,
    religious,
    deps,
    taken,
    budget,
    videoRounds: 1,
    maxVideoPicks: 1,
    maxArtPicks: 1,
    landscape: true,
    log: (m) => console.log(`[long-ur] ${m.trimStart()}`),
  });

  const ff = resolveBinary('ffmpeg');
  const trimLandscapeVideo = (p, i, k) => {
    const out = path.join(workDir, `docvid-${i}-${k}.mp4`);
    const len = Math.max(2, Number(p.seconds) || 12) + 1.0;
    const barCrop = detectBarCrop(p.file, p.start, { ff });
    try {
      execFileSync(ff, [
        '-y', '-ss', Math.max(0, Number(p.start) || 0).toFixed(2), '-t', len.toFixed(2), '-i', p.file,
        '-vf', `${barCrop}scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080:(in_w-1920)/2:(in_h-1080)/2,setsar=1,fps=30,format=yuv420p`,
        '-an', '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', out,
      ], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 90000 });
      return { file: path.resolve(out), id: p.id, duration: len, kind: p.kind, shows: p.shows };
    } catch {
      return { file: p.file, id: p.id, duration: p.duration || len, kind: p.kind, shows: p.shows };
    }
  };

  const segClips = shots.map((parts, i) => parts.map((p, k) => (
    p.kind === 'video'
      ? trimLandscapeVideo(p, i, k)
      : { file: p.file, id: p.id, duration: p.duration, kind: p.kind, shows: p.shows, seconds: p.seconds }
  )));

  const usedIds = shots.flat().filter((p) => p.kind === 'video' && /^\d+$/.test(String(p.id))).map((p) => p.id);
  if (usedIds.length && !noUpload) {
    try { markClipsUsed(usedIds); } catch { /* best effort */ }
  }
  console.log(`[long-ur] visual summary: ${stats.video} stock, ${stats.art} museum art, ${stats.cfArt} painted AI, ${stats.kept} continued (${budget.vision} vision calls, ${budget.requests} reqs${budget.down ? ` — ${budget.down}` : ''})`);

  return {
    segClips,
    stats,
    ids: shots.flat().map((p) => p.id),
    visionCalls: budget.vision,
    requests: budget.requests,
  };
}
