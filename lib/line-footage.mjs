// Per-line footage for Shorts (12-09, owner go; kit brollMode 'per-line',
// first and only: everstoke). One clip per spoken line, chosen by stock search
// plus an AI vision check, so the picture changes every 2-4 seconds and always
// shows what is being said, from the first frame.
//
// Why: an Everstoke Short used ~4 clips of ~10 s, three of them from the kit's
// mood list ("dark misty mountains", "foggy pine forest"...), so nearly every
// Short opened on the same dark mountain and viewers who swiped one swiped the
// next. The owner's other channel proved the fix: a matching clip for every
// line took its Shorts from under 500 views to 800-1,240.
//
// How a line gets its clip (same steps as that channel's picker):
//   1. search the line's own queries (Pixabay; each search cached 24 h, as
//      Pixabay's terms require)
//   2. contact sheet: up to 16 candidates in one numbered image; the AI
//      shortlists the ones that show the line (with the WHOLE script as context)
//   3. moment check: for a shortlisted clip, the AI sees the first and last
//      frame of every possible vertical crop and start time, scores the worse
//      frame, and picks the crop that will play. A clip that matches a word but
//      shows a different subject scores 0-4.
//   4. a score of 7 (8 for the opening shot) wins; otherwise new searches are
//      asked for and the round repeats (3 rounds)
// Never lose a day: no winner -> the best clip that scored 6 or more -> the old
// scenery-pool clip for that line (the caller's fallback) -> the previous shot.
// Vision calls are capped per video and counted in the log.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolveBinary } from './ffmpeg.mjs';
import { envOf } from './env.mjs';
import { recordKeyUsage, extractRateLimitHeaders, classifyQuotaError } from './usage-ledger.mjs';

export const MIN_SCORE = 7;
export const MIN_HOOK_SCORE = 8;
export const LAST_RESORT_SCORE = 6;
export const MAX_VISION_CALLS = 48; // per video (the other channel uses ~30-50 for ~13 lines)
export const ROUNDS_PER_LINE = 3;
export const MOMENTS_PER_ROUND = 2;
export const SPLIT_SECONDS = 5; // a line spoken for longer than this takes two clips
export const SEARCH_CACHE_DIR = 'pixabay-pool/search-cache';
const DAY_MS = 24 * 3600 * 1000;

// --- search --------------------------------------------------------------------
const cacheFile = (dir, q) => path.join(dir, `${crypto.createHash('sha1').update(q).digest('hex')}.json`);
export const normQuery = (q) => String(q || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 90);

/**
 * One Pixabay video search, cached for 24 hours.
 */
export async function cachedSearch(query, { key = envOf('PIXABAY_API_KEY'), dir = SEARCH_CACHE_DIR, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const q = normQuery(query);
  if (!q) return [];
  const file = cacheFile(dir, q);
  try {
    if (Date.now() - fs.statSync(file).mtimeMs < DAY_MS) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { /* not cached */ }
  if (!key) throw new Error('PIXABAY_API_KEY missing');
  const res = await fetchImpl(`https://pixabay.com/api/videos/?key=${key}&q=${encodeURIComponent(q)}&per_page=40&safesearch=true&video_type=film`, { signal: AbortSignal.timeout(30000) });
  await recordKeyUsage({
    key_name: 'PIXABAY_API_KEY', provider: 'pixabay', channel_id: process.env.YT_CHANNEL_SLUG || null,
    action: 'search', model: 'pixabay-video', ok: res.ok, http_status: res.status,
    error_class: res.ok ? null : classifyQuotaError(res.status), ...extractRateLimitHeaders(res),
  }, { skip: fetchImpl !== fetch });
  if (!res.ok) throw new Error(`Pixabay HTTP ${res.status}`);
  const hits = (await res.json())?.hits || [];
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(hits));
  // stay safely under Pixabay's 100 requests/minute rate limit
  if (Number(res.headers?.get?.('x-ratelimit-remaining') ?? 100) < 40) await sleep(60000);
  return hits;
}

// --- candidates ----------------------------------------------------------------
const BAD_TAGS = /ai generated|generated ai|\bai\b|green ?screen|chroma|countdown|subscribe|\btext\b|cartoon|anime|animation|animated|3d render|\brender\b|illustration|wedding|selfie|makeup|\bnude\b|nudity|naked|bikini|lingerie/i;

/** The rendition to download: sharp enough for a vertical crop, not needlessly huge. */
export function pickFile(hit) {
  const files = ['large', 'medium', 'small'].map((k) => hit?.videos?.[k]).filter((f) => f?.url && f.width && f.height);
  const tall = files.filter((f) => f.height >= 1060).sort((a, b) => a.height - b.height);
  const big = tall.find((f) => f.height >= 1400 && (!f.size || f.size <= 90 * 1024 * 1024));
  return big || tall[0] || null;
}

/** A search hit worth showing the AI for a shot of `seconds`. */
export function isUsableHit(hit, seconds, taken = new Set()) {
  return Boolean(hit && !taken.has(String(hit.id)) && (hit.duration || 0) >= seconds + 0.4 && pickFile(hit) && !BAD_TAGS.test(String(hit.tags || '')));
}

// --- the AI's instructions -------------------------------------------------------
export const RULES = `Score 0-10: 9-10 = exactly the right subject, striking; 7-8 = clearly the right subject; 5-6 = loosely related, or only a metaphor or mood (a mountain for "strength", a sunrise for "a new start"); 0-4 = wrong.
Score 0-4 for: a different subject than the line means (even when it matches one of its words), modern things (cars, phones, screens, modern buildings, modern clothes) in a line set in the past, animals when the line is about people, readable brand names, signs, logos, text or watermarks (even small ones), cartoons, 3D renders or AI-looking images, out-of-focus shots, very dark or murky shots, plain or empty backgrounds, nudity (also on statues), adult, gory or distressing content.
A statue, bust or painting of the person, or an actor in period clothes, counts as showing that person.
Close-ups of hands, objects or details that show what the line describes count as the right subject (hands turning a letter by candlelight for "he read every dispatch", hands on an old map for "he planned the march"): judge whether a viewer sees the line's meaning, not whether every word of "Wanted on screen" is visible.
PERIOD: if the full narration tells a story from before 1900, EVERY line is set in that past, even when the line itself names no period. Then anything visibly modern scores 0-4: present-day people (hoodies, jeans, sneakers, sunglasses, modern watches, modern uniforms, sailors, modern soldiers, modern sports kit), cars, streets, city lights, skyscrapers, high-rises, wind turbines, modern buildings, phones and screens. Also score 0-4 for religious symbols that contradict the figure's era or culture (e.g. a Christian cross statue for an ancient Greek, Roman, or Japanese samurai story), or bare rain/snow/fog textures with no clear subject. Timeless details are fine (fire, a candle, a hand writing, paper, stone, water, sky, a sword). Only a line that speaks to the viewer ("you", "your") may show present-day life.`;

export function shortlistPrompt(line, script) {
  return `You choose stock footage for a vertical YouTube Short that tells one true story.
Full narration: "${script}"
Line being spoken: "${line.text}"
Wanted on screen: ${line.visual || line.text}

The image shows numbered video clips. Pick up to 3 that best show what this line means in this story to someone watching without sound, best first.
${RULES}
Return JSON: {"picks":[{"number":1,"score":0}]}`;
}

export function momentPrompt(line, script, isHook) {
  return `Full narration of a vertical YouTube Short that tells one true story: "${script}"
Line being spoken: "${line.text}"
Wanted on screen: ${line.visual || line.text}

The image shows numbered options for the same clip. Each option is ${isHook ? 'a row of three frames: start (left), middle, and end (right)' : 'a pair of frames: how the shot starts (left) and ends (right)'}. This is exactly what viewers will see.
The picture must show what this line means in this story, not just one of its words: a clip that matches a word but shows a different subject is wrong (score 0-4).
Choose the option where the subject is clearly visible, complete and well framed in ${isHook ? 'ALL THREE frames' : 'BOTH frames'}. Score the WORSE of the frames: if the subject is missing or blurry in one of them, score 0-4.${isHook ? '\nThis is the OPENING shot and the thumbnail: the first frame must instantly show one concrete subject and make people stop scrolling (for example, eyes must be open). Empty scenery (mountains, sky, sea, forest, fog) or bare rain/snow texture scores 0-4 here.' : ''}
${RULES}
Return JSON: {"pick":1,"score":0,"shows":"what is visible"}`;
}

export function suggestPrompt(line, tried) {
  return `Stock-video searches ${JSON.stringify(tried)} found no good clip for the line "${line.text}" (wanted on screen: ${line.visual || line.text}).
Suggest 3 different simple 1-2 word searches for common stock footage that free stock sites surely have and that would show this line clearly. A timeless detail that tells the line is better than the exact scene (stock sites have no reconstructed historical scenes): e.g. "candle", "quill writing", "marble statue", "campfire night". No names of people, no years.
Reply with ONLY a JSON object: {"queries":["","",""]}`;
}

export function reviewPrompt(lines) {
  return `These are ${lines.length} frames, in order, from a vertical YouTube Short that tells one true story. Frame N is on screen while line N is spoken:
${lines.map((l, i) => `${i + 1}. ${l.text}`).join('\n')}
List only SERIOUS problems: a picture clearly unrelated to its line or to the story, modern people, sunglasses, modern watches, cars, streets, skyscrapers, wind turbines or modern buildings when the story happened before 1900 (only a line that speaks to the viewer may show present-day life), anachronistic religious symbols (e.g. a Christian cross for an ancient Greek, Roman, or samurai story), bare weather texture with no clear subject, readable text, logos or watermarks, cartoons or AI-looking images, inappropriate content.
Never flag modern things on a frame whose line speaks to the viewer ("you", "your"): that line is about the viewer's life today.
Return JSON: {"problems":[{"frame":1,"problem":"..."}]}`;
}

// --- pure helpers ----------------------------------------------------------------
/** Line indexes (0-based) the final review flagged, with the reason. */
export function parseProblems(reply, count) {
  const out = new Map();
  for (const p of Array.isArray(reply?.problems) ? reply.problems : []) {
    const i = Number(p?.frame) - 1;
    if (Number.isInteger(i) && i >= 0 && i < count && !out.has(i)) out.set(i, String(p?.problem || 'unclear').slice(0, 120));
  }
  return out;
}

/** Shortlisted hits from the AI's picks (score >= LAST_RESORT_SCORE, best first). */
export function parsePicks(reply, hits) {
  return (Array.isArray(reply?.picks) ? reply.picks : [])
    .map((p) => ({ n: Number(p?.number), score: Number(p?.score) || 0 }))
    .filter((p) => p.score >= LAST_RESORT_SCORE && hits[p.n - 1])
    .sort((a, b) => b.score - a.score)
    .filter((p, i, a) => a.findIndex((x) => x.n === p.n) === i)
    .slice(0, 3)
    .map((p) => hits[p.n - 1]);
}

export const CROPS = [0.2, 0.5, 0.8];
/** Start times to compare for a shot of `seconds` in a clip of `duration`. */
export function momentStarts(duration, seconds) {
  const last = Math.max(0, (duration || 0) - seconds - 0.2);
  return [...new Set([0, 1 / 3, 2 / 3, 1].map((k) => Number((last * k).toFixed(2))))];
}
/** Options in label order: row = crop, column = start (label n = options[n-1]). */
export function momentOptions(starts) {
  const out = [];
  CROPS.forEach((focusX, row) => starts.forEach((start, c) => out.push({ start, focusX, c, row })));
  return out;
}

/**
 * Where to cut a line that takes two clips: the word start nearest the middle,
 * with at least 2 s on each side. null = one clip.
 */
export function splitPoint(lineWords, dur, maxSeconds = SPLIT_SECONDS) {
  if (!(dur > maxSeconds) || !Array.isArray(lineWords) || lineWords.length < 4) return null;
  const mid = dur / 2;
  let best = null;
  for (const w of lineWords.slice(1)) {
    const t = Number(w?.s);
    if (!Number.isFinite(t) || t < 2 || dur - t < 2) continue;
    if (best === null || Math.abs(t - mid) < Math.abs(best - mid)) best = t;
  }
  return best === null ? null : Math.round(best * 100) / 100;
}

/** ffmpeg crop for a vertical 9:16 window centred at focusX (0..1) of the width. */
export function cropFilter(focusX = 0.5) {
  const f = Math.min(1, Math.max(0, Number(focusX) || 0.5));
  return `crop='min(iw,ih*9/16)':'min(ih,iw*16/9)':'max(0,min(iw-ow,iw*${f}-ow/2))':'(ih-oh)/2'`;
}

// --- picking one line's clip -------------------------------------------------------
/**
 * Find the clip for one line (or one half of a long line).
 * deps: search(q) -> hits, sheet(hits) -> {image, hits}|null,
 *       shortlist(line, script, sheet) -> hits, download(hit) -> file,
 *       moment(line, script, isHook, file, hit, seconds) -> {start, focusX, score, shows}|null,
 *       suggest(line, tried) -> string[]
 * budget: { vision, max } (deps increment budget.vision for each AI look).
 * @returns {{status:'match'|'spare', file, id, start, focusX, score, shows, query}|{status:'none', seen:string[]}}
 */
export async function findLineClip(line, { isHook = false, seconds, script, taken, budget, deps, log = () => {} }) {
  const wanted = isHook ? MIN_HOOK_SCORE : MIN_SCORE;
  const tried = new Set();
  const seen = [];
  let spare = null;
  let queries = (line.queries || []).map(normQuery).filter(Boolean);
  if (!queries.length) queries = [normQuery(line.visual || line.text).split(' ').slice(0, 3).join(' ')];
  const out = (why) => (spare ? { status: 'spare', ...spare } : { status: 'none', seen, why });
  for (let round = 0; round < ROUNDS_PER_LINE; round++) {
    if (budget.down) return out(`vision unavailable: ${budget.down}`);
    if (budget.vision >= budget.max) return out('vision budget used up');
    const pool = new Map();
    for (const q of queries.filter((x) => !tried.has(x))) {
      tried.add(q);
      let hits = [];
      try {
        hits = await deps.search(q);
      } catch (e) {
        log(`search "${q}" failed: ${String(e?.message || e).slice(0, 90)}`);
        continue;
      }
      hits.filter((h) => isUsableHit(h, seconds, taken)).slice(0, 7).forEach((h) => { if (!pool.has(h.id)) pool.set(h.id, { ...h, _query: q }); });
    }
    const hits = [...pool.values()].slice(0, 16);
    if (hits.length) {
      let picks = [];
      try {
        const sheet = await deps.sheet(hits);
        picks = sheet ? await deps.shortlist(line, script, sheet) : [];
      } catch (e) {
        log(`contact sheet failed: ${String(e?.message || e).slice(0, 80)}`);
      }
      for (const hit of picks.slice(0, MOMENTS_PER_ROUND)) {
        if (budget.vision >= budget.max || budget.down) break;
        taken.add(String(hit.id)); // looked at once: not offered again in this video
        let file;
        try {
          file = await deps.download(hit);
        } catch (e) {
          log(`clip ${hit.id} download failed: ${String(e?.message || e).slice(0, 60)}`);
          continue;
        }
        let m = null;
        try { m = await deps.moment(line, script, isHook, file, hit, seconds); } catch (e) { log(`clip ${hit.id} check failed: ${String(e?.message || e).slice(0, 80)}`); }
        const clip = m ? { file, id: hit.id, duration: hit.duration || 0, query: hit._query || '', ...m } : null;
        if (clip && m.score >= wanted) return { status: 'match', ...clip };
        if (clip && m.score >= LAST_RESORT_SCORE && m.score > (spare?.score ?? -1)) spare = clip;
        seen.push(`${m?.score ?? 0}: ${m?.shows || 'unclear'}`);
      }
    }
    if (round < ROUNDS_PER_LINE - 1) {
      let more = [];
      try { more = ((await deps.suggest(line, [...tried])) || []).map(normQuery).filter((q) => q && !tried.has(q)); } catch { more = []; }
      if (!more.length) break;
      queries = more.slice(0, 3);
    }
  }
  return out('no clip reached the score');
}

/**
 * One shot list for the whole Short.
 * lines: [{ text, visual, queries, seconds, split }] (split = seconds into the
 *   line where the second clip starts, or null)
 * fallback(i, taken) -> clip|null: today's scenery-pool clip for line i.
 * Returns { shots: [[{file, start, seconds, focusX, id, status, score, shows}]], stats }.
 */
export async function collectLineFootage({ lines, script, deps, fallback = async () => null, taken = new Set(), budget = { vision: 0, max: MAX_VISION_CALLS }, log = console.log }) {
  const stats = { match: 0, spare: 0, fallback: 0, kept: 0 };
  const shots = [];
  let prev = null;
  for (const [i, line] of lines.entries()) {
    const parts = line.split ? [line.split, line.seconds - line.split] : [line.seconds];
    const shot = [];
    for (const [k, secs] of parts.entries()) {
      const isHook = i === 0 && k === 0;
      const want = Math.max(1.5, secs) + 0.4; // a little spare so the shot never runs off the clip
      let r;
      try {
        r = await findLineClip(line, { isHook, seconds: want, script, taken, budget, deps, log: (m) => log(`  [broll] line ${i + 1}: ${m}`) });
      } catch (e) {
        r = { status: 'none', seen: [], why: `picker error: ${String(e?.message || e).slice(0, 80)}` };
      }
      let clip;
      if (r.status === 'match' || r.status === 'spare') {
        clip = { file: r.file, start: r.start, seconds: secs, duration: r.duration, focusX: r.focusX, id: r.id, status: r.status, score: r.score, shows: r.shows, query: r.query };
        if (r.status === 'spare') log(`  [broll] line ${i + 1}: nothing reached ${isHook ? MIN_HOOK_SCORE : MIN_SCORE}/10 — best clip at ${r.score}/10 used`);
      } else if (isHook) {
        // 12-10 (owner go): the opening is also the thumbnail, so it never takes
        // mood scenery while a later line has a real match: it is filled in below
        log(`  [broll] line ${i + 1}: no matching clip (${r.why}${r.seen?.length ? `; looked at: ${r.seen.join(' | ')}` : ''}) — the opening will borrow the best later shot`);
        clip = null;
      } else if (prev && ['match', 'spare'].includes(prev.status) && (!prev.duration || prev.start + prev.seconds + secs <= prev.duration - 0.2)) {
        // 12-10 (owner go): the previous good shot runs on (once) before any mood scenery
        log(`  [broll] line ${i + 1}: no matching clip (${r.why}${r.seen?.length ? `; looked at: ${r.seen.join(' | ')}` : ''}) — the previous shot continues`);
        clip = { ...prev, start: prev.start + prev.seconds, seconds: secs, status: 'kept', score: null, shows: `(previous shot) ${String(prev.shows || '').replace(/^\(previous shot\) /, '')}` };
      } else {
        log(`  [broll] line ${i + 1}: no matching clip (${r.why}${r.seen?.length ? `; looked at: ${r.seen.join(' | ')}` : ''}) — scenery-pool fallback`);
        let fb = null;
        try { fb = await fallback(i, taken); } catch (e) { log(`  [broll] line ${i + 1}: scenery fallback failed: ${String(e?.message || e).slice(0, 80)}`); }
        if (fb?.file) {
          taken.add(String(fb.id));
          clip = { file: fb.file, start: Number(fb.start) || 0, seconds: secs, duration: fb.duration || 0, focusX: 0.5, id: fb.id, status: 'fallback', score: null, shows: `scenery "${fb.query || ''}"`, query: fb.query || '' };
        } else if (prev) {
          // keep the previous shot, continuing where it stopped (no frozen replay)
          const next = prev.start + prev.seconds;
          const fits = !prev.duration || next + secs <= prev.duration - 0.2;
          clip = { ...prev, start: fits ? next : prev.start, seconds: secs, status: 'kept', score: null, shows: `(previous shot) ${prev.shows || ''}` };
        } else {
          clip = null;
        }
      }
      if (clip) {
        stats[clip.status]++;
        log(`  [broll] line ${i + 1}${parts.length > 1 ? `.${k + 1}` : ''} [${clip.score ?? '-'}/10] "${String(line.text).slice(0, 60)}" -> ${clip.shows || '?'} (${clip.status}${clip.id ? `, clip ${clip.id}` : ''})`);
        prev = clip;
      }
      shot.push(clip);
    }
    shots.push(shot);
  }
  // an opening that found nothing borrows the best-scoring later shot (its checked moment)
  if (shots[0] && !shots[0][0]) {
    const secs = lines[0].split || lines[0].seconds;
    const best = shots.flat().filter((c) => c && (c.status === 'match' || c.status === 'spare'))
      .reduce((a, c) => (!a || (c.score ?? 0) > (a.score ?? 0) ? c : a), null);
    if (best) {
      // exactly the moment the vision check approved (dry run 5: the part of the clip
      // next to it showed modern guards in high-vis vests, which nobody had checked)
      shots[0][0] = { ...best, start: best.start, seconds: secs, status: 'borrowed', shows: `(borrowed from a later line) ${best.shows || ''}` };
      stats.borrowed = (stats.borrowed || 0) + 1;
      log(`  [broll] line 1 [${best.score ?? '-'}/10] "${String(lines[0].text).slice(0, 60)}" -> ${shots[0][0].shows} (borrowed, clip ${best.id})`);
    } else {
      let fb = null;
      try { fb = await fallback(0, taken); } catch (e) { log(`  [broll] line 1: scenery fallback failed: ${String(e?.message || e).slice(0, 80)}`); }
      if (fb?.file) {
        taken.add(String(fb.id));
        shots[0][0] = { file: fb.file, start: Number(fb.start) || 0, seconds: secs, duration: fb.duration || 0, focusX: 0.5, id: fb.id, status: 'fallback', score: null, shows: `scenery "${fb.query || ''}"`, query: fb.query || '' };
        stats.fallback++;
        log(`  [broll] line 1 [-/10] "${String(lines[0].text).slice(0, 60)}" -> ${shots[0][0].shows} (fallback, clip ${fb.id}) — no later line had a real match to borrow`);
      }
    }
  }
  const first = shots.flat().find(Boolean);
  if (!first) throw new Error('no footage for any line');
  for (const shot of shots) for (let k = 0; k < shot.length; k++) if (!shot[k]) shot[k] = { ...first, status: 'kept' };
  return { shots, stats, budget };
}

// --- the real I/O (images, frames, AI) ---------------------------------------------
const FF = () => resolveBinary('ffmpeg');

/** JPEG of one frame at `t` seconds, `h` px tall. */
export function frameAt(file, t, h = 480, ff = FF()) {
  return execFileSync(ff, ['-v', 'error', '-ss', String(Math.max(0, t).toFixed(2)), '-i', file, '-frames:v', '1', '-vf', `scale=-2:${h}`, '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '4', '-'], { maxBuffer: 16 * 1024 * 1024 });
}

// number labels drawn with the embedded Anton font (sharp/librsvg has no
// system fonts it can rely on; never pass `density` with embedded fonts)
function labelSvg(width, height, labels, fontsCss, size = 26) {
  const els = labels.map(({ x, y, n }) => `<rect x="${x}" y="${y}" width="${size * 1.75}" height="${size * 1.3}" fill="#000"/><text x="${x + 7}" y="${y + size}" font-family="'Anton', 'Impact', sans-serif" font-size="${size}" fill="#FFE600">${n}</text>`);
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><style>${fontsCss}</style></defs>${els.join('')}</svg>`);
}

/** Real I/O for findLineClip: Pixabay, ffmpeg, sharp and the Gemini vision models. */
export async function makeLineDeps({ budget, askVision, askText, download, fontsCss, search = cachedSearch, fetchImpl = fetch, log = console.log }) {
  const { default: sharp } = await import('sharp');
  const SHEET = { cols: 4, w: 320, h: 180 };
  const TILE = { w: 135, h: 240, gap: 14 };
  const look = async (prompt, image) => {
    budget.vision++;
    return askVision(prompt, [image]);
  };
  return {
    search: (q) => search(q, { fetchImpl }),
    async sheet(hits) {
      const imgs = await Promise.all(hits.map(async (h) => {
        const url = h.videos?.tiny?.thumbnail || h.videos?.small?.thumbnail || h.videos?.medium?.thumbnail;
        if (!url) return null;
        try {
          const res = await fetchImpl(url, { signal: AbortSignal.timeout(20000) });
          return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
        } catch { return null; }
      }));
      const usable = hits.map((hit, i) => ({ hit, img: imgs[i] })).filter((x) => x.img);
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
        .composite([...tiles, { input: labelSvg(width, height, labels, fontsCss), left: 0, top: 0 }]).jpeg({ quality: 85 }).toBuffer();
      return { image, hits: usable.map((u) => u.hit) };
    },
    async shortlist(line, script, sheet) {
      const r = await look(shortlistPrompt(line, script), sheet.image);
      return parsePicks(r, sheet.hits);
    },
    download,
    async moment(line, script, isHook, file, hit, seconds) {
      const starts = momentStarts(hit.duration, seconds);
      const options = momentOptions(starts);
      const { w, h, gap } = TILE;
      const samplePoints = isHook ? [0.1, 0.5, 0.85] : [0.1, 0.85];
      const slotW = w * samplePoints.length;
      const width = starts.length * (slotW + gap);
      const height = CROPS.length * (h + gap);
      const tiles = [];
      for (const [c, start] of starts.entries()) {
        for (const [half, at] of samplePoints.entries()) {
          let img;
          try { img = frameAt(file, start + seconds * at); } catch { continue; }
          const meta = await sharp(img).metadata();
          const cropW = Math.round(Math.min(meta.width, meta.height * 9 / 16));
          for (const [row, focus] of CROPS.entries()) {
            const sx = Math.round(Math.min(Math.max(meta.width * focus - cropW / 2, 0), meta.width - cropW));
            tiles.push({
              input: await sharp(img).extract({ left: sx, top: 0, width: cropW, height: meta.height }).resize(w, h, { fit: 'fill' }).jpeg().toBuffer(),
              left: c * (slotW + gap) + half * w, top: row * (h + gap),
            });
          }
        }
      }
      if (!tiles.length) return null;
      const labels = options.map((o, i) => ({ x: o.c * (slotW + gap), y: o.row * (h + gap), n: i + 1 }));
      const image = await sharp({ create: { width, height, channels: 3, background: '#FF00FF' } })
        .composite([...tiles, { input: labelSvg(width, height, labels, fontsCss, 24), left: 0, top: 0 }]).jpeg({ quality: 88 }).toBuffer();
      const r = await look(momentPrompt(line, script, isHook), image);
      const o = options[Number(r?.pick) - 1];
      if (!o) {
        // no valid pick: the model judged that no option fits (score 0, never used); its words are kept for the log
        return r ? { start: options[0]?.start ?? 0, focusX: 0.5, score: 0, shows: `no option fits${r.shows ? `: ${String(r.shows).slice(0, 100)}` : ''}` } : null;
      }
      return { start: o.start, focusX: o.focusX, score: Number(r.score) || 0, shows: String(r.shows || '').slice(0, 120) };
    },
    async suggest(line, tried) {
      budget.text = (budget.text || 0) + 1;
      const r = await askText(suggestPrompt(line, tried));
      return Array.isArray(r?.queries) ? r.queries.map(String) : [];
    },
  };
}

// The free tier allows 20 requests a day per flash model (12-10: two dry runs
// used them all up on Everstoke's key). Flash-lite has its own, larger daily
// allowance and judged the 12-09 dry-run clips like the flash models did
// (right clips 8/8/8, wrong ones 2/0/2), so it goes first; the flash models
// are the backup.
// Best -> Fast Lite -> Legacy Flash: strongest live multimodal Flash first,
// followed by sub-second Flash-Lite fallbacks before slower legacy models.
export const LINE_VISION_MODELS = [
  'gemini-3-flash-preview',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-3.7-flash',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
];

/**
 * Gemini vision JSON with the channel's key. A model that answers 429 twice is
 * out of quota and is not asked again in this run; when every model is out,
 * budget.down is set and every later look returns null at once (the picker
 * then goes straight to the fallback, with no waits and no searches).
 * A short wait + one more round when a request failed for another passing
 * reason (5xx, timeout). Counts HTTP requests in budget.requests.
 */
export function makeAskVision({ geminiJson, models = LINE_VISION_MODELS, budget, waitMs = 20000, spacingMs = 3000, log = console.log }) {
  let last = 0;
  const strikes = new Map();
  const live = () => models.filter((m) => (strikes.get(m) || 0) < 2);
  return async (prompt, images) => {
    for (let round = 0; round < 2; round++) {
      const use = live();
      if (!use.length) {
        if (!budget.down) {
          budget.down = 'every vision model is out of quota (HTTP 429)';
          log(`  [broll] vision check unavailable: ${budget.down} — remaining lines use the fallback`);
        }
        return null;
      }
      // a few seconds between looks: bursts hit the free tier's per-minute limit
      const gap = last + spacingMs - Date.now();
      if (gap > 0) await new Promise((res) => setTimeout(res, gap));
      last = Date.now();
      const r = await geminiJson(prompt, { images, models: use, temperature: 0.1, onRequest: () => { budget.requests = (budget.requests || 0) + 1; } });
      for (const e of r.errors || []) {
        const m = /^([\w.-]+):\s*(?:HTTP 429|.*(?:timed out|abort))/i.exec(e);
        if (m) strikes.set(m[1], (strikes.get(m[1]) || 0) + 1);
      }
      if (r.ok) {
        strikes.set(r.model, 0);
        return r.parsed;
      }
      const passing = r.errors.some((e) => / 5\d\d|timeout|aborted/i.test(e));
      if (!passing && !r.errors.some((e) => / 429/.test(e))) { log(`  [broll] vision check failed: ${r.errors.join('; ').slice(0, 160)}`); return null; }
      if (round === 0 && live().length) await new Promise((res) => setTimeout(res, passing ? waitMs : 0));
    }
    if (!live().length && !budget.down) {
      budget.down = 'every vision model is out of quota (HTTP 429)';
      log(`  [broll] vision check unavailable: ${budget.down} — remaining lines use the fallback`);
      return null;
    }
    log('  [broll] vision check unavailable this time — line falls back');
    return null;
  };
}
