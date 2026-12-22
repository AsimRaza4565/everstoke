// Urdu documentaries (12-06, owner go): the script layer for the weekly
// episode of channels whose kit sets language 'ur' (first: ankahi-tareekh).
// Same rules as the Urdu Shorts (lib/urdu-script.mjs): Urdu script for the
// voice and the on-screen captions, Roman Urdu for the title and description,
// a strict review pass before anything is rendered. Pure logic, unit-tested
// in tests/urdu-doc.test.mjs; yt-deepdive-ur.mjs renders and uploads.
import { fixUrduForSpeech, cleanVisualQueries, toMathDigitsUrdu, toMathDigitsRoman } from './urdu-script.mjs';
import { splitBeats } from './doc-format.mjs';
import { HISTORY_OFF_NICHE_RE } from './niche-guard.mjs';
import { isDupTitle } from './dup-gate.mjs';

const normQueryList = (qs, fallback = []) => {
  const cleaned = cleanVisualQueries(qs);
  return cleaned.length ? cleaned : cleanVisualQueries(fallback);
};

export const URDU_DOC_CHAPTERS = 6;
const MIN_CHAPTER_WORDS = 80; // the prompt asks for 120-150; a short chapter is a sign of a truncated reply

const URDU_LETTERS = /[؀-ۿ]/;
const hasLatin = (s) => /[a-z]/i.test(String(s || ''));
const words = (s) => String(s || '').split(/\s+/).filter(Boolean).length;
const spoken = (o) => o && typeof o.ur === 'string' && URDU_LETTERS.test(o.ur) && hasLatin(o.roman);

const SHARED_RULES = `FACT RULES (obey exactly):
- Use only well-documented history: real people, places, years and events that standard history books agree on.
- Never invent quotes, numbers, dates, names or dialogue. If a detail is uncertain, leave it out. For a legend or tradition, say it is said so ("kaha jata hai").
- Do not exaggerate. No "first in the world", "greatest" or "only" unless historians widely agree.
- Every year must be correct, and the spoken Urdu words must say exactly that year.
- Cause and effect must be documented too: never say one event caused, saved or led to another unless historians say so, and check the order of dates.
- Call every ruler by the historically correct name in its standard Urdu form.

SAFETY RULES (obey exactly):
- Never portray or voice any prophet, a companion of the Prophet (Sahaba) or the Prophet's family, and never make them the subject of the story.
- No sectarian topics, no religious controversy, and nothing that mocks any religion, sect, ethnic group or nation.
- No modern politics: no living politicians and no events after 1950.
- No graphic violence or gore. Battles are told through strategy, courage and consequences.

LANGUAGE RULES:
- "ur": standard, simple Pakistani Urdu in Urdu script, written to be spoken aloud: short sentences, natural rhythm, as a native Urdu documentary narrator would say it.
- Write every number and year in Urdu words exactly as spoken (for 1453 write "چودہ سو ترپن").
- For a year write "سَن" WITH the zabar, then the year in words ("سَن چودہ سو ترپن میں"). Never bare "سن", never "سال تھا".
- Add zer, zabar or pesh only where a word could be misread, and write names in their standard Urdu spelling.
- Use Urdu words, not English ones (سلطنت, not امپائر).
- "roman": the same sentences in Roman Urdu, the same words in the same order, in the common spelling people use on YouTube. Always write ALL numbers, ages, counts, distances, and years in math digits here ("16 saala", "32 kilometer", "San 1540 mein"), NEVER spelled-out words.`;

/**
 * The prompt for one Urdu documentary episode.
 * @param {object} p
 * @param {object} p.brand resolved kit (label, niche, niches)
 * @param {string} p.themeLine topic instruction
 * @param {string[]} [p.avoid] recent titles on the channel (Shorts and episodes) not to repeat
 */
export function buildUrduDocPrompt({ brand, themeLine, avoid = [], avoidSubjects = [] }) {
  const pillars = Array.isArray(brand?.niches) && brand.niches.length ? brand.niches.join(', ') : (brand?.niche || 'history');
  const avoidBlock = avoid.length ? `\nThe channel already covered these; pick a different story (a different person, event or angle): ${avoid.slice(0, 15).map((t) => `"${t}"`).join(' | ')}` : '';
  const subjects = [...new Set((avoidSubjects || []).map((s) => String(s || '').trim()).filter(Boolean))].slice(0, 16);
  const subjectBlock = subjects.length ? `\nSubjects/entities already covered recently (do NOT repeat these people, forts, battles, or topics): ${subjects.join(', ')}.` : '';
  return `You write the weekly long-form YouTube documentary in Urdu for "${brand?.label || 'the channel'}", a channel of true, little-known history stories (niche: ${brand?.niche || 'history'}).
Content pillars: ${pillars}.
Audience: Urdu speakers in Pakistan, India, the Gulf and abroad, watching on a Sunday evening: they want one gripping, true story told in depth, the way a good history documentary does.
${themeLine}${avoidBlock}${subjectBlock}

FORMAT: about 7-8 minutes spoken. An intro, exactly ${URDU_DOC_CHAPTERS} chapters that tell ONE story in order, and an outro.
- Topic selection rule (DEMAND FIRST): choose a high-demand historical story with real human stakes, conflict, strategy, royal intrigue, betrayal, conquest, lost golden-age achievement, or unsolved historical mystery that viewers in Pakistan and India actively search and want to watch for 7-8 minutes (e.g. Mughal/Ottoman/Abbasid turning points, iconic rulers, decisive battles, famous lost treasures). NEVER pick dry tourist guides, modern sightseeing spots, or obscure ruins unless centered on a major historical mystery/empire struggle.
- intro: 2-3 sentences spoken over the opening footage, PLUS "scenes": 2-3 sequential visual descriptions matching those opening lines in order (one cut every ~8-10 seconds; scene 1 is ALSO Frame 0 and thumbnail). The first sentence is the most surprising TRUE fact of the story, said plainly. BANNED in the intro: greetings, "aaj hum", "is video mein", "aaiye", or any sentence about what the video will cover.
- each chapter: a title and 120-150 words of narration, PLUS "scenes": 3-4 sequential visual descriptions matching what is narrated in order from start to end of that chapter (one cut every ~15-18 seconds). Each chapter opens a question or tension and closes with a payoff that pulls into the next one. No repetition between chapters. Never number the chapters in the narration.
- outro: 1-2 sentences: only the lesson or thought the story leaves. No invitation to follow or subscribe, no mention of the channel, next week or Sunday: the channel adds its own fixed closing line after it.

VISUAL SCENE RULES (for landscape 16:9 documentary footage & paintings):
- Every scene MUST describe a concrete, pre-1950 landscape visual directly depicting THAT moment of the narration (e.g. "wide shot of 16th century Ottoman cannons lined along hillside fog", "burning wooden fleet on dark sea at dawn", "ancient royal decree scroll and brass inkwell in candlelight").
- Each scene's "queries" must be 2 simple 2-3 word English stock/museum search phrases for that visual (e.g. ["ottoman cannon fog", "medieval artillery"]). No years, no full sentences, no modern objects.
- Never show modern clothes, modern vehicles, modern buildings, cartoons, statues/idols, or any prophet/Sahaba/sacred figure. If "religious" is true, describe ONLY empty historic architecture, arches, illuminated manuscripts, calligraphy, or oil lamps.
- intro's "visual" is ALSO Frame 0 and the 16:9 thumbnail: make it dramatic, clear, full-bleed historical action or landmark (never an empty sky, plain wall, or seated portrait).

${SHARED_RULES}

TITLE RULES:
- title: Roman Urdu, at most 70 characters, how people search on YouTube: name the specific famous person, empire, city or event and raise a true curiosity gap (for example "Sultan Mehmed Ne Qustuntunia Kaise Fatah Kiya? Poori Kahani"). Always write ALL numbers, ages, counts, distances, and years in math digits (e.g. "16 Saala", "1453"), never spelled-out words. No clickbait the episode does not deliver.
- title_ur: the same title in Urdu script, shown on screen at the start and as the thumbnail. Write ALL numbers, ages, counts, distances, and years in it in digits (1638), e.g. "16 سالہ" — never in words ("سولہ") or Urdu numerals.
- thumb_keywords_ur: array of 1-2 short key Urdu phrases copied verbatim from "title_ur" (the subject name and/or biggest curiosity phrase, e.g. ["رانی کوٹ", "سب سے بڑا قلعہ"]) to highlight in yellow on the thumbnail while keeping surrounding words white.
- thumb_headline: 2-4 crisp Roman/English words ALL CAPS (at most 28 chars, math digits for numbers/years), rendered as the top bilingual badge on the thumbnail so BOTH Pakistani Urdu readers and Indian/English viewers instantly recognize the famous subject (for example "SULTAN MEHMED 1453", "BAGHDAD 1258 FALL", "RANIKOT FORT MYSTERY").
- Each chapter has "title" (2-5 words, Roman Urdu, math digits for numbers/years) and "title_ur" (the same in Urdu script, shown on screen; all numbers/years in math digits, e.g. 1638, 16 سالہ).
- description_hook: 2-3 Roman Urdu sentences for the top of the description including exact searchable English/Roman proper nouns (e.g. empire, ruler, city) so search & topic classifiers recognize the subject immediately.
- pinned_comment: one Roman Urdu discussion question about the story. Never ask to subscribe, like or follow.

RELIGION: "religious" is true only when the story is about the religion itself: Islam, a mosque or shrine, a saint or religious scholar, worship, Islamic law, or the spread of Islam. It is false for empires, rulers, wars, cities, trade and inventions, even when the people in them were Muslim.

TAGS: "tags" are 6-8 lowercase English search tags naming THIS story's specific person, dynasty, city, event, plus its broader historical era (e.g. "mughal empire", "ottoman history", "world history").

Return ONLY valid JSON:
{"title":"Roman Urdu <=70 chars","title_ur":"Urdu script","thumb_keywords_ur":["1-2 key Urdu phrases from title_ur"],"thumb_headline":"ROMAN URDU CAPS","description_hook":"2-3 Roman Urdu sentences","pinned_comment":"Roman Urdu question","religious":false,"tags":["5-8 lowercase English tags"],"intro":{"ur":"...","roman":"...","visual":"wide 16:9 dramatic opening scene matching intro","queries":["short english query","query 2"],"scenes":[{"visual":"wide 16:9 dramatic opening scene matching sentence 1","queries":["short query 1","short query 2"]},{"visual":"wide 16:9 historical scene matching sentences 2-3","queries":["short query 3","short query 4"]}]},"chapters":[{"title":"Roman Urdu","title_ur":"Urdu script","ur":"120-150 words","roman":"...","scenes":[{"visual":"wide 16:9 concrete historical scene","queries":["short query 1","short query 2"]}]}],"outro":{"ur":"...","roman":"..."},"facts":["4-8 short English statements of the facts the episode relies on, for a human to check"]}
Exactly ${URDU_DOC_CHAPTERS} chapters, 3-4 sequential "scenes" per chapter.`;
}

/** The strict second pass: returns the episode fixed, or rejects it. */
export function buildUrduDocReviewPrompt(draft) {
  return `You are a strict editor for an Urdu history channel. Check this long-form YouTube documentary script before it is published. Native Pakistani Urdu speakers will hear it, and it must contain no factual or language mistake.

CHECK EVERY ITEM:
1. Facts: every statement is true and agreed by standard history books. Remove or correct exaggeration and anything uncertain. Check every cause-and-effect claim and the order of its dates. A legend or anecdote must be told as one ("kaha jata hai"). Reject the episode if its central story is untrue.
2. Years: each year in "roman" is in digits and correct, and the Urdu words in "ur" say exactly that year. A year is introduced as "سَن" with the zabar, never bare "سن".
3. Urdu: correct, natural grammar; standard spelling of every word and name; Urdu words instead of English ones; rulers under their historically correct names.
4. Roman Urdu: each "roman" is the same text as its "ur", word for word, using math digits for ALL numbers, ages, counts, distances, and years. Each "title_ur" and chapter "title_ur" writes ALL numbers, ages, counts, and years in math digits (1638, 16 سالہ), never spelled-out words or Urdu numerals. Keep "thumb_keywords_ur" as 1-2 short key Urdu phrases copied verbatim from "title_ur".
5. Safety: no prophet, Sahaba or the Prophet's family as a character or subject; nothing sectarian; no living politicians or events after 1950; no gore.
6. Shape: exactly ${URDU_DOC_CHAPTERS} chapters of 120-150 words in "ur", one story in order, no repetition; high viewer demand and narrative stakes (no dry sightseeing/travel guides); the intro opens on a true surprising fact with no greeting or announcement; the outro is only the lesson (no follow, channel or Sunday invitation: a fixed closing line is added after it); title at most 70 characters; thumb_headline 2-4 words ALL CAPS (<=28 chars) with the famous English/Roman subject name for bilingual thumbnails; tags name this story's subject and historical era.
7. Visual scenes: keep intro "visual"/"queries" and each chapter's 3-4 "scenes" ("visual" + "queries"), tightening any generic, modern, statue/idol, or sacred-figure scene to a concrete historical 16:9 scene matching the chapter text.

If the script is correct, return it unchanged with "verdict":"ok". If you can fix every problem, return the corrected full script with "verdict":"fixed". If the story itself is untrue, unsafe or not fixable, return "verdict":"reject".

DRAFT:
${JSON.stringify(draft)}

Return ONLY valid JSON: {"verdict":"ok|fixed|reject","issues":["short English notes of what was wrong"],"script":{same schema as the draft}}`;
}

/** The JSON contract for an Urdu episode. */
export function validUrduEpisode(p) {
  return Boolean(p)
    && hasLatin(p.title)
    && hasLatin(p.thumb_headline)
    && spoken(p.intro)
    && spoken(p.outro)
    && Array.isArray(p.chapters) && p.chapters.length >= URDU_DOC_CHAPTERS
    && p.chapters.slice(0, URDU_DOC_CHAPTERS).every((c) => spoken(c) && hasLatin(c.title) && words(c.ur) >= MIN_CHAPTER_WORDS);
}

/** The reviewer's contract: a verdict, and a full valid episode unless rejected. */
export function validUrduDocReview(r) {
  if (!r || !['ok', 'fixed', 'reject'].includes(r.verdict)) return false;
  return r.verdict === 'reject' || validUrduEpisode(r.script);
}

/**
 * On-screen Urdu text keeps years and numbers in digits (owner, 12-06: the
 * title showed ۱۶۳۸ instead of 1638). Urdu/Arabic numerals become 0-9; the
 * spoken lines are not touched (the voice needs the words).
 */
export function toLatinDigits(s) {
  return String(s || '').replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0)).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}
const urduOrEmpty = (s) => (typeof s === 'string' && URDU_LETTERS.test(s) ? toMathDigitsUrdu(s) : '');
const tagList = (tags, max) => (Array.isArray(tags)
  ? [...new Set(tags.map((t) => String(t).toLowerCase().trim()).filter((t) => /^[a-z0-9' -]{3,40}$/.test(t)))].slice(0, max)
  : []);

const cleanScenes = (raw, fallbackVisual, fallbackQueries) => {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((s) => {
      const visual = String(s?.visual || '').replace(/\s+/g, ' ').trim();
      const queries = normQueryList(s?.queries, fallbackQueries);
      return visual || queries.length ? { visual: visual || fallbackVisual, queries } : null;
    })
    .filter(Boolean)
    .slice(0, 4);
};

/** A valid episode in the shape yt-deepdive-ur.mjs uses. */
export function normalizeUrduEpisode(p) {
  const line = (o) => ({ ur: fixUrduForSpeech(o.ur), roman: toMathDigitsRoman(String(o.roman).trim()) });
  const tags = tagList(p.tags, 8);
  const firstIntroScene = Array.isArray(p.intro?.scenes) ? p.intro.scenes[0] : null;
  const introVisual = String(p.intro?.visual || firstIntroScene?.visual || '').replace(/\s+/g, ' ').trim();
  const introQueries = normQueryList(p.intro?.queries || firstIntroScene?.queries, tags.slice(0, 2));
  const introScenes = cleanScenes(p.intro?.scenes, introVisual || String(p.title || 'historic scene'), introQueries);
  const titleUr = urduOrEmpty(p.title_ur);
  const thumbKeywordsUr = Array.isArray(p.thumb_keywords_ur)
    ? p.thumb_keywords_ur.map((k) => urduOrEmpty(k)).filter(Boolean).slice(0, 3)
    : [];
  return {
    title: toMathDigitsRoman(String(p.title).replace(/\s+/g, ' ').trim()).slice(0, 90),
    titleUr,
    ...(thumbKeywordsUr.length ? { thumbKeywordsUr } : {}),
    thumbHeadline: toMathDigitsRoman(String(p.thumb_headline).replace(/\s+/g, ' ').trim(), { upper: true }),
    descriptionHook: toMathDigitsRoman(String(p.description_hook || '').trim()),
    pinnedComment: String(p.pinned_comment || '').trim(),
    religious: typeof p.religious === 'boolean' ? p.religious : /^(true|false)$/i.test(String(p.religious ?? '').trim()) ? /^true$/i.test(String(p.religious).trim()) : null,
    tags,
    intro: line(p.intro),
    ...(introVisual ? { introVisual } : {}),
    ...(introQueries.length ? { introQueries } : {}),
    ...(introScenes.length ? { introScenes } : {}),
    chapters: p.chapters.slice(0, URDU_DOC_CHAPTERS).map((c) => {
      const fallbackQ = [String(c.title || '').toLowerCase(), ...tags.slice(0, 2)].filter(Boolean);
      const scenes = cleanScenes(c.scenes, String(c.title || p.title || 'historic scene'), fallbackQ);
      return {
        title: toMathDigitsRoman(String(c.title).replace(/\s+/g, ' ').trim()),
        titleUr: urduOrEmpty(c.title_ur),
        ...line(c),
        ...(scenes.length ? { scenes } : {}),
      };
    }),
    // the lesson, then the owner's fixed closing line (withFixedClosing)
    outro: line(withFixedClosing(p.outro)),
    facts: Array.isArray(p.facts) ? p.facts.map(String).slice(0, 8) : [],
    language: 'ur',
  };
}

/** End timestamp (seconds) of the first spoken intro sentence for clearing the title card cleanly. */
export function introFirstSentenceEnd(words, totalDur) {
  const dur = Math.max(4, Number(totalDur) || 12);
  const list = Array.isArray(words) ? words : [];
  const hit = list.find((w) => /[.!?…۔؟]$/.test(String(w?.w || '').trim()));
  const raw = hit ? Number(hit.s || 0) + Number(hit.d || 0.4) + 0.15 : Math.min(6, dur - 0.5);
  return Math.round(Math.max(2.5, Math.min(dur - 0.5, raw)) * 100) / 100;
}

/**
 * Turn an episode's intro + 6 chapters into per-segment visual scenes (~15-18s per chapter cut,
 * ~8-10s across multi-sentence intros so the opening hook never sits on one static shot),
 * preserving AI-planned sequential scenes and falling back cleanly on legacy scripts.
 */
export function docVisualSpecs(ep, durations = []) {
  const tags = Array.isArray(ep?.tags) ? ep.tags : [];
  const baseQueries = normQueryList(tags.slice(0, 2), ['ancient fortress']);
  const introDur = Math.max(4, Number(durations[0]) || 12);
  const introWanted = introDur > 14 ? Math.max(2, Math.min(4, Math.round(introDur / 9) || 3)) : 1;
  const introBaseQ = normQueryList(ep?.introQueries, baseQueries);
  let introList = Array.isArray(ep?.introScenes) && ep.introScenes.length
    ? ep.introScenes.slice(0, 4).map((s) => ({
        visual: String(s.visual || ep?.introVisual || ep?.title || '').trim(),
        queries: normQueryList(s.queries, introBaseQ),
      }))
    : null;
  if (!introList) {
    if (introWanted > 1) {
      const beats = splitBeats(ep?.intro?.roman || ep?.descriptionHook || ep?.title || '', introWanted);
      const angles = ['establishing wide perspective', 'dramatic architectural detail', 'sweeping historical landscape', 'atmospheric torchlit scene'];
      introList = Array.from({ length: introWanted }, (_, k) => ({
        visual: k === 0 && ep?.introVisual
          ? ep.introVisual
          : beats[k]
            ? `${ep?.title || 'historic scene'}: ${beats[k].slice(0, 120)}`
            : `${ep?.introVisual || ep?.title || 'historic scene'} (${angles[k % angles.length]})`,
        queries: introBaseQ.length > 1 ? [introBaseQ[k % introBaseQ.length], ...introBaseQ.filter((_, idx) => idx !== k % introBaseQ.length)] : introBaseQ,
      }));
    } else {
      introList = [{
        visual: ep?.introVisual || ep?.descriptionHook || ep?.title || 'historic battle fortress',
        queries: introBaseQ,
      }];
    }
  }
  if (!introList.length) {
    introList = [{ visual: ep?.introVisual || ep?.descriptionHook || ep?.title || 'historic battle fortress', queries: introBaseQ }];
  }
  const introSlice = introDur / introList.length;
  const segs = [{
    text: ep?.intro?.roman || ep?.title || '',
    dur: introDur,
    parts: introList.map((item, k) => ({
      visual: item.visual,
      queries: item.queries,
      seconds: Math.round(introSlice * 100) / 100,
      startInSec: Math.round(k * introSlice * 100) / 100,
    })),
  }];

  (ep?.chapters || []).forEach((ch, idx) => {
    const dur = Math.max(8, Number(durations[idx + 1]) || 65);
    const wanted = Math.max(2, Math.min(4, Math.round(dur / 16) || 3));
    const chFallbackQ = normQueryList([ch.title, ...tags.slice(0, 2)], baseQueries);
    let list = Array.isArray(ch.scenes) && ch.scenes.length
      ? ch.scenes.slice(0, 4).map((s) => ({
          visual: String(s.visual || ch.title || '').trim(),
          queries: normQueryList(s.queries, chFallbackQ),
        }))
      : splitBeats(ch.roman || ch.title || '', wanted).map((beat) => ({
          visual: `${ch.title}: ${beat.slice(0, 120)}`,
          queries: chFallbackQ,
        }));
    if (!list.length) list = [{ visual: ch.title || ep?.title || 'historic ruins', queries: chFallbackQ }];
    const slice = dur / list.length;
    segs.push({
      text: ch.roman || ch.title || '',
      dur,
      parts: list.map((item, k) => ({
        visual: item.visual,
        queries: item.queries,
        seconds: Math.round(slice * 100) / 100,
        startInSec: Math.round(k * slice * 100) / 100,
      })),
    });
  });

  return segs;
}

/**
 * The spoken parts of an episode, grouped into voice requests. The Gemini
 * voice's free tier allows about 10 requests a day, so the intro shares the
 * first chapter's request and the outro the last one's: 6 requests for 6
 * chapters. Each take is a list of section indexes into `sections`.
 */
export function docSections(ep) {
  return [
    { key: 'intro', text: ep.intro.ur, roman: ep.intro.roman },
    ...ep.chapters.map((c, i) => ({ key: String(i + 1), text: c.ur, roman: c.roman, title: c.title, titleUr: c.titleUr })),
    { key: 'end', text: ep.outro.ur, roman: ep.outro.roman },
  ];
}

export function docTakes(sectionCount) {
  if (sectionCount <= 2) return [Array.from({ length: sectionCount }, (_, i) => i)];
  const takes = [[0, 1]];
  for (let i = 2; i < sectionCount - 2; i++) takes.push([i]);
  takes.push([sectionCount - 2, sectionCount - 1]);
  return takes;
}

/**
 * How many footage cuts each segment gets: about one every `every` seconds
 * (at least one), scaled down when the library cannot give that many
 * different clips, so no clip repeats within an episode.
 */
export function cutPlan(durations, available, every = 14) {
  const want = durations.map((d) => Math.max(1, Math.round(d / every)));
  let total = want.reduce((a, b) => a + b, 0);
  if (available >= total) return want;
  if (available < durations.length) return null; // not even one clip per segment
  const out = want.slice();
  while (total > available) {
    // take a cut from the segment whose clips would stay on screen shortest
    let k = -1;
    let best = Infinity;
    out.forEach((n, i) => { if (n > 1 && durations[i] / n < best) { best = durations[i] / n; k = i; } });
    out[k] -= 1;
    total -= 1;
  }
  return out;
}

// On-screen words of the Urdu documentary (owner, 12-06: everything on screen
// in Urdu; only the channel name and handle stay in English).
export const URDU_DOC_TAGLINE = 'ہر اتوار ایک نئی داستان';
/** "باب 1" … "باب 6" (owner, 12-06: the word and a digit, not ordinal words). */
export function urduChapterLabel(n) {
  return `باب ${n}`;
}

// The fixed last line of every documentary (owner, 12-06), spoken and in the
// description. The model writes only the lesson before it; any follow or
// "next Sunday" line of its own is removed so the closing never doubles.
export const URDU_DOC_CLOSING = {
  ur: 'تاریخ کے ایسے ہی ان کہے سچے واقعات کو تفصیل سے جاننے کے لیے ان کہی تاریخ کے ساتھ جڑے رہیے۔',
  roman: 'Tareekh ke aise hi an-kahe sachay waqiat ko tafseel se jaanne ke liye Ankahi Tareekh ke sath jurray rahiye.',
};
const INVITE_UR = /اتوار|جڑے رہی|فالو|سبسکرائب|چینل|ان کہی تاریخ/;
const INVITE_ROMAN = /itwa+r|jur+a?y?e? rahi|follow|subscribe|channel|an-?kahi tareekh/i;
const sentences = (s, re) => (String(s || '').match(re) || []).map((x) => x.trim()).filter(Boolean);

/** The model's outro with its own invitations removed, then the fixed closing line. */
export function withFixedClosing(outro) {
  const ur = sentences(outro?.ur, /[^۔.!؟?]+[۔.!؟?]*/g).filter((x) => !INVITE_UR.test(x));
  const roman = sentences(outro?.roman, /[^.!?]+[.!?]*/g).filter((x) => !INVITE_ROMAN.test(x));
  return {
    ur: [...ur, URDU_DOC_CLOSING.ur].join(' '),
    roman: [...roman, URDU_DOC_CLOSING.roman].join(' '),
  };
}

const URDU_THUMB_STOP = new Set([
  'کا', 'کے', 'کی', 'کو', 'نے', 'سے', 'میں', 'پر', 'تک', 'اور', 'یا', 'کہ', 'یہ', 'وہ',
  'اس', 'ان', 'ایک', 'جب', 'تب', 'پھر', 'بھی', 'ہی', 'تھا', 'تھی', 'تھے', 'ہے', 'ہیں',
  'ہو', 'ہوا', 'ہوئی', 'ہوئے', 'گیا', 'گئی', 'گئے', 'کر', 'کرتا', 'کیوں', 'کیسے', 'کس',
  'کون', 'کہاں', 'کب', 'کیا', 'بنوایا', 'بنایا', 'بنا', 'بنی', 'گرایا', 'کیسا', 'کیسی',
  'اصل', 'پوری', 'سچائی', 'سچ', 'کہانی', 'داستان', 'آج', 'کبھی', 'اپنی', 'اپنے', 'لئے', 'لیے',
]);
const URDU_SUPERLATIVE = /^(بڑا|بڑی|بڑے|پہلا|پہلی|پہلے|عظیم|خوفناک|گمشدہ|طاقتور|مشہور|پراسرار)$/;
const stripThumbToken = (s) => toLatinDigits(s).replace(/[:：،۔؟!?"'’“”—–\u200F\u200E]/g, '').trim();

/**
 * Mark key phrases in an Urdu documentary thumbnail title for yellow (#FFD93D)
 * emphasis instead of painting the entire last line one color. Uses AI-chosen
 * phrases (`thumbKeywordsUr`) when present inside the title, falling back cleanly
 * to a structural/content-word extractor for legacy or ad-hoc titles.
 */
export function selectUrduThumbHighlights(lines, explicitKeywords = []) {
  const flat = [];
  lines.forEach((line, lineIdx) => {
    String(line || '').split(/\s+/).filter(Boolean).forEach((raw) => {
      flat.push({ lineIdx, raw, bare: stripThumbToken(raw), highlight: false });
    });
  });
  if (!flat.length) return [];

  let marked = 0;
  for (const kw of Array.isArray(explicitKeywords) ? explicitKeywords : []) {
    const parts = toLatinDigits(kw).split(/\s+/).map(stripThumbToken).filter(Boolean);
    if (!parts.length) continue;
    for (let i = 0; i <= flat.length - parts.length; i++) {
      if (parts.every((p, off) => flat[i + off].bare === p)) {
        for (let off = 0; off < parts.length; off++) {
          if (!flat[i + off].highlight) { flat[i + off].highlight = true; marked++; }
        }
        break;
      }
    }
  }

  if (!marked) {
    const colonIdx = flat.findIndex((t) => /[:：]$/.test(t.raw));
    const afterStart = colonIdx >= 0 && colonIdx < flat.length - 1 ? colonIdx + 1 : 0;
    if (colonIdx >= 0 && colonIdx < flat.length - 1) {
      for (let i = 0; i <= colonIdx; i++) { flat[i].highlight = true; marked++; }
    }
    const runs = [];
    let cur = null;
    for (let i = afterStart; i < flat.length; i++) {
      const b = flat[i].bare;
      const superlativeBridge = b === 'سے' && cur && cur.end === i && i + 1 < flat.length && URDU_SUPERLATIVE.test(flat[i + 1].bare);
      const isContent = Boolean(b) && (!URDU_THUMB_STOP.has(b) || superlativeBridge);
      if (isContent) {
        if (!cur) cur = { start: i, end: i + 1 };
        else cur.end = i + 1;
      } else if (cur) {
        runs.push(cur);
        cur = null;
      }
    }
    if (cur) runs.push(cur);

    if (runs.length) {
      const scored = runs.map((r, idx) => {
        const toks = flat.slice(r.start, r.end);
        const len = toks.length;
        const hasDigit = toks.some((t) => /\d{3,4}/.test(t.bare));
        const hasBoost = toks.some((t) => URDU_SUPERLATIVE.test(t.bare));
        const score = len * 3 + (hasBoost ? 4 : 0) + (hasDigit ? 2 : 0) + (idx === 0 && colonIdx < 0 ? 1 : 0);
        return { ...r, len, score };
      });
      const sorted = [...scored].sort((a, b) => b.score - a.score || a.start - b.start);
      const maxSpans = colonIdx >= 0 ? 1 : Math.min(2, sorted.length);
      const maxWords = Math.max(2, Math.ceil(flat.length * 0.6));
      let picked = 0;
      for (const r of sorted) {
        if (picked >= maxSpans) break;
        if (marked > 0 && marked + r.len > maxWords && sorted.length > 1) continue;
        for (let i = r.start; i < r.end; i++) { flat[i].highlight = true; marked++; }
        picked++;
      }
      if (!marked) {
        for (let i = sorted[0].start; i < sorted[0].end; i++) { flat[i].highlight = true; marked++; }
      }
    }
    if (!marked) flat[flat.length - 1].highlight = true;
  }

  return lines.map((_, lineIdx) => {
    const segs = [];
    for (const tok of flat.filter((t) => t.lineIdx === lineIdx)) {
      const last = segs[segs.length - 1];
      if (last && last.highlight === tok.highlight) last.text += ' ' + tok.raw;
      else segs.push({ text: tok.raw, highlight: tok.highlight });
    }
    return segs;
  });
}

/** Normalize optional Latin/Roman documentary thumbnail badge text cleanly (2-4 concise uppercase words <=28 chars). */
export function normalizeUrduDocBadge(headline = '') {
  const cleaned = toMathDigitsRoman(String(headline || '').replace(/\s+/g, ' ').replace(/[?!.:;]+$/g, '').trim(), { upper: true });
  if (!cleaned || !/[A-Z0-9]/.test(cleaned)) return '';
  if (cleaned.length <= 28) return cleaned;
  const words = cleaned.split(' ');
  let out = '';
  for (const w of words) {
    const next = out ? `${out} ${w}` : w;
    if (next.length > 28) break;
    out = next;
  }
  return out || cleaned.slice(0, 28).trim();
}

/**
 * Compute per-line Pango typography metrics + highlighted spans for 1280x720 Urdu
 * thumbnails so tall Nastaliq strokes have clear vertical breathing room.
 * When `thumbHeadline` is provided, reserves top breathing room for the
 * bilingual Latin/Roman badge so both Urdu and Indian/Roman audiences read it at a glance.
 */
export function urduDocThumbSpec(title, explicitKeywords = [], opts = {}) {
  const thumbHeadline = typeof opts === 'string' ? opts : (opts?.thumbHeadline || '');
  const badge = normalizeUrduDocBadge(thumbHeadline);
  const lines = urduThumbLines(title);
  const longest = Math.max(1, ...lines.map((l) => l.length));
  const maxByLines = badge
    ? (lines.length === 1 ? 96 : lines.length === 2 ? 82 : 68)
    : (lines.length === 1 ? 102 : lines.length === 2 ? 88 : 78);
  const size = Math.min(maxByLines, Math.floor((badge ? 2200 : 2350) / longest));
  const gap = Math.round(size * (badge ? 2.15 : 2.28));
  const outline = Math.max(6, Math.round(size / 10));
  const segments = selectUrduThumbHighlights(lines, explicitKeywords);
  const centerY = badge ? (lines.length >= 3 ? 430 : 412) : 355;
  return { lines, segments, size, gap, outline, centerY, ...(badge ? { badge } : {}) };
}

/**
 * Layout the 1280x720 Urdu documentary thumbnail title in 1-3 balanced lines with
 * generous Nastaliq vertical spacing so tall letters never collide.
 */
export function urduDocThumbLayout(title) {
  const lines = urduThumbLines(title);
  const longest = Math.max(1, ...lines.map((l) => l.length));
  const size = Math.min(lines.length === 1 ? 300 : lines.length === 2 ? 250 : 210, Math.floor(6200 / longest));
  const gap = Math.round(size * 0.78);
  const top = 360 - ((lines.length - 1) * gap) / 2;
  return lines.map((text, k) => ({
    text,
    y: Math.round(top + k * gap),
    size,
    outline: Math.max(9, Math.round(size / 22)),
    shadow: 6,
    last: k === lines.length - 1,
  }));
}

/**
 * The thumbnail title split into even lines (1 to 3 by length), so a long
 * Urdu title reads big without a stranded last word.
 */
export function urduThumbLines(text) {
  const words = toLatinDigits(text).replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const len = words.join(' ').length;
  const n = Math.min(words.length, len > 40 ? 3 : len > 14 ? 2 : 1);
  if (n <= 1) return [words.join(' ')];
  // try every split and keep the one whose longest line is shortest
  let best = null;
  const splits = (start, left) => {
    if (left === 1) return [[words.slice(start).join(' ')]];
    const out = [];
    for (let k = start + 1; k <= words.length - left + 1; k++) {
      for (const rest of splits(k, left - 1)) out.push([words.slice(start, k).join(' '), ...rest]);
    }
    return out;
  };
  for (const c of splits(0, n)) {
    const worst = Math.max(...c.map((l) => l.length));
    if (!best || worst < best.worst) best = { worst, lines: c };
  }
  return best.lines;
}

const mmss = (t) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

// High-demand documentary pillars tuned for PK/IN Urdu-Hindi history viewers:
// empires, conquests, golden age breakthroughs, and forgotten rulers (never travel vlogs or sermons).
export const URDU_DOC_DEMAND_PILLARS = [
  'mughal empire history urdu',
  'ottoman empire history urdu',
  'baghdad abbasid history urdu',
  'sultan salahuddin history urdu',
  'alauddin khalji history urdu',
  'muslim empires history urdu',
];

const VLOG_OR_LOW_DEMAND_RE = /\b(vlog|vlogging|vlogs|tour|tourist|tourism|trip|camping|picnic|road ?trip|bike ride|moto ?vlog|food|foodie|review|hotel|daily routine|status|reaction|temple visit|fort visit|temple|mandir|visit|sightseeing|travel|moral stor(?:y|ies)|movie|film|natak|lecture|podcast|interview|bayan|taqreer|upsc|css|pms|ncert|syllabus|class\s*\d+|ep(?:isode|e)?\s*\d+|part\s*\d+|modern|kargil|19[5-9]\d|20[0-2]\d)\b|مندر|فلم|ڈرام|قسط/i;
const DOC_SAFETY_SEED_RE = /\b(prophet|nabi|rasool|paighambar|sahaba|hazrat|alaihissalam|radiallahu|qaum-?e-?|firon|karbala|khulfa|black magic|jaadu|jadu|vs hindus|vs muslims|communal|sectarian)\b|\(\s*(?:a\.?s|r\.?a)\s*\)|حضرت|علیہ السلام|رضی اللہ|صحابہ/i;
const UNWANTED_DOC_SCRIPT_RE = /[\u0D00-\u0D7F\u0B80-\u0BFF\u0C00-\u0C7F\u0C80-\u0CFF\u0A80-\u0AFF\u0980-\u09FF\u3040-\u30FF\u4E00-\u9FFF]/;
const DEMAND_SIGNAL_RE = /\b(urdu|hindi|tareekh|history|historical|documentary|mughal|ottoman|usmani|abbasid|andalus|baghdad|sultan|saladin|salahuddin|babur|akbar|aurangzeb|shah jahan|tipu|timur|mongol|hulaku|khalid|tariq|constantinople|qustuntunia|mohacs|qutuz|mamluk|alexander|sikandar|seljuk|safavid|ghazni|ghori|samanid|khalji|khilji|empire|saltanat|jang|battle|fatah|conquest|fall|rise|secret|raaz|kahani|mystery)\b/i;

/** Parse an ISO 8601 duration ("PT6M42S") into whole seconds. */
export function parseIsoDurationSec(iso) {
  const m = String(iso || '').match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!m) return 0;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

/** Build rotated documentary-focused YouTube search queries for Urdu long-form topic discovery. */
export function buildUrduDocDemandQueries(_brand = {}, dayIndex = 0) {
  const raw = [...URDU_DOC_DEMAND_PILLARS];
  const idx = ((Number(dayIndex) || 0) % raw.length + raw.length) % raw.length;
  return [...raw.slice(idx), ...raw.slice(0, idx)];
}

/** Score a candidate video as documentary seed inspiration (returns null if ineligible). */
export function scoreUrduDocSeed(video, { usedLong = [], recentTitles = [] } = {}) {
  const title = String(video?.title || '').trim();
  if (!title || title.length < 8) return null;
  if (HISTORY_OFF_NICHE_RE.test(title) || VLOG_OR_LOW_DEMAND_RE.test(title) || DOC_SAFETY_SEED_RE.test(title) || UNWANTED_DOC_SCRIPT_RE.test(title)) return null;
  const durSec = Number(video?.durationSec || 0) || parseIsoDurationSec(video?.duration);
  // Shorts (<90s) and cliffhanger travel clips must never anchor a 7-minute documentary
  if (durSec > 0 && durSec < 90) return null;
  const seen = [...usedLong, ...recentTitles].filter(Boolean);
  if (seen.some((t) => t.toLowerCase() === title.toLowerCase() || isDupTitle(title, t, { allowTemplateSiblings: false }))) return null;

  const views = Math.max(0, Number(video?.views || 0));
  const durBonus = durSec >= 240 ? 35 : durSec >= 150 ? 22 : 5;
  const demandHits = (title.match(new RegExp(DEMAND_SIGNAL_RE.source, 'gi')) || []).length;
  return Math.round((Math.log10(views + 10) * 12 + durBonus + Math.min(30, demandHits * 6)) * 100) / 100;
}

/** Pick the highest-demand eligible documentary topic seed from candidate videos. */
export function pickUrduDocSeed(videos = [], opts = {}) {
  const ranked = (Array.isArray(videos) ? videos : [])
    .map((v) => ({ video: v, score: scoreUrduDocSeed(v, opts) }))
    .filter((x) => x.score !== null)
    .sort((a, b) => b.score - a.score || (Number(b.video?.views || 0) - Number(a.video?.views || 0)));
  return ranked[0]?.video || null;
}

const ENTITY_ANCHOR_RULES = [
  { re: /\b(mughal|shah jahan|akbar|babur|aurangzeb|humayun|dara shikoh|lal qila|red fort|taj mahal|delhi|agra)\b/i, tags: ['mughal history', 'mughal empire', 'indian history'] },
  { re: /\b(sindh|ranikot|indus|mohenjo|harappa|lahore|pakistan|multan|peshawar|taxila)\b/i, tags: ['pakistan history', 'indus civilization'] },
  { re: /\b(ottoman|usmani|barbarossa|barbarosa|suleiman|mehmed|qustuntunia|constantinople|mohacs|istanbul)\b/i, tags: ['ottoman empire', 'ottoman history'] },
  { re: /\b(islamic|muslim|abbasid|abbasi|umayyad|baghdad|andalus|saladin|salahuddin|khalid|qutuz|mamluk|khilafat)\b/i, tags: ['islamic history', 'muslim history'] },
  { re: /\b(ancient|alexander|sikandar|cyrus|persia|rome|roman|egypt|pharaoh|babylon)\b/i, tags: ['ancient history', 'ancient civilizations'] },
];

/** Derive broad English Wikipedia/topic anchor tags so YouTube classifies Urdu docs cleanly. */
export function deriveUrduDocEntityTags(ep = {}, _brand = {}) {
  const corpus = [ep?.title, ep?.descriptionHook, ...(Array.isArray(ep?.tags) ? ep.tags : [])].filter(Boolean).join(' ');
  const anchors = [];
  for (const rule of ENTITY_ANCHOR_RULES) {
    if (rule.re.test(corpus)) anchors.push(...rule.tags);
  }
  if (ep?.religious === true) anchors.push('islamic history', 'muslim history');
  anchors.push('history documentary', 'world history', 'historical documentary');
  return [...new Set(anchors)];
}

/** Title, description and tags for the upload (Roman Urdu, the way the audience searches). */
export function buildUrduDocMeta({ brand, ep, chapterStarts = [], musicCredit = '', prevVideoId = '', storyTagFilter = () => true }) {
  const authority = brand?.authority || brand?.label || 'Tareekh';
  const title = (brand?.titleSuffix === false ? ep.title : `${ep.title} | ${authority}`).replace(/\s+/g, ' ').slice(0, 95);
  const timestamps = ep.chapters.map((c, i) => `${mmss(chapterStarts[i] ?? 0)} ${c.title}`);
  // YouTube shows chapters only when the list starts at 00:00
  const chapterList = chapterStarts[0] > 0 ? ['00:00 Shuruaat', ...timestamps] : timestamps;
  const visibleTags = (brand?.tags?.length ? brand.tags : ['tareekh']).slice(0, 3).map((t) => '#' + String(t).replace(/\s+/g, '').replace(/[^a-zA-Z0-9]/g, ''));
  const description = [
    ep.descriptionHook || ep.intro.roman,
    '',
    ep.titleUr || '',
    '',
    'Is documentary mein:',
    ...chapterList,
    '',
    ep.outro.roman,
    '',
    prevVideoId ? `Pichli kahani: https://youtube.com/watch?v=${prevVideoId}` : '',
    brand?.followLine || `Aisi aur kahaniyon ke liye ${brand?.label || ''} ko follow karein.`,
    brand?.aiVoiceNote || '',
    visibleTags.join(' '),
    musicCredit ? `🎵 ${musicCredit}` : '',
  ].filter((l, i, a) => l !== '' || (i > 0 && a[i - 1] !== '')).join('\n').trim().slice(0, 4900);
  // a documentary never carries a Shorts tag (the kit's tags are shared with the Shorts);
  // place story-specific tags first, then English historical topic anchors for classifier clarity.
  const entityTags = deriveUrduDocEntityTags(ep, brand).filter(storyTagFilter);
  const tags = [...(ep.tags || []).filter(storyTagFilter), ...entityTags, ...(brand?.tags || []), 'urdu documentary', 'tareekhi documentary']
    .filter((t, i, a) => t && !/\bshorts?\b/i.test(t) && a.indexOf(t) === i).slice(0, 15);
  return { title, description, tags };
}
