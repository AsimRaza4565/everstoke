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
- "roman": the same sentence in Roman Urdu, the same words in the same order, in the common spelling people use on YouTube. Write every year in digits here ("San 1540 mein"), so it can be checked against the Urdu words.

TITLE RULES:
- thumb_headline: Roman Urdu, ALL CAPS, at most 6 words. Name a specific person, empire, city or event and raise curiosity. It must be true: no clickbait the story does not deliver.
- thumb_ur: the same headline in Urdu script, the same words (years in digits, e.g. 1526). It is shown big on the thumbnail.
- screen_hook: the on-screen text hook shown big while the hook is spoken, in Urdu script, 3-5 words. It must NOT repeat the spoken hook (the captions already show those words): a short, punchy line on the same surprise, true to the story (for example, spoken "قرطبہ کے مسلم خلیفہ نے اپنے کٹر دشمن کو کیوں بچایا؟", screen "دشمن کو کیوں بچایا؟").
- Each beat has "title" (2-4 words, Roman Urdu) and "title_ur" (the same title in Urdu script); "title_ur" is shown on screen.

FOOTAGE RULES (broll_query): stock sites have no footage of historical people or cities, and searches such as "library", "manuscript", "scholar", "palace" or a city's name return modern people. Use 2-4 English words for timeless scenery or objects only, and only plain words such as ruins, fortress, desert, dunes, mosque, arches, columns, stone, walls, sea, river, mountain, mist, sunset, lamp, candle, flame, map, sword, horses, camel, caravan: desert dunes, old fortress walls, stone ruins, ancient columns, mosque arches, lamp flame, old map, river at dusk, horses running, sword, campfire night.

RELIGION: "religious" is true only when the story is about the religion itself: Islam, a mosque or shrine, a saint or religious scholar, worship, Islamic law, or the spread of Islam. It is false for empires, rulers, wars, cities, trade and inventions, even when the people in them were Muslim.

TAGS: "tags" are 3-5 lowercase English search tags naming THIS story's own subject (its person, dynasty, city or event, e.g. "abbasid caliphate", "baghdad history", "house of wisdom"). No tags for other empires.

Return ONLY valid JSON:
{"thumb_headline":"ROMAN URDU ALL CAPS","thumb_ur":"the same headline in Urdu script","screen_hook":"3-5 Urdu words, not the spoken hook","hook":{"ur":"<=12 words","roman":"..."},"points":[{"title":"2-4 word Roman Urdu beat title","title_ur":"same title in Urdu script","ur":"14-20 words","roman":"..."},{"title":"...","title_ur":"...","ur":"...","roman":"..."},{"title":"...","title_ur":"...","ur":"...","roman":"..."},{"title":"...","title_ur":"...","ur":"...","roman":"..."}],"closing":{"ur":"<=12 words","roman":"..."},"broll_query":"2-4 English words, timeless scenery or object (see FOOTAGE RULES)","religious":"true or false (see RELIGION), as a JSON boolean","tags":["3-5 story-specific lowercase English tags"],"facts":["2-4 short English statements of the facts this story relies on, for a human to check"]}`;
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
4. Roman Urdu: each "roman" line is the same sentence as its "ur" line, word for word, in common YouTube spelling. Each beat's "title_ur" is its "title" in Urdu script.
5. Safety: no prophet, Sahaba or the Prophet's family as a character or subject; nothing sectarian; no living politicians or events after 1950; no gore.
6. Length: hook and closing at most 12 words in "ur", each beat 14-20 words; thumb_headline at most 6 words, ALL CAPS, true to the story; thumb_ur is the same headline in correct Urdu script (keep the field); screen_hook 3-5 Urdu words, true, and not a copy or near-copy of the spoken hook.
7. broll_query is timeless scenery or an object (no library, scholar, palace or city name); tags name only this story's subject.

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
  const s = String(text || '').replace(/\s+/g, ' ').trim();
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
 * English/Roman headline). Kept when it is Urdu script and 1-8 words; years
 * are shown as digits. Otherwise ''.
 */
export function urduThumbHeadline(text) {
  const s = String(text || '')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .replace(/\s+/g, ' ').trim();
  const words = s.split(' ').filter(Boolean);
  if (!URDU_LETTERS.test(s) || words.length > 8) return '';
  return s;
}

/**
 * Turn a valid Urdu script into the shape the Shorts renderer and metadata
 * builder already use (hook/points[].title/line/closing in Roman Urdu), plus
 * the Urdu-script lines for the voice (hookUr, points[].ur, closingUr).
 */
export function normalizeUrduScript(p) {
  const points = p.points.slice(0, 4).map((x) => ({
    title: String(x.title).trim(),
    titleUr: typeof x.title_ur === 'string' && URDU_LETTERS.test(x.title_ur) ? x.title_ur.trim() : '',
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
