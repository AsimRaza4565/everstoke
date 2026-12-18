// 2026-11-28 DOCUMENTARY FORMAT HELPERS — the logic behind the long-form fixes
// in yt-deepdive.mjs, kept here so it can be unit-tested (the main script runs
// its pipeline on import). Context: the Nov 15/22 episodes opened on a still
// title card, held one unrelated stock clip for ~40s per chapter, and went out
// at -26.6 LUFS. Everything here is pure except finishAudio().
import fs from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { findDup, findShapeRepeat } from './dup-gate.mjs';
import { buildDescriptionHashtags, buildMetadataTags } from './hashtags.mjs';
export { fitsNiche } from './niche-guard.mjs';

// ---------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------
const BANNED_INTRO = /\b(in this (episode|video)|today we|today's (video|episode)|have you ever wondered|let('s| us)|welcome (back|to)|join us|we('ll| will) (expose|decode|explore|show|reveal|break down)|in today's)\b/i;

const sentencesOf = (text) => String(text || '').match(/[^.!?]+[.!?]+["']?\s*|[^.!?]+$/g) || [];

// Remove announcement sentences ("In this episode we expose…") from the intro.
// Keeps at least one sentence and never returns an empty string.
export function cleanIntro(intro) {
  const text = String(intro || '').trim();
  if (!text) return text;
  const kept = sentencesOf(text).map((s) => s.trim()).filter(Boolean).filter((s) => !BANNED_INTRO.test(s));
  return kept.length ? kept.join(' ') : text;
}

// Split narration into up to n consecutive groups of whole sentences, spread
// as evenly as possible, so each clip search is driven by the part of the
// chapter it will sit under.
export function splitBeats(text, n) {
  const sentences = sentencesOf(text);
  const groups = Math.max(1, Math.min(n, sentences.length));
  const base = Math.floor(sentences.length / groups);
  let extra = sentences.length - base * groups;
  const out = [];
  let at = 0;
  for (let i = 0; i < groups; i++) {
    const take = base + (extra-- > 0 ? 1 : 0);
    const chunk = sentences.slice(at, at + take).join('').trim();
    at += take;
    if (chunk) out.push(chunk);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Clips
// ---------------------------------------------------------------------------
// Split a duration across clips as whole frames that sum to the audio length,
// weighted by how much usable footage each clip has. Whole frames matter:
// fractional per-clip durations drift the picture against the sound at every
// cut once the segments are joined.
export function frameSplit(dur, fps, weights) {
  const w = (Array.isArray(weights) && weights.length ? weights : [1]).map((x) => (Number(x) > 0 ? Number(x) : 1));
  const total = Math.max(w.length, Math.round(dur * fps));
  const sum = w.reduce((a, b) => a + b, 0);
  const exact = w.map((x) => (total * x) / sum);
  const out = exact.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac)
    .slice(0, left)
    .forEach(({ i }) => { out[i] += 1; });
  // a tiny duration must still give every clip at least one frame
  for (let i = 0; i < out.length; i++) {
    if (!out[i]) { out[out.indexOf(Math.max(...out))] -= 1; out[i] = 1; }
  }
  return out;
}

// ffmpeg argv for one segment: clips cut back to back, overlay PNG on top,
// optional burned-in captions, narration audio. Clips are looped inputs so a
// clip shorter than its share never ends the picture early.
export function segmentArgs({ clips, audio, overlay, assFile = null, capOverlay = null, outFile, dur, fps = 30 }) {
  const parts = clips.map((c, i) =>
    `[${i}:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080:(in_w-1920)/2:(in_h-1080)/2,fps=fps=${fps}:round=near,setpts=PTS-STARTPTS,trim=end_frame=${c.frames},format=yuv420p[v${i}]`);
  const concat = clips.map((_, i) => `[v${i}]`).join('') + `concat=n=${clips.length}:v=1:a=0[bg]`;
  const capIdx = clips.length + 2;
  // fontsdir is how the Shorts lane gets the brand font on a CI runner
  const captions = assFile && capOverlay
    ? `;[v]ass=${assFile}:fontsdir=image-tools/fonts[va];[va][${capIdx}:v]overlay=0:${capOverlay.y}:format=auto:eof_action=pass[vc]`
    : (assFile
      ? `;[v]ass=${assFile}:fontsdir=image-tools/fonts[vc]`
      : (capOverlay ? `;[v][${capIdx}:v]overlay=0:${capOverlay.y}:format=auto:eof_action=pass[vc]` : ''));
  const filter = `${parts.join(';')};${concat};[bg][${clips.length + 1}:v]overlay=0:0[v]${captions}`;
  return ['-y', '-hide_banner', '-nostats', '-nostdin',
    ...clips.flatMap((c) => ['-stream_loop', '-1', '-i', c.file]),
    '-i', audio, '-i', overlay,
    ...(capOverlay ? ['-f', 'concat', '-safe', '0', '-i', capOverlay.file] : []),
    '-filter_complex', filter,
    '-map', (assFile || capOverlay) ? '[vc]' : '[v]', '-map', `${clips.length}:a`, '-t', String(dur),
    '-r', String(fps), '-fps_mode', 'cfr',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21',
    '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2',
    '-video_track_timescale', '15360', outFile];
}

// How many clips a segment of this length should change across: a cut about
// every maxLen seconds, capped.
export function clipCount(dur, maxLen, cap = 4) {
  return Math.max(1, Math.min(cap, Math.ceil(dur / maxLen)));
}

// ---------------------------------------------------------------------------
// Opening overlay
// ---------------------------------------------------------------------------
// SVG for the transparent overlay drawn over the opening footage. The title
// sits above the caption line (y=760) and the brand band (y=872).
export function titleOverlaySvg({ title, eyebrow, accent, label, tagline, fontsCss, wrapCenter }) {
  const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080">
  <defs><style>${fontsCss}</style>
    <linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#000000" stop-opacity="0"/><stop offset="0.25" stop-color="#000000" stop-opacity="0.62"/><stop offset="1" stop-color="#000000" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect x="0" y="150" width="1920" height="560" fill="url(#scrim)"/>
  <text x="960" y="260" text-anchor="middle" font-family="Oswald" font-weight="500" font-size="38" letter-spacing="14" fill="${accent}">${esc(eyebrow)}</text>
  <rect x="810" y="300" width="300" height="6" fill="${accent}"/>
  ${wrapCenter(title, 92, 24, 400, 106, 3)}
  <rect x="0" y="872" width="1920" height="208" fill="#000000" fill-opacity="0.58"/>
  <rect x="0" y="872" width="14" height="208" fill="${accent}"/>
  <text x="70" y="948" font-family="Oswald" font-weight="600" font-size="30" letter-spacing="8" fill="${accent}">${esc(String(label || '').toUpperCase())}</text>
  <text x="70" y="1028" font-family="Oswald" font-weight="700" font-size="56" fill="#FFFFFF">${esc(String(tagline || 'DAILY EPISODE').slice(0, 46).toUpperCase())}</text>
</svg>`;
}

// ---------------------------------------------------------------------------
// Thumbnail headline
// ---------------------------------------------------------------------------
// The thumbnail layout keeps three wrapped lines, which suits a Short's title
// but cut a documentary title to "…KILLING YOUR". Use the model's own short
// headline when it fits, else the longest fitting start of the title.
export function thumbHeadlineFor(script, wrap) {
  const STOP = /^(of|the|a|an|and|or|to|your|my|our|in|on|for|with|is|are|was|how|why|what|that|this|it|its)$/i;
  const clean = (raw) => String(raw || '')
    .replace(/\s*\([^)]*\)/g, ' ').replace(/[—|].*$/, '')
    .replace(/[^A-Za-z0-9\s']/g, ' ').replace(/\s+/g, ' ').trim();
  const fits = (t) => wrap(t.toUpperCase(), 13).length <= 3;

  const model = clean(script?.thumb_headline);
  if (model && model.split(' ').length <= 6 && fits(model)) return model;

  const title = clean(script?.title);
  if (!title) return 'DAILY DISCIPLINE';
  if (fits(title)) return title;
  const words = title.split(' ');
  for (let k = Math.min(words.length, 6); k >= 2; k--) {
    const head = words.slice(0, k);
    if (head.length > 2 && STOP.test(head[head.length - 1])) head.pop();
    const candidate = head.join(' ');
    if (fits(candidate)) return candidate;
  }
  return words.slice(0, 3).join(' ');
}

// Even line breaks for the thumbnail headline. The plain wrapper fills each
// line to the width and strands what is left ("AVOIDING HARD / WORK DESTROYS
// / YOU"); the owner-approved Nov 29 thumbnail breaks the same words evenly
// ("AVOIDING / HARD WORK / DESTROYS YOU"). Keeps the plain wrap's line count —
// so thumbHeadlineFor's "fits three lines" check still holds — and, of all the
// breaks with that count, takes the one whose lines differ least in length.
export function balancedLines(text, wrap, maxChars = 13) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return words;
  const plain = wrap(words.join(' '), maxChars);
  if (plain.length <= 1 || plain.length > 3) return plain;

  const n = words.length;
  // chars[j][i]: width in characters of words j..i-1 on one line. A lone word
  // may be wider than the line; anything else that does not fit is impossible.
  const chars = [];
  for (let j = 0; j < n; j++) {
    chars[j] = [];
    let w = -1;
    for (let i = j + 1; i <= n; i++) {
      w += 1 + words[i - 1].length;
      chars[j][i] = w <= maxChars || i === j + 1 ? w : Infinity;
    }
  }
  // best[k][i]: lowest cost of breaking the first i words into k lines, where
  // a line costs the square of its unused width; from[k][i] is where that
  // last line starts.
  const best = [Array(n + 1).fill(Infinity)];
  const from = [Array(n + 1).fill(-1)];
  best[0][0] = 0;
  for (let k = 1; k <= plain.length; k++) {
    best.push(Array(n + 1).fill(Infinity));
    from.push(Array(n + 1).fill(-1));
    for (let i = k; i <= n; i++) {
      for (let j = k - 1; j < i; j++) {
        const w = chars[j][i];
        if (best[k - 1][j] === Infinity || w === Infinity) continue;
        const cost = best[k - 1][j] + (maxChars - w) ** 2;
        if (cost < best[k][i]) { best[k][i] = cost; from[k][i] = j; }
      }
    }
  }
  if (best[plain.length][n] === Infinity) return plain;
  const lines = [];
  for (let k = plain.length, i = n; k > 0; k--) {
    const j = from[k][i];
    lines.unshift(words.slice(j, i).join(' '));
    i = j;
  }
  return lines;
}

// Topic guard lives in lib/niche-guard.mjs (`fitsNiche` re-exported above) so
// Shorts, documentaries, and trend research share one off-niche list.

// ---------------------------------------------------------------------------
// Documentary title variety & prompt
// ---------------------------------------------------------------------------
export const BANNED_DOC_TEMPLATE_RE = /^(?:what stoics know about .+ that you don['’]?t\b|why (?:your )?.+ is (?:secretly )?(?:destroying you|killing your focus)\b|the .+ blueprint to \b)/i;

/**
 * Check a documentary title against past documentaries (no 1-word-swap
 * template bypass) and banned repetitive formulas. Returns the matched reason
 * or conflicting title, or null if clear.
 */
export function findDocDup(title, docTitles = [], recentTitles = []) {
  const t = String(title || '').trim();
  if (!t) return 'empty documentary title';
  if (BANNED_DOC_TEMPLATE_RE.test(t)) return `banned repetitive template ("${t}")`;
  const dup = findDup(t, docTitles, recentTitles, { allowTemplateSiblings: false });
  if (dup) return dup;
  const shape = findShapeRepeat(t, docTitles, { window: 6 });
  if (shape) return `same leading subject as "${shape}"`;
  return null;
}

/**
 * Build the long-form documentary prompt with past documentary titles injected
 * so the model writes varied, story/figure-anchored titles instead of clichés.
 */
export function buildLongPrompt(b, theme, { recentDocTitles = [], bannedTitles = [] } = {}) {
  const avoid = [...new Set([...(recentDocTitles || []), ...(bannedTitles || [])].map((t) => String(t || '').trim()).filter(Boolean))].slice(0, 15);
  const avoidBlock = avoid.length
    ? `\nEXISTING DOCUMENTARY TITLES on this channel (do NOT reuse their phrasing, template, or same topic): ${avoid.map((t) => `"${t}"`).join(' | ')}.`
    : '';
  return `You write premium long-form YouTube documentary episodes for "${b.label}" (Niche: ${b.niche}), in the style of top ${b.authority} channels for a US audience.
Episode theme: ${theme}
The theme's source video is only a loose subject hint. Never mention that video, its creator, or any living person, brand, app or channel by name.
STRICT RULES: every chapter delivers concrete, specific ${b.niches[0]} insight — stories, mechanisms, habits, mistakes, consequences. NO generic motivation, NO repetition between chapters. Documentary storytelling: each chapter opens a tension and closes a payoff.
FACT RULE (obey exactly): never invent people, quotes, studies, numbers or events, and never describe unnamed people ("a Silicon Valley founder", "a Navy SEAL") with specific figures. Draw only on well-known, real material: the documented lives and writings of the ancient Stoics (Marcus Aurelius, Seneca, Epictetus, Musonius Rufus, Zeno, Cicero) and everyday situations the viewer recognises. If a figure, quote or study cannot be named precisely, leave it out.
OPENING RULE (the first 15 seconds decide whether viewers stay): the intro plays over live footage. Its first sentence must be a concrete, surprising or uncomfortable line about the viewer's own situation. BANNED in the intro: "In this episode", "Today we", "In this video", "Have you ever wondered", "Let's", any greeting, and any sentence describing what the video will do or cover.
TITLE RULES (critical for search ranking & CTR — obey ALL):
• Keep title <= 65 chars, fresh, concrete, and curiosity-driven — vary your phrasing every week (named Stoic figure, real historical turning point, paradox, or sharp psychological mechanism).
• Good examples: "How Marcus Aurelius Handled Betrayal Without Losing Control", "Seneca's Letter on Wasted Time Still Hits Harder Today", "Why Epictetus Said Comfort Makes You Fragile", "The Stoic Method for Staying Calm Under Attack".
• BANNED repetitive templates (never use these): "What Stoics Know About ... That You Don't", "Why ... Is Secretly Destroying You", "Why Your ... Is Killing Your Focus", "The ... Blueprint to ...", and boring abstract essay titles like "The Illusion of Comfort: Why Discipline Is Freedom".${avoidBlock}
Return ONLY valid JSON:
{
  "title": "fresh curiosity title <=65 chars",
  "thumb_headline": "3-5 words in ALL CAPS, max 30 characters: the most striking phrase for the thumbnail",
  "description_hook": "3-4 punchy sentences opening the description that hook the searcher, state the psychological trap, and preview the Stoic solution with high-search keywords.",
  "tags": ["6-8 specific keywords directly relevant to this documentary theme"],
  "pinned_comment": "Brief 1-2 sentence discussion question or poll for viewers to answer in the comments. PURELY for engagement — do NOT ask to subscribe, follow, or like.",
  "intro": "2-3 sentences spoken over opening footage, starting with the hook line",
  "chapters": [{"title": "<=40 chars", "text": "120-150 words of spoken-style narration"}],
  "outro": "2 sentences with a natural subscribe push"
}
Exactly 8 chapters. Every chapter text MUST be 120-150 words.`;
}

/**
 * Build YouTube title, SEO description (with topic-specific + popular doc hashtags,
 * never #Shorts), and search tags for an English long-form documentary episode.
 */
export function buildDocMeta({ brand = {}, script = {}, chapters = [], prevDocId = '', musicCredit = '' } = {}) {
  const title = (brand.titleSuffix === false ? String(script.title || '') : `${script.title || ''} | ${brand.authority || brand.label || ''}`).slice(0, 95);
  const hookText = script.description_hook
    || `${script.intro || ''}\n\nIn this episode, we expose the hidden mechanisms and provide a Stoic-tested blueprint to forge mental resilience and master your daily impulses.`;
  const learnBullets = (script.chapters || []).slice(0, 5).map((c) => `→ ${c.title}`).join('\n');
  const watchNext = prevDocId ? `🔥 Watch next: https://youtube.com/watch?v=${prevDocId}\n\n` : '';
  const visibleTags = buildDescriptionHashtags({ script, brand, isDoc: true, max: 5 });
  const description = [
    hookText,
    '',
    "What you'll learn in this documentary:",
    learnBullets,
    '',
    'Timestamps:',
    ...chapters,
    '',
    script.outro || '',
    '',
    watchNext + `Subscribe for weekly Stoic discipline documentaries → ${brand.handle || '@' + (brand.slug || '')}`,
    visibleTags.join(' '),
    ...(musicCredit ? [`🎵 ${musicCredit}`] : []),
  ].join('\n').slice(0, 4900);
  const tags = buildMetadataTags({ script, page: null, brand, isDoc: true, maxCount: 15 });
  return { title, description, tags };
}

// ---------------------------------------------------------------------------
// Audio
// ---------------------------------------------------------------------------
// Mix the music bed under the narration and normalize the result to -14 LUFS,
// YouTube's reference level (it turns loud audio down but never turns quiet
// audio up). Two-pass loudnorm: measure first, then apply a linear gain from
// the measurements. Falls back to single-pass, then to the plain mix.
export function finishAudio(ff, inFile, outFile, music, { log = console.log } = {}) {
  const musicInputs = music ? ['-stream_loop', '-1', '-i', music.file] : [];
  // normalize=0 keeps the narration at full level (amix's default halves every input)
  const mix = music
    ? `[1:a]volume=0.09[m];[0:a][m]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mix]`
    : `[0:a]anull[mix]`;
  const common = ['-i', inFile, ...musicInputs];
  const encode = ['-map', '0:v', '-map', '[out]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2'];
  const TARGET = 'I=-14:TP=-1.5:LRA=11';

  let measured = null;
  try {
    const r = spawnSync(ff, ['-hide_banner', '-nostats', '-nostdin', ...common, '-filter_complex',
      `${mix};[mix]loudnorm=${TARGET}:print_format=json[out]`, '-map', '[out]', '-f', 'null', '-'],
    { encoding: 'utf8', timeout: 900000, maxBuffer: 64 * 1024 * 1024 });
    const m = String(r.stderr || '').match(/\{[^{}]*"input_i"[\s\S]*?\}/);
    if (m) measured = JSON.parse(m[0]);
  } catch { }
  if (!measured) log('[long] loudness: could not measure — using single-pass normalization');

  const norm = measured
    ? `loudnorm=${TARGET}:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true`
    : `loudnorm=${TARGET}`;
  try {
    execFileSync(ff, ['-y', '-hide_banner', '-nostats', '-nostdin', ...common, '-filter_complex',
      `${mix};[mix]${norm},aresample=44100[out]`, ...encode, outFile],
    { stdio: ['ignore', 'ignore', 'pipe'], timeout: 900000 });
    return;
  } catch (e) {
    log(`[long] loudness normalize failed (${String(e.message).slice(0, 80)}) — keeping the unnormalized mix`);
  }
  // previous behavior: music mixed, audio untouched
  try {
    if (music) {
      execFileSync(ff, ['-y', '-hide_banner', '-nostats', '-nostdin', ...common, '-filter_complex', mix.replace('[mix]', '[a]'),
        '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', outFile],
      { stdio: ['ignore', 'ignore', 'pipe'], timeout: 900000 });
      return;
    }
  } catch { }
  fs.copyFileSync(inFile, outFile);
}
