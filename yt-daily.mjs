// Daily producer + scheduler for one multi-channel brand.
// Usage: node yt-daily.mjs <slug> [--force] [--no-episode] [--episode-only]
// Produces the day's Shorts (theme-rotated), uploads each as PRIVATE with
// publishAt at the brand's slot times, sets thumbnails, pins a comment,
// writes the FB/IG outbox, then produces the day's deep-dive episode.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { spawnSync, execFileSync } from 'node:child_process';
import { google } from 'googleapis';
import { loadAllStates, saveChannelState } from './lib/state.mjs';
import { fbPageId } from './lib/registry.mjs';
import { notifyScheduled } from './lib/slack.mjs';

// NEVER crash the CI mid-production — log and continue, but leave a NON-ZERO
// exit code (#35: a silent exit 0 made verify-run verify yesterday's uploads).
process.on('uncaughtException', (e) => { console.error('[yt-daily] Uncaught:', e.message, '— continuing'); process.exitCode = 1; });
process.on('unhandledRejection', (e) => { console.error('[yt-daily] Unhandled:', String(e).slice(0, 200), '— continuing'); process.exitCode = 1; });

// Load .env BEFORE importing the engine (it snapshots keys at module load).
import { loadEnv } from './lib/env.mjs';
loadEnv();
// 12-06: a channel's own Gemini key (GEMINI_API_KEY_<SLUG>) replaces the shared
// one before the engine loads; the pipeline already did this for CI runs
(await import('./lib/channel-keys.mjs')).applyChannelGeminiKey(process.argv[2]);
if (process.argv[2] && !process.env.YT_CHANNEL_SLUG) process.env.YT_CHANNEL_SLUG = process.argv[2];
import { wrapYouTubeClient } from './lib/usage-ledger.mjs';




const { generateYouTubeScript, renderYouTubeScriptShort, buildScriptMeta } = await import('./youtube-engine.mjs');
const { pickApprovedTrack, pickMusicTrack } = await import('./music-engine.mjs');
const { resolveBrand } = await import('./lib/brand-resolve.mjs');
const { researchTrend } = await import('./trend-research.mjs');
const { archiveUpload } = await import('./yt-archive.mjs');
const { recentUploadTitles, mergeHistoryTitles, recentUploadSubjectTags, extractCoveredSubjects, extractAvoidSubjects, buildSubjectEntry, appendSubjectHistory, findDup, findShapeRepeat, titleAnchor, findVagueTitleReason } = await import('./lib/dup-gate.mjs');
const { shouldSuppressNext, resolveLastRunDate, findMatchingShortForSlot, recentUploadSlotVideos } = await import('./lib/schedule.mjs');
import { nextCounter } from './lib/quota-ledger.mjs';
import { resolveShortsOffNiche, hasOffNicheScript, filterOnNicheSeeds, filterEverstokeSeeds, isCleanEverstokeSeed, OFF_NICHE_TAG_RE } from './lib/niche-guard.mjs';
import { igHandle } from './lib/ig-format.mjs';
import { isShortDay } from './lib/doc-days.mjs';
import { fetchDailyDevPosts, pickDevStories, devNewsTopic } from './lib/dailydev.mjs';
import { peekTopicOverride, consumeTopicOverride, buildShortOverridePrompt } from './lib/topic-override.mjs';
import {
  refreshRetentionFeedback,
  pickFeedbackSubNiche,
  buildRetentionPromptBlock,
  buildShortLogEntry,
  appendShortsLog,
  extractRecentFigures,
} from './lib/retention-feedback.mjs';

const slug = process.argv[2];
const FORCE = process.argv.includes('--force');
const NO_EPISODE = process.argv.includes('--no-episode');
const EPISODE_ONLY = process.argv.includes('--episode-only');
// --topup=N: heal mode (used by sweeper.mjs) — produce only the first N slots.
// Marks the NEXT day as done so the scheduled morning run doesn't double-produce
// the healed reels. Never touches the episode step.
const topupArg = process.argv.find(a => a.startsWith('--topup'));
const TOPUP_N = topupArg ? Math.max(0, Number(topupArg.split('=')[1]) || 0) : 0;
const b = await resolveBrand(slug);
if (!b) { console.error('unknown slug (no legacy kit and no registry entry):', slug); process.exit(1); }

const CLIENT_ID = process.env.YOUTUBE_CLIENT_ID || '';
const CLIENT_SECRET = process.env.YOUTUBE_CLIENT_SECRET || '';
if (!CLIENT_ID || !CLIENT_SECRET) { console.error('YouTube OAuth client credentials missing (env or .env)'); process.exit(1); }
// 10-05 FIX: this was referenced but never defined in this file since the
// 10-03 music-lock commit — the ReferenceError was swallowed by try/catch and
// every daily short rendered WITHOUT music. Defined here (same as yt-deepdive).
const APPROVED_MUSIC = JSON.parse(fs.readFileSync(new URL('./yt-brands/approved-music.json', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), 'utf8'));
const FF = process.env.FFMPEG_PATH || 'ffmpeg';

function channelAuth(forSlug) {
  const envName = `YT_TOKEN_${forSlug.toUpperCase().replace(/-/g, '_')}`;
  const tokenFile = path.join(process.cwd(), `yt-mcp/channels/${forSlug}/token.json`);
  const raw = process.env[envName] || (fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, 'utf8') : '');
  if (!raw) throw new Error('no token for ' + forSlug);
  const t = JSON.parse(raw);
  const a = new google.auth.OAuth2(CLIENT_ID, CLIENT_SECRET);
  a.setCredentials({ refresh_token: t.refresh_token });
  return a;
}

// UPLOAD VALIDATION GATE (hard rule 09-18): a broken render must die here,
// never on YouTube. Shorts < 20s or garbage titles are skipped fail-closed.
function ffprobeSeconds(file) {
  try {
    const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8', shell: process.platform === 'win32' });
    const v = parseFloat(String(r.stdout || '').trim());
    return Number.isFinite(v) ? v : 0;
  } catch { return 0; }
}
function validateUploadOrSkip(file, title, log = () => {}, minSeconds = 20) {
  const secs = ffprobeSeconds(file);
  if (secs < minSeconds) { log(`  GATE: rejected (${secs.toFixed(1)}s render < ${minSeconds}s) — upload skipped`); return false; }
  const t = String(title || '').trim();
  const garbage = /\|\s*#/.test(t) || t.includes('undefined') || /NaN/.test(t); // case-sensitive NaN — /NaN/i poisoned 'FiNANce' titles
  if (t.length < 10 || !/[a-z]/i.test(t) || garbage) { log(`  GATE: rejected (bad title "${t.slice(0, 40)}") — upload skipped`); return false; }
  return true;
}

async function waitForVideoProcessing(yt, videoId, maxWaitMs = 60000) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const r = await yt.videos.list({ part: 'processingDetails', id: videoId });
      const status = r.data.items?.[0]?.processingDetails?.processingStatus;
      if (status && status !== 'processing') return status;
    } catch { return null; }
    await new Promise((r) => setTimeout(r, 5000));
  }
  return null;
}

// 09-20: per-channel state files are the source of truth (lib/state.mjs) —
// the shared schedule-state.json is a best-effort mirror for read-only consumers.
const loadState = () => loadAllStates();
// #55: write ONLY this run's slug — writing back the whole merged snapshot
// clobbered concurrent channels' fresher state (staggered crons overlap).
const saveState = () => saveChannelState(slug, state[slug]);

function nextSlotISO(hhmm, now = new Date()) {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m, 0));
  if (d <= new Date(now.getTime() + 35 * 60 * 1000)) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().replace(/\.\d+Z$/, 'Z');
}

const state = loadState();
const today = new Date().toISOString().slice(0, 10);
// 10-05 PAUSE GUARD — feed-collapse cooldown: state.pausedUntil (YYYY-MM-DD)
// stops shorts AND the episode for this channel; daily-sweeper respects the
// same field. Used for an Oct-1 recovery window (previous owner).
if ((state[slug]?.pausedUntil || '') >= today) {
  console.log(`[${slug}] paused until ${state[slug].pausedUntil} (feed-collapse cooldown) — nothing produced`);
  process.exit(0);
}
// 10-05 CADENCE — Sunday is the network-wide break day: no new renders.
// Shorts come from the feed, not a subscription calendar, so a dark Sunday is
// free; it buys the weekly review that keeps quality up (research/
// upload-cadence-research-2026-10-05.md). --force overrides.
if (!FORCE && !TOPUP_N && new Date().getUTCDay() === 0) {
  console.log(`[${slug}] Sunday break day — no shorts produced`);
  process.exit(0);
}
// 12-08: the kit's shortDays (cadence.json) — e.g. diffday Mon-Fri. Kits
// without shortDays run every day as before. --force / --topup override.
if (!FORCE && !TOPUP_N && !isShortDay(b)) {
  console.log(`[${slug}] not a short day (shortDays: ${b.shortDays.join('/')}) — no shorts produced`);
  process.exit(0);
}
const shortsDone = state[slug]?.lastRunDate === today || state[slug]?.healedDate === today;
const episodeDone = state[slug]?.deepdiveDate === today;
const RUN_SHORTS = !EPISODE_ONLY && (TOPUP_N > 0 || !shortsDone || FORCE);
const RUN_EPISODE = !NO_EPISODE && TOPUP_N === 0 && (!episodeDone || (FORCE && !EPISODE_ONLY));
const results = [];
const themes = [];

const page = { id: 'yt-' + slug, ytSlug: slug, name: b.label, niche: b.niche, ytBrand: b };

if (RUN_SHORTS) {
  const yt = wrapYouTubeClient(google.youtube({ version: 'v3', auth: channelAuth(slug) }), slug);
  // 12-22 DOUBLE-SCHEDULE GUARD: when a queued workflow run checked out stale
  // git state or a previous state push failed, state.lastRunDate still reads
  // yesterday. Check YouTube directly before spending any LLM/TTS/render quota
  // and skip slots that already have a scheduled/published Short within ±2h.
  const coveredSlots = new Map();
  if (!FORCE && !TOPUP_N && Array.isArray(b.slots) && b.slots.length) {
    const liveVideos = await recentUploadSlotVideos(yt, { max: 25 });
    for (let k = 0; k < b.slots.length; k++) {
      const hit = findMatchingShortForSlot(liveVideos, nextSlotISO(b.slots[k]));
      if (hit) coveredSlots.set(k, hit);
    }
  }
  if (!FORCE && !TOPUP_N && b.slots.length > 0 && coveredSlots.size === b.slots.length) {
    const coveredList = [...coveredSlots.values()];
    console.log(`[${slug}] slot(s) already covered on YouTube (${coveredList.map((c) => `${c.videoId} @ ${c.publishAt}`).join(', ')}) — skipping duplicate production`);
    const existingHistory = Array.isArray(state[slug]?.titleHistory) ? state[slug].titleHistory : [];
    const seenHistory = new Set(existingHistory.map((h) => String(h?.t || '').toLowerCase()));
    const addedHistory = coveredList
      .filter((c) => c.title && !seenHistory.has(c.title.toLowerCase()))
      .map((c) => ({ t: c.title, at: c.publishAt }));
    state[slug] = {
      ...(state[slug] || {}),
      lastRunDate: today,
      lastVideos: coveredList.map((c) => ({ videoId: c.videoId, publishAt: c.publishAt, title: c.title, comment: b.firstComment || 'Which one hit hardest? 👇' })),
      titleHistory: [...existingHistory, ...addedHistory].slice(-60),
    };
    saveState();
  } else {
  // 09-30: topics are RESEARCH-LED. The static theme banks are gone — each
  // slot's topic comes from what is provably getting views in this niche
  // right now (top-viewed videos of the last 14 days, one viral wave per
  // slot, skipping seeds used recently). If research fails, slots skip
  // (fail-closed — same rule as the recycle removal).
  // 12-08 DIFFDAY: kit topicSource 'dailydev' takes the day's topics from the
  // daily.dev popular feed (one request; each story carries its summary). No
  // YouTube trend search is spent then. If daily.dev fails or has no fresh
  // story, the normal trend research below runs instead.
  const usedSeedsAtStart = Array.isArray(state[slug]?.usedTrendSeeds) ? state[slug].usedTrendSeeds : [];
  // Studio next-video topic override (Neon topics_queue) takes priority over
  // Topic Desk, daily.dev, and trend research — skips unnecessary research
  // calls when it covers the only open slot.
  const topicOverride = await peekTopicOverride(slug);
  const openSlotCount = (b.slots || []).filter((_, k) => !coveredSlots.has(k)).length;
  const skipResearchForOverride = Boolean(topicOverride) && openSlotCount === 1;
  if (skipResearchForOverride) {
    console.log(`[override] next-video topic set: "${topicOverride.text}" — skipping default research`);
  }
  if (b.topicSource === 'dailydev' && !skipResearchForOverride) {
    try {
      page.devStories = pickDevStories(await fetchDailyDevPosts(), { usedSeeds: usedSeedsAtStart });
      console.log(`[daily.dev] ${page.devStories.length} fresh stories: ${page.devStories.slice(0, 3).map((s) => `"${s.title.slice(0, 50)}" (${s.upvotes} up)`).join(' | ') || 'none'}`);
    } catch (e) {
      console.log(`[daily.dev] FAILED: ${String(e.message).slice(0, 80)} — falling back to YouTube trend research`);
      page.devStories = [];
    }
  }
  if (!page.devStories?.length && !skipResearchForOverride) try {
    // 12-05: a channel can research its own market (kit trendRegion/trendLanguage,
    // e.g. the Urdu channel: PK/ur); without them this is the original US/English call
    const trendOpts = b.trendRegion || b.trendLanguage
      ? { regionCode: b.trendRegion, relevanceLanguage: b.trendLanguage, suffixes: b.language === 'ur' ? ['', ' urdu', ' history urdu', ' documentary'] : undefined }
      : {};
    page.trend = await researchTrend(slug, channelAuth(slug), [...b.niches, ...b.tags.slice(0, 2)], 1, trendOpts);
    console.log(`[trend] 🔥 hot: ${page.trend.hotKeywords.slice(0, 6).join(', ')}`);
  } catch (e) {
    console.log(`[trend] FAILED: ${String(e.message).slice(0, 80)} — slots skipped (fail-closed, no static fallback)`);
  }
  // 10-03 step 3: real viewer search words (Analytics API). Best-effort —
  // channels without the yt-analytics scope just skip this.
  try {
    const { viewerTerms } = await import('./viewer-terms.mjs');
    const terms = await viewerTerms(slug, channelAuth(slug));
    page.viewerTerms = terms.terms.slice(0, 10).map((t) => t.term);
    console.log(`[terms] 🔎 your viewers search: ${page.viewerTerms.slice(0, 6).join(', ')}`);
  } catch (e) {
    console.log(`[terms] skipped: ${String(e.message).slice(0, 70)}`);
  }
  // 12-16 RETENTION FEEDBACK LOOP (kit retentionFeedback — Everstoke only):
  // fetch per-Short Analytics metrics (stay proxy + watch %), merge with past
  // script metadata, and steer sub-niche selection, weak seed cooldown & prompt.
  let feedback = {
    shortsLog: Array.isArray(state[slug]?.shortsLog) ? state[slug].shortsLog : [],
    retentionSummary: state[slug]?.retentionSummary || null,
  };
  if (b.retentionFeedback === true) {
    feedback = await refreshRetentionFeedback({
      slug,
      auth: channelAuth(slug),
      yt,
      channelState: state[slug],
    });
  }
  const feedbackBlock = b.retentionFeedback === true ? buildRetentionPromptBlock(feedback.retentionSummary) : '';
  const weakSeeds = b.retentionFeedback === true ? (feedback.retentionSummary?.weakSeeds || []) : [];
  // 10-05 DUPLICATE TITLE GATE — merge live YouTube titles (reflects YT Studio
  // edits + manual uploads, including private/scheduled videos) WITH durable
  // local titleHistory/subjectHistory (so completely rewritten titles/tags/
  // descriptions on YT Studio never erase memory of the original topic).
  const storedTitles = [
    ...(state[slug]?.titleHistory || []).map((h) => h?.t).filter(Boolean),
    ...(state[slug]?.subjectHistory || []).map((h) => h?.t).filter(Boolean),
  ];
  const liveTitles = await recentUploadTitles(yt, { fallback: [] });
  const recentTitles = mergeHistoryTitles(liveTitles, storedTitles, { max: 60 });
  const liveSubjectTags = await recentUploadSubjectTags(yt, { brandTags: b.tags || [] });
  const subjectHistory = Array.isArray(state[slug]?.subjectHistory) ? state[slug].subjectHistory : [];
  const seenThisRun = [];
  // 2026-11-26 TOPIC ROTATION + 12-22 STUDIO-EDIT SAFE SUBJECT MEMORY:
  // Extract distinctive subject words across merged titles, persisted subjectHistory,
  // and live non-brand YouTube tags so rewritten YT metadata cannot repeat topics.
  const coveredSubjects = extractCoveredSubjects({
    titles: recentTitles,
    subjectHistory,
    extraTags: liveSubjectTags,
    brandTags: b.tags || [],
  });
  const avoidTopics = extractAvoidSubjects({ subjectHistory, shortsLog: feedback.shortsLog, limit: 10 });
  const rejectedSeeds = []; // dup-gate rejections cool their trend source (#91)
  const usedSeeds = Array.isArray(state[slug]?.usedTrendSeeds) ? state[slug].usedTrendSeeds : [];
  const dayIdx = Math.floor(Date.now() / 86400000);
  const OFF_NICHE = resolveShortsOffNiche(slug, Boolean(b.fromRegistry), { theme: b.theme });
  // an Urdu channel keeps Urdu-script trend titles (its own market)
  const SEED_OPTS = { allowNonEnglish: Boolean(b.language && b.language !== 'en') };
  const rawWaves = page.trend?.videos || [];
  const filteredWaves = filterOnNicheSeeds(rawWaves, OFF_NICHE, SEED_OPTS);
  const waves = slug === 'everstoke' ? filterEverstokeSeeds(filteredWaves) : filteredWaves;
  if (b.script?.storyKind === 'moment') {
    page.avoidFigures = extractRecentFigures(feedback.shortsLog, recentTitles, { subjectHistory, limit: 6 });
  }
  const cleanHotKeywords = (page.trend?.hotKeywords || []).filter((k) => !OFF_NICHE_TAG_RE.test(k));
  const buildResearchTopic = (seed, subNiche, avoidList = []) => {
    const cleanSeed = slug !== 'everstoke' || isCleanEverstokeSeed(seed?.title);
    const seedHint = cleanSeed && seed?.title
      ? `Build today's video around the THEME of this proven viral video in this space right now: "${seed.title}" (${(seed.views || 0).toLocaleString('en-US')} views in the last 14 days). Reimagine it natively for ${b.label} — do NOT copy its title or wording; bring a fresh, original angle.`
      : `Choose a compelling, historically grounded theme natively suited for ${b.label} within "${subNiche}".`;
    return `Sub-niche focus: "${subNiche}" (Channel Niche: "${b.niche}"). ${seedHint}${cleanHotKeywords.length ? ` Weave in what is currently working: ${cleanHotKeywords.slice(0, 6).join(', ')}.` : ''}${page.viewerTerms?.length ? ` Your own viewers found this channel by searching: ${page.viewerTerms.slice(0, 8).join(', ')} — work the strongest of these real search words naturally into the hook and points.` : ''}${coveredSubjects.length ? `\nSUBJECTS ALREADY COVERED by recent videos on this channel — your video MUST be about a clearly DIFFERENT subject, not another angle on these: ${coveredSubjects.join(', ')}.` : ''}${avoidTopics.length ? `\nSPECIFIC TOPICS/FIGURES ALREADY COVERED — do NOT repeat any of these: ${avoidTopics.join(', ')}.` : ''}${avoidList.length ? `\nEXISTING VIDEO TITLES on this channel — your thumb_headline MUST NOT duplicate, nearly-repeat, or reuse the key phrases of ANY of these: ${avoidList.join(' | ')}. Pick a genuinely different angle and wording.` : ''}`;
  };
  const themesToday = [];
  // Highest priority: Studio next-video topic override (Neon topics_queue).
  // Overrides the first uncovered slot; consumed only after upload succeeds.
  if (topicOverride) {
    for (let k = 0; k < b.slots.length; k++) {
      if (coveredSlots.has(k)) { themesToday.push(null); continue; }
      themesToday.push({
        seed: `override:${slug}`,
        isOverride: true,
        overrideText: topicOverride.text,
        topic: buildShortOverridePrompt(topicOverride.text, {
          label: b.label,
          avoidTitles: (recentTitles || []).slice(0, 10),
          topicSource: b.topicSource || '',
        }),
      });
      console.log(`[override] slot ${k + 1}/${b.slots.length} locked to "${topicOverride.text}"`);
      break;
    }
  }
  // 10-05 PHASE B — TOPIC DESK: user-approved topics (Studio → Topic Desk,
  // stored in yt-mcp/topics-<slug>.json) are consumed FIRST — one per slot.
  // When the queue empties, auto-research fills the remaining slots.
  const deskPath = `yt-mcp/topics-${slug}.json`;
  let deskQueue = [];
  try { deskQueue = JSON.parse(fs.readFileSync(deskPath, 'utf8')).queue || []; } catch { }
  let deskUsed = 0;
  for (let k = themesToday.length; k < b.slots.length && deskQueue.length; k++) {
    if (coveredSlots.has(k)) { themesToday.push(null); continue; }
    const t = deskQueue.shift();
    deskUsed++;
    const topic = t.kind === 'search'
      ? `Make today's video for what your viewers actually searched: "${t.text}". Answer it natively for ${b.label} with a fresh angle and work the search words naturally into the hook and points.${page.viewerTerms?.length ? ` Related real searches: ${page.viewerTerms.slice(0, 6).join(', ')}.` : ''}`
      : t.kind === 'seed'
        ? `Build today's video around the THEME of this proven viral video in the niche right now: "${t.text}". Reimagine it natively for ${b.label} — do NOT copy its title or wording; bring a fresh angle.${page.trend?.hotKeywords?.length ? ` Weave in what is currently working: ${page.trend.hotKeywords.slice(0, 6).join(', ')}.` : ''}`
        : t.text; // 'custom' — the user's own full instruction
    themesToday.push({ seed: `desk:${t.id || String(t.text).slice(0, 24)}`, topic });
  }
  if (deskUsed) {
    fs.writeFileSync(deskPath, JSON.stringify({ at: Date.now(), queue: deskQueue }, null, 2) + '\n');
    console.log(`[desk] used ${deskUsed} user-approved topic(s) — ${deskQueue.length} left in the queue`);
  }
  // 12-08 DIFFDAY: daily.dev stories fill the slots after the Topic Desk
  // (most upvoted unused story first); trend waves only fill what is left.
  if (page.devStories?.length) {
    for (let k = themesToday.length; k < b.slots.length; k++) {
      if (coveredSlots.has(k)) { themesToday.push(null); continue; }
      const story = page.devStories.find((s) => !themesToday.some((t) => t && t.seed === s.seed));
      if (!story) break;
      themesToday.push({ seed: story.seed, story, topic: devNewsTopic(story, { label: b.label, avoidTitles: (recentTitles || []).slice(0, 10) }) });
    }
  }
  if (waves.length) {
    const subNicheList = Array.isArray(b.niches) && b.niches.length ? b.niches : [b.niche];
    const recentSubNiches = feedback.shortsLog.slice(-3).map((x) => x.subNiche).filter(Boolean).reverse();
    for (let k = themesToday.length; k < b.slots.length; k++) {
      if (coveredSlots.has(k)) { themesToday.push(null); continue; }
      let seed = null;
      for (let off = 0; off < waves.length; off++) {
        const cand = waves[(dayIdx * b.slots.length + k + off) % waves.length];
        if (!usedSeeds.includes(cand.title) && !weakSeeds.includes(cand.title) && !themesToday.some((t) => t && t.seed === cand.title)) { seed = cand; break; }
      }
      if (!seed) {
        for (let off = 0; off < waves.length; off++) {
          const cand = waves[(dayIdx * b.slots.length + k + off) % waves.length];
          if (!usedSeeds.includes(cand.title) && !themesToday.some((t) => t && t.seed === cand.title)) { seed = cand; break; }
        }
      }
      if (!seed) {
        // all waves already used — rotate by day-index, but skip seeds whose
        // last generation was dup-gate rejected (#91: IC looped one Buffett
        // theme for 5 days because this fallback re-picked the cooled seed)
        let idx = (dayIdx * b.slots.length + k) % waves.length;
        const cooled = [...(state[slug]?.cooldownSeeds || []), ...weakSeeds];
        for (let off = 0; off < waves.length; off++) {
          const cand = waves[(idx + off) % waves.length];
          if (!cooled.includes(cand.title)) { idx = (idx + off) % waves.length; break; }
        }
        seed = waves[idx];
      }
      const slotSubNiche = b.retentionFeedback === true
        ? pickFeedbackSubNiche({ niches: subNicheList, summary: feedback.retentionSummary, recentSubNiches, dayIdx, slotIdx: k, slotsCount: b.slots.length })
        : subNicheList[(dayIdx * b.slots.length + k) % subNicheList.length];
      themesToday.push({
        seed: seed.title,
        subNiche: slotSubNiche,
        topic: buildResearchTopic(seed, slotSubNiche),
      });
    }
  }
  console.log(`[topics] ${themesToday.filter(Boolean).map(t => '← ' + (t.subNiche ? `[${t.subNiche}] ` : '') + (t.story ? t.story.title : t.seed).slice(0, 40)).join(' | ') || 'none — research unavailable'}`);

  const slotLimit = TOPUP_N > 0 ? Math.min(TOPUP_N, b.slots.length) : b.slots.length;
  let slotErrors = 0; // #35: a mid-loop throw used to kill the whole run silently
  const slotErrorMsgs = []; // 12-10: the reason goes into the alert (Slack explains it in plain words)
  const newShortLogs = [];
  const newSubjectEntries = [];
  for (let i = 0; i < slotLimit; i++) {
    let publishAt = null;
    try {
      if (coveredSlots.has(i)) {
        const hit = coveredSlots.get(i);
        console.log(`\n[${slug}] short ${i + 1}/${b.slots.length} already covered on YouTube (${hit.videoId} @ ${hit.publishAt}) — skipped`);
        results.push({ videoId: hit.videoId, publishAt: hit.publishAt, title: hit.title, comment: b.firstComment || `Which one hit hardest? 👇` });
        continue;
      }
      publishAt = nextSlotISO(b.slots[i]);
    console.log(`\n[${slug}] short ${i + 1}/${b.slots.length} → goes public ${publishAt}`);
    if (!themesToday[i]) {
      console.log('  ✗ no researched topic (trend research failed) — slot skipped (fail-closed, no static fallback)');
      continue;
    }
    // 2026-11-11 RETRY FIX: a dup-gate rejection used to consume the slot
    // silently — Nov 10 and 11 produced NO Shorts this way (titles kept
    // clustering on "Stoic Rule" variants and the guard skipped every time).
    // Now each rejection cools the seed, rotates to an unused trend topic, and
    // retries — up to 3 scripts per slot before failing with a phone alert.
    let script = null;
    const bannedTitles = []; // rejected titles — injected into the next attempt's prompt
    // 2026-11-23 GENERIC TITLE GUARD: "Do This Daily", "Rise Every Morning",
    // "Do This Every Morning" etc. consistently scored 13-53 views because they
    // lack a character/concept anchor for YouTube's audience matching. The model
    // is now prompted to avoid them, but this guard catches any that slip through
    // and forces a regeneration on the next attempt.
    const GENERIC_TITLE = /^(do this|try this|do that|rise every|do every|start every|do it|stop this|watch this)\b/i;
    // 12-05 TITLE VARIETY (kit titleVariety:true): the first draft already
    // sees the recent titles, and a title that opens on the same subject as
    // one of the last 6 is redrafted. The last attempt is kept regardless —
    // a slightly similar title is better than a missing day.
    if (b.titleVariety && recentTitles?.length && !themesToday[i].varietyNote) {
      themesToday[i].varietyNote = true;
      themesToday[i].topic += `\nRECENT TITLES on this channel: ${recentTitles.slice(0, 6).map((t) => `"${String(t).split('|')[0].trim()}"`).join(', ')}. Your thumb_headline must use a different subject AND a different shape from these (question, why/how line, bold claim, number, or named figure).`;
    }
    const isOverrideSlot = Boolean(themesToday[i]?.isOverride);
    const slotPrompt = (t) => (!isOverrideSlot && feedbackBlock ? `${t}\n${feedbackBlock}` : t);
    const addAvoidFigure = (cand) => {
      if (!b.script?.storyKind || isOverrideSlot) return;
      const fig = String(cand?.figure || cand?.subject || '').trim();
      if (!fig) return;
      page.avoidFigures = [...new Set([...(page.avoidFigures || []), fig])].slice(0, 10);
    };
    for (let attempt = 1; attempt <= 3 && !script; attempt++) {
      const cand = await generateYouTubeScript(page, slotPrompt(themesToday[i].topic), isOverrideSlot ? { avoidFigures: [] } : {});
      const candTitle = (cand.thumbHeadline || cand.hook || '').trim();
      const vagueReason = b.script?.storyKind === 'moment'
        ? findVagueTitleReason(candTitle, { figure: cand.figure, subject: cand.subject })
        : null;
      if (GENERIC_TITLE.test(candTitle) || vagueReason) {
        console.log(`  TITLE-QUALITY (attempt ${attempt}/3): ${vagueReason || `"${candTitle}" is generic`} — regenerating`);
        bannedTitles.push(candTitle);
        if (b.script?.storyKind === 'moment') {
          themesToday[i].topic += `\nYour thumb_headline MUST clearly name the real figure in the story (e.g. "Why Musashi...", "What Seneca...") and NEVER hide them behind "He", "She", "They", "The Emperor", or "A General".`;
        }
        continue;
      }
      const shape = !isOverrideSlot && b.titleVariety ? findShapeRepeat(candTitle, recentTitles) : null;
      if (shape && attempt < 3) {
        const isMoment = b.script?.storyKind === 'moment';
        console.log(`  TITLE-SHAPE (attempt ${attempt}/3): "${candTitle}" opens on "${titleAnchor(candTitle)}" like recent "${shape}" — ${isMoment ? 'switching figure' : 'redrafting'}`);
        bannedTitles.push(candTitle);
        addAvoidFigure(cand);
        themesToday[i].topic += isMoment
          ? `\nDo NOT build the title on "${titleAnchor(candTitle)}" — "${shape}" already did. Pick a COMPLETELY DIFFERENT historical person/figure (never hide the same person behind "He", "She", "The Emperor", or "A General").`
          : `\nDo NOT build the title on "${titleAnchor(candTitle)}" — "${shape}" already did. Pick another subject.`;
        continue;
      }
      if (shape) console.log(`  TITLE-SHAPE: last attempt kept despite opening like "${shape}"`);
      const dup = findDup(candTitle, recentTitles, seenThisRun);
      if (!dup) { script = cand; break; }
      console.log(`  GATE (attempt ${attempt}/3): "${candTitle}" ≈ "${dup}" — ${isOverrideSlot ? 'rewording title on override topic' : 'cooling seed, rotating topic, banning title'}`);
      bannedTitles.push(candTitle);
      if (isOverrideSlot) {
        const avoidList = [...new Set([...(recentTitles || []).slice(0, 10), ...bannedTitles])];
        themesToday[i].topic = buildShortOverridePrompt(themesToday[i].overrideText, {
          label: b.label,
          avoidTitles: avoidList,
          topicSource: b.topicSource || '',
        });
        continue;
      }
      addAvoidFigure(cand);
      if (themesToday[i]?.seed) rejectedSeeds.push(themesToday[i].seed);
      // 12-08 DIFFDAY: a rejected news title moves on to the next daily.dev story
      if (page.devStories?.length) {
        const nextStory = page.devStories.find((s) => !themesToday.some((x) => x.seed === s.seed) && !rejectedSeeds.includes(s.seed));
        if (!nextStory) { console.log('  no unused daily.dev stories left — giving up this slot'); break; }
        const avoidStories = [...new Set([...(recentTitles || []).slice(0, 10), ...bannedTitles])];
        themesToday[i] = { seed: nextStory.seed, story: nextStory, topic: devNewsTopic(nextStory, { label: b.label, avoidTitles: avoidStories }) };
        continue;
      }
      const waves2Raw = filterOnNicheSeeds(page.trend?.videos || [], OFF_NICHE, SEED_OPTS);
      const waves2 = slug === 'everstoke' ? filterEverstokeSeeds(waves2Raw) : waves2Raw;
      const alt = waves2.find((v) => v.title && !usedSeeds.includes(v.title) && !themesToday.some((x) => x.seed === v.title) && !rejectedSeeds.includes(v.title));
      if (!alt) { console.log('  no unused trend topics left — giving up this slot'); break; }
      // 2026-11-26 ROOT-CAUSE FIX: all 3 attempts generated the SAME title
      // ("RISE AFTER FAILURE") because (a) the titleExamples listed an already-
      // published title and (b) the retry topic never told the model the
      // rejected title was banned. The topic now carries the channel's existing
      // titles + the per-run ban list explicitly.
      const avoidList = [...new Set([...(recentTitles || []).slice(0, 10), ...bannedTitles])];
      themesToday[i] = {
        seed: alt.title,
        subNiche: themesToday[i].subNiche,
        topic: buildResearchTopic(alt, themesToday[i].subNiche, avoidList),
      };
    }
    if (!script) {
      console.log('  ✗ all attempts duplicate-gated — slot skipped with alert');
      const { sendAlert: alertDup } = await import('./lib/ntfy-alert.mjs');
      await alertDup({ text: `${slug}: ${b.slots.length - i > 1 ? 'a' : 'the daily'} Short was NOT produced — every topic attempt was rejected as a duplicate title (trend pool exhausted for today). Slot ${publishAt} will be empty. Rotate niches or research manually.`, title: `[${slug}] dup-gate exhausted — no short today` });
      results.push({ videoId: null, publishAt, title: 'GATE-EXHAUSTED', gateRejected: true });
      continue;
    }
    for (let t = 0; OFF_NICHE && t < 2 && hasOffNicheScript(script, OFF_NICHE); t++) {
      console.log('  off-niche drift — regenerating');
      script = await generateYouTubeScript(page, slotPrompt(themesToday[i].topic));
    }
    // (the dup gate moved up into the retry loop — a rejection no longer
    // consumes the slot silently)
    if (script.source === 'fallback') {
      // Quota out → the slot SKIPS. Recycle was REMOVED 09-18: re-uploading the
      // same file reads as reused content to YouTube and suppresses the channel
      // (fail-closed rule: a missing video is free, a reuse strike costs weeks).
      console.log('  ✗ no AI script — slot skipped (recycle removed 09-18)');
      continue;
    }
    let music = null;
    // 10-03: ONLY the channel's own approved tracks (music-review folders) —
    // no catalog rotation, no other music anywhere. 10-05: registry channels
    // (Studio wizard) have no keeper pool yet → mood-matched catalog rotation
    // until the user picks keepers (the original music-engine behavior).
    try {
      const pool = APPROVED_MUSIC[slug];
      music = pool?.length
        ? await pickApprovedTrack(pool, { allowOwn: !b.musicStrict })
        : (b.musicFeels?.length ? await pickMusicTrack(0, { feels: b.musicFeels }) : null);
      if (music) console.log(`  ♫ ${music.title} (${music.feel || 'mood'})`);
      else if (!pool?.length && !b.musicFeels?.length) console.log('  [music] no pool and no musicFeels — rendering without music');
    } catch (e) { console.log(`  [music] skipped: ${String(e.message).slice(0, 60)}`); }
    // 12-06: channels with an Instagram account also get the Instagram cut
    // (lib/ig-short.mjs); the YouTube render is the same with or without it
    // 12-08 DIFFDAY: a news Short cites its story and carries the story's tags
    if (themesToday[i]?.story) {
      script.sourceUrl = themesToday[i].story.url;
      script.storyTags = themesToday[i].story.tags;
      script.storyTitle = themesToday[i].story.title;
      script.storySummary = themesToday[i].story.summary;
      script.storySource = themesToday[i].story.source;
    }
    const out = await renderYouTubeScriptShort(page, script, music, igHandle(slug) ? { igVariant: { handle: igHandle(slug) } } : {});
    const meta = buildScriptMeta(page, script, music ? `${music.title} — ${music.credit}` : '');

    const stamp = `${Date.now()}-s${i}`;
    // #53: the .json is the FB/IG cross-post pickup marker — it is written
    // only after both gates pass, so a rejected render can never be
    // scheduled downstream. The .mp4 alone (no .json) is invisible to the
    // drain loops and gets unlinked on rejection.
    fs.mkdirSync(`fb-outbox/${slug}`, { recursive: true });
    const mp4Path = `fb-outbox/${slug}/${stamp}.mp4`;
    fs.writeFileSync(mp4Path, out.buffer);

    if (!validateUploadOrSkip(mp4Path, meta.title, (m) => console.log(m), Number(b.script?.minSeconds) || 20)) {
      if (themesToday[i]?.seed) rejectedSeeds.push(themesToday[i].seed); // cool the source (#91)
      results.push({ videoId: null, publishAt, title: meta.title, gateRejected: true });
      try { fs.unlinkSync(mp4Path); } catch { }
      continue;
    }
    // GATE: final check on the exact upload title (meta can reword script.title)
    const metaDup = findDup(meta.title, recentTitles, seenThisRun);
    if (metaDup) {
      console.log(`  GATE: duplicate upload title "${meta.title}" ≈ "${metaDup}" — upload skipped`);
      if (themesToday[i]?.seed) rejectedSeeds.push(themesToday[i].seed); // cool the source (#91)
      results.push({ videoId: null, publishAt, title: meta.title, gateRejected: true });
      try { fs.unlinkSync(mp4Path); } catch { }
      continue;
    }
    // Instagram cut beside the YouTube file; the IG poster prefers it (igVideoFile)
    let igVideoFile;
    if (out.igBuffer) {
      igVideoFile = `fb-outbox/${slug}/${stamp}.ig.mp4`;
      try { fs.writeFileSync(igVideoFile, out.igBuffer); } catch (e) { igVideoFile = undefined; console.log(`  [IG cut] not saved: ${e.message}`); }
    }
    const outboxJsonPath = `fb-outbox/${slug}/${stamp}.json`;
    const outboxMeta = { videoFile: mp4Path, ...(igVideoFile ? { igVideoFile } : {}), publishAt, title: meta.title, description: meta.description, tags: meta.tags, slug };
    fs.writeFileSync(outboxJsonPath, JSON.stringify(outboxMeta, null, 2));
    seenThisRun.push(meta.title);
    const res = await yt.videos.insert({
      part: ['snippet', 'status'],
      requestBody: {
        // 12-05: language from the kit (Urdu channel: 'ur'); every other channel stays 'en'.
        // aiDisclosure kits also set YouTube's altered/synthetic content flag.
        // meta.description already carries the 3 visible hashtags above the music credit.
        snippet: { title: meta.title, description: meta.description, tags: meta.tags, categoryId: b.categoryId || '27', defaultLanguage: b.language || 'en', defaultAudioLanguage: b.language || 'en' },
        status: { privacyStatus: 'private', publishAt, selfDeclaredMadeForKids: false, ...(b.aiDisclosure ? { containsSyntheticMedia: true } : {}) }
      },
      media: { body: Readable.from(out.buffer) }
    });
    const videoId = res.data.id;
    try { fs.writeFileSync(outboxJsonPath, JSON.stringify({ ...outboxMeta, videoId }, null, 2)); } catch { }
    // #99 shared-pool ledger: count this successful upload (persisted by the
    // end-of-run state write below, which spreads state[slug])
    state[slug] = state[slug] || {};
    state[slug].uploadsToday = nextCounter(state[slug].uploadsToday);
    console.log(`  ✓ queued ${videoId} → https://youtube.com/shorts/${videoId}`);
    if (themesToday[i]?.isOverride) {
      const cleared = await consumeTopicOverride(slug, themesToday[i].overrideText);
      console.log(`  [override] ${cleared ? 'consumed' : 'kept (changed/cleared meanwhile)'}: "${themesToday[i].overrideText}"`);
    }
    // 12-10: Slack "scheduled" notice (no-op without SLACK_WEBHOOK_URL, never throws)
    await notifyScheduled({ slug, name: b.label, kind: 'Short', title: meta.title, videoId, publishAt });
    if (out.thumb) {
      await waitForVideoProcessing(yt, videoId);
      try { await yt.thumbnails.set({ videoId, media: { body: Readable.from(out.thumb) } }); console.log('  ✓ thumbnail set'); } catch (e) { console.log(`  ⚠ thumbnail set FAILED (${String(e?.message || e).slice(0, 120)})`); }
    }
    else console.log('  ⚠ no thumbnail rendered — video keeps its auto frame');
    // 12-05: the comment is posted by first-comments.mjs once the video is public
    // (YouTube rejects comments on private videos, so posting here always failed)
    // archive the render (GitHub Release asset, <videoId>.mp4) so the recycler
    // never needs to download from YouTube
    try {
      if (process.env.GH_TOKEN || process.env.GITHUB_PAT) {
        await archiveUpload(videoId, `fb-outbox/${slug}/${stamp}.mp4`, (m) => console.log('  ' + m));
        if (igVideoFile && fs.existsSync(igVideoFile)) {
          await archiveUpload(`${videoId}.ig`, igVideoFile, (m) => console.log('  ' + m));
        }
      }
    } catch (e) { console.log(`  [archive] skipped: ${String(e.message).slice(0, 60)}`); }
    results.push({ videoId, publishAt, title: meta.title, comment: b.firstComment || `Which one hit hardest? 👇` });
    newSubjectEntries.push(buildSubjectEntry({
      title: meta.title,
      script,
      story: themesToday[i]?.story || null,
      publishAt,
    }));
    if (b.retentionFeedback === true) {
      newShortLogs.push(buildShortLogEntry({
        videoId,
        title: meta.title,
        script,
        subNiche: themesToday[i]?.subNiche || '',
        seed: themesToday[i]?.seed || '',
        seconds: out.duration,
        publishAt,
      }));
    }

    // ---- Video frames → FB image posts ----
    // 2026-10-23 owner: platforms paused (YouTube-only focus) — skip FB images
    if (process.env.PLATFORMS_PAUSED !== '0') {
      console.log('  [fb-image] skipped (platforms paused — YouTube-only focus)');
    } else try {
      const videoFile = `fb-outbox/${slug}/${stamp}.mp4`;
      const pageId = fbPageId(slug); // canonical map — lib/registry.mjs (was drifted: one channel pointed at a retired page, #38)
      if (pageId && process.env.FB_PAGE_TOKEN) {
        const pageTokenRes = await fetch(`https://graph.facebook.com/v20.0/me/accounts?fields=access_token&access_token=${process.env.FB_PAGE_TOKEN}`);
        const pageData = (await pageTokenRes.json()).data || [];
        const pageToken = pageData.find(p => p.id === pageId)?.access_token || process.env.FB_PAGE_TOKEN;

        // Extract 3 frames at key moments
        for (const pct of [0.3, 0.5]) {
          const ts = Math.round(parseFloat(out.duration || '50') * pct);
          const frameFile = `fb-outbox/${slug}/${stamp}-f${Math.round(pct*100)}.jpg`;
          execFileSync(FF, ["-y", '-v', 'error', '-ss', String(ts), '-i', videoFile, '-frames:v', '1', '-vf', 'scale=1080:1350:force_original_aspect_ratio=increase,crop=1080:1350,quality=90', frameFile], { timeout: 30000 });

          const form = new FormData();
          form.append('source', new Blob([fs.readFileSync(frameFile)], { type: 'image/jpeg' }), 'post.jpg');
          form.append('caption', `${meta.title}\n\nFollow for daily ${b.kwShort}. ${b.hashtags || ''}`.slice(0, 3000));
          const photoRes = await fetch(`https://graph.facebook.com/v20.0/${pageId}/photos?access_token=${encodeURIComponent(pageToken)}`, { method: 'POST', body: form });
          const photoData = await photoRes.json();
          if (photoData.id) console.log(`  ✓ FB image posted (${photoData.id})`);
          break; // only post 1 frame per Short (don't spam)
        }
      }
    } catch (e) { console.log('  [fb-image] skipped:', String(e.message).slice(0, 60)); }
    } catch (e) {
      // #35: isolate the slot failure — record it, keep the remaining slots
      slotErrors++;
      slotErrorMsgs.push(String(e?.message || e).slice(0, 160));
      console.log(`  ✗ slot ${i + 1} failed: ${String(e.message).slice(0, 140)} — continuing to next slot`);
      results.push({ videoId: null, publishAt: publishAt || null, title: null, slotError: true });
    }
  }
  if (!EPISODE_ONLY) {
    // Heal run with produced reels covers the next cycle — suppress the morning
    // full run ONLY when tomorrow's slots are actually covered by healed reels
    // (#37: the old any-result rule suppressed after a reel landed TODAY,
    // causing day-on/day-off oscillation; partial tomorrow-coverage no longer
    // blanks the whole day). #35: error/gate slots never count.
    const tomorrowStr = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const anyUploaded = results.some(r => r && r.videoId);
    state[slug] = {
      ...(state[slug] || {}),
      lastRunDate: resolveLastRunDate({
        results,
        slotsCount: b.slots.length,
        today,
        tomorrowStr,
        prevLastRunDate: state[slug]?.lastRunDate,
        topupCount: TOPUP_N,
      }),
      ...(TOPUP_N > 0 && anyUploaded ? { healedDate: today, healedCount: results.length } : {}),
      usedTrendSeeds: [...usedSeeds, ...themesToday.filter((t) => t && !t.isOverride).map(t => t.seed)].slice(-40),
      cooldownSeeds: [...new Set([...(state[slug]?.cooldownSeeds || []), ...rejectedSeeds])].slice(-12),
      todayTopics: themesToday.filter(Boolean).map(t => ({ at: today, topic: t.seed })),
      // 10-05: durable title history — lastVideos alone only ever held the last
      // run, which is why cross-day duplicates went unnoticed for weeks
      titleHistory: [...(state[slug]?.titleHistory || []), ...results.filter(r => r.videoId).map(r => ({ t: r.title, at: r.publishAt }))].slice(-60),
      subjectHistory: appendSubjectHistory(state[slug]?.subjectHistory, newSubjectEntries),
      lastVideos: results, deepdiveDate: state[slug]?.deepdiveDate || null,
      ...(b.retentionFeedback === true ? {
        shortsLog: appendShortsLog(feedback.shortsLog, newShortLogs),
        ...(feedback.retentionSummary ? { retentionSummary: feedback.retentionSummary } : {}),
      } : {}),
    };
    saveState();
  }
  // #35: failed slots must not look like success — the state above already
  // carries this run's error markers (so verify-run reports THIS run
  // truthfully, not yesterday's), the owner gets the push, and the pipeline
  // sees a real failure instead of exit 0.
  if (slotErrors) {
    try {
      const { sendAlert } = await import('./lib/ntfy-alert.mjs');
      await sendAlert({ text: `${slug}: ${slotErrors} Shorts slot(s) failed mid-run — state saved with error markers, remaining slots were still attempted. Error: ${slotErrorMsgs.join(' | ') || 'unknown'}`, title: `[${slug}] Shorts slots failed` });
    } catch { }
    process.exit(1);
  }
  }
} else {
  console.log(`[${slug}] Shorts already done today — episode-only pass`);
}

// Daily long-form episode (yt-deepdive has its own once-per-day state guard)
if (RUN_EPISODE) {
  console.log(`\n[${slug}] producing today's deep-dive episode...`);
  const dd = spawnSync('node', [b.language === 'ur' ? 'yt-deepdive-ur.mjs' : 'yt-deepdive.mjs', slug], { stdio: 'inherit' });
  console.log(`[${slug}] deep-dive exit: ${dd.status}`);
} else {
  console.log(`[${slug}] episode step skipped`);
}
