// Urdu Shorts (12-05): the script layer for channels whose kit sets
// language: 'ur' (first: ankahi-tareekh, Urdu history stories).
// The model writes every spoken line twice: in Urdu script for the voice and
// in Roman Urdu for the captions, titles and description. Pure logic here,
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

FORMAT: one true story told in 40-50 seconds (never more than 55). A hook, four story beats in order that build tension, and a closing line with a twist or a thought to remember. It is a story, not a list: never number the beats, never say "point one" or "here are".

FACT RULES (obey exactly):
- Use only well-documented history: real people, places, years and events that standard history books agree on.
- Never invent quotes, numbers, dates, names or dialogue. If a detail is uncertain, leave it out. For a legend or tradition, say it is said so ("kaha jata hai").
- Do not exaggerate. The surprising part must be true. No "first in the world", "greatest" or "only" unless historians widely agree.
- Every year must be correct, and the spoken Urdu words must say exactly that year.

SAFETY RULES (obey exactly):
- Never portray or voice any prophet, a companion of the Prophet (Sahaba) or the Prophet's family, and never make them the subject of the story.
- No sectarian topics, no religious controversy, and nothing that mocks any religion, sect, ethnic group or nation.
- No modern politics: no living politicians and no events after 1950.
- No graphic violence or gore. Battles can be told through strategy, courage and consequences.

LANGUAGE RULES:
- "ur": standard, simple Pakistani Urdu in Urdu script, written to be spoken aloud: short sentences, natural rhythm.
- Write every number and year in Urdu words exactly as spoken (for 1453 write "چودہ سو ترپن").
- Never use the word "سن" in any meaning. For a year always say "سال" (for example "سال تھا چودہ سو ترپن").
- Add zer, zabar or pesh only where a word could be misread (for example اُس، اِس), and never change a word's letters: write names in their standard Urdu spelling (شیر شاہ سوری، ہمایوں، قسطنطنیہ).
- Use Urdu words, not English ones (سلطنت, not امپائر). Proper names such as "Grand Trunk Road" are fine.
- Grammar must be correct and natural, as a native Urdu narrator would say it.
- "roman": the same sentence in Roman Urdu, the same words in the same order, in the common spelling people use on YouTube. Write every year in digits here (1540), so it can be checked against the Urdu words.

TITLE RULES:
- thumb_headline: Roman Urdu, ALL CAPS, at most 6 words. Name a specific person, empire, city or event and raise curiosity. It must be true: no clickbait the story does not deliver.

Return ONLY valid JSON:
{"thumb_headline":"ROMAN URDU ALL CAPS","hook":{"ur":"<=12 words","roman":"..."},"points":[{"title":"2-4 word Roman Urdu beat title","ur":"14-20 words","roman":"..."},{"title":"...","ur":"...","roman":"..."},{"title":"...","ur":"...","roman":"..."},{"title":"...","ur":"...","roman":"..."}],"closing":{"ur":"<=12 words","roman":"..."},"broll_query":"2-4 English words for atmospheric stock footage that fits the story (place or object, no faces, nothing modern)","facts":["2-4 short English statements of the facts this story relies on, for a human to check"]}`;
}

/**
 * The second pass: a strict reviewer checks a draft and returns it fixed, or
 * rejects it. Every Urdu Short goes through this before it is rendered.
 */
export function buildUrduReviewPrompt(draft) {
  return `You are a strict editor for an Urdu history channel. Check this YouTube Shorts script before it is published. A native Pakistani Urdu speaker will hear it, and it must contain no factual or language mistake.

CHECK EVERY ITEM:
1. Facts: every statement is true and agreed by standard history books. Remove or correct exaggeration ("first in the world", "greatest", "only") unless historians widely agree. Remove anything uncertain.
2. Years: each year in "roman" is in digits and is correct, and the Urdu words in "ur" say exactly that year (1453 = چودہ سو ترپن, 1540 = پندرہ سو چالیس).
3. Urdu: correct, natural grammar; standard spelling of every word and name (شیر not شِر); Urdu words instead of English ones; never the word "سن" (use "سال").
4. Roman Urdu: each "roman" line is the same sentence as its "ur" line, word for word, in common YouTube spelling.
5. Safety: no prophet, Sahaba or the Prophet's family as a character or subject; nothing sectarian; no living politicians or events after 1950; no gore.
6. Length: hook and closing at most 12 words in "ur", each beat 14-20 words; thumb_headline at most 6 words, ALL CAPS, true to the story.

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
 * Make an Urdu line safe for the voice: the bare word "سن" (written for a year)
 * is read as "sun" (listen), so it becomes "سال". The prompt already forbids it;
 * this catches any that slip through.
 */
export function fixUrduForSpeech(text) {
  return String(text || '')
    .replace(/(^|[\s،۔.!؟?"'(])سن(?=$|[\s،۔.!؟?"')])/g, '$1سال')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Turn a valid Urdu script into the shape the Shorts renderer and metadata
 * builder already use (hook/points[].title/line/closing in Roman Urdu), plus
 * the Urdu-script lines for the voice (hookUr, points[].ur, closingUr).
 */
export function normalizeUrduScript(p) {
  const points = p.points.slice(0, 4).map((x) => ({
    title: String(x.title).trim(),
    line: String(x.roman).trim(),
    ur: fixUrduForSpeech(x.ur),
  }));
  return {
    hook: String(p.hook.roman).trim(),
    hookUr: fixUrduForSpeech(p.hook.ur),
    points,
    closing: String(p.closing.roman).trim(),
    closingUr: fixUrduForSpeech(p.closing.ur),
    thumbHeadline: String(p.thumb_headline).trim(),
    brollQuery: /^[\w\s-]{3,40}$/.test(String(p.broll_query || '').trim()) ? String(p.broll_query).trim() : '',
    facts: Array.isArray(p.facts) ? p.facts.map(String).slice(0, 6) : [],
    language: 'ur',
  };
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
