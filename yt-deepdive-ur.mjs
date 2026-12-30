// Urdu documentary episode (12-06, owner go) — the weekly long-form video for
// channels whose kit sets language 'ur' (first: ankahi-tareekh, Sundays).
// channel-pipeline.mjs runs this file instead of yt-deepdive.mjs for those
// channels; the English episode engine is untouched.
//
//   node yt-deepdive-ur.mjs <slug> [--force] [--no-upload] [--out=<dir>]
//
// One true story in 6 chapters (~7-8 min), 1920x1080:
//   script   Gemini draft -> strict Gemini review (fix or reject), like the Shorts
//   voice    the channel's Gemini voice, 6 requests (intro and outro share the
//            first and last chapter's request: the free tier allows ~10 a day)
//   footage  16:9 history waterfall (Stock video -> Museum Art -> Cloudflare AI
//            oil painting), per scene from script, zero repeats and no legacy library
//   screen   Urdu (Nastaliq) word-by-word yellow highlight captions (Sharp/Pango)
//            + right-aligned chapter titles and intro headings drawn by libass
//   upload   private + publishAt at the kit's longSlot, Urdu language, the
//            altered/synthetic flag only for aiDisclosure kits (Ankahi: off, owner 12-06)
// --no-upload renders only (no state, no upload); --out copies the video,
// thumbnail and script there.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { google } from 'googleapis';
import { loadEnv } from './lib/env.mjs';
import { notifyScheduled } from './lib/slack.mjs';
loadEnv();
import { applyChannelKeys } from './lib/channel-keys.mjs';
import { wrapYouTubeClient } from './lib/usage-ledger.mjs';
import { peekTopicOverride, consumeTopicOverride, buildDocOverridePrompt } from './lib/topic-override.mjs';
import {
  recentUploadTitles,
  recentDocTitles,
  mergeHistoryTitles,
  recentUploadSubjectTags,
  extractCoveredSubjects,
  extractAvoidSubjects,
  buildSubjectEntry,
  appendSubjectHistory,
  findDup,
} from './lib/dup-gate.mjs';

const slug = process.argv[2];
const FORCE = process.argv.includes('--force');
const THUMB_ONLY = process.argv.includes('--thumb-only');
const UPLOAD_SAVED = !THUMB_ONLY && process.argv.includes('--upload-saved');
const NO_UPLOAD = THUMB_ONLY || (!UPLOAD_SAVED && ['--no-upload', '--reuse-voice', '--preview'].some((f) => process.argv.includes(f)));
const OUT_DIR = (process.argv.find((a) => a.startsWith('--out=')) || '').slice(6);
// local re-render without new AI calls: reuse the script and voice of the last
// run (demos/deepdive-<slug>/voice.json + voice-*.wav). Implies --no-upload.
// --preview: one still per segment (intro, chapters, end card) from the saved
// script and voice, through the same overlays and captions as the video;
// written to --out (default the work folder). No AI calls, no video.
const PREVIEW = process.argv.includes('--preview');
const REUSE = process.argv.includes('--reuse-voice') || PREVIEW;
// the channel's own Gemini key (GEMINI_API_KEY_<SLUG>) before any engine module loads
applyChannelKeys(slug);
if (slug && !process.env.YT_CHANNEL_SLUG) process.env.YT_CHANNEL_SLUG = slug;

const { resolveBrand } = await import('./lib/brand-resolve.mjs');
const { loadAllStates, saveChannelState } = await import('./lib/state.mjs');
const { isDocDay, docDaysOf, nextDocSlot } = await import('./lib/doc-days.mjs');
const { resolveBinary } = await import('./lib/ffmpeg.mjs');
const { geminiJson, DEFAULT_URDU_MODELS } = await import('./lib/gemini-text.mjs');
const {
  buildUrduDocPrompt, buildUrduDocReviewPrompt, validUrduEpisode, validUrduDocReview, normalizeUrduEpisode,
  docSections, docTakes, buildUrduDocMeta, URDU_DOC_TAGLINE, urduChapterLabel, urduThumbLines, urduDocThumbSpec, toLatinDigits, introFirstSentenceEnd,
  buildUrduDocDemandQueries, parseIsoDurationSec, pickUrduDocSeed,
} = await import('./lib/urdu-doc.mjs');
const { historyDocShots } = await import('./lib/history-footage.mjs');
const { writeUrduHighlightOverlay, renderUrduKeywordThumb, DEFAULT_URDU_HIGHLIGHT } = await import('./lib/urdu-captions.mjs');
const { narrateGeminiStory, buildAssCaptions } = await import('./youtube-engine.mjs');
const { frameSplit, segmentArgs, finishAudio } = await import('./lib/doc-format.mjs');
const { EMBEDDED_FONTS_CSS } = await import('./typography-poster-engine.mjs');
const { pickApprovedTrack } = await import('./music-engine.mjs');
const { OFF_NICHE_TAG_RE } = await import('./lib/niche-guard.mjs');
const { nextCounter } = await import('./lib/quota-ledger.mjs');

const FF = resolveBinary('ffmpeg');
const FP = resolveBinary('ffprobe');
const log = (m) => console.log(`[long-ur] ${m}`);
const today = () => new Date().toISOString().slice(0, 10);

const b = resolveBrand(slug);
if (!b) { console.error('unknown slug:', slug); process.exit(1); }
if (b.language !== 'ur') { console.error(`[long-ur] ${slug} is not an Urdu channel — use yt-deepdive.mjs`); process.exit(1); }

// ---------- gates (same as the English episode) ----------
const state = loadAllStates();
if ((state[slug]?.pausedUntil || '') >= today() && !THUMB_ONLY) { log(`${slug} paused until ${state[slug].pausedUntil} — episode skipped`); process.exit(0); }
if (!isDocDay(b) && !FORCE && !UPLOAD_SAVED && !THUMB_ONLY) {
  log(`doc days ${docDaysOf(b).join('/') || '(none)'} — today is not one, episode skipped`);
  process.exit(0);
}
if ((state[slug]?.deepdiveDate || '') >= today() && !FORCE && !NO_UPLOAD) {
  log(`episode already scheduled through ${state[slug].deepdiveDate} — skipped (--force to override)`);
  process.exit(0);
}

function sh(args, timeout = 900000) {
  try {
    execFileSync(FF, args, { stdio: ['ignore', 'ignore', 'pipe'], timeout });
  } catch (e) {
    console.error('[long-ur] FFMPEG FAILED: ' + args.join(' ').slice(0, 400));
    console.error('[long-ur] stderr: ' + String(e.stderr || e.message).slice(-600));
    throw e;
  }
}
const probeDur = (f) => parseFloat(execFileSync(FP, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f], { encoding: 'utf8' }).trim());
const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
// "#C9A227" -> ASS "&H0027A2C9" (libass colours are BGR)
const assColor = (hex) => { const h = String(hex || '#FFFFFF').replace('#', '').padEnd(6, 'F'); return `&H00${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase(); };

function channelAuth() {
  const raw = process.env[`YT_TOKEN_${slug.toUpperCase().replace(/-/g, '_')}`] || fs.readFileSync(`yt-mcp/channels/${slug}/token.json`, 'utf8');
  const a = new google.auth.OAuth2(process.env.YOUTUBE_CLIENT_ID || '', process.env.YOUTUBE_CLIENT_SECRET || '');
  a.setCredentials({ refresh_token: JSON.parse(raw).refresh_token });
  return a;
}

const work = `demos/deepdive-${slug}`;
let seed = null;
let ep = null;
let review = null;
let meta = null;
let total = 0;
let final = path.join(work, 'episode.mp4');
let thumb = null;
let overrideText = null;
const DOC_HIGHLIGHT_HEX = /^#[0-9a-f]{6}$/i.test(String(b.headingColor || '').trim())
  ? String(b.headingColor).trim()
  : DEFAULT_URDU_HIGHLIGHT;

// The thumbnail: balanced Urdu title rendered via Sharp/Pango RTL with a crisp
// Roman/English hook badge at top so both PK Urdu and IN/Roman viewers read it.
async function renderUrduThumb(frameFile, title, keywords = [], thumbHeadline = '') {
  const out = path.join(work, 'thumb.jpg');
  const buf = await renderUrduKeywordThumb(
    frameFile,
    urduDocThumbSpec(title, keywords, { thumbHeadline }),
    { highlight: DOC_HIGHLIGHT_HEX },
  );
  fs.writeFileSync(out, buf);
  return buf;
}

if (THUMB_ONLY) {
  const saved = JSON.parse(fs.readFileSync(path.join(work, 'episode-meta.json'), 'utf8'));
  const savedEp = saved?.ep || {};
  const frameFile = path.join(work, 'frame.jpg');
  if (!fs.existsSync(frameFile)) { log(`missing frame image: ${frameFile}`); process.exit(1); }
  const buf = await renderUrduThumb(frameFile, savedEp.titleUr || savedEp.title, savedEp.thumbKeywordsUr, savedEp.thumbHeadline);
  if (OUT_DIR) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(path.join(OUT_DIR, `${slug}-thumb-test.jpg`), buf);
  }
  log(`✅ thumbnail regenerated: ${path.join(work, 'thumb.jpg')} (${Math.round(buf.length / 1024)} KB)`);
  process.exit(0);
}

if (UPLOAD_SAVED) {
  const saved = JSON.parse(fs.readFileSync(path.join(work, 'episode-meta.json'), 'utf8'));
  ({ meta, ep } = saved);
  seed = saved.seed ? { title: saved.seed } : null;
  overrideText = saved.overrideText || null;
  total = Number(saved.total) || 0;
  if (!fs.existsSync(final)) { log(`missing rendered video: ${final}`); process.exit(1); }
  const savedThumb = path.join(work, 'thumb.jpg');
  if (fs.existsSync(savedThumb)) thumb = fs.readFileSync(savedThumb);
  log(`uploading saved render: "${meta.title}"`);
} else {
let sections;
let voiced;
let segAudio;
if (REUSE) {
  const cache = JSON.parse(fs.readFileSync(path.join(work, 'voice.json'), 'utf8'));
  ({ ep, review } = cache);
  seed = cache.seed ? { title: cache.seed } : null;
  sections = docSections(ep);
  voiced = cache.words.map((words) => ({ words }));
  segAudio = sections.map((s) => path.join(work, `voice-${s.key}.wav`));
  log(`reusing the script and voice of the last run: "${ep.title}"`);
} else {
  // ---------- topic: documentary-demand lookup (never pollutes Shorts trend cache) ----------
  const usedLong = Array.isArray(state[slug]?.usedLongSeeds) ? state[slug].usedLongSeeds : [];
  const storedDocTitles = Array.isArray(state[slug]?.docTitleHistory) ? state[slug].docTitleHistory : [];
  const storedTitleHistory = (state[slug]?.titleHistory || []).map((t) => t.t || t).filter(Boolean);
  const subjectHistory = Array.isArray(state[slug]?.subjectHistory) ? state[slug].subjectHistory : [];
  let recentTitles = mergeHistoryTitles([], [...storedDocTitles, ...storedTitleHistory, ...subjectHistory], { max: 60 });
  let liveSubjectTags = [];
  seed = null;
  let themeLine = 'Choose the single most compelling, in-demand, well-documented story in the niche for this week\'s episode.';
  const topicOverride = await peekTopicOverride(slug);
  if (topicOverride) {
    overrideText = topicOverride.text;
    themeLine = buildDocOverridePrompt(topicOverride.text, { label: b.label, language: 'ur' });
    log(`using topic override: "${topicOverride.text}"`);
  }
  try {
    const ytRead = wrapYouTubeClient(google.youtube({ version: 'v3', auth: channelAuth() }), slug);
    const [liveDocTitles, liveUploads, liveTags] = await Promise.all([
      recentDocTitles(ytRead, { fallback: [] }),
      recentUploadTitles(ytRead, { fallback: [] }),
      recentUploadSubjectTags(ytRead, { brandTags: b.tags || [] }),
    ]);
    recentTitles = mergeHistoryTitles([...liveDocTitles, ...liveUploads], [...storedDocTitles, ...storedTitleHistory, ...subjectHistory], { max: 60 });
    liveSubjectTags = liveTags;
    if (!overrideText) {
      const daySlot = Math.floor(Date.now() / 86400000);
      const queries = buildUrduDocDemandQueries(b, daySlot).slice(0, 4);
      const after = new Date(Date.now() - 120 * 86400000).toISOString();
      const idSet = new Set();
      for (const q of queries) {
        const s = await ytRead.search.list({
          part: 'snippet', q, order: 'viewCount', publishedAfter: after,
          maxResults: 10, type: 'video',
          ...(b.trendRegion ? { regionCode: b.trendRegion } : {}),
          ...(b.trendLanguage ? { relevanceLanguage: b.trendLanguage } : {}),
        });
        for (const item of s.data.items || []) if (item.id?.videoId) idSet.add(item.id.videoId);
      }
      if (idSet.size) {
        const ids = [...idSet].slice(0, 30);
        const vids = await ytRead.videos.list({ part: ['snippet', 'statistics', 'contentDetails'], id: ids });
        const candidates = (vids.data.items || []).map((v) => ({
          videoId: v.id,
          title: v.snippet?.title || '',
          channel: v.snippet?.channelTitle || '',
          views: Number(v.statistics?.viewCount || 0),
          durationSec: parseIsoDurationSec(v.contentDetails?.duration),
        }));
        seed = pickUrduDocSeed(candidates, { usedLong, recentTitles });
      }
      if (seed) themeLine = `This week's subject direction comes from a high-demand documentary performing well in the niche: "${seed.title}". Use it only as inspiration: tell your own deeper, true story on that historical conflict/empire/ruler (or a closely linked dramatic turning point). Never copy its title or wording, and never mention it.`;
      log(`topic seed: ${seed ? `"${seed.title}" (${seed.views} views, ${seed.durationSec}s)` : '(none eligible — the model picks an in-demand pillar story)'}`);
    }
  } catch (e) {
    if (!overrideText) log(`topic demand lookup failed (${String(e?.message || e).slice(0, 80)}) — the model picks an in-demand pillar story`);
  }
  const avoid = [
    ...usedLong.slice(-10),
    ...recentTitles.slice(0, 15),
  ].filter(Boolean);
  const avoidSubjects = overrideText ? [] : [
    ...extractAvoidSubjects({ subjectHistory, limit: 10 }),
    ...extractCoveredSubjects({ titles: recentTitles.slice(0, 15), subjectHistory, extraTags: liveSubjectTags, brandTags: b.tags || [], limit: 16 }),
  ];

  // ---------- script: draft -> strict review ----------
  const models = Array.isArray(b.scriptModels) && b.scriptModels.length ? b.scriptModels : DEFAULT_URDU_MODELS;
  for (let draftNo = 1; draftNo <= 2 && !ep; draftNo++) {
    const draft = await geminiJson(buildUrduDocPrompt({ brand: b, themeLine, avoid, avoidSubjects }), { models, accept: validUrduEpisode, temperature: 0.8, timeoutMs: 240000 });
    if (!draft.ok) { log(`draft ${draftNo} failed: ${draft.errors.join('; ')}`); continue; }
    const rv = await geminiJson(buildUrduDocReviewPrompt(draft.parsed), { models, accept: validUrduDocReview, temperature: 0.2, timeoutMs: 240000 });
    if (!rv.ok) { log(`review unavailable: ${rv.errors.join('; ')} — not publishing an unreviewed episode`); break; }
    if (rv.parsed.issues?.length) log(`review (${rv.parsed.verdict}): ${rv.parsed.issues.join(' | ')}`);
    if (rv.parsed.verdict === 'reject') { log(`draft ${draftNo} rejected by review`); continue; }
    ep = normalizeUrduEpisode({ religious: draft.parsed.religious, ...rv.parsed.script });
    review = { verdict: rv.parsed.verdict, issues: rv.parsed.issues || [], draftModel: draft.model, reviewModel: rv.model };
  }
  if (!ep) { log('no publishable script — episode skipped (the next doc day tries again)'); process.exit(1); }
  log(`script OK: "${ep.title}" (${review.draftModel}, review ${review.reviewModel}: ${review.verdict}), religious=${ep.religious}`);
  if (ep.facts.length) log(`facts to check: ${ep.facts.join(' | ')}`);

  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });

  // ---------- voice: 6 Gemini requests, cut into sections at the pauses ----------
  sections = docSections(ep);
  voiced = new Array(sections.length);
  for (const [k, take] of docTakes(sections.length).entries()) {
    const parts = await narrateGeminiStory(take.map((i) => ({ text: sections[i].text, cap: sections[i].text, yearDigits: sections[i].roman })), `doc-${slug}-t${k}`, b);
    take.forEach((i, j) => { voiced[i] = parts[j]; });
    log(`voice take ${k + 1}: sections ${take.map((i) => sections[i].key).join('+')} (${parts.map((p) => p.duration.toFixed(0) + 's').join(' + ')})`);
  }
  // a breath after each part (the cut lands in a pause, so the voice never clips)
  const PAD = (i) => (i === 0 ? 0.5 : i === sections.length - 1 ? 2.0 : 0.9);
  segAudio = voiced.map((v, i) => {
    const out = path.join(work, `voice-${sections[i].key}.wav`);
    sh(['-y', '-i', v.file, '-af', `apad=pad_dur=${PAD(i)}`, '-ar', '44100', '-ac', '2', out]);
    fs.rmSync(v.file, { force: true });
    return out;
  });
  fs.writeFileSync(path.join(work, 'voice.json'), JSON.stringify({ ep, review, seed: seed?.title || null, words: voiced.map((v) => v.words) }));
}
const durs = segAudio.map((f) => probeDur(f));

// ---------- footage: 16:9 scene-matched waterfall (Stock -> Museum Art -> Cloudflare AI, zero repeats) ----------
const clipSegs = sections.length - 1; // the end card has no footage
const visualRun = await historyDocShots({
  slug,
  ep,
  durs: durs.slice(0, clipSegs),
  workDir: work,
  fontsCss: EMBEDDED_FONTS_CSS,
  preview: PREVIEW,
  noUpload: NO_UPLOAD,
});
const segClips = visualRun.segClips;
const got = segClips.flat();
if (!got.length) { log('no documentary visuals generated — episode skipped'); process.exit(1); }

// ---------- screens ----------
const gold = assColor(b.accent || '#C9A227');
// the Shorts' heading yellow (youtube-engine ASS_YELLOW): chapter titles and the
// thumbnail's last line, so a title never reads as a caption (owner, 12-06)
const ASS_YELLOW = '&H3DD9FF&';
const ASS_WHITE_TEXT = '&HFFFFFF&';
const transparent = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"><defs><style>${EMBEDDED_FONTS_CSS}</style>
  <linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="0.3" stop-color="#000" stop-opacity="0.78"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient>
  <linearGradient id="foot" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.7"/></linearGradient></defs>
  <rect x="0" y="560" width="1920" height="520" fill="url(#foot)"/>${inner}</svg>`;
// the band carries only the channel name in English (left); its Urdu text is
// drawn by libass on the right (the SVG renderer has no Urdu font)
const band = () => `<rect x="0" y="890" width="1920" height="190" fill="#000" fill-opacity="0.6"/><rect x="0" y="890" width="14" height="190" fill="${b.accent}"/>
  <text x="70" y="996" font-family="Oswald" font-weight="600" font-size="30" letter-spacing="8" fill="${b.accent}">${esc(b.label.toUpperCase())}</text>`;
async function png(svg, name) { const f = path.join(work, name); await sharp(Buffer.from(svg)).png().toFile(f); return f; }

const introOverlay = await png(transparent(band()), 'ov-intro.png');
const chapterOverlay = (n) => png(transparent(band()), `ov-${n}.png`);
const endCard = await png(`<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"><defs><style>${EMBEDDED_FONTS_CSS}</style>
  <linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${b.bg}"/><stop offset="1" stop-color="#000"/></linearGradient>
  <radialGradient id="glow" cx="50%" cy="35%" r="70%"><stop offset="0%" stop-color="${b.accent}" stop-opacity="0.22"/><stop offset="100%" stop-color="${b.bg}" stop-opacity="0"/></radialGradient></defs>
  <rect width="1920" height="1080" fill="url(#g)"/><rect width="1920" height="1080" fill="url(#glow)"/>
  <text x="960" y="430" text-anchor="middle" font-family="Oswald" font-weight="500" font-size="120" fill="#FFFFFF">${esc(b.label.toUpperCase())}</text>
  <rect x="810" y="470" width="300" height="5" fill="${b.accent}"/>
</svg>`, 'card-end.png');

const CAP = { urdu: true, w: 1920, h: 1080, y: 790, size: 118 };
async function buildDocCaptions(i, headings = []) {
  const f = path.join(work, `cap-${sections[i].key}.ass`).replace(/\\/g, '/');
  const words = voiced[i]?.words || [];
  const capOverlay = words.length
    ? await writeUrduHighlightOverlay(words, {
        dur: durs[i],
        buildDir: work,
        tag: `doc-${sections[i].key}`,
        width: 1920,
        height: 260,
        centerY: 755,
        fontSize: 64,
        outline: 7,
        highlight: DOC_HIGHLIGHT_HEX,
      }).catch(() => null)
    : null;
  fs.writeFileSync(f, buildAssCaptions(capOverlay ? [] : words, { ...CAP, headings, dur: durs[i] }), 'utf8');
  return { assFile: f, capOverlay };
}

// Thumbnail logic defined above (renderUrduThumb) so --thumb-only can reuse it without TDZ.

const PREVIEW_DIR = OUT_DIR || work;
// one frame 2.5s into a segment: the clip (or the end card) + overlay + captions
function previewStill(clipFile, overlayPng, { assFile, capOverlay }, key) {
  const ass = path.relative(process.cwd(), assFile).replace(/\\/g, '/');
  fs.mkdirSync(PREVIEW_DIR, { recursive: true });
  const out = path.join(PREVIEW_DIR, `${slug}-doc-preview-${key}.jpg`);
  const capPng = capOverlay?.steps?.find((s) => s.activeIdx >= 0 && s.end >= 2.5)?.file
    || capOverlay?.steps?.find((s) => s.activeIdx >= 0)?.file
    || null;
  const inputs = clipFile
    ? ['-ss', '1', '-i', clipFile, '-i', overlayPng, ...(capPng ? ['-i', capPng] : [])]
    : ['-loop', '1', '-i', overlayPng, ...(capPng ? ['-i', capPng] : [])];
  const bg = clipFile
    ? '[0:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,setpts=PTS-STARTPTS+2.5/TB[bg];[bg][1:v]overlay=0:0'
    : '[0:v]scale=1920:1080,setpts=PTS-STARTPTS+2.5/TB';
  const capIdx = clipFile ? 2 : 1;
  const filter = capPng
    ? `${bg},ass=${ass}:fontsdir=image-tools/fonts[va];[va][${capIdx}:v]overlay=0:${capOverlay.y}:format=auto[v]`
    : `${bg},ass=${ass}:fontsdir=image-tools/fonts[v]`;
  sh(['-y', ...inputs, '-filter_complex', filter, '-map', '[v]', '-frames:v', '1', '-q:v', '3', out]);
  log(`preview: ${out}`);
}
const segs = [];
for (let i = 0; i < clipSegs; i++) {
  const clips = segClips[i];
  const weights = clips.map((c) => Math.max(8, c.seconds || c.duration || 14));
  const frames = frameSplit(durs[i], 30, weights);
  const isIntro = i === 0;
  // Urdu on the right of the band: the tagline (intro), or "باب 1" over the chapter title
  const introTitleLines = isIntro && ep.titleUr ? urduThumbLines(toLatinDigits(ep.titleUr)) : [];
  const introMaxLen = Math.max(1, ...introTitleLines.map((l) => l.length));
  const introSize = Math.min(introTitleLines.length === 1 ? 240 : introTitleLines.length === 2 ? 210 : 185, Math.floor(6200 / introMaxLen));
  const introGap = Math.round(introSize * 0.82);
  const introTop = 335 - ((introTitleLines.length - 1) * introGap) / 2;
  const introTitleEnd = isIntro ? introFirstSentenceEnd(voiced[0]?.words, durs[0]) : 0;
  const head = isIntro
    ? [
      ...introTitleLines.map((text, k) => ({
        text,
        y: Math.round(introTop + k * introGap),
        size: introSize,
        outline: Math.max(8, Math.round(introSize / 12)),
        shadow: 6,
        color: k === introTitleLines.length - 1 ? ASS_YELLOW : ASS_WHITE_TEXT,
        start: 0,
        end: introTitleEnd,
        fadeOut: 350,
        pop: true,
      })),
      { text: URDU_DOC_TAGLINE, x: 1860, y: 985, size: 104, color: gold, align: 'right' },
    ]
    : [
      { text: urduChapterLabel(i), x: 1860, y: 930, size: 78, color: ASS_WHITE_TEXT, align: 'right' },
      ...(sections[i].titleUr ? [{ text: toLatinDigits(sections[i].titleUr), x: 1860, y: 1022, size: 116, color: ASS_YELLOW, align: 'right', pop: true }] : []),
    ];
  const out = path.join(work, `seg-${String(i).padStart(2, '0')}.mp4`);
  const capBuilt = await buildDocCaptions(i, head);
  if (PREVIEW) { previewStill(clips[0].file, isIntro ? introOverlay : await chapterOverlay(i), capBuilt, sections[i].key); continue; }
  sh(segmentArgs({
    clips: clips.map((c, k) => ({ file: c.file, frames: frames[k] })),
    audio: segAudio[i],
    overlay: isIntro ? introOverlay : await chapterOverlay(i),
    assFile: path.relative(process.cwd(), capBuilt.assFile).replace(/\\/g, '/'),
    capOverlay: capBuilt.capOverlay,
    outFile: out,
    dur: durs[i],
  }));
  segs.push(out);
  log(`segment ${sections[i].key}: ${durs[i].toFixed(0)}s, ${clips.length} scenes (${clips.map((c) => c.id).join(', ')})`);
}
const endIdx = sections.length - 1;
const endSeg = path.join(work, 'seg-end.mp4');
const endBuilt = await buildDocCaptions(endIdx, [{ text: URDU_DOC_TAGLINE, y: 240, size: 112, color: gold }]);
const endAss = path.relative(process.cwd(), endBuilt.assFile).replace(/\\/g, '/');
if (PREVIEW) {
  previewStill(null, endCard, endBuilt, 'end');
  log(`preview stills written to ${PREVIEW_DIR}`);
  process.exit(0);
}
const endFilter = endBuilt.capOverlay
  ? `[0:v]scale=1920:1080,fps=30,format=yuv420p,ass=${endAss}:fontsdir=image-tools/fonts[va];[va][2:v]overlay=0:${endBuilt.capOverlay.y}:format=auto:eof_action=pass,fade=t=in:st=0:d=0.5[v]`
  : `[0:v]scale=1920:1080,fps=30,format=yuv420p,ass=${endAss}:fontsdir=image-tools/fonts,fade=t=in:st=0:d=0.5[v]`;
sh(['-y', '-loop', '1', '-i', endCard, '-i', segAudio[endIdx],
  ...(endBuilt.capOverlay ? ['-f', 'concat', '-safe', '0', '-i', endBuilt.capOverlay.file] : []),
  '-filter_complex', endFilter,
  '-map', '[v]', '-map', '1:a', '-t', String(durs[endIdx]), '-r', '30', '-fps_mode', 'cfr',
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2',
  '-video_track_timescale', '15360', endSeg]);
segs.push(endSeg);

const joined = path.join(work, 'joined.mp4');
sh(['-y', ...segs.flatMap((s) => ['-i', s]),
  '-filter_complex', `${segs.map((_, i) => `[${i}:v][${i}:a]`).join('')}concat=n=${segs.length}:v=1:a=1[v][a]`,
  '-map', '[v]', '-map', '[a]', '-r', '30', '-fps_mode', 'cfr',
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2',
  '-video_track_timescale', '15360', joined]);
let music = null;
try {
  const pool = JSON.parse(fs.readFileSync('yt-brands/approved-music.json', 'utf8'));
  music = await pickApprovedTrack(pool[slug] || []);
} catch { /* no music bed */ }
const final = path.join(work, 'episode.mp4');
finishAudio(FF, joined, final, music, { log });
const totalSec = durs.reduce((a, d) => a + d, 0);
total = totalSec;
log(`✅ episode rendered: ${final} (${(total / 60).toFixed(1)} min)${music ? `, music "${music.title || music.credit || ''}"` : ''}`);

// thumbnail: the short headline over a clean frame of the opening clip
const frameFile = path.join(work, 'frame.jpg');
let haveFrame = false;
for (const off of [2, 1, 0]) {
  try { sh(['-y', '-v', 'error', '-ss', String(off), '-i', got[0].file, '-frames:v', '1', frameFile]); haveFrame = fs.statSync(frameFile).size > 0; } catch { haveFrame = false; }
  if (haveFrame) break;
}
if (!haveFrame && got[1]) sh(['-y', '-v', 'error', '-ss', '1', '-i', got[1].file, '-frames:v', '1', frameFile]);
thumb = await renderUrduThumb(frameFile, ep.titleUr || ep.chapters[0].titleUr, ep.thumbKeywordsUr, ep.thumbHeadline);

// chapter start times for the description (intro first)
const chapterStarts = [];
let t = durs[0];
for (let i = 1; i <= ep.chapters.length; i++) { chapterStarts.push(t); t += durs[i]; }
const prevDoc = state[slug]?.deepdiveVideo?.videoId || '';
meta = buildUrduDocMeta({ brand: b, ep, chapterStarts: [0, ...chapterStarts.slice(1)], musicCredit: music?.credit || '', prevVideoId: prevDoc, storyTagFilter: (x) => !OFF_NICHE_TAG_RE.test(x) });
fs.writeFileSync(path.join(work, 'episode-meta.json'), JSON.stringify({ meta, seed: seed?.title || null, overrideText, total, ep }, null, 2));

for (const s of segs) fs.rmSync(s, { force: true });
fs.rmSync(joined, { force: true });

if (NO_UPLOAD) {
  if (OUT_DIR) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const base = path.join(OUT_DIR, `${slug}-doc-test-${today()}`);
    fs.copyFileSync(final, `${base}.mp4`);
    fs.writeFileSync(`${base}-thumb.jpg`, thumb);
    fs.writeFileSync(`${base}.json`, JSON.stringify({ meta, review, seed: seed?.title || null, minutes: +(total / 60).toFixed(1), clips: got.map((c) => c.id), music: music?.credit || null, script: ep }, null, 2));
    log(`test copy: ${base}.mp4 (+ -thumb.jpg, .json)`);
  }
  log('--no-upload: nothing uploaded, state unchanged');
  process.exit(0);
}
}

// ---------- upload, scheduled ----------
const yt = wrapYouTubeClient(google.youtube({ version: 'v3', auth: channelAuth() }), slug);
const preUploadTitles = mergeHistoryTitles(
  await recentUploadTitles(yt, { fallback: [] }),
  [...(state[slug]?.docTitleHistory || []), ...(state[slug]?.titleHistory || []), ...(state[slug]?.subjectHistory || [])],
  { max: 60 },
);
const dup = findDup(meta.title, preUploadTitles);
if (dup) { log(`GATE: duplicate title "${meta.title}" ≈ "${dup}" — upload skipped`); process.exit(0); }
const publishAt = nextDocSlot(b);
const res = await yt.videos.insert({
  part: ['snippet', 'status'],
  requestBody: {
    snippet: { title: meta.title, description: meta.description, tags: meta.tags, categoryId: '27', defaultLanguage: 'ur', defaultAudioLanguage: 'ur' },
    status: { privacyStatus: 'private', publishAt, selfDeclaredMadeForKids: false, ...(b.aiDisclosure ? { containsSyntheticMedia: true } : {}) },
  },
  media: { body: Readable.from(fs.readFileSync(final)) },
});
if (thumb) await yt.thumbnails.set({ videoId: res.data.id, media: { body: Readable.from(thumb) } }).catch((e) => log(`thumbnail not set: ${String(e?.message || e).slice(0, 80)}`));

const st = loadAllStates();
st[slug] = st[slug] || {};
st[slug].deepdiveDate = publishAt.slice(0, 10);
if (seed) st[slug].usedLongSeeds = [...(st[slug].usedLongSeeds || []), seed.title].slice(-40);
if (overrideText) st[slug].todayTopic = { at: today(), topic: overrideText };
st[slug].usedLongSeeds = [...(st[slug].usedLongSeeds || []), ep.title].slice(-40);
// posted by first-comments.mjs once the video is public
st[slug].deepdiveVideo = { videoId: res.data.id, publishAt, title: meta.title, comment: ep.pinnedComment || b.firstComment || '' };
st[slug].docTitleHistory = mergeHistoryTitles([meta.title], st[slug].docTitleHistory || [], { max: 30 });
st[slug].subjectHistory = appendSubjectHistory(st[slug].subjectHistory, [buildSubjectEntry({ title: meta.title, script: ep, publishAt, isDoc: true })]);
st[slug].uploadsToday = nextCounter(st[slug].uploadsToday);
saveChannelState(slug, st[slug]);
if (overrideText) {
  const cleared = await consumeTopicOverride(slug, overrideText);
  log(`[override] ${cleared ? 'consumed' : 'kept (changed/cleared meanwhile)'}: "${overrideText}"`);
}
// 12-10: Slack "scheduled" notice (no-op without SLACK_WEBHOOK_URL, never throws)
await notifyScheduled({ slug, name: b.label, kind: 'Documentary', title: meta.title, videoId: res.data.id, publishAt });
log(`✅ ${b.label} EPISODE scheduled: https://youtube.com/watch?v=${res.data.id} → public ${publishAt} (${(total / 60).toFixed(1)} min)`);
