// Everstoke story Shorts (12-09, owner go; kit script.format 'story' +
// script.storyKind 'moment'). One real, checkable moment per Short, told line
// by line, and every line carries what must be on screen while it is spoken.
//
// Why: from Nov 25 most Everstoke Shorts got 30-80 views. Viewers who started
// a Short mostly stayed (65-97% watched), but few stopped scrolling: each
// script was a hook plus 4 numbered tips ("Embrace Pain — Treat every ache like
// a sword...") over the same dark mountain. The owner's other channel went from
// under 500 to 800-1,240 views after switching to one clear story with footage
// that matches every line. This is that format, written for Everstoke.
//
// Diffday's story prompt (dev news, 3 beats) lives in youtube-engine.mjs and
// is NOT used here. Pure module: prompt text, validator, normalizer.

import { findVagueTitleReason } from './dup-gate.mjs';

const words = (s) => String(s || '').trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
export const wordCount = (s) => words(s).length;

// Kit defaults (yt-mcp/studio-channels.json everstoke kit.script can override)
export const MOMENT_DEFAULTS = { beatsMin: 8, beatsMax: 10, lineWords: '6-12', targetSeconds: 36, wordsMin: 80, wordsMax: 120 };
export const HOOK_MAX_WORDS = 10;
export const TITLE_MAX_WORDS = 8;
const LINE_MAX_WORDS = 16; // hard cap per spoken line (the prompt asks for lineWords)
const CLOSING_MAX_WORDS = 16;

export function momentSettings(SC = {}) {
  const d = MOMENT_DEFAULTS;
  const num = (v, f) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : f);
  return {
    beatsMin: num(SC.beatsMin, d.beatsMin),
    beatsMax: Math.max(num(SC.beatsMin, d.beatsMin), num(SC.beatsMax, d.beatsMax)),
    lineWords: SC.lineWords || d.lineWords,
    targetSeconds: num(SC.targetSeconds, d.targetSeconds),
    wordsMin: num(SC.wordsMin, d.wordsMin),
    wordsMax: num(SC.wordsMax, d.wordsMax),
  };
}

// a list in disguise: "First, ...", "Number one", "Step 2", "1." — never in a story
const LIST_START_RE = /^\s*(?:first(?:ly)?|second(?:ly)?|third(?:ly)?|fourth|fifth|lastly)\b|^\s*\d+\s*[.):]/i;
const LIST_ANY_RE = /\b(?:number (?:one|two|three|four|five)|(?:rule|step|point|tip|lesson|habit) (?:number )?(?:one|two|three|four|five|\d+))\b/i;
const CLICHE_HOOK_RE = /^(?:your (?:worst|biggest) (?:failure|pain|setback) is (?:just )?a setup|every (?:failure|obstacle|setback) is (?:just )?(?:a|the)|never give up|believe in yourself|hard times make strong|your life feels like a\b|your obsession with\b.*\bfake friend\b|your mind is like a\b)/i;
const FLAT_BIO_HOOK_RE = /^(?!he\b|she\b|they\b|you\b)[A-Z][\w'-]+(?:\s+(?:the\s+)?[A-Z][\w'-]+)?\s+(?:chose to|refused to|decided to|was born|lived in|believed that)\b/;
const GENERIC_CLOSING_RE = /^(?:this\s+(?:\w+\s+)?story\s+(?:proves|shows)\b)|\btrue motivation means\b/i;
// the opening must be a concrete subject: these alone are empty scenery
const SCENERY_RE = /\b(?:mountains?|peaks?|forests?|woods|ocean|seas?|sky|skies|clouds?|landscape|scenery|fog|foggy|mist|misty|sunsets?|sunrises?|waves?|horizon|nature|valley|desert|storm)\b/i;
const SUBJECT_RE = /\b(?:man|men|woman|women|person|people|hands?|fingers?|face|eyes|statue|bust|sculpture|soldiers?|warriors?|samurai|knight|legionnaires?|gladiators?|boxer|fighter|athlete|runner|climber|monk|emperor|king|general|philosopher|writer|swimmer|sword|katana|blade|book|books|scroll|letter|pen|quill|desk|candle|shower|ice|bath|gloves|weights?|barbell|chess|helmet|armor|armour|ship|horse|tent|prison|cell|cave|ruins?|colosseum|temple|fortress|castle|clock|bed|mirror)\b/i;

/** Text in quotation marks (3+ words) — a quote must be listed in the facts. */
export function quotedPhrases(s) {
  const out = [];
  const re = /["“”]([^"“”]{6,})["“”]/g;
  let m;
  while ((m = re.exec(String(s || '')))) if (wordCount(m[1]) >= 3) out.push(m[1].trim());
  return out;
}
const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const lineOf = (x) => (typeof x === 'string' ? x : x?.line);
function shotProblems(x, where) {
  const out = [];
  const line = String(lineOf(x) || '').trim();
  if (!line) return [`${where}: no line`];
  if (typeof x !== 'object' || !String(x.visual || '').trim() || String(x.visual).trim().length < 4) out.push(`${where}: no "visual"`);
  const qs = Array.isArray(x?.queries) ? x.queries.map((q) => String(q || '').trim()).filter(Boolean) : [];
  if (qs.length < 1) out.push(`${where}: no "queries"`);
  if (qs.some((q) => wordCount(q) > 5)) out.push(`${where}: a query longer than 5 words`);
  if (LIST_START_RE.test(line) || LIST_ANY_RE.test(line)) out.push(`${where}: numbered-list wording ("${line.slice(0, 40)}")`);
  return out;
}

/** Every reason a reply is not a usable Everstoke story script ([] = usable). */
export function momentScriptProblems(p, SC = {}) {
  const S = momentSettings(SC);
  if (!p || typeof p !== 'object') return ['not an object'];
  const out = [];
  const beats = Array.isArray(p.beats) ? p.beats : Array.isArray(p.points) ? p.points : null;
  if (!beats) return ['no beats'];
  if (beats.length < S.beatsMin || beats.length > S.beatsMax) out.push(`${beats.length} beats (wanted ${S.beatsMin}-${S.beatsMax})`);
  out.push(...shotProblems(p.hook, 'hook'));
  beats.forEach((b, i) => out.push(...shotProblems(b, `beat ${i + 1}`)));
  out.push(...shotProblems(p.closing, 'closing'));
  const hook = String(lineOf(p.hook) || '');
  if (wordCount(hook) > HOOK_MAX_WORDS) out.push(`hook has ${wordCount(hook)} words (max ${HOOK_MAX_WORDS})`);
  for (const [i, b] of beats.entries()) if (wordCount(lineOf(b)) > LINE_MAX_WORDS) out.push(`beat ${i + 1} has ${wordCount(lineOf(b))} words`);
  if (wordCount(lineOf(p.closing)) > CLOSING_MAX_WORDS) out.push(`closing has ${wordCount(lineOf(p.closing))} words`);
  const title = String(p.thumb_headline || p.title || '').trim();
  if (!title) out.push('no thumb_headline');
  else if (wordCount(title) > TITLE_MAX_WORDS) out.push(`title has ${wordCount(title)} words (max ${TITLE_MAX_WORDS})`);
  else {
    const vague = findVagueTitleReason(title, { figure: p.figure, subject: p.subject });
    if (vague) out.push(vague);
  }
  if (CLICHE_HOOK_RE.test(hook.trim())) out.push(`hook is a generic motivational cliche ("${hook.slice(0, 45)}")`);
  if (FLAT_BIO_HOOK_RE.test(hook.trim())) out.push(`hook is a flat biography summary ("${hook.slice(0, 45)}")`);
  const closingLine = String(lineOf(p.closing) || '').trim();
  if (GENERIC_CLOSING_RE.test(closingLine)) out.push(`closing is generic summary ("${closingLine.slice(0, 45)}")`);
  if (!String(p.subject || p.figure || '').trim()) out.push('no subject');
  const facts = Array.isArray(p.facts) ? p.facts.map((f) => String(f || '').trim()).filter(Boolean) : [];
  if (facts.length < 2) out.push('fewer than 2 facts');
  const all = [hook, ...beats.map(lineOf), lineOf(p.closing)].map((l) => String(l || ''));
  const total = all.reduce((n, l) => n + wordCount(l), 0);
  if (total < S.wordsMin || total > S.wordsMax) out.push(`${total} spoken words (wanted ${S.wordsMin}-${S.wordsMax})`);
  // a quote must be one the facts list too (no invented quotes)
  const factText = squash(facts.join(' '));
  for (const q of all.flatMap(quotedPhrases)) if (!factText.includes(squash(q))) out.push(`quote not in facts: "${q.slice(0, 50)}"`);
  // the opening is the first frame and the thumbnail: never empty scenery
  const hv = String(p.hook?.visual || '');
  if (hv && SCENERY_RE.test(hv) && !SUBJECT_RE.test(hv)) out.push(`hook visual is empty scenery ("${hv.slice(0, 50)}")`);
  return out;
}

export const validMomentScript = (p, SC = {}) => momentScriptProblems(p, SC).length === 0;

const cleanQueries = (qs) => (Array.isArray(qs) ? qs : [])
  .map((q) => String(q || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim())
  .filter((q) => q.length >= 3)
  .filter((q, i, a) => a.indexOf(q) === i)
  .slice(0, 3);
const shotOf = (x) => ({ visual: String(x?.visual || '').trim(), queries: cleanQueries(x?.queries) });

/** The engine's story shape (hook / points / closing strings) plus the pictures and facts. */
export function normalizeMomentScript(p, source) {
  const beats = Array.isArray(p.beats) ? p.beats : p.points;
  const subject = String(p.subject || p.figure || '').toUpperCase().replace(/\s+/g, ' ').trim().slice(0, 24);
  const title = String(p.thumb_headline || p.title || '').replace(/\s+/g, ' ').trim();
  const card = String(p.card || '').toUpperCase().replace(/\s+/g, ' ').trim();
  return {
    format: 'story',
    storyKind: 'moment',
    figure: String(p.figure || '').trim(),
    moment: String(p.moment || '').trim(),
    facts: (p.facts || []).map((f) => String(f || '').trim()).filter(Boolean),
    subject,
    hook: String(lineOf(p.hook) || '').trim(),
    hookShot: shotOf(p.hook),
    points: beats.map((b) => ({ title: '', line: String(lineOf(b) || '').trim(), ...shotOf(b) })),
    closing: String(lineOf(p.closing) || '').trim(),
    closingShot: shotOf(p.closing),
    // the YouTube title (every title gate reads thumbHeadline)
    thumbHeadline: title,
    // the short line on the opening screen and the thumbnail
    cardHeadline: card && wordCount(card) <= 5 ? card : subject,
    source,
  };
}

/** The spoken lines in order with their pictures: hook, beats, closing. */
export function momentLines(script) {
  return [
    { text: script.hook, ...(script.hookShot || {}) },
    ...(script.points || []).map((p) => ({ text: p.line, visual: p.visual, queries: p.queries })),
    { text: script.closing, ...(script.closingShot || {}) },
  ].filter((l) => l.text);
}

/**
 * The script prompt. themeLine / trendBlock come from generateYouTubeScript
 * (the day's researched topic and what is popular in the niche).
 */
export function buildMomentStoryPrompt({ label, niche, pillars, themeLine, trendBlock = '', avoidFigures = [], SC = {} }) {
  const S = momentSettings(SC);
  const avoidList = (avoidFigures || []).map((f) => String(f || '').trim()).filter(Boolean);
  const figureGuard = avoidList.length
    ? `\n• RECENTLY COVERED FIGURES (pick someone DIFFERENT — do NOT repeat these people): ${avoidList.join(', ')}.`
    : '';
  return `You write YouTube Shorts for "${label}", a channel about ${niche} (pillars: ${pillars}).
Every Short tells ONE true, specific moment from a real person's life, not advice and not a list.
${themeLine}${trendBlock}
Use the topic above only to choose the theme; then tell one real moment that embodies it.

THE STORY
• ONE moment: a widely recognizable, encyclopedia-verified person (philosophers like Marcus Aurelius, Seneca, Epictetus, Diogenes, Cato, Socrates; warriors/leaders like Miyamoto Musashi, Leonidas, Alexander, Julius Caesar, Lincoln, Theodore Roosevelt, Winston Churchill, Nelson Mandela; explorers/athletes/scientists like Ernest Shackleton, Muhammad Ali, Bruce Lee, Marie Curie). Avoid obscure figures most viewers have never heard of. Tell the exact situation they were in, what they did or wrote, and why it matters to "you" today. Choose your own moment.${figureGuard}
• Include the specific concrete work, choice, or turning point (for example Meditations, The Book of Five Rings, Letters from a Stoic, Endurance) — never vague summaries like "deep philosophical letters".
• Use only well-attested facts that any encyclopedia confirms. Never invent a quote, a date, a number, a place or a scene detail; if you are not sure, leave it out. Quote someone only with famous, well-attested words, and then list the quote in "facts".
• "facts": 3-6 short statements the story relies on (who, where, when, what), each checkable in an encyclopedia.

THE LINES
• hook (max ${HOOK_MAX_WORDS} words): start in the very first words with ONE concrete, surprising action, high-stakes tension, or sharp paradox tied DIRECTLY to the real moment — e.g. "You weren't meant to read an emperor's diary.", "Diogenes hugged snow-covered statues on purpose.", or "In 1858 Lincoln lost, then slept soundly." Put slow setup in beat 1, never the hook. BANNED: greetings, definitions, "Did you know", dry biography openers ("Leonidas chose to stay...", "Cato refused to accept...", "Seneca was born..."), generic clichés ("Your worst failure is a setup..."), and weird detached metaphors unrelated to the figure ("Your life feels like a bus...", "Your obsession with comfort is a fake friend.").
• ${S.beatsMin}-${S.beatsMax} beats, each ONE spoken line of ${S.lineWords} words, in story order: only as many beats as the moment genuinely needs — the situation, what they did, the specific detail that makes it real, the turn. Plain spoken English, like telling a friend. Cut every filler word or redundant beat. Never number anything: no "first", "second", "number one", "step", "rule", "tip".
• closing (max 14 words): closes the hook's loop cleanly right on the payoff or turns it onto "you" — sharp enough to loop smoothly back into the hook without sounding finished. Never "This story proves..." or "true motivation means...", never "follow for more".
• All lines together: ${S.wordsMin}-${S.wordsMax} words (keep it crisp and focused around ${S.targetSeconds} seconds spoken).

PICTURES: every line is filmed with stock footage, so every line also has:
• "visual": what must be on screen while that line is spoken: ONE simple subject that free stock-video sites have many clips of (a burning candle, a hand writing with a quill, an old book, a marble statue, a sword, soldiers in historical costume, ruins, a man training, rain on a window). Abstract lines are shown with a real action (a man writing by candlelight, hands taping up for a fight, a runner in the rain at dawn), never with empty scenery or a mood.
• Stock sites have NO reconstructed historical scenes: never ask for "legions camped by the Danube", "a plague in a Roman camp" or "a scroll with Greek letters". Show a timeless detail that tells the line instead (the camp line: a campfire at night or soldiers in costume; the plague line: a candle in a dark room or a sick man in bed).
• "queries": 2-3 plain stock-video searches of 1-2 common words for that visual, e.g. "candle", "quill writing", "marble statue", "roman soldiers". No names of people (stock sites have no clips of Marcus Aurelius: use "roman statue"), no years.
• The hook's visual is the first frame and the thumbnail: pick ONE ultra-common, high-contrast, concrete subject that free stock sites have dozens of sharp clips of (a marble statue, a katana sword, a boxer taping his hands, a man running in the rain, a burning candle, a hand writing with a quill, a campfire at night, a close-up of intense eyes). NEVER empty scenery (mountains, forest, sky, sea, fog) and NEVER bare weather textures (rain on glass, falling snow alone) with no human or hero object.

TITLE
• "thumb_headline": a short, punchy YouTube title naming the person clearly — ideally 4-7 words, max ${TITLE_MAX_WORDS} words, Title Case, e.g. "Why Musashi Hid For Two Years" or "What Marcus Aurelius Wrote During A Plague?". MUST name the real figure ("Musashi", "Marcus Aurelius", "Seneca", "Epictetus", etc.) — NEVER hide them behind "He", "She", "They", "The Emperor", or "A General". Never the "Name's Code / Cure / Reboot / Rule" pattern and never generic advice ("Do This Daily").
• "card": 2-4 punchy words, ALL CAPS, shown large on frame 0 and the thumbnail — must mirror the EXACT intriguing image or paradox in the spoken hook (never a disconnected mid-story quote or riddle), e.g. "60 DUELS. ONE CAVE.", "FROZEN STATUES. WHY?", or "WRITTEN DURING A PLAGUE".
• "subject": the person's name, max 3 words, ALL CAPS, e.g. "MARCUS AURELIUS".

Return ONLY valid JSON:
{"figure":"","moment":"one sentence: who, where, when, what","facts":["",""],"thumb_headline":"","card":"","subject":"","hook":{"line":"","visual":"","queries":["",""]},"beats":[${Array.from({ length: S.beatsMin }, () => '{"line":"","visual":"","queries":["",""]}').join(',')}],"closing":{"line":"","visual":"","queries":["",""]}}`;
}

/**
 * Fact check (12-10, owner go): a strict second pass by Gemini before the
 * voice is recorded. Dry runs 3-4 showed the draft (often written by Groq)
 * inventing details ("in 170 AD", "kata at dawn each day", the wrong year
 * for Musashi's cave). The reviewer returns the script unchanged, fixed, or
 * rejects the story. Same idea as Ankahi Tareekh's Urdu review
 * (lib/urdu-script.mjs), own wording.
 */
export function buildMomentReviewPrompt(draft, SC = {}) {
  const S = momentSettings(SC);
  return `You are a strict fact-checking editor for a YouTube Shorts channel that tells true moments from real people's lives. Check this script before it is recorded. A viewer who knows the history must find no mistake in it.

CHECK EVERY LINE (hook, every beat, closing, title, card, facts):
1. Every specific claim must be well documented in standard encyclopedias and biographies: names, places, years, ages, numbers, objects, actions, habits, times of day, what someone wrote or said. If a claim is wrong, correct it. If it is uncertain, legendary or invented, remove it or rewrite the line without it. Watch especially for invented routines ("every morning", "before sunrise", "each day"), invented objects or settings, and years attached to the wrong event.
2. Scene-setting that adds no new claim is fine ("the camp was quiet", "he picked up the brush"). Anything presented as fact must be documented.
3. Quotes: only famous, well-attested words, and they must also be listed in "facts". Remove any other quote.
4. The "facts" list must contain only true statements that the script relies on, and match the corrected lines.
5. Keep the shape: hook max ${HOOK_MAX_WORDS} words; ${S.beatsMin}-${S.beatsMax} beats of ${S.lineWords} words; closing max 14 words; all lines together ${S.wordsMin}-${S.wordsMax} words; thumb_headline max ${TITLE_MAX_WORDS} words and MUST name the real figure (never hide them behind "He", "She", "The Emperor", or "A General"); card max 4 words ALL CAPS; no numbered list wording ("first", "step", "rule"). Every line keeps its "visual" and "queries".
6. Pictures: keep each line's "visual" and "queries" exactly as in the draft unless you changed what that line says. A visual is ONE simple subject that free stock-video sites have many clips of (a candle, a hand writing with a quill, an old map, soldiers in historical costume, a horse rider, a marble statue); never a staged scene with a named person or a specific event (never "Napoleon standing over a map table", never "a messenger arriving at the camp"). Queries are 1-2 common words and never contain a person's name. The hook's visual is never empty scenery or bare rain/snow texture.
7. Hook integrity: when you remove an unverified detail from the hook, keep the rewritten hook sharp, concrete, surprising, and tied directly to the story's visual subject (max ${HOOK_MAX_WORDS} words) — NEVER flatten it into a dry textbook summary ("X chose to...", "X refused to...") or replace it with a detached metaphor ("Your life feels like a bus...", "fake friend"). Keep "card" aligned with the final hook.

If the script is correct, return it unchanged with "verdict":"ok". If you can fix every problem, return the corrected full script with "verdict":"fixed". If the story's central moment is untrue or cannot be told truthfully, return "verdict":"reject".

DRAFT:
${JSON.stringify(draft)}

Return ONLY valid JSON: {"verdict":"ok|fixed|reject","issues":["short notes of what was wrong"],"script":{same schema as the draft}}`;
}

/** The reviewer's JSON contract: a verdict, and a full valid story script unless rejected. */
export function momentReviewProblems(r, SC = {}) {
  if (!r || !['ok', 'fixed', 'reject'].includes(r.verdict)) return ['verdict must be ok, fixed or reject'];
  if (r.verdict === 'reject') return [];
  return momentScriptProblems(r.script, SC);
}
