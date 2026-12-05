// Topic-matched 4K clip search on Pixabay for YouTube Shorts.
// Gemini converts the quote into a short video-search query, then we fetch
// the best 4K footage for it (quality-filtered, no repeats across runs) and
// fall back to the brand pool when search fails.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const POOL_DIR = 'pixabay-pool';
const USED_FILE = `${POOL_DIR}/yt-used.json`;
import { loadEnv, envOf } from './lib/env.mjs';
loadEnv();
const KEY = envOf('PIXABAY_API_KEY');
const GROQ_API_KEY = envOf('GROQ_API_KEY');
const GEMINI_API_KEY = envOf('GEMINI_API_KEY');

// Curated fallback queries per brand (used when Gemini or search fails)
// B-roll query seeds — brand DATA (lib/brands.json brollQueries / registry kit),
// not a static code map (owner directive: new Gmail-login channels must work
// with zero code changes). Derived from niche/tags when the kit has none;
// one generic aesthetic set as last resort.
const GENERIC_QUERIES = ['cinematic landscape', 'city night aerial', 'ocean waves slow', 'mountain sunrise mist', 'dark forest moody'];
function brandQueries(kit) {
  if (kit?.brollQueries?.length) return kit.brollQueries;
  const words = String(kit?.niche || '').toLowerCase().match(/[a-z]{4,}/g) || [];
  const derived = words.slice(0, 3).map((w) => `${w} cinematic`);
  return derived.length ? derived : GENERIC_QUERIES;
}

// 2026-11-27 QUALITY GUARD: exclude bright/food/gadget/cartoon Pixabay clips
// that break visual immersion under Stoic Shorts text (e.g. chopped mushrooms,
// kitchen scenes, cartoons, medical toys).
const BAD_CLIP_TAGS = /\b(food|mushroom|mushrooms|cooking|kitchen|recipe|vegetable|vegetables|fruit|meat|bread|cake|salad|soup|breakfast|dinner|lunch|toy|cartoon|anime|animation|animated|dentist|hospital|medical|wedding|selfie|makeup|shopping)\b/i;

export function isMoodCleanHit(hit) {
  return !BAD_CLIP_TAGS.test(String(hit?.tags || ''));
}

// 2026-11-28 DOCUMENTARY CLIP MODE (opt-in: getTopicClip(..., { documentary: true })).
// A narrated episode needs footage that shows the SUBJECT of the narration, and
// must never fall through to off-tone clips. The Nov 22 episode held a glass of
// lime water under "The Brain-Hack Blueprint" and a swimwear clip under a line
// about Marcus Aurelius, because the mood filter fell back to "any hit" when a
// search returned nothing clean. The Shorts lane is unchanged.
const DOC_EXTRA_BAD_TAGS = /\b(drink|drinks|drinking|cocktail|beverage|lemon|lime|juice|soda|beer|wine|alcohol|cafe|coffee|bikini|swimwear|swimsuit|swimming|sexy|lingerie|sensual|erotic|kiss|dancing|party|nightclub|carnival)\b/i;
export function isDocSafeHit(hit) {
  const tags = String(hit?.tags || '');
  return !BAD_CLIP_TAGS.test(tags) && !DOC_EXTRA_BAD_TAGS.test(tags);
}

// 2026-11-29 STRICT SCENERY (opt-in: getTopicClip(..., { strictTone: true })).
// Used for the extra Shorts shots, which come straight from the channel's
// scenery list. The stock site answers even a moody search ("dark ocean storm
// waves", "foggy pine forest") with sunny holiday beaches, street markets and
// fireworks. Those clips are popular, so they sit in the top three the renderer
// picks from, and none of BAD_CLIP_TAGS matches them: on 2026-11-29 all 66
// top-ranked results of the eleven scenery searches passed the mood filter.
// Holiday, crowd and celebration tags reject them. "romantic" and "holiday" are
// deliberately absent — moody sunsets and camp fires carry them too.
const OFF_MOOD_TAGS = /\b(tourism|tourists?|vacation|summer|crowds?|markets?|fireworks|festivals?|couples?|happy|colorful|celebrations?|carnival|part(y|ies)|dancing|ships?|ferries|fountains?|ornaments?)\b/i;
export function isSceneryHit(hit) {
  const tags = String(hit?.tags || '');
  return !BAD_CLIP_TAGS.test(tags) && !OFF_MOOD_TAGS.test(tags);
}

// True when any of the given words appears as a whole word in a clip's tags
// ("phone" matches "mobile phone, smart phone" but not "phonesickness").
export function tagMatches(hit, words) {
  const tags = ' ' + String(hit?.tags || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
  return (words || []).some((w) => tags.includes(' ' + w + ' '));
}

// One round trip through the query models (Groq first, then Gemini). Returns
// the first reply that passes isValid, or null. A reply that is missing,
// unparseable or unusable falls through to the next model — the behavior the
// inline code always had. (An early version of the 11-28 refactor returned any
// parsed object, which silently skipped the second model for Shorts too.)
function parseQueryJson(text) {
  if (!text) return null;
  const obj = JSON.parse(text.replace(/^```json\s*/, '').replace(/```$/, '').trim());
  return obj && typeof obj === 'object' ? obj : null;
}
const hasUsableQuery = (o) => typeof o?.clip_query === 'string' && /^[\w\s-]{3,40}$/.test(o.clip_query);
async function askQueryModel(prompt, isValid = hasUsableQuery) {
  // 1. Try Groq (fastest)
  const groqKey = envOf('GROQ_API_KEY');
  if (groqKey) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${groqKey}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({
          model: 'openai/gpt-oss-120b',
          messages: [{ role: 'user', content: prompt }],
          max_tokens: 1000,
          reasoning_effort: 'low',
          response_format: { type: 'json_object' }
        })
      });
      if (res.ok) {
        const obj = parseQueryJson((await res.json()).choices?.[0]?.message?.content);
        if (isValid(obj)) return obj;
      }
    } catch { }
  }

  // 2. Try Gemini
  const geminiKey = envOf('GEMINI_API_KEY');
  if (geminiKey) {
    for (const m of ['gemini-3.8-flash', 'gemini-2.5-flash']) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${geminiKey}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(8000),
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.4, responseMimeType: 'application/json' }
          })
        });
        if (res.ok) {
          const obj = parseQueryJson((await res.json()).candidates?.[0]?.content?.parts?.[0]?.text);
          if (isValid(obj)) return obj;
        }
      } catch { }
    }
  }

  return null;
}

// Shorts: a dark, moody scenery query for the text overlay.
export async function geminiClipQuery(postData, brandQueryHint = 'stoic motivation') {
  const prompt = `You choose dark, moody, atmospheric cinematic b-roll search queries for a motivational video with white text overlays.
Headline: "${postData?.headline || ''}"
Context: "${(postData?.insight_body || '').slice(0, 160)}" (${brandQueryHint} theme)
RULES:
- Pick dark, dramatic, atmospheric scenery (e.g. misty mountain peak, dark storm clouds, ocean waves twilight, moody foggy forest, lone silhouette sunset, ancient stone statue, burning embers).
- NEVER pick food, cooking, kitchen, chopping, bright apartment buildings, classrooms, office clutter, medical/science gadgets, cartoons, or text-heavy screens.
Reply with ONLY a JSON object: {"clip_query": "<2-3 word dark cinematic b-roll search phrase>"}`;
  const q = (await askQueryModel(prompt))?.clip_query;
  return q ? q.trim() : null;
}

// Documentary: a literal search phrase PLUS the key words a relevant clip's
// tags will contain. Stock search is fuzzy — "person taking cold shower"
// returns snow, penguins and rain — so results are checked against the words.
// The words must NAME the subject: an adjective like "cold" would let the snow
// through, so generic descriptors are dropped here even if the model returns them.
const WEAK_KEY_TAGS = new Set('person people man men woman women human male female adult child cold hot warm cool dark light night day morning evening black white old young close closeup using real time video film cinematic slow motion nature landscape'.split(' '));
export async function documentaryClipQuery(postData) {
  const prompt = `You choose the stock footage search phrase for one short scene of a narrated documentary.
Scene headline: "${postData?.headline || ''}"
Narration in this scene: "${(postData?.insight_body || '').slice(0, 220)}"
RULES:
- clip_query: a 2-4 word phrase that literally shows what the narration is about: the person doing it, the object, or the place (e.g. "man using smartphone night", "writing in a journal", "cold water shower", "walking alone in fog").
- key_tags: 2-4 single NOUNS that name the SUBJECT itself and would appear in the tags of a clip that genuinely shows it. List synonyms of that subject (e.g. a phone scene: "phone", "smartphone", "texting"; a shower scene: "shower", "bath", "bathroom"; a journal scene: "journal", "notebook", "diary").
- key_tags must NOT contain adjectives, weather, mood, time of day, or generic words such as person, man, woman, cold, dark, night.
- When the narration is about a person's behaviour, prefer live-action footage of a real person in that situation.
- Never food, drinks, parties, swimwear, romance, cartoons, or screens full of text.
- Plain English words only, no names.
Reply with ONLY a JSON object: {"clip_query": "<search phrase>", "key_tags": ["noun", "noun", "noun"]}`;
  const obj = await askQueryModel(prompt);
  if (!obj) return null;
  const keyTags = (Array.isArray(obj.key_tags) ? obj.key_tags : [])
    .flatMap((t) => String(t || '').toLowerCase().split(/[^a-z]+/))
    .filter((w) => w.length >= 3 && !WEAK_KEY_TAGS.has(w))
    .slice(0, 6);
  return { q: obj.clip_query.trim(), keyTags };
}

function loadUsed() {
  try { return JSON.parse(fs.readFileSync(USED_FILE, 'utf8')); } catch (e) { return []; }
}
function saveUsed(arr) {
  fs.mkdirSync(POOL_DIR, { recursive: true });
  fs.writeFileSync(USED_FILE, JSON.stringify(arr.slice(-400)));
}

async function downloadAndReturnClip(hit, q, videoUrl, minDur, used) {
  const file = `${POOL_DIR}/yt-clip-${hit.id}.mp4`;
  fs.mkdirSync(POOL_DIR, { recursive: true });
  if (!fs.existsSync(file) || fs.statSync(file).size < 500000) {
    console.log(`[YT Clips] Downloading "${q}" clip ${hit.id} (${hit.duration}s, ${hit.videos?.large?.width || 'HD'}w, ${hit.downloads || 0} downloads)...`);
    execFileSync('curl', ['-s', '--retry', '3', '--retry-delay', '2', '-L', '-o', file, videoUrl]);
    if (fs.statSync(file).size < 500000) throw new Error('download failed');
  }
  if (!used.includes(hit.id)) {
    used.push(hit.id);
    saveUsed(used);
  }
  const start = Math.max(0, Math.min(3, (hit.duration || minDur) - 16));
  return { file, start, maxDur: Math.min(25, (hit.duration || minDur) - start), query: q, id: hit.id, duration: hit.duration || 0 };
}

export async function getTopicClip(page, postData, minDur = 12, excludeIds = [], opts = {}) {
  if (!KEY) throw new Error('PIXABAY_API_KEY missing');
  const brandQ = brandQueries(page?.ytBrand);
  // documentary mode: literal-subject queries, stricter tag filter, no "take any hit" fallback
  const doc = opts.documentary === true;
  // strictTone (opt-in): reject off-tone results (isSceneryHit) instead of
  // falling back to "any hit" or to a random local pool clip. Returns null
  // when nothing clean is found, so the caller can keep its previous shot.
  const strictTone = opts.strictTone === true;
  const isClean = doc ? isDocSafeHit : strictTone ? isSceneryHit : isMoodCleanHit;
  const queries = [];
  // documentary mode: the topical query comes with key words that a relevant
  // result must carry (see documentaryClipQuery)
  let keyTags = [];
  // 12-05 (Urdu Shorts): a caller that already has a story-specific English
  // query (opts.query) searches it first, as-is; the moody-scenery rewrite
  // below turned "ancient road" into "misty mountain peak". Absent = unchanged.
  if (typeof opts.query === 'string' && /^[\w\s-]{3,40}$/.test(opts.query.trim())) {
    queries.push(opts.query.trim());
  } else if (!opts.preferBrandQuery) {
    if (doc) {
      const topical = await documentaryClipQuery(postData);
      if (topical) { queries.push(topical.q); keyTags = topical.keyTags; }
    } else {
      const geminiQ = await geminiClipQuery(postData, (brandQ[0] || '').split(' ')[0]);
      if (geminiQ) queries.push(geminiQ);
    }
  }
  const offset = Math.floor(Math.random() * brandQ.length);
  for (let i = 0; i < brandQ.length; i++) {
    const bq = brandQ[(offset + i) % brandQ.length];
    if (!queries.includes(bq)) queries.push(bq);
  }
  for (const g of GENERIC_QUERIES) {
    if (!queries.includes(g)) queries.push(g);
  }

  const used = loadUsed();
  const exclude = new Set((excludeIds || []).map(String));

  // PASS 1: Search for UNUSED, mood-clean clips across all queries
  const allHits = [];
  for (const q of queries) {
    try {
      const res = await fetch(`https://pixabay.com/api/videos/?key=${KEY}&q=${encodeURIComponent(q)}&per_page=50&video_type=film`);
      const hits = (await res.json()).hits || [];
      if (!hits.length) continue;
      const cleanHits = hits.filter(isClean);
      // Shorts keep the old fallback (any hit when nothing is clean); a
      // documentary scene or a strict-tone caller would rather end up with no
      // clip than show a drink or a chopped mushroom.
      let pool = cleanHits.length ? cleanHits : (doc || strictTone ? [] : hits);
      if (!pool.length) continue;
      // Stock search is fuzzy ("person taking cold shower" returns snow and
      // penguins): a documentary's topical query keeps only results whose tags
      // confirm the subject — here, before they are saved for pass 2 as well.
      if (doc && q === queries[0] && keyTags.length) {
        const onTopic = pool.filter((h) => tagMatches(h, keyTags));
        if (!onTopic.length) {
          console.log(`[YT Clips] "${q}": search returned nothing on-topic (wanted: ${keyTags.join(', ')}) — trying a broader query`);
          continue;
        }
        pool = onTopic;
      }
      allHits.push({ query: q, hits: pool });

      // Tier 1: 4K (width >= 3500), duration >= minDur, unused & not excluded
      let cands = pool.filter((h) => h.videos?.large && h.videos.large.width >= 3500 && (h.duration || 0) >= minDur && !used.includes(h.id) && !exclude.has(String(h.id)));

      // Tier 2: 4K (width >= 3500), duration >= 15s, unused & not excluded
      if (!cands.length) {
        cands = pool.filter((h) => h.videos?.large && h.videos.large.width >= 3500 && (h.duration || 0) >= 15 && !used.includes(h.id) && !exclude.has(String(h.id)));
      }

      // Tier 3: HD/4K, duration >= 10s, unused & not excluded
      if (!cands.length) {
        cands = pool.filter((h) => (h.videos?.large?.url || h.videos?.medium?.url) && (h.duration || 0) >= 10 && !used.includes(h.id) && !exclude.has(String(h.id)));
      }

      if (cands.length) {
        // 2026-11-27: Rank eligible clips by downloads (cinematic quality) first, then duration.
        cands.sort((a, b) => ((b.downloads || 0) - (a.downloads || 0)) || ((b.duration || 0) - (a.duration || 0)));
        const hit = cands[Math.floor(Math.random() * Math.min(3, cands.length))];
        const videoUrl = hit.videos?.large?.url || hit.videos?.medium?.url;
        if (videoUrl) {
          return await downloadAndReturnClip(hit, q, videoUrl, minDur, used);
        }
      }
    } catch (e) {
      console.log(`[YT Clips] Query "${q}" failed: ${String(e.message).slice(0, 100)}`);
    }
  }

  // PASS 2: If ALL queries exhausted without an unused clip, allow older used clips
  // BUT STRICTLY exclude clips in exclude (current episode) and pick oldest-used first
  // PASS 2 re-reads the pools collected above, so documentary mode's filtered
  // pools carry over untouched.
  for (const { query: q, hits } of allHits) {
    const cands = hits.filter((h) => (h.videos?.large?.url || h.videos?.medium?.url) && (h.duration || 0) >= 10 && !exclude.has(String(h.id)));
    if (cands.length) {
      cands.sort((a, b) => used.indexOf(a.id) - used.indexOf(b.id));
      const hit = cands[0];
      const videoUrl = hit.videos?.large?.url || hit.videos?.medium?.url;
      if (videoUrl) {
        console.log(`[YT Clips] Reusing oldest historical clip ${hit.id} for "${q}" (no unused found, strictly excluded current episode)`);
        return await downloadAndReturnClip(hit, q, videoUrl, minDur, used);
      }
    }
  }

  // Local pool fallback (skipped under strictTone: the pool holds clips from
  // the "any hit" era, so a random one is not guaranteed to be on-tone)
  if (!strictTone) try {
    const existing = fs.readdirSync(POOL_DIR).filter(f => f.startsWith('yt-clip-') && f.endsWith('.mp4') && !exclude.has(f.replace('yt-clip-', '').replace('.mp4', '')));
    if (existing.length) {
      const pick = existing[Math.floor(Math.random() * existing.length)];
      const file = `${POOL_DIR}/${pick}`;
      const pickId = pick.replace('yt-clip-', '').replace('.mp4', '');
      console.log(`[YT Clips] Pool clip fallback: ${file}`);
      return { file, start: 0, maxDur: 25, query: 'local-pool', id: pickId, duration: 25 };
    }
  } catch {}

  return null;
}
