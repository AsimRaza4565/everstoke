// Quarry Long-form v2 — premium daily episode builder (1920x1080).
// Dedicated long-form script (NOT reel points): cold open + 8 documentary
// chapters + outro. Premium visuals: branded title card, chapter transitions,
// slow cinematic drift on 4K b-roll, lower-thirds, end card, music bed.
// Usage: node yt-deepdive.mjs <slug> [--force]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { Readable } from 'node:stream';
import { google } from 'googleapis';
import { loadAllStates, saveChannelState } from './lib/state.mjs';
import { isDocDay, docDaysOf } from './lib/doc-days.mjs';
import { cuesFromWords, toSrt } from './lib/srt.mjs';
import { buildAssCaptions } from './youtube-engine.mjs';
import { nextCounter } from './lib/quota-ledger.mjs';
import { EMBEDDED_FONTS_CSS } from './typography-poster-engine.mjs';
import { getTopicClip } from './youtube-clips.mjs';
import { pickApprovedTrack } from './music-engine.mjs';
const APPROVED_MUSIC = JSON.parse(fs.readFileSync(new URL('./yt-brands/approved-music.json', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), 'utf8'));
import { renderYouTubeThumbnail, callScriptBrain, wrapTextToLines } from './youtube-engine.mjs';
import {
  cleanIntro, splitBeats, frameSplit, segmentArgs, clipCount, thumbHeadlineFor, balancedLines, fitsNiche, finishAudio, titleOverlaySvg, buildLongPrompt, findDocDup,
} from './lib/doc-format.mjs';
import { OFF_NICHE_TAG_RE } from './lib/niche-guard.mjs';
import { bySlug } from './yt-brands/brands.mjs';
const { recentUploadTitles, recentDocTitles, mergeHistoryTitles, recentUploadSubjectTags, extractCoveredSubjects, extractAvoidSubjects, buildSubjectEntry, appendSubjectHistory } = await import('./lib/dup-gate.mjs');
const { resolveBrand } = await import('./lib/brand-resolve.mjs');

import { resolveBinary } from './lib/ffmpeg.mjs';
import { applyChannelKeys } from './lib/channel-keys.mjs';
import { loadEnv } from './lib/env.mjs';
import { notifyScheduled } from './lib/slack.mjs';
import { wrapYouTubeClient } from './lib/usage-ledger.mjs';
import { peekTopicOverride, consumeTopicOverride, buildDocOverridePrompt } from './lib/topic-override.mjs';
loadEnv();
const FF = resolveBinary('ffmpeg');
const FP = resolveBinary('ffprobe');
const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));



const slug = process.argv[2];
const FORCE = process.argv.includes('--force');
const NO_UPLOAD = process.argv.includes('--no-upload');
const b = (await resolveBrand(slug)) || bySlug[slug];
if (!b) { console.error('unknown slug (no legacy kit and no registry entry):', slug); process.exit(1); }
// 12-06: this engine writes English episodes; Urdu channels use yt-deepdive-ur.mjs
if (b.language === 'ur') { console.error(`[long] ${slug} is an Urdu channel — run yt-deepdive-ur.mjs`); process.exit(1); }
// #102 BYOK: this channel's own provider keys (encrypted yt-mcp/channel-keys.json)
// replace the shared keys so the doc chain burns per-channel quota, not one shared pool.
applyChannelKeys(slug);
if (slug && !process.env.YT_CHANNEL_SLUG) process.env.YT_CHANNEL_SLUG = slug;

// 09-20: per-channel state files are the source of truth (lib/state.mjs)
const loadState = () => loadAllStates();

// ---------- script brain: the capability registry (lib/ai-adapter.mjs) ----------
// #104 Task 6 (AC-P2-10): the hand-coded Gemini -> Groq -> Cloudflare chain is
// GONE — provider order/fallback belongs to routeAndCall('script-gen') now
// (channel routes -> workspace default -> catalog baseline; per-channel vault
// keys and usage_events are the adapter's job). Caller-owned and untouched:
// the LONG_PROMPT contract, validEpisode shape validation, and the 3-walk
// escalation (walk 2+ appends groq's old raw-JSON-only suffix chain-wide).
// Throws on total failure exactly as before — the run exits nonzero and the
// episode is picked up on the next doc day.
function validEpisode(p) {
  return p?.title && Array.isArray(p.chapters) && p.chapters.length >= 5 &&
    p.chapters.every(c => (c.text || '').split(/\s+/).length >= 70) && p.intro && p.outro;
}
async function llmScript(prompt) {
  const res = await callScriptBrain({
    slug,
    jobId: `deepdive:${slug}:${today()}`,
    prompt,
    isValidJson: validEpisode,
    maxAttempts: 3,
    suffix: '\nReply with the raw JSON object ONLY.',
  });
  if (res.ok) {
    console.log(`[long] ${res.provider} script OK (${res.parsed.chapters.length} chapters${res.walk > 1 ? `, attempt ${res.walk}` : ''})`);
    return { ...res.parsed, provider: res.provider };
  }
  console.log(`[long] script brain exhausted (${res.error})`);
  throw new Error('all script providers failed');
}

function sh(args, timeout = 900000) {
  try {
    execFileSync(FF, args, { stdio: ['ignore', 'ignore', 'pipe'], timeout });
  } catch (e) {
    console.error('[long] FFMPEG FAILED: ' + args.join(' ').slice(0, 400));
    console.error('[long] stderr: ' + String(e.stderr || e.message).slice(0, 300));
    throw e;
  }
}
function probeDur(f) { return parseFloat(execFileSync(FP, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f], { encoding: 'utf8' }).trim()); }
const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

function wrapCenter(text, size, maxChars, startY, lineHeight, maxLines) {
  const words = String(text || '').split(/\s+/);
  const lines = []; let cur = '';
  for (const w of words) { if ((cur + ' ' + w).trim().length <= maxChars) cur = (cur + ' ' + w).trim(); else { if (cur) lines.push(cur); cur = w; } }
  if (cur) lines.push(cur);
  return lines.slice(0, maxLines).map((l, i) => `<text x="960" y="${startY + i * lineHeight}" text-anchor="middle" font-family="Oswald" font-weight="700" font-size="${size}" fill="#FFFFFF">${esc(l)}</text>`).join('\n  ');
}

// ---------- premium frames ----------
function frameSvg(inner) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080">
  <defs><style>${EMBEDDED_FONTS_CSS}</style>
    <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${b.bg}"/><stop offset="1" stop-color="#000000"/>
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="40%" r="75%">
      <stop offset="0%" stop-color="${b.accent}" stop-opacity="0.20"/><stop offset="100%" stop-color="${b.bg}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1920" height="1080" fill="url(#g)"/>
  <rect width="1920" height="1080" fill="url(#glow)"/>
  ${inner}
</svg>`;
}
async function introCard(title) {
  const inner = `
  <text x="960" y="360" text-anchor="middle" font-family="Oswald" font-weight="500" font-size="38" letter-spacing="14" fill="${b.accent}">${esc(b.eyebrow)}</text>
  <rect x="810" y="400" width="300" height="6" fill="${b.accent}"/>
  ${wrapCenter(title, 92, 24, 545, 106, 3)}
  <text x="960" y="930" text-anchor="middle" font-family="Oswald" font-weight="400" font-size="32" letter-spacing="6" fill="#FFFFFF" fill-opacity="0.65">${esc(b.label.toUpperCase())} • WEEKLY DOCUMENTARY</text>`;
  const f = `demos/deepdive-${slug}/card-intro.png`;
  await sharp(Buffer.from(frameSvg(inner))).png().toFile(f);
  return f;
}
async function chapterLowerThird(num, title) {
  const inner = `
  <rect x="0" y="872" width="1920" height="208" fill="#000000" fill-opacity="0.58"/>
  <rect x="0" y="872" width="14" height="208" fill="${b.accent}"/>
  <text x="70" y="948" font-family="Oswald" font-weight="600" font-size="30" letter-spacing="8" fill="${b.accent}">CHAPTER ${String(num).padStart(2, '0')} / 08</text>
  <text x="70" y="1028" font-family="Oswald" font-weight="700" font-size="56" fill="#FFFFFF">${esc(String(title).slice(0, 46).toUpperCase())}</text>`;
  // 2026-11-10 FIX: the lower-third MUST render on a transparent canvas.
  // Routing it through frameSvg() painted an opaque full-frame gradient that
  // covered the chapter b-roll completely (the "no content in chapters" bug).
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080">
  <defs><style>${EMBEDDED_FONTS_CSS}</style></defs>
  ${inner}
</svg>`;
  const f = `demos/deepdive-${slug}/lt-${num}.png`;
  await sharp(Buffer.from(svg)).png().toFile(f);
  return f;
}
async function endCard() {
  const inner = `
  <text x="960" y="420" text-anchor="middle" font-family="Oswald" font-weight="500" font-size="36" letter-spacing="12" fill="${b.accent}">WEEKLY DOCUMENTARY</text>
  ${wrapCenter("Subscribe for next Sunday's episode.", 72, 24, 540, 86, 2)}
  <text x="960" y="880" text-anchor="middle" font-family="Oswald" font-weight="700" font-size="52" letter-spacing="6" fill="${b.accent}">${esc(b.label.toUpperCase())}</text>
  <text x="960" y="960" text-anchor="middle" font-family="Oswald" font-weight="400" font-size="30" letter-spacing="4" fill="#FFFFFF" fill-opacity="0.6">${esc(b.handle)} • ${esc(b.kwShort.toUpperCase())}</text>`;
  const f = `demos/deepdive-${slug}/card-end.png`;
  await sharp(Buffer.from(frameSvg(inner))).png().toFile(f);
  return f;
}
// 2026-11-28 COLD OPEN TITLE: transparent overlay for the opening footage —
// the full title, placed high enough to leave room for burned-in captions
// between it and the brand band.
async function introOverlay(title) {
  const svg = titleOverlaySvg({ title, eyebrow: b.eyebrow, accent: b.accent, label: b.label, tagline: b.tagline, fontsCss: EMBEDDED_FONTS_CSS, wrapCenter });
  const f = `demos/deepdive-${slug}/card-open.png`;
  await sharp(Buffer.from(svg)).png().toFile(f);
  return f;
}
// Burned-in captions from the narration's word timings. skipWords drops the
// spoken chapter title, which the lower-third already displays.
function writeCaptionAss(name, skipWords) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(work, `narr-${name}.mp3.meta.json`), 'utf8'));
    const words = (meta.words || []).slice(skipWords || 0);
    if (!words.length) return null;
    const file = path.join(work, `cap-${name}.ass`).replace(/\\/g, '/');
    fs.writeFileSync(file, buildAssCaptions(words, { w: 1920, h: 1080, y: 760, size: 68 }), 'utf8');
    return file;
  } catch { return null; }
}
async function renderCard(cardPng, audioFile, outFile, dur) {
  sh(['-y', '-loop', '1', '-i', cardPng, '-i', audioFile,
    '-filter_complex', `[0:v]scale=1920:1080,fps=30,setpts=N/(30*TB),format=yuv420p,fade=t=in:st=0:d=0.5,fade=t=out:st=${Math.max(0, dur - 0.6).toFixed(2)}:d=0.6[v]`,
    '-map', '[v]', '-map', '1:a', '-t', String(dur),
    '-r', '30', '-fps_mode', 'cfr',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21',
    '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2',
    '-video_track_timescale', '15360', outFile]);
}
function narrate(text, num) {
  const base = `demos/deepdive-${slug}/narr-${num}`;
  fs.writeFileSync(`${base}.txt`, text, 'utf8');
  execFileSync('python', ['youtube-flow/narrate.py', `${base}.txt`, `${base}.mp3`, `${base}.words.json`],
    { stdio: ['ignore', 'ignore', 'pipe'], timeout: 240000, env: { ...process.env, YT_KOKORO_VOICE: b.voice || 'am_michael', YT_TTS_EDGE_VOICE: b.voice || 'en-US-ChristopherNeural', YT_KOKORO_SPEED: '0.92' } });
  fs.rmSync(`${base}.txt`, { force: true });
  fs.rmSync(`${base}.words.json`, { force: true });
  const metaPath = `${base}.mp3.meta.json`;
  let audio = `${base}.mp3`;
  if (fs.existsSync(metaPath)) {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    audio = meta.audio || audio;
  }
  return audio;
}
function segment(cardPng, clips, audioFile, outFile, dur, assFile = null) {
  // clips: array of { file, frames? }, a single { file }, or a path string
  const given = Array.isArray(clips)
    ? clips.filter((c) => c && c.file)
    : (clips ? [{ file: typeof clips === 'string' ? clips : clips.file, dur }] : []);
  // caption paths stay relative — a Windows drive colon breaks the filtergraph parser
  const caption = assFile ? assFile.replace(/\\/g, '/') : null;

  if (given.length) {
    // 2026-11-28: one frame-exact assembly for every segment, so a chapter can
    // change footage every ~12s instead of holding one clip, and the picture
    // can never drift against the narration at a cut. Clips are looped inputs,
    // so a clip shorter than its share never ends the picture early.
    const even = frameSplit(dur, 30, given.length);
    sh(segmentArgs({
      clips: given.map((c, i) => ({ file: c.file, frames: c.frames || even[i] })),
      audio: audioFile, overlay: cardPng, assFile: caption, outFile, dur,
    }));
    return;
  }

  // Dark color fallback
  const assChain = caption ? `;[v]ass=${caption}:fontsdir=image-tools/fonts[vc]` : '';
  const filter = `[0:v]fps=30,setpts=PTS-STARTPTS,format=yuv420p[bg];[bg][2:v]overlay=0:0[v]${assChain}`;
  sh([
    '-y',
    '-f', 'lavfi', '-i', 'color=c=0x0c0c0e:s=1920x1080:r=30',
    '-i', audioFile,
    '-i', cardPng,
    '-filter_complex', filter,
    '-map', caption ? '[vc]' : '[v]', '-map', '1:a',
    '-t', String(dur),
    '-r', '30', '-fps_mode', 'cfr',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21',
    '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2',
    '-video_track_timescale', '15360', outFile
  ]);
}

// ---------- main ----------
const state = loadState();
// 10-05 PAUSE GUARD — feed-collapse cooldown (same field yt-daily/sweeper use)
if ((state[slug]?.pausedUntil || '') >= today()) {
  console.log(`[${slug}] paused until ${state[slug].pausedUntil} — episode skipped`);
  process.exit(0);
}
// 10-05 CADENCE — docs are WEEKLY: each channel has a fixed docDay (brands).
// Daily 10-min docs got 0-37 views and read as mass-production; one weekly
// episode at a fixed slot is appointment viewing. --force overrides.
// #96: docDays ['Tue','Fri'] lists raise the cadence for the clips-first lane;
// the legacy single docDay keeps working. --force overrides.
const DOC_DAY_NAME = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date().getUTCDay()];
if (!isDocDay(b) && !FORCE) {
  const days = docDaysOf(b);
  console.log(`[${slug}] doc day${days.length === 1 ? '' : 's'} ${days.join('/') || '(none configured)'} (today is ${DOC_DAY_NAME}) — episode skipped`);
  process.exit(0);
}
if (state[slug]?.deepdiveDate === today() && !FORCE) {
  console.log(`[${slug}] deep-dive already produced today — skipping (--force to override)`);
  process.exit(0);
}
function today() { return new Date().toISOString().slice(0, 10); }

console.log(`[long] ${b.label} — weekly documentary episode`);
// 2026-11-10 FIX: page() was never defined in this file — the ReferenceError
// was swallowed by an empty catch and every chapter rendered with the black
// fallback background instead of b-roll. getTopicClip needs { id, ytBrand }.
const clipPage = { id: slug, ytBrand: b };
// 09-30: episode topics are RESEARCH-LED too (static banks removed). The
// topic comes from the strongest current story in the niche; seeds already
// used are skipped so episodes never circle the same subject.
let theme = null;
let longSeed = null;
let oauthLong = null;
let ytLong = null;
const topicOverride = await peekTopicOverride(slug);
try {
  const tokLong = JSON.parse(process.env[`YT_TOKEN_${slug.toUpperCase().replace(/-/g, '_')}`] || fs.readFileSync(path.resolve(HERE, `yt-mcp/channels/${slug}/token.json`), 'utf8'));
  oauthLong = new google.auth.OAuth2(process.env.YOUTUBE_CLIENT_ID, process.env.YOUTUBE_CLIENT_SECRET);
  oauthLong.setCredentials({ refresh_token: tokLong.refresh_token });
  ytLong = wrapYouTubeClient(google.youtube({ version: 'v3', auth: oauthLong }), slug);
} catch { }
if (topicOverride) {
  theme = buildDocOverridePrompt(topicOverride.text, { label: b.label, language: 'en' });
  console.log(`[long] using topic override: "${topicOverride.text}"`);
} else try {
  if (!oauthLong) throw new Error('no channel OAuth token');
  const { researchTrend } = await import('./trend-research.mjs');
  const trend = await researchTrend(slug, oauthLong, [...b.niches, ...b.tags.slice(0, 2)]);
  const usedLong = Array.isArray(state[slug]?.usedLongSeeds) ? state[slug].usedLongSeeds : [];
  // 2026-11-28 TOPIC GUARD: skip trend videos that are off-niche or not in
  // English. The Nov 22 episode was built around a regional viral video and
  // absorbed "Khan Sir's brain hack" at 1:28. With no usable source video the
  // episode falls back to the evergreen angle below.
  const onNiche = (trend.videos || []).filter((v) => v?.title && fitsNiche(v.title));
  longSeed = onNiche.find((v) => !usedLong.includes(v.title)) || onNiche[0] || null;
  if (longSeed) {
    theme = `Build today's documentary around the THEME of this proven viral video in the niche: "${longSeed.title}" (${longSeed.views.toLocaleString('en-US')} views in the last 14 days). Reimagine it as a deep, original ${b.label} episode — do NOT copy its title or content; go much deeper with a fresh angle. What is working right now: ${trend.hotKeywords.slice(0, 8).join(', ')}.`;
  }
} catch (e) { console.log(`[long] trend research failed: ${String(e.message).slice(0, 70)} — using evergreen niche angle`); }
if (!theme) {
  // Last-resort evergreen angle (not a static list — derived from the niche).
  theme = `The most searched, most argued-about question in ${b.niche} right now, told as a story-driven documentary for ${b.label}.`;
}
const storedDocTitles = Array.isArray(state[slug]?.docTitleHistory) ? state[slug].docTitleHistory : [];
const storedTitleHistory = (state[slug]?.titleHistory || []).map((h) => h?.t).filter(Boolean);
const subjectHistory = Array.isArray(state[slug]?.subjectHistory) ? state[slug].subjectHistory : [];
const liveDocTitles = ytLong ? await recentDocTitles(ytLong, { fallback: [] }) : [];
const liveUploads = ytLong ? await recentUploadTitles(ytLong, { fallback: [] }) : [];
const liveSubjectTags = ytLong ? await recentUploadSubjectTags(ytLong, { brandTags: b.tags || [] }) : [];
const pastDocTitles = mergeHistoryTitles(liveDocTitles, storedDocTitles, { max: 40 });
const recentUploads = mergeHistoryTitles(liveUploads, [...storedTitleHistory, ...subjectHistory], { max: 60 });
const avoidSubjects = [
  ...extractAvoidSubjects({ subjectHistory, shortsLog: state[slug]?.shortsLog || [], limit: 10 }),
  ...extractCoveredSubjects({ titles: pastDocTitles.slice(0, 15), subjectHistory, extraTags: liveSubjectTags, brandTags: b.tags || [], limit: 16 }),
];
const bannedDocTitles = [];
let script = null;
for (let attempt = 1; attempt <= 3; attempt++) {
  const cand = await llmScript(buildLongPrompt(b, theme, { recentDocTitles: pastDocTitles, bannedTitles: bannedDocTitles, avoidSubjects: topicOverride ? [] : avoidSubjects }));
  if (!fitsNiche(JSON.stringify(cand))) {
    console.log(`[long] off-niche drift in episode script (attempt ${attempt}/3) — regenerating`);
    if (cand?.title) bannedDocTitles.push(cand.title);
    if (attempt < 3) continue;
    console.log('[long] WARNING: episode script still contains off-niche material');
  }
  const dup = findDocDup(cand?.title, pastDocTitles, recentUploads);
  if (!dup) {
    script = cand;
    break;
  }
  console.log(`[long] GATE (attempt ${attempt}/3): "${cand?.title}" ≈ "${dup}" — regenerating before render`);
  if (cand?.title) bannedDocTitles.push(cand.title);
}
if (!script) {
  console.log('[long] GATE: all documentary title attempts collided with existing episodes — skipping before render');
  process.exit(0);
}

fs.mkdirSync(`demos/deepdive-${slug}`, { recursive: true });
const work = `demos/deepdive-${slug}`;
const segs = [];
let total = 0;
const episodeUsedIds = [];

// 2026-11-28 FOOTAGE: one on-topic clip search per beat of the narration, and
// a cut about every maxLen seconds. Before, a chapter demanded a single 4K
// clip as long as itself (40-70s); almost nothing that long is on-topic, so
// episodes played drinks, skylines and office blocks under the narration.
async function planClips(postData, dur, maxLen) {
  const n = clipCount(dur, maxLen);
  const beats = splitBeats(postData.insight_body, n);
  const found = [];
  for (let i = 0; i < n; i++) {
    let clip = null;
    try {
      clip = await getTopicClip(clipPage, { headline: postData.headline, insight_body: beats[i] || postData.insight_body }, 10, episodeUsedIds, { documentary: true });
    } catch (e) {
      console.log(`  [broll] scene ${i + 1}/${n} search failed: ${String(e?.message || e).slice(0, 80)}`);
    }
    if (clip?.file) {
      episodeUsedIds.push(clip.id);
      found.push(clip);
    }
  }
  // longer clips take a larger share so none has to loop
  const weights = found.map((c) => Math.min(14, Math.max(6, c.duration || 12)));
  const frames = frameSplit(dur, 30, weights);
  return found.map((c, i) => ({ ...c, frames: frames[i], dur: frames[i] / 30 }));
}

// intro: cold open on footage with the title overlaid.
// 2026-11-28: was a still title card for the whole intro — the Nov 15/22
// episodes opened on 12 frozen seconds while the voice announced the episode.
const introText = cleanIntro(script.intro);
if (introText !== String(script.intro || '').trim()) console.log('[long] intro: announcement sentence removed');
const introNarr = narrate(introText, 'intro');
const introDur = Math.max(6, probeDur(introNarr) + 0.8);
let introClips = [];
try {
  introClips = await planClips({ headline: script.thumb_headline || script.title, insight_body: introText }, introDur, 10);
} catch (e) {
  console.log(`  [broll] opening search failed: ${String(e?.message || e).slice(0, 80)} — title card instead`);
}
if (introClips.length) {
  console.log(`  [broll] opening footage: ${introClips.map((c) => path.basename(c.file)).join(', ')}`);
  // on screen, drop a bracketed aside ("(And How to Reclaim It)") so it cannot
  // split across lines; the full title is still the video title
  const displayTitle = String(script.title || '').replace(/\s*\([^)]*\)/g, '').trim() || script.title;
  segment(await introOverlay(displayTitle), introClips, introNarr, `${work}/seg-00.mp4`, introDur, writeCaptionAss('intro', 0));
} else {
  await renderCard(await introCard(script.title), introNarr, `${work}/seg-00.mp4`, introDur);
}
segs.push({ file: `${work}/seg-00.mp4`, dur: introDur });
total += introDur;

for (let i = 0; i < script.chapters.length; i++) {
  const ch = script.chapters[i];
  console.log(`[long] chapter ${i + 1}/${script.chapters.length}: ${ch.title}`);
  // 2026-11-10 SIGNPOSTING: the voice announces the chapter title before the
  // body (was visual-only — audio-only listeners got no chapter structure,
  // inconsistent with the Shorts where every rule title is spoken).
  const narr = narrate(`${ch.title}. ${ch.text}`, i + 1);
  const dur = Math.max(14, probeDur(narr) + 1.4);
  const seg = `${work}/seg-${String(i + 1).padStart(2, '0')}.mp4`;

  // 2026-11-28 FOOTAGE: on-topic clips changing about every 13s (planClips).
  // The old selection required ONE 4K clip as long as the whole chapter.
  let clips = [];
  try {
    clips = await planClips({ headline: ch.title, insight_body: ch.text }, dur, 13);
  } catch (e) {
    console.log(`  [broll] clip search failed: ${String(e?.message || e).slice(0, 90)} — trying pool fallback`);
  }
  if (clips.length) {
    console.log(`  [broll] ${clips.length} clips: ${clips.map((c) => path.basename(c.file)).join(', ')}`);
  } else {
    // nothing on-topic: fall back to a brand pool clip, then any local clip
    let fallback = null;
    try {
      const { ensurePoolClip } = await import('./cinematic-engine.mjs');
      fallback = await ensurePoolClip(slug);
    } catch {}
    if (!fallback?.file) {
      try {
        const existing = fs.readdirSync('pixabay-pool').filter(f => f.endsWith('.mp4'));
        if (existing.length) {
          const pick = existing[Math.floor(Math.random() * existing.length)];
          fallback = { file: path.join('pixabay-pool', pick), id: pick, duration: 25 };
        }
      } catch {}
    }
    if (fallback?.file) clips = [{ file: fallback.file, dur }];
    else console.log(`  [broll] no clip found anywhere — dark fallback`);
  }

  // burned-in captions from the narration's word timings; the spoken chapter
  // title is skipped because the lower-third already displays it
  const titleWordCount = String(ch.title || '').split(/\s+/).filter(Boolean).length;
  const assFile = writeCaptionAss(String(i + 1), titleWordCount);

  const lt = await chapterLowerThird(i + 1, ch.title);
  segment(lt, clips, narr, seg, dur, assFile);
  segs.push({ file: seg, dur });
  total += dur;
  console.log(`  ✓ ${dur.toFixed(0)}s${assFile ? ' +captions' : ''}`);
}

// end card with outro narration
const endNarr = narrate(script.outro, 'end');
const endDur = Math.max(6, probeDur(endNarr) + 1.0);
const endSeg = `${work}/seg-end.mp4`;
await renderCard(await endCard(), endNarr, endSeg, endDur);
segs.push({ file: endSeg, dur: endDur });
total += endDur;

// #96 EPISODE SRT — per-chapter word timestamps (narr-*.mp3.meta.json words
// [{w,s,d}]) mapped onto the episode timeline, so the clips-first lane (#97)
// can cut sentence-aligned Shorts without re-transcribing. Narration order is
// intro, chapters 1..n, end — same order as segs.
const narrNames = ['intro', ...script.chapters.map((_, i) => String(i + 1)), 'end'];
let srtCursor = 0;
const srtCues = [];
for (let i = 0; i < segs.length; i++) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(work, `narr-${narrNames[i]}.mp3.meta.json`), 'utf8'));
    srtCues.push(...cuesFromWords(meta.words || [], srtCursor));
  } catch { }
  srtCursor += segs[i].dur;
}
fs.writeFileSync(path.join(work, 'episode.srt'), toSrt(srtCues));
console.log(`[long] SRT: ${srtCues.length} cues -> ${work}/episode.srt`);

// concat + music bed
const joined = `${work}/joined.mp4`;
// 2026-11-10 STUTTER FIX: Use filtergraph concat instead of -f concat demuxer.
// The concat demuxer introduces PTS discontinuities and drops/repeats frames
// across chapter boundaries; filtergraph concat stitches uncompressed decoded
// frames into a perfectly seamless, gapless 30fps stream.
const segInputs = segs.map(s => ['-i', s.file]).flat();
const concatFilter = `${segs.map((_, i) => `[${i}:v][${i}:a]`).join('')}concat=n=${segs.length}:v=1:a=1[v][a]`;
sh(['-y', ...segInputs,
  '-filter_complex', concatFilter,
  '-map', '[v]', '-map', '[a]',
  '-r', '30', '-fps_mode', 'cfr',
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21',
  '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2',
  '-video_track_timescale', '15360', joined]);
let music = null;
// 10-03: channel's own approved pool only. One track, looped by finishAudio.
try { music = await pickApprovedTrack(APPROVED_MUSIC[slug] || []); } catch { }
const final = `${work}/episode.mp4`;
// 2026-11-28 LOUDNESS: the Nov 22 episode went out at -26.6 LUFS, about 12 dB
// under YouTube's reference, and YouTube never turns quiet audio up. The mix
// is now normalized to -14 LUFS whether or not a music bed was found.
finishAudio(FF, joined, final, music);

// premium thumbnail: a short headline of its own over a CLEAN frame of the
// opening footage. Before, the full title was cut to three lines ("…KILLING
// YOUR") over a mid-episode frame that carried burned-in captions and the
// chapter label.
// 2026-11-29 (owner-approved look): no channel label — its bar sat 18px above
// the title and the title's shadow closed the gap — the title centred, and
// broken into even lines instead of stranding a last word.
const headline = thumbHeadlineFor(script, wrapTextToLines);
const thumbFrame = `${work}/frame.jpg`;
let haveBackdrop = false;
for (const off of introClips[0]?.file ? [2, 1, 0] : []) {
  try {
    sh(['-y', '-v', 'error', '-ss', String(off), '-i', introClips[0].file, '-frames:v', '1', thumbFrame]);
    haveBackdrop = fs.existsSync(thumbFrame) && fs.statSync(thumbFrame).size > 0;
  } catch { haveBackdrop = false; }
  if (haveBackdrop) break;
}
if (!haveBackdrop) sh(['-y', '-v', 'error', '-ss', String(Math.round(total * 0.35)), '-i', final, '-frames:v', '1', thumbFrame]);
const thumb = await renderYouTubeThumbnail(headline, thumbFrame, { accent: b.accent, label: false, lines: balancedLines(headline, wrapTextToLines) });

console.log(`[long] ✅ episode rendered: ${final} (${(total / 60).toFixed(1)} min)`);

if (NO_UPLOAD) {
  console.log(`\n[long] 🧪 --no-upload flag set — skipping YouTube upload, state persistence, and outbox.`);
  console.log(`[long] ✅ test episode ready: ${final} (${(total / 60).toFixed(1)} min)`);
  fs.rmSync(`${work}/joined.mp4`, { force: true });
  for (const s of segs) fs.rmSync(s.file, { force: true });
  process.exit(0);
}

// ---------- upload scheduled ----------

const auth = new google.auth.OAuth2(process.env.YOUTUBE_CLIENT_ID || '', process.env.YOUTUBE_CLIENT_SECRET || '');
const envName = `YT_TOKEN_${slug.toUpperCase().replace(/-/g, '_')}`;
const tokRaw = process.env[envName] || fs.readFileSync(path.resolve(HERE, `yt-mcp/channels/${slug}/token.json`), 'utf8');
const tok = JSON.parse(tokRaw);
auth.setCredentials({ refresh_token: tok.refresh_token });
const yt = wrapYouTubeClient(google.youtube({ version: 'v3', auth }), slug);

const [hh, mm] = b.longSlot.split(':').map(Number);
const now = new Date();
const pub = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hh, mm, 0));
if (pub <= new Date(now.getTime() + 35 * 60 * 1000)) pub.setUTCDate(pub.getUTCDate() + 1);
const publishAt = pub.toISOString().replace(/\.\d+Z$/, 'Z');

let cum = 0;
const chapters = script.chapters.map((c, i) => {
  const t = cum; cum += segs[i + 1]?.dur || 0;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')} ${c.title}`;
});

// 2026-11-23 SEO-OPTIMIZED DESCRIPTION:
// - Search-driven opening hook (first 150 chars optimized for YouTube search previews)
// - "What you'll learn" bullet points derived from chapters
// - Explicit "Timestamps:" section
// - Automatic "Watch next" link pointing to the previous documentary to loop views
// - Weekly subscribe call to action
const hookText = script.description_hook
  || `${script.intro}\n\nIn this episode, we expose the hidden mechanisms and provide a Stoic-tested blueprint to forge mental resilience and master your daily impulses.`;
const learnBullets = script.chapters.slice(0, 5).map(c => `→ ${c.title}`).join('\n');
const prevDocId = state[slug]?.deepdiveVideo?.videoId || state[slug]?.lastVideos?.[0]?.videoId;
const watchNext = prevDocId ? `🔥 Watch next: https://youtube.com/watch?v=${prevDocId}\n\n` : '';

const description = [
  hookText,
  '',
  "What you'll learn in this documentary:",
  learnBullets,
  '',
  'Timestamps:',
  ...chapters,
  '',
  script.outro,
  '',
  watchNext + `Subscribe for weekly Stoic discipline documentaries → ${b.handle || '@' + slug}`,
  b.hashtags || '#stoicism #discipline #motivation #marcusaurelius',
  ...(music ? [`🎵 ${music.credit}`] : [])
].join('\n').slice(0, 4900);

// 12-05: titleSuffix:false kits skip the fixed " | authority" ending (templated
// endings on every title are a mass-produced signal to YouTube's reviewers).
const docTitle = (b.titleSuffix === false ? String(script.title) : `${script.title} | ${b.authority}`).slice(0, 95);
// Final pre-upload safety check against past documentaries (primary check already ran pre-render)
const finalRecentUploads = mergeHistoryTitles(await recentUploadTitles(yt), storedTitleHistory, { max: 60 });
const docDup = findDocDup(docTitle, pastDocTitles, finalRecentUploads);
if (docDup) {
  console.log(`GATE: duplicate episode title "${docTitle}" ≈ "${docDup}" — upload skipped`);
  process.exit(0);
}

// 2026-11-23 UNIQUE EPISODE TAGS:
// Combine episode-specific keywords from the AI with core brand tags,
// filtered for off-niche contaminants so each doc ranks for its unique topic.
const episodeTags = (Array.isArray(script.tags) ? script.tags : [])
  .map(t => String(t || '').trim().toLowerCase())
  .filter(t => t.length > 2 && !OFF_NICHE_TAG_RE.test(t));
const docTags = [...episodeTags, ...(b.tags || [])]
  .filter((t, i, a) => a.indexOf(t) === i)
  .slice(0, 15);
const res = await yt.videos.insert({
  part: ['snippet', 'status'],
  requestBody: {
    snippet: { title: docTitle, description, tags: docTags, categoryId: '27', defaultLanguage: 'en', defaultAudioLanguage: 'en' },
    status: { privacyStatus: 'private', publishAt, selfDeclaredMadeForKids: false }
  },
  media: { body: Readable.from(fs.readFileSync(final)) }
});
await yt.thumbnails.set({ videoId: res.data.id, media: { body: Readable.from(thumb) } }).catch(() => { });

// 2026-11-23 PINNED DISCUSSION COMMENT:
// A brief discussion question / poll, saved with the video and posted as the top-level
// channel comment for engagement only (no subscribe asks).
const commentText = script.pinned_comment
  || 'Which chapter hit hardest for you? Drop your number below 👇';
// 12-05: posted by first-comments.mjs once the video is public (YouTube
// rejects comments on private videos, so posting at upload always failed).

const st = loadState();
st[slug] = st[slug] || {};
st[slug].deepdiveDate = today();
if (longSeed) {
  st[slug].usedLongSeeds = [...(st[slug].usedLongSeeds || []), longSeed.title].slice(-40);
  st[slug].todayTopic = { at: today(), topic: longSeed.title };
} else if (topicOverride) {
  st[slug].todayTopic = { at: today(), topic: topicOverride.text };
}
st[slug].deepdiveVideo = { videoId: res.data.id, publishAt, title: docTitle, comment: commentText };
st[slug].docTitleHistory = [docTitle, ...(pastDocTitles.length ? pastDocTitles : storedDocTitles).filter((t) => t !== docTitle)].slice(0, 30);
st[slug].subjectHistory = appendSubjectHistory(st[slug].subjectHistory, [buildSubjectEntry({ title: docTitle, script, publishAt, isDoc: true })]);
// #99 shared-pool ledger: count this successful upload against the daily budget
st[slug].uploadsToday = nextCounter(st[slug].uploadsToday);
saveChannelState(slug, st[slug]);
if (topicOverride) {
  const cleared = await consumeTopicOverride(slug, topicOverride.text);
  console.log(`[long] [override] ${cleared ? 'consumed' : 'kept (changed/cleared meanwhile)'}: "${topicOverride.text}"`);
}
// 12-10: Slack "scheduled" notice (no-op without SLACK_WEBHOOK_URL, never throws)
await notifyScheduled({ slug, name: b.label, kind: 'Documentary', title: docTitle, videoId: res.data.id, publishAt });

// FB/IG outbox — episode cross-post (fb-crosspost posts it as scheduled video,
// ig-crosspost posts it as feed VIDEO; long content is not a Reel)
fs.mkdirSync(`fb-outbox/${slug}`, { recursive: true });
const stamp = `ep-${Date.now()}`;
fs.copyFileSync(final, `fb-outbox/${slug}/${stamp}.mp4`);
fs.writeFileSync(`fb-outbox/${slug}/${stamp}.json`, JSON.stringify({ videoFile: `fb-outbox/${slug}/${stamp}.mp4`, publishAt, title: docTitle, description, slug, kind: 'episode' }, null, 2));

fs.rmSync(`${work}/joined.mp4`, { force: true });
for (const s of segs) fs.rmSync(s.file, { force: true });
console.log(`\n✅ ${b.label} EPISODE scheduled: https://youtube.com/watch?v=${res.data.id} → public ${publishAt} (${(total / 60).toFixed(1)} min) + FB/IG outbox`);
