// Urdu Shorts (12-05): the script layer for channels whose kit sets
// language: 'ur' (first: ankahi-tareekh, Urdu history stories).
// The model writes every spoken line twice: in Urdu script for the voice and
// the on-screen captions, and in Roman Urdu for the title and description
// (the way the audience searches). Pure logic here,
// unit-tested in tests/urdu-script.test.mjs; youtube-engine.mjs only calls in
// when brand.language === 'ur', so English channels never reach this file.

/**
 * The prompt for one Urdu history Short.
 * @param {object} p
 * @param {object} p.brand resolved kit (label, niche, niches)
 * @param {string} p.themeLine topic instruction (forced topic or "choose yourself")
 * @param {string} [p.trendBlock] viral signals for the niche, if research ran
 */
export function buildUrduShortsPrompt({ brand, themeLine, trendBlock = '' }) {
  const pillars = Array.isArray(brand?.niches) && brand.niches.length ? brand.niches.join(', ') : (brand?.niche || 'history');
  return `You write YouTube Shorts scripts in Urdu for "${brand?.label || 'the channel'}", a channel of true history stories (niche: ${brand?.niche || 'history'}).
Content pillars: ${pillars}.
Audience: Urdu speakers in Pakistan, India, the Gulf and abroad.
${themeLine}${trendBlock}

FORMAT: one true story told in 40-50 seconds (never more than 55). A dramatic hook, four story beats in order that build tension, and a closing line with a twist or a thought to remember. It is a story, not a list: never number the beats, never say "point one" or "here are".

HOOK RULES (the first 2 seconds decide whether viewers stay — obey ALL):
- Open immediately with the single most dramatic line: the conflict, betrayal, shock, or direct high-stakes question (for example: "بابر کو اپنا وطن کس نے چھینا؟" / "Babur ko apna watan kis ne cheena?").
- ZERO setup at the start: NEVER begin the hook with a year, date, background intro, or slow scene-setting. BANNED hook openers: "سَن ... میں", "سال تھا...", "تاریخ میں...", "آج ہم...", "ایک وقت تھا...". Put the year and place in beat 1 AFTER the hook.
- Keep "hook.ur" crisp and punchy (6-10 Urdu words, max 12): it is both spoken aloud AND shown large as the on-screen hook in frame 0.
- For "closing", land a sharp historical irony or final fact directly. NEVER use "سوچیے", "آخر میں", or wrap-up signposts that signal the video is about to end.

FACT RULES (obey exactly):
- Use only well-documented history: real people, places, years and events that standard history books agree on.
- Never invent quotes, numbers, dates, names or dialogue. If a detail is uncertain, leave it out. For a legend or tradition, say it is said so ("kaha jata hai").
- Do not exaggerate. The surprising part must be true. No "first in the world", "greatest" or "only" unless historians widely agree.
- Every year must be correct, and the spoken Urdu words must say exactly that year.
- Cause and effect must be documented too: never say one event caused, saved or led to another unless historians say so, and check the order of dates (a result cannot come before its cause). The closing line is held to the same standard.
- The hook's claim must be one of your "facts", exactly as strong: check every count (continents, years, armies, distances). If the claim is debatable, pick another hook.
- Call every ruler by the historically correct name in its standard Urdu form (المامون, not مامون الرشید; ہارون الرشید was his father).

SAFETY RULES (obey exactly):
- Never portray or voice any prophet, a companion of the Prophet (Sahaba) or the Prophet's family, and never make them the subject of the story.
- No sectarian topics, no religious controversy, and nothing that mocks any religion, sect, ethnic group or nation.
- No modern politics: no living politicians and no events after 1950.
- No graphic violence or gore. Battles can be told through strategy, courage and consequences.

LANGUAGE RULES:
- "ur": standard, simple Pakistani Urdu in Urdu script, written to be spoken aloud: short sentences, natural rhythm.
- Write every number and year in Urdu words exactly as spoken (for 1453 write "چودہ سو ترپن").
- For a year write "سَن" WITH the zabar, then the year in words (for example "سَن چودہ سو ترپن میں"). Never write "سن" without the zabar (the voice reads it as "sun"), and never "سال تھا".
- Add zer, zabar or pesh only where a word could be misread (for example اُس، اِس), and never change a word's letters: write names in their standard Urdu spelling (شیر شاہ سوری، ہمایوں، قسطنطنیہ).
- Use Urdu words, not English ones (سلطنت, not امپائر). Proper names such as "Grand Trunk Road" are fine.
- Grammar must be correct and natural, as a native Urdu narrator would say it.
- "roman": the same sentence in Roman Urdu, the same words in the same order, in the common spelling people use on YouTube. Write ALL numbers, ages, counts, and years in math digits here ("16 saala", "300 sipahi", "San 1540 mein"), NEVER in spelled-out Roman words like "Sola".

TITLE RULES:
- thumb_headline: Roman Urdu, ALL CAPS, at most 6 words. Name a specific person, empire, city or event and raise curiosity. Always write ALL numbers, ages, counts, and years in math digits (e.g. "16 SAALA", "1526"), never spelled-out words. It must be true: no clickbait the story does not deliver.
- thumb_ur: the same headline in Urdu script, the same words. Always write ALL numbers, ages, counts, and years in math digits (e.g. "16 سالہ", "300", "1526" — NEVER "سولہ" or "تین سو"). It is shown big on the thumbnail.
- screen_hook: the on-screen text hook shown big while the hook is spoken, in Urdu script, 3-5 words (any age, count, or year in math digits like 16 or 1526). It must NOT repeat the spoken hook (the captions already show those words): a short, punchy line on the same surprise, true to the story (for example, spoken "قرطبہ کے مسلم خلیفہ نے اپنے کٹر دشمن کو کیوں بچایا؟", screen "دشمن کو کیوں بچایا؟").
- Each beat has "title" (2-4 words, Roman Urdu, digits for numbers/years/ages) and "title_ur" (the same title in Urdu script with math digits for numbers/years/ages); "title_ur" is shown on screen.

FOOTAGE RULES (hook / points / closing visuals + broll_query):
- For "religious": false (empires, wars, battles, rulers, science, cities), give concrete historical visuals for EVERY section ("hook", each of the 4 "points", and "closing"):
  - "visual": short English scene description (4-10 words) — e.g. "16th century Ottoman cavalry charging through battle dust", "medieval fortress gates under siege at night", "ancient parchment map rolled on wooden table", "Mughal royal court palace with oil lamps".
  - "queries": 2-3 short English search phrases (1-3 words each), mixing filmable stock scenes AND active historical painting subjects — e.g. ["cavalry battle", "horses dust", "ottoman battle scene"]. NEVER ask for bare portrait queries like "<ruler> painting" or seated court portraits, especially in "hook".
  - On each of the 4 "points" (which last ~7-9 seconds), ALSO give "visual2" and "queries2" for the second half of the sentence (a different angle or moment so the picture cuts cleanly mid-beat). Make every beat and split ask for a distinct visual subject from the hook and neighboring beats so clips never repeat.
  - "sfx" (and "sfx2" on points): pick ONE tag from ["battle","horses","sword","fire","wind","water","drums","crowd","scroll","tension","none"] that fits the mood of that moment.
- Opening "hook.visual" is FRAME 0 and the thumbnail backdrop: it MUST be dramatic concrete action (charging cavalry, burning castle, drawn sword, warships in storm) — NEVER empty sky, calm water, or static walls.
- For "religious": true (faith, mosque, saint, Quran, Islamic scholarship), visuals and queries must stay respectful and figure-free: Islamic architecture, mosque arches, calligraphy, manuscripts, oil lamps, desert horizon, dawn sky.
- NEVER request modern objects or "modern ..." transitions (e.g. cars, laptops, modern rockets, modern clothes, tourists, city streetlights, airplanes) in ANY section (including "closing"), or statues/sculptures/idols. Every visual must stay authentically pre-1950.
- "broll_query": 2-4 English fallback words matching the story theme (e.g. "medieval cavalry battle", "ancient library scrolls", "ottoman warship storm").

RELIGION: "religious" is true only when the story is about the religion itself: Islam, a mosque or shrine, a saint or religious scholar, worship, Islamic law, or the spread of Islam. It is false for empires, rulers, wars, cities, trade and inventions, even when the people in them were Muslim.

TAGS: "tags" are 3-5 lowercase English search tags naming THIS story's own subject (its person, dynasty, city or event, e.g. "abbasid caliphate", "baghdad history", "house of wisdom"). No tags for other empires.

Return ONLY valid JSON:
{"thumb_headline":"ROMAN URDU ALL CAPS","thumb_ur":"the same headline in Urdu script","screen_hook":"3-5 Urdu words, not the spoken hook","hook":{"ur":"<=12 words","roman":"...","visual":"dramatic opening scene","queries":["q1","q2","q3"],"sfx":"drums"},"points":[{"title":"2-4 word Roman Urdu beat title","title_ur":"same title in Urdu script","ur":"14-20 words","roman":"...","visual":"first-half scene","queries":["q1","q2","q3"],"sfx":"horses","visual2":"second-half scene","queries2":["q1","q2","q3"],"sfx2":"sword"},{"title":"...","title_ur":"...","ur":"...","roman":"...","visual":"...","queries":["..."],"sfx":"...","visual2":"...","queries2":["..."],"sfx2":"..."},{"title":"...","title_ur":"...","ur":"...","roman":"...","visual":"...","queries":["..."],"sfx":"...","visual2":"...","queries2":["..."],"sfx2":"..."},{"title":"...","title_ur":"...","ur":"...","roman":"...","visual":"...","queries":["..."],"sfx":"...","visual2":"...","queries2":["..."],"sfx2":"..."}],"closing":{"ur":"<=12 words","roman":"...","visual":"closing scene","queries":["q1","q2","q3"],"sfx":"tension"},"broll_query":"2-4 English theme words","religious":"true or false (see RELIGION), as a JSON boolean","tags":["3-5 story-specific lowercase English tags"],"facts":["2-4 short English statements of the facts this story relies on, for a human to check"]}`;
}

/**
 * The second pass: a strict reviewer checks a draft and returns it fixed, or
 * rejects it. Every Urdu Short goes through this before it is rendered.
 */
export function buildUrduReviewPrompt(draft) {
  return `You are a strict editor for an Urdu history channel. Check this YouTube Shorts script before it is published. A native Pakistani Urdu speaker will hear it, and it must contain no factual or language mistake.

CHECK EVERY ITEM:
1. Facts: every statement is true and agreed by standard history books. Remove or correct exaggeration ("first in the world", "greatest", "only") unless historians widely agree. Remove anything uncertain. The hook is held to the same standard: check every count in it (continents, years, numbers) and soften or replace a debatable claim. Check every cause-and-effect claim ("X saved Y", "because of X") and the order of its dates, in the closing line too; reject the story if its whole point rests on an undocumented link. A legend or anecdote must be told as one ("kaha jata hai").
2. Years: each year in "roman" is in digits and is correct, and the Urdu words in "ur" say exactly that year (1453 = چودہ سو ترپن, 1540 = پندرہ سو چالیس). A year is introduced as "سَن" with the zabar ("سَن چودہ سو ترپن میں"), never bare "سن" and never "سال تھا".
3. Urdu: correct, natural grammar; standard spelling of every word and name (شیر not شِر); Urdu words instead of English ones; rulers under their historically correct names (المامون, not مامون الرشید).
4. Roman Urdu: each "roman" line is the same sentence as its "ur" line, word for word, in common YouTube spelling, using math digits for every number, age, count, and year ("16 saala", "San 1526 mein"). Each beat's "title" and "title_ur" use math digits for any age, number, or year ("16 سالہ", never "سولہ سالہ").
5. Safety: no prophet, Sahaba or the Prophet's family as a character or subject; nothing sectarian; no living politicians or events after 1950; no gore.
6. Length & titles: hook and closing at most 12 words in "ur", each beat 14-20 words; thumb_headline at most 6 words ALL CAPS, true to the story, numbers/ages/years in math digits; thumb_ur is the same headline in correct Urdu script with ALL numbers/ages/years in math digits (e.g. "16 سالہ", "1526" — convert any "سولہ" etc. to digits; keep the field); screen_hook 3-5 Urdu words with math digits, true, and not a copy or near-copy of the spoken hook.
7. Visuals & tags: keep the draft's "visual", "queries", "visual2", "queries2", "sfx", "sfx2", and "broll_query" fields intact (only fix them if they ask for modern objects, statues/idols, or if religious=true contains human depictions); tags name only this story's subject.

If the script is correct, return it unchanged with "verdict":"ok". If you can fix every problem, return the corrected full script with "verdict":"fixed". If the story itself is untrue, unsafe or not fixable, return "verdict":"reject".

DRAFT:
${JSON.stringify(draft)}

Return ONLY valid JSON: {"verdict":"ok|fixed|reject","issues":["short English notes of what was wrong"],"script":{same schema as the draft}}`;
}

/** The reviewer's JSON contract: a verdict, and a full valid script unless rejected. */
export function validUrduReview(r) {
  if (!r || !['ok', 'fixed', 'reject'].includes(r.verdict)) return false;
  return r.verdict === 'reject' || validUrduScript(r.script);
}

const URDU_LETTERS =/[؀-ۿ]/;
const hasLatin = (s) => /[a-z]/i.test(String(s || ''));
const line = (o) => o && typeof o.ur === 'string' && URDU_LETTERS.test(o.ur) && hasLatin(o.roman);

/** The JSON contract for an Urdu Short. */
export function validUrduScript(p) {
  return Boolean(p)
    && line(p.hook)
    && line(p.closing)
    && Array.isArray(p.points) && p.points.length >= 4
    && p.points.slice(0, 4).every((x) => line(x) && hasLatin(x.title))
    && hasLatin(p.thumb_headline);
}

/**
 * Make an Urdu line safe for the voice. The owner wants a year said as "san"
 * (12-05), but the bare word "سن" was read as "sun" (listen), so the year
 * word always carries the zabar: "سَن". Bare "سن" and the formal "سنہ" are
 * both rewritten; words that only start with those letters (سنو، سنہری) stay.
 */
export function fixUrduForSpeech(text) {
  return String(text || '')
    .replace(/(^|[\s،۔.!؟?"'(])(?:سن|سنہ)(?=$|[\s،۔.!؟?"')])/g, '$1سَن')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The on-screen text hook (owner, 12-05: the hook screen repeated the spoken
 * sentence under the captions). Kept only when it is Urdu, 2-6 words, and not
 * the spoken hook itself; otherwise '' and the hook screen shows the kicker
 * and captions only.
 */
export function screenHook(text, spokenHook = '') {
  const s = toMathDigitsUrdu(text);
  const words = s.split(' ').filter(Boolean);
  if (!URDU_LETTERS.test(s) || words.length < 2 || words.length > 6) return '';
  const norm = (x) => String(x || '').replace(/[،۔؟!?.,:;"'\s]+/g, ' ').trim();
  const spoken = norm(spokenHook);
  // a copy of the spoken hook, or most of it, defeats the point
  if (norm(s) === spoken || (spoken.includes(norm(s)) && words.length >= spoken.split(' ').length - 1)) return '';
  return s;
}

/**
 * The Urdu thumbnail headline (owner, 12-06: the Short's thumbnail showed the
 * English/Roman headline). Kept when it is Urdu script and 1-8 words; numbers,
 * ages, and years are shown as math digits. Otherwise ''.
 */
export function urduThumbHeadline(text) {
  const s = toMathDigitsUrdu(text);
  const words = s.split(' ').filter(Boolean);
  if (!URDU_LETTERS.test(s) || words.length > 8) return '';
  return s;
}

const ALLOWED_SFX = new Set(['battle', 'horses', 'sword', 'fire', 'wind', 'water', 'drums', 'crowd', 'scroll', 'tension', 'none']);
export const cleanVisualQueries = (qs) => (Array.isArray(qs) ? qs : [])
  .map((q) => String(q || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim())
  .filter((q) => q.length >= 3 && q.split(' ').length <= 5)
  .filter((q, i, a) => a.indexOf(q) === i)
  .slice(0, 3);
const cleanSfx = (s) => {
  const k = String(s || '').toLowerCase().trim();
  return ALLOWED_SFX.has(k) ? k : '';
};
function shotPlanForSection(raw = {}) {
  const visual = String(raw?.visual || '').trim().slice(0, 140);
  const queries = cleanVisualQueries(raw?.queries);
  const sfx = cleanSfx(raw?.sfx);
  const visual2 = String(raw?.visual2 || '').trim().slice(0, 140);
  const queries2 = cleanVisualQueries(raw?.queries2);
  const sfx2 = cleanSfx(raw?.sfx2);
  const hasPrimary = Boolean(visual || queries.length || sfx);
  const hasSplit = Boolean(visual2 || queries2.length || sfx2);
  if (!hasPrimary && !hasSplit) return null;
  return {
    visual,
    queries,
    ...(sfx ? { sfx } : {}),
    ...(hasSplit ? { split: { visual: visual2, queries: queries2, ...(sfx2 ? { sfx: sfx2 } : {}) } } : {}),
  };
}

/**
 * Turn a valid Urdu script into the shape the Shorts renderer and metadata
 * builder already use (hook/points[].title/line/closing in Roman Urdu), plus
 * the Urdu-script lines for the voice (hookUr, points[].ur, closingUr).
 */
export function normalizeUrduScript(p) {
  const rawPoints = p.points.slice(0, 4);
  const points = rawPoints.map((x) => ({
    title: toMathDigitsRoman(String(x.title).trim()),
    titleUr: typeof x.title_ur === 'string' && URDU_LETTERS.test(x.title_ur) ? toMathDigitsUrdu(x.title_ur) : '',
    line: toMathDigitsRoman(String(x.roman).trim()),
    ur: fixUrduForSpeech(x.ur),
  }));
  const rawSections = [p.hook, ...rawPoints, p.closing];
  const plans = rawSections.map((sec) => shotPlanForSection(sec));
  const hasAnyShotPlan = plans.some(Boolean);
  return {
    hook: toMathDigitsRoman(String(p.hook.roman).trim()),
    hookUr: fixUrduForSpeech(p.hook.ur),
    points,
    closing: toMathDigitsRoman(String(p.closing.roman).trim()),
    closingUr: fixUrduForSpeech(p.closing.ur),
    thumbHeadline: toMathDigitsRoman(String(p.thumb_headline).trim(), { upper: true }),
    // 12-06 (owner): the thumbnail shows the headline in Urdu script, like the
    // documentaries; scripts without thumb_ur fall back to the screen hook
    thumbHeadlineUr: urduThumbHeadline(p.thumb_ur) || screenHook(p.screen_hook, p.hook.ur),
    screenHookUr: screenHook(p.screen_hook, p.hook.ur),
    brollQuery: /^[\w\s-]{3,40}$/.test(String(p.broll_query || '').trim()) ? String(p.broll_query).trim() : '',
    facts: Array.isArray(p.facts) ? p.facts.map(String).slice(0, 6) : [],
    // footage: Islamic library clips only for a story about religion (null = not said)
    religious: typeof p.religious === 'boolean' ? p.religious : /^(true|false)$/i.test(String(p.religious ?? '').trim()) ? /^true$/i.test(String(p.religious).trim()) : null,
    // story-specific search tags (the kit's tags are channel-wide only)
    tags: Array.isArray(p.tags) ? [...new Set(p.tags.map((t) => String(t).toLowerCase().trim()).filter((t) => /^[a-z0-9' -]{3,40}$/.test(t)))].slice(0, 5) : [],
    ...(hasAnyShotPlan ? { shotPlan: plans } : {}),
    language: 'ur',
  };
}

/**
 * Per-section visual specs in section order [hook, ...points, closing], with
 * optional second-half visual plans for beats that split mid-sentence.
 */
export function urduVisualSpecs(script) {
  const texts = [script?.hook, ...(script?.points || []).map((p) => p?.line), script?.closing];
  const plans = Array.isArray(script?.shotPlan) ? script.shotPlan : [];
  const fallbackQuery = script?.brollQuery || (script?.tags || [])[0] || 'ancient history fortress';
  return texts.filter(Boolean).map((text, i) => {
    const plan = plans[i] || {};
    const queries = Array.isArray(plan.queries) && plan.queries.length ? plan.queries : [fallbackQuery];
    return {
      text,
      visual: plan.visual || text,
      queries,
      sfx: plan.sfx || '',
      split: plan.split ? {
        visual: plan.split.visual || plan.visual || text,
        queries: Array.isArray(plan.split.queries) && plan.split.queries.length ? plan.split.queries : queries,
        sfx: plan.split.sfx || plan.sfx || '',
      } : null,
    };
  });
}

/**
 * Caption word timings for a Roman Urdu line spoken over `duration` seconds.
 * The voice gives no timestamps, so each word gets a share of the speech time
 * proportional to its length (the Kokoro lane uses the same estimate).
 * Sections are short (one beat each), so the drift stays small.
 */
export function romanWordTimings(roman, duration, { leadIn = 0.15, tail = 0.25 } = {}) {
  const words = String(roman || '').split(/\s+/).filter(Boolean);
  const speech = Math.max(0.5, Number(duration || 0) - leadIn - tail);
  const total = words.reduce((n, w) => n + w.length + 1, 0) || 1;
  let t = leadIn;
  return words.map((w) => {
    const d = speech * (w.length + 1) / total;
    const out = { w, s: Math.round(t * 1000) / 1000, d: Math.round(d * 1000) / 1000 };
    t += d;
    return out;
  });
}

// ---------------------------------------------------------------------------
// Years as digits in the Urdu captions (owner, 12-05). The voice still reads
// the year in words ("سَن نو سو اٹھاون"; digits are misread by the voice), but
// the caption shows "سَن 958" for as long as the year is spoken. Only a run of
// number words right after the year word سَن is converted: several number
// words are also everyday words (اسی "80" / "the same", دو "2" / "give",
// سو "100" / "sleep"), so converting them anywhere else would be wrong.
// ---------------------------------------------------------------------------
const URDU_UNITS = [
  'ایک', 'دو', 'تین', 'چار', 'پانچ', 'چھ', 'سات', 'آٹھ', 'نو', 'دس',
  'گیارہ', 'بارہ', 'تیرہ', 'چودہ', 'پندرہ', 'سولہ', 'سترہ', 'اٹھارہ', 'انیس', 'بیس',
  'اکیس', 'بائیس', 'تئیس', 'چوبیس', 'پچیس', 'چھبیس', 'ستائیس', 'اٹھائیس', 'انتیس', 'تیس',
  'اکتیس', 'بتیس', 'تینتیس', 'چونتیس', 'پینتیس', 'چھتیس', 'سینتیس', 'اڑتیس', 'انتالیس', 'چالیس',
  'اکتالیس', 'بیالیس', 'تینتالیس', 'چوالیس', 'پینتالیس', 'چھیالیس', 'سینتالیس', 'اڑتالیس', 'انچاس', 'پچاس',
  'اکیاون', 'باون', 'ترپن', 'چون', 'پچپن', 'چھپن', 'ستاون', 'اٹھاون', 'انسٹھ', 'ساٹھ',
  'اکسٹھ', 'باسٹھ', 'تریسٹھ', 'چونسٹھ', 'پینسٹھ', 'چھیاسٹھ', 'سڑسٹھ', 'اڑسٹھ', 'انہتر', 'ستر',
  'اکہتر', 'بہتر', 'تہتر', 'چوہتر', 'پچھتر', 'چھہتر', 'ستتر', 'اٹھہتر', 'اناسی', 'اسی',
  'اکیاسی', 'بیاسی', 'تراسی', 'چوراسی', 'پچاسی', 'چھیاسی', 'ستاسی', 'اٹھاسی', 'نواسی', 'نوے',
  'اکانوے', 'بانوے', 'ترانوے', 'چورانوے', 'پچانوے', 'چھیانوے', 'ستانوے', 'اٹھانوے', 'ننانوے',
];
const URDU_NUMBER = new Map(URDU_UNITS.map((w, i) => [w, i + 1]));
URDU_NUMBER.set('چھے', 6); // common spelling of six
const URDU_YEAR_WORD = new Set(['سَن', 'سن', 'سنہ']);
const URDU_DIACRITICS = /[ً-ْٰ]/g; // zabar, zer, pesh, tanween, shadd, sukun
const WORD_PUNCT = /[،۔؟؛!?.,:;"'’“”]+$/;
const bareWord = (w) => String(w || '').replace(WORD_PUNCT, '');
const numberKey = (w) => bareWord(w).replace(URDU_DIACRITICS, '');

/**
 * The value of a run of Urdu number words ("چودہ سو ترپن" = 1453,
 * "دو ہزار پانچ" = 2005), or 0 when the words do not make a number.
 */
export function parseUrduNumber(tokens) {
  let total = 0;
  let cur = 0;
  let seen = false;
  for (const raw of tokens || []) {
    const t = numberKey(raw);
    if (t === 'ہزار') { total += (cur || 1) * 1000; cur = 0; seen = true; continue; }
    if (t === 'سو') { cur = (cur || 1) * 100; seen = true; continue; }
    const n = URDU_NUMBER.get(t);
    if (!n) return 0;
    if (cur % 100 !== 0 && cur > 0) return 0; // two unit words in a row: not a number
    cur += n;
    seen = true;
  }
  return seen ? total + cur : 0;
}

/**
 * Replace each spoken year after سَن with digits in timed caption words.
 * @param {{w:string,s:number,d:number}[]} words timed Urdu words, as spoken
 * @param {string} [roman] the same line in Roman Urdu: when it has numbers,
 *   the year must be one of them, or the words are kept (and onMismatch told)
 * @param {(spoken:number, romanNums:number[]) => void} [onMismatch]
 * @returns {{w:string,s:number,d:number}[]} the year run becomes ONE word
 *   that spans the whole time the year is spoken
 */
export function digitizeUrduYears(words, roman = '', onMismatch = null) {
  const romanNums = (String(roman || '').match(/\d+/g) || []).map(Number);
  const out = [];
  for (let i = 0; i < words.length; i++) {
    out.push(words[i]);
    // سَن without its zabar is سن; a year word followed by punctuation has no year
    if (!URDU_YEAR_WORD.has(numberKey(words[i].w)) || WORD_PUNCT.test(words[i].w)) continue;
    const run = [];
    for (let j = i + 1; j < words.length; j++) {
      const k = numberKey(words[j].w);
      if (!URDU_NUMBER.has(k) && k !== 'سو' && k !== 'ہزار') break;
      run.push(words[j]);
      if (WORD_PUNCT.test(words[j].w)) break; // a comma or full stop ends the year
    }
    const value = run.length ? parseUrduNumber(run.map((r) => r.w)) : 0;
    if (!value || value > 2100) continue;
    if (romanNums.length && !romanNums.includes(value)) {
      if (onMismatch) onMismatch(value, romanNums);
      continue;
    }
    const last = run[run.length - 1];
    const trail = (String(last.w).match(WORD_PUNCT) || [''])[0];
    out.push({ w: `${value}${trail}`, s: run[0].s, d: Math.round((last.s + last.d - run[0].s) * 1000) / 1000 });
    i += run.length;
  }
  return out;
}

const URDU_UNIT_FOLLOW = /^(?:سالہ|سال|برس|دن|گھنٹے|گھنٹہ|منٹ|مہینے|مہینہ|صدی|صدیاں|فوجی|سپاہی|سوار|جنگجو|کمانڈر|لڑکے|لڑکا|افراد|جہاز|توپیں|قلعے|کلومیٹر|کلو|میل|فٹ|میٹر|گز|روپے|سکے|فیصد|گنا|مرتبہ|بار)$/;
// Standalone unambiguous teen/compound numerals >= 11 that have no non-numeric everyday meaning
const URDU_UNAMBIGUOUS_NUMS = new Set(URDU_UNITS.slice(10).filter((w) => w !== 'تیس' && w !== 'اسی' && w !== 'نوے'));

/**
 * Normalize Arabic/Urdu numerals to ASCII digits and rewrite spelled-out Urdu
 * numbers (e.g. "سولہ سالہ" -> "16 سالہ", "چودہ سو ترپن" -> "1453") into math
 * digits for titles, beat headers, screen hooks, and thumbnails. Safe for
 * headings because everyday words like "دو" (give) or "سو" (sleep) only convert
 * when part of a valid number run before a numeric unit or after سَن.
 */
export function toMathDigitsUrdu(text) {
  const ascii = String(text || '')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .replace(/\s+/g, ' ')
    .trim();
  if (!ascii) return '';
  const tokens = ascii.split(' ');
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i];
    const lead = (raw.match(/^['"‘“(]+/) || [''])[0];
    const tail = (raw.slice(lead.length).match(WORD_PUNCT) || [''])[0];
    const core = raw.slice(lead.length, raw.length - tail.length);
    const key = numberKey(core);

    if (URDU_YEAR_WORD.has(key) && !tail) {
      out.push(raw);
      const run = [];
      for (let j = i + 1; j < tokens.length; j++) {
        const k = numberKey(tokens[j]);
        if (!URDU_NUMBER.has(k) && k !== 'سو' && k !== 'ہزار') break;
        run.push(tokens[j]);
        if (WORD_PUNCT.test(tokens[j])) break;
      }
      const val = run.length ? parseUrduNumber(run) : 0;
      if (val && val <= 2100) {
        const rLast = run[run.length - 1];
        const rTail = (rLast.match(WORD_PUNCT) || [''])[0];
        out.push(`${val}${rTail}`);
        i += run.length;
      }
      continue;
    }

    if (URDU_NUMBER.has(key) || key === 'سو' || key === 'ہزار') {
      const run = [];
      for (let j = i; j < tokens.length; j++) {
        const t = tokens[j];
        const l = (t.match(/^['"‘“(]+/) || [''])[0];
        const tr = (t.slice(l.length).match(WORD_PUNCT) || [''])[0];
        const c = t.slice(l.length, t.length - tr.length);
        const k = numberKey(c);
        if (!URDU_NUMBER.has(k) && k !== 'سو' && k !== 'ہزار') break;
        run.push({ raw: t, l, tr, k });
        if (tr) break;
      }
      const val = run.length ? parseUrduNumber(run.map((r) => r.k)) : 0;
      const nextRaw = tokens[i + run.length] || '';
      const nextBare = bareWord(nextRaw).replace(/^['"‘“(]+/, '');
      const hasUnit = URDU_UNIT_FOLLOW.test(numberKey(nextBare)) && !(val === 1 && /^(?:لڑکا|لڑکے|جہاز|ملک|قلعے)$/.test(numberKey(nextBare)));
      const cleanStandalone = (run.length > 1 && !(run.length === 1 && run[0].k === 'سو'))
        || (run.length === 1 && URDU_UNAMBIGUOUS_NUMS.has(run[0].k));
      if (val > 0 && (hasUnit || cleanStandalone)) {
        out.push(`${run[0].l}${val}${run[run.length - 1].tr}`);
        i += run.length - 1;
        continue;
      }
    }
    out.push(raw);
  }
  return out.join(' ');
}

const ROMAN_UNITS_MAP = {
  ek: 1, aik: 1, ik: 1,
  do: 2, teen: 3, char: 4, chaar: 4, panch: 5, paanch: 5, che: 6, chhe: 6,
  saat: 7, sat: 7, aath: 8, ath: 8, nau: 9, das: 10, gyarah: 11, gyara: 11, barah: 12,
  bara: 12, terah: 13, tera: 13, chaudah: 14, chauda: 14, pandrah: 15, pandra: 15,
  solah: 16, sola: 16, satrah: 17, satra: 17, atharah: 18, athara: 18, unnees: 19,
  unis: 19, bees: 20, bis: 20, ikkees: 21, ikkis: 21, baees: 22, bais: 22,
  taees: 23, chaubees: 24, chobis: 24, pachees: 25, pachis: 25, tees: 30, tis: 30,
  battees: 32, battis: 32, chalees: 40, chalis: 40, pachaas: 50, pachas: 50,
  saath: 60, sath: 60, sattar: 70, assi: 80, nabbe: 90, nawway: 90, sau: 100, so: 100,
  hazar: 1000, hazaar: 1000,
};
const ROMAN_UNIT_SET = new Set(['saala', 'saal', 'salah', 'sal', 'baras', 'din', 'ghante', 'ghanta', 'mahine', 'mahina', 'sadi', 'fauji', 'sipahi', 'sawar', 'jangju', 'jahaaz', 'jahaz', 'qile', 'qila', 'kilometer', 'km', 'mile', 'lakh', 'crore', 'karor', 'feesad', 'bar', 'baar', 'martaba']);
const ROMAN_SAFE_STANDALONE = new Set(['solah', 'sola', 'pandrah', 'pandra', 'chaudah', 'chauda', 'barah', 'gyarah', 'satrah', 'atharah', 'pachees', 'pachis', 'battees', 'battis', 'chalees', 'chalis', 'pachaas', 'pachas', 'sattar', 'nabbe', 'nawway']);

function parseRomanNumberTokens(tokens) {
  let total = 0;
  let cur = 0;
  let seen = false;
  for (const raw of tokens) {
    const k = raw.toLowerCase().replace(/^[('"‘“]+|[.,!?;:'"’”)]+$/g, '');
    if (k === 'hazar' || k === 'hazaar') { total += (cur || 1) * 1000; cur = 0; seen = true; continue; }
    if (k === 'sau' || k === 'so') { cur = (cur || 1) * 100; seen = true; continue; }
    const n = ROMAN_UNITS_MAP[k];
    if (!n) return 0;
    if (cur % 100 !== 0 && cur > 0) return 0;
    cur += n;
    seen = true;
  }
  return seen ? total + cur : 0;
}

/**
 * Convert spelled-out Roman Urdu numbers in titles/headlines into math digits
 * (e.g. "Sola Saala Larke..." -> "16 Saala Larke...", "Teen sau sipahi" ->
 * "300 sipahi") while avoiding homographs like "ek" or "do" when standalone.
 */
export function toMathDigitsRoman(text, { upper = false } = {}) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const tokens = clean.split(' ');
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const run = [];
    for (let j = i; j < tokens.length; j++) {
      const m = /^([('"‘“]*)([a-zA-Z]+)([.,!?;:'"’”)]*)$/.exec(tokens[j]);
      if (!m) break;
      const key = m[2].toLowerCase();
      if (!(key in ROMAN_UNITS_MAP)) break;
      run.push({ raw: tokens[j], lead: m[1], key, tail: m[3] });
      if (m[3]) break;
    }
    if (run.length) {
      const val = parseRomanNumberTokens(run.map((r) => r.key));
      const nextRaw = tokens[i + run.length] || '';
      const nextKey = nextRaw.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
      const hasUnit = ROMAN_UNIT_SET.has(nextKey);
      const multi = run.length > 1;
      const isEkOnly = run.length === 1 && (run[0].key === 'ek' || run[0].key === 'aik' || run[0].key === 'ik');
      const isDoOnly = run.length === 1 && run[0].key === 'do';
      const safeStandalone = run.length === 1 && ROMAN_SAFE_STANDALONE.has(run[0].key);
      if (val > 0 && !isEkOnly && ((multi && !(run.length === 2 && isDoOnly)) || safeStandalone || (hasUnit && !(run.length === 1 && (run[0].key === 'sau' || run[0].key === 'so'))))) {
        out.push(`${run[0].lead}${val}${run[run.length - 1].tail}`);
        i += run.length - 1;
        continue;
      }
    }
    out.push(tokens[i]);
  }
  const joined = out.join(' ');
  return upper ? joined.toUpperCase() : joined;
}
