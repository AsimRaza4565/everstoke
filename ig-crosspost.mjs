// Cross-posts produced Shorts to the mapped Instagram accounts as Reels.
// Chain: public host (uguu/catbox/x0.at) -> IG media container (fallback: resumable upload) -> publish.
// Usage: node ig-crosspost.mjs                       # scan fb-outbox/
//        node ig-crosspost.mjs <video.mp4> <slug>    # post one file now
import fs from 'node:fs';
import path from 'node:path';
import { google } from 'googleapis';
import { hostImagePublicly } from './threads-publisher.mjs';
import {
  applyLiveYouTubeMeta,
  buildIgCaption,
  buildIgMediaPayload,
  isIgPaused,
  isIgReelEligible,
  pickBestYouTubeThumb,
  pickShortsAspectRatioThumb,
  resolveOutboxVideoId,
  selectNextIgSlot,
} from './lib/ig-format.mjs';
import { resolveIgCoverUrl } from './lib/ig-cover.mjs';
import { loadChannelState } from './lib/state.mjs';
import { findArchiveAsset } from './yt-archive.mjs';
import { channelName, igFailedText, postSlack, publishedText } from './lib/slack.mjs';

import { loadEnv, envOf } from './lib/env.mjs';
import { wrapYouTubeClient } from './lib/usage-ledger.mjs';
loadEnv();
const FB_PAGE_TOKEN = process.env.FB_PAGE_TOKEN || '';

const PAGE_MAP = {
  // everstoke adoption: Everstoke Page linked to IG @everstoke_a5h
  'everstoke': '1454565747743660',
  // Ankahi Tareekh Page linked to IG @ankahi_tareekh_a5h
  'ankahi-tareekh': '1542832752243055',
};
const HASHTAGS = {
  'everstoke': '#motivation #discipline #stoicism #mindset #selfimprovement',
  'ankahi-tareekh': '#tareekh #urduhistory #historyinurdu #islamichistory #ankahitareekh',
};

let tokensCache = null;
let tokensCacheErr = '';
async function getPageToken(pageId) {
  if (!pageId) return {};
  if (!tokensCache) {
    tokensCache = {};
    tokensCacheErr = '';
    try {
      const res = await fetch(`https://graph.facebook.com/v20.0/me/accounts?fields=id,name,access_token,instagram_business_account{username,id}&limit=500&access_token=${encodeURIComponent(FB_PAGE_TOKEN)}`);
      const data = await res.json();
      if (data.error?.message) tokensCacheErr = data.error.message;
      for (const p of data.data || []) tokensCache[p.id] = { token: p.access_token, igId: p.instagram_business_account?.id || null };
    } catch (e) { tokensCacheErr = e?.message || ''; }

    // If FB_PAGE_TOKEN is a direct Page Access Token, /me IS the Page itself
    if (!tokensCache[pageId]) {
      try {
        const res2 = await fetch(`https://graph.facebook.com/v20.0/me?fields=id,name,instagram_business_account{username,id}&access_token=${encodeURIComponent(FB_PAGE_TOKEN)}`);
        const data2 = await res2.json();
        if (data2.id && data2.instagram_business_account?.id) {
          tokensCache[data2.id] = { token: FB_PAGE_TOKEN, igId: data2.instagram_business_account.id };
        }
      } catch { }
    }
  }
  return tokensCache[pageId] || { error: tokensCacheErr };
}

function seoCaption(meta) {
  return buildIgCaption(meta, HASHTAGS[meta.slug] || '#motivation #mindset #success');
}

async function createIgContainer(igId, pageToken, payload, onError) {
  const res = await fetch(`https://graph.facebook.com/v21.0/${igId}/media?access_token=${encodeURIComponent(pageToken)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!data.id) {
    const msg = `IG container failed: ${JSON.stringify(data).slice(0, 140)}`;
    console.log(`  ✗ ${msg}`);
    onError?.(msg);
    return null;
  }
  return data;
}

async function waitForIgContainer(pageToken, creationId, onError) {
  let status = 'IN_PROGRESS';
  for (let i = 0; i < 60; i++) { // #64: 6 min — longer encodes were dropped for the slot at 3 min
    await new Promise(r => setTimeout(r, 6000));
    const stRes = await fetch(`https://graph.facebook.com/v21.0/${creationId}?fields=status_code,status&access_token=${encodeURIComponent(pageToken)}`);
    const stData = await stRes.json();
    status = stData.status_code;
    if (status === 'FINISHED') return true;
    if (status === 'ERROR') {
      const msg = `IG container ERROR: ${JSON.stringify(stData.status || stData).slice(0, 160)}`;
      console.log(`  ✗ ${msg}`);
      onError?.(msg);
      return false;
    }
    console.log(`  [ig] processing... (${status})`);
  }
  const msg = `IG: container not FINISHED — ${status}`;
  console.log(`  ✗ ${msg}`);
  onError?.(msg);
  return false;
}

async function createContainerWithCoverFallback(igId, pageToken, payloadArgs, onError) {
  let created = await createIgContainer(igId, pageToken, buildIgMediaPayload(payloadArgs), onError);
  if (!created?.id && payloadArgs.coverUrl) {
    console.log('  [ig] retrying container without custom cover_url...');
    created = await createIgContainer(igId, pageToken, buildIgMediaPayload({ ...payloadArgs, coverUrl: null }), onError);
  }
  return created;
}

async function createResumableReelContainer(igId, pageToken, videoBuffer, mediaType, caption, { slug = '', coverUrl = null, usedIgCut = false, onError } = {}) {
  console.log('  [ig] trying Meta resumable upload fallback...');
  const init = await createContainerWithCoverFallback(igId, pageToken, {
    slug,
    mediaType,
    caption,
    coverUrl,
    resumable: true,
    usedIgCut,
  }, onError);
  if (!init?.id) return null;

  const uploadUrl = init.uri || `https://rupload.facebook.com/ig-api-upload/v21.0/${init.id}`;
  const upRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `OAuth ${pageToken}`,
      offset: '0',
      file_size: String(videoBuffer.length),
      'Content-Type': 'application/octet-stream'
    },
    body: videoBuffer,
    signal: AbortSignal.timeout(120000)
  });
  if (!upRes.ok) {
    const errTxt = (await upRes.text()).slice(0, 160);
    const msg = `IG resumable upload failed (HTTP ${upRes.status}): ${errTxt}`;
    console.log(`  ✗ ${msg}`);
    onError?.(msg);
    return null;
  }
  return (await waitForIgContainer(pageToken, init.id, onError)) ? init.id : null;
}

async function postIgReel(slug, videoBuffer, meta, { onError } = {}) {
  const pageId = PAGE_MAP[slug];
  if (!pageId) { console.log(`  [ig] ${slug}: no FB Page ID in PAGE_MAP — skipped`); return null; }
  const { token: pageToken, igId, error: tokenErr } = await getPageToken(pageId);
  if (!pageToken || !igId) {
    const msg = tokenErr ? `IG token/account error for ${slug}: ${tokenErr}` : `IG: no linked account for ${slug}`;
    console.log(`  ✗ ${msg}`);
    onError?.(msg);
    return null;
  }

  const mediaType = meta.kind === 'episode' ? 'VIDEO' : 'REELS';
  const caption = seoCaption(meta);
  const usedIgCut = hasIgCut(meta) || meta?.isIgCut === true;
  let coverUrl = null;
  if (mediaType === 'REELS' && (meta?.thumbnailUrl || meta?.shortsThumbUrl)) {
    const fallbackUrl = meta?.shortsThumbUrl || null;
    coverUrl = await resolveIgCoverUrl(meta.thumbnailUrl, { fallbackUrl });
    if (coverUrl && fallbackUrl && coverUrl === fallbackUrl) {
      console.log('  [ig] temp hosts unavailable — using live YT shortsAspectRatio cover');
    } else {
      console.log(coverUrl ? '  [ig] cover ready from live YT thumbnail' : '  [ig] live YT cover unavailable — using video frame');
    }
  }
  let creationId = null;

  if (meta?.releaseVideoUrl) {
    console.log(`  [ig] trying direct release asset URL...`);
    const created = await createContainerWithCoverFallback(igId, pageToken, {
      slug,
      mediaType,
      caption,
      videoUrl: meta.releaseVideoUrl,
      coverUrl,
      usedIgCut,
    }, onError);
    if (created?.id && await waitForIgContainer(pageToken, created.id, onError)) {
      creationId = created.id;
    }
  }

  if (!creationId && videoBuffer) {
    console.log('  [ig] hosting video publicly...');
    const hosted = await hostImagePublicly(videoBuffer, 'video/mp4', 'reel.mp4');
    if (hosted) {
      const created = await createContainerWithCoverFallback(igId, pageToken, {
        slug,
        mediaType,
        caption,
        videoUrl: hosted,
        coverUrl,
        usedIgCut,
      }, onError);
      if (created?.id && await waitForIgContainer(pageToken, created.id, onError)) {
        creationId = created.id;
      }
    } else {
      console.log('  ✗ IG: public hosting unavailable');
    }

    if (!creationId) {
      creationId = await createResumableReelContainer(igId, pageToken, videoBuffer, mediaType, caption, { slug, coverUrl, usedIgCut, onError });
    }
  }
  if (!creationId) return null;

  const pubRes = await fetch(`https://graph.facebook.com/v21.0/${igId}/media_publish?creation_id=${creationId}&access_token=${encodeURIComponent(pageToken)}`, { method: 'POST' });
  let pubData = await pubRes.json();
  // #62: the publish POST may have landed while its response was lost — one
  // retry against the SAME container (re-publishing a published container
  // errors, it cannot duplicate) instead of recreating container + hosting
  if (!pubData.id) {
    await new Promise(r => setTimeout(r, 4000));
    pubData = await fetch(`https://graph.facebook.com/v21.0/${igId}/media_publish?creation_id=${creationId}&access_token=${encodeURIComponent(pageToken)}`, { method: 'POST' }).then(r => r.json());
  }
  if (pubData.id) { console.log(`  ✓ IG Reel PUBLISHED → @${(await getPageToken(pageId), '')}${meta.slug} (post ${pubData.id})`); return pubData.id; }
  const msg = `IG publish failed: ${JSON.stringify(pubData).slice(0, 140)}`;
  console.log(`  ✗ ${msg}`);
  onError?.(msg);
  return null;
}

// 12-06: the Instagram cut (lib/ig-short.mjs) when the render made one and it
// is still on disk; otherwise the YouTube file, as before
function hasIgCut(meta) {
  return Boolean(meta?.igVideoFile && fs.existsSync(path.resolve(meta.igVideoFile)));
}
function igVideoOf(meta) {
  return hasIgCut(meta) ? meta.igVideoFile : meta.videoFile;
}

function channelAuth(slug) {
  const raw = envOf(`YT_TOKEN_${slug.toUpperCase().replace(/-/g, '_')}`)
    || (fs.existsSync(path.join('yt-mcp', 'channels', slug, 'token.json'))
      ? fs.readFileSync(path.join('yt-mcp', 'channels', slug, 'token.json'), 'utf8') : '');
  const t = JSON.parse(raw || '{}');
  if (!t.refresh_token) throw new Error(`no YT token for ${slug}`);
  const clientId = envOf('YOUTUBE_CLIENT_ID');
  const clientSecret = envOf('YOUTUBE_CLIENT_SECRET');
  if (!clientId || !clientSecret) throw new Error('missing YOUTUBE_CLIENT_ID/SECRET');
  const a = new google.auth.OAuth2(clientId, clientSecret);
  a.setCredentials({ refresh_token: t.refresh_token });
  return a;
}

// Fetch live YT snippet + status in one batch call per channel (1 quota unit/50 IDs).
// Returns null if YouTube auth/API is unavailable so callers can fail gracefully.
async function fetchYouTubeMap(slug, videoIds) {
  const ids = [...new Set((videoIds || []).filter(Boolean))];
  if (!ids.length) return {};
  try {
    const yt = wrapYouTubeClient(google.youtube({ version: 'v3', auth: channelAuth(slug) }), slug);
    const byId = Object.fromEntries(ids.map((id) => [id, null]));
    for (let i = 0; i < ids.length; i += 50) {
      const r = await yt.videos.list({ part: ['snippet', 'status'], id: ids.slice(i, i + 50) });
      for (const item of r.data.items || []) byId[item.id] = item;
    }
    return byId;
  } catch (e) {
    console.log(`[ig] ${slug}: live YouTube check unavailable (${String(e?.message || e).slice(0, 100)}) — using cached metadata`);
    return null;
  }
}

function parseFlagValue(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx !== -1 && argv[idx + 1] && !argv[idx + 1].startsWith('--')) return argv[idx + 1].trim();
  const eq = argv.find((a) => a.startsWith(`${flag}=`));
  return eq ? eq.slice(flag.length + 1).trim() : '';
}

function markOutboxSkipped(dir, st, item, dirPath, reason) {
  console.log(`[ig] ${dir}: ${reason} (${item.videoId || item.filename})`);
  st[dir] = st[dir] || { posted: [] };
  if (!st[dir].posted.includes(item.stampKey)) st[dir].posted.push(item.stampKey);
  if (st[dir].posted.length > 12) st[dir].posted = st[dir].posted.slice(-12);
  saveSlotState(st);
  if (dirPath && item.filename) {
    try { fs.renameSync(path.join(dirPath, item.filename), path.join(dirPath, item.filename) + '.done'); } catch { }
  }
}

async function findRecentIgMatch(slug, title) {
  const want = String(title || '').trim();
  if (!want) return null;
  try {
    const { token: dedupToken, igId: dedupIg } = await getPageToken(PAGE_MAP[slug] || '');
    if (!dedupToken || !dedupIg) return null;
    const mRes = await fetch(`https://graph.facebook.com/v21.0/${dedupIg}/media?fields=id,caption&limit=15&access_token=${encodeURIComponent(dedupToken)}`);
    const mJson = await mRes.json();
    return (mJson.data || []).find((x) => String(x.caption || '').includes(want)) || null;
  } catch {
    return null;
  }
}

// ---------- main ----------
const ytVideoArg = parseFlagValue(process.argv, '--yt');
if (ytVideoArg) {
  const nonFlags = process.argv.slice(2).filter((a, i, arr) => !a.startsWith('--') && arr[i - 1] !== '--yt' && arr[i - 1] !== '--channel');
  const slug = parseFlagValue(process.argv, '--channel') || nonFlags.find((a) => PAGE_MAP[a]) || nonFlags[0] || '';
  if (!slug || !PAGE_MAP[slug]) {
    console.log(`[ig] usage: node ig-crosspost.mjs --yt <videoId> <slug>`);
    process.exit(1);
  }
  const ytById = await fetchYouTubeMap(slug, [ytVideoArg]);
  const ytVideo = ytById?.[ytVideoArg];
  if (!ytVideo) {
    console.log(`[ig] ${slug}: YouTube video ${ytVideoArg} not found (or YT lookup unavailable)`);
    process.exit(1);
  }
  const privacy = ytVideo.status?.privacyStatus;
  if (privacy !== 'public' && !process.argv.includes('--force')) {
    console.log(`[ig] ${slug}: ${ytVideoArg} is ${privacy} on YouTube (pass --force to post anyway)`);
    process.exit(0);
  }
  const dup = !process.argv.includes('--force') ? await findRecentIgMatch(slug, ytVideo.snippet?.title) : null;
  if (dup) {
    console.log(`= [ig] ${slug}: already published (media ${dup.id}) — skipped`);
    process.exit(0);
  }
  const igAsset = await findArchiveAsset(`${ytVideoArg}.ig`).catch(() => null);
  const ytAsset = igAsset ? null : await findArchiveAsset(ytVideoArg).catch(() => null);
  const asset = igAsset || ytAsset;
  if (!asset?.downloadUrl) {
    console.log(`[ig] ${slug}: no release archive asset found for ${ytVideoArg}`);
    process.exit(1);
  }
  const meta = {
    slug,
    videoId: ytVideoArg,
    title: ytVideo.snippet?.title || '',
    description: ytVideo.snippet?.description || '',
    tags: ytVideo.snippet?.tags || [],
    thumbnailUrl: pickBestYouTubeThumb(ytVideo.snippet?.thumbnails),
    shortsThumbUrl: pickShortsAspectRatioThumb(ytVideo.snippet?.thumbnails),
    publishAt: ytVideo.status?.publishAt || ytVideo.snippet?.publishedAt || null,
    isIgCut: Boolean(igAsset),
    releaseVideoUrl: asset.downloadUrl,
  };
  let videoBuffer = null;
  const id = await postIgReel(slug, videoBuffer, meta, {
    onError: async (m) => console.log(`  [ig --yt] note: ${m}`),
  });
  if (!id && asset.url) {
    const tok = process.env.GH_TOKEN || process.env.GITHUB_PAT || '';
    const dl = await fetch(asset.url, {
      headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), Accept: 'application/octet-stream', 'User-Agent': 'quarry-archive' },
      redirect: 'follow',
    });
    if (dl.ok) {
      videoBuffer = Buffer.from(await dl.arrayBuffer());
      await postIgReel(slug, videoBuffer, { ...meta, releaseVideoUrl: undefined });
    }
  }
  process.exit(0);
}

const oneFile = process.argv[2];
if (oneFile && !oneFile.startsWith('--')) {
  const slug = process.argv[3];
  const metaFile = oneFile.replace(/\.mp4$/, '.json');
  const meta = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8'))
    : { title: 'Daily Investing Wisdom', description: 'Investing psychology and market wisdom for long-term wealth.', slug, isIgCut: oneFile.endsWith('.ig.mp4') };
  await postIgReel(slug, fs.readFileSync(oneFile), meta);
  process.exit(0);
}

// ---------- slot mode: post ONE queued reel per channel (ig-slot-poster.yml) ----------
// IG has no scheduling API, so instead of posting everything the moment a run
// finishes, the slot poster calls this 3x/day. Posted stamps are tracked in
// yt-mcp/ig-state.json because the outbox cache is immutable between slots.
const SLOT_STATE_FILE = 'yt-mcp/ig-state.json';
const loadSlotState = () => { try { return JSON.parse(fs.readFileSync(SLOT_STATE_FILE, 'utf8')); } catch { return {}; } };
const saveSlotState = (s) => { fs.mkdirSync(path.dirname(SLOT_STATE_FILE), { recursive: true }); fs.writeFileSync(SLOT_STATE_FILE, JSON.stringify(s, null, 2)); };

function pruneOutboxQueue(outboxRoot = 'fb-outbox', state = loadSlotState()) {
  if (!fs.existsSync(outboxRoot)) return;
  for (const dir of fs.readdirSync(outboxRoot)) {
    const d = path.join(outboxRoot, dir);
    if (!fs.statSync(d).isDirectory()) continue;
    const posted = new Set(state[dir]?.posted || []);
    const activeVideos = new Set();
    const files = fs.readdirSync(d);

    for (const f of files) {
      if ((!f.endsWith('.json') && !f.endsWith('.fb-done')) || f.endsWith('.done')) continue;
      const full = path.join(d, f);
      let meta = null;
      try { meta = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { }
      const stampKey = f.replace(/\.json.*$/, '');
      const drop = posted.has(stampKey) || (meta && !isIgReelEligible({ filename: f, meta }));
      if (drop) {
        try { fs.unlinkSync(full); } catch { }
      } else if (meta?.videoFile) {
        activeVideos.add(path.resolve(meta.videoFile));
        if (meta.igVideoFile) activeVideos.add(path.resolve(meta.igVideoFile)); // 12-06 Instagram cut
      }
    }

    for (const f of fs.readdirSync(d)) {
      const full = path.join(d, f);
      if (f.endsWith('.done') || f.startsWith('ep-')) {
        try { fs.unlinkSync(full); } catch { }
      } else if (f.endsWith('.mp4') && !activeVideos.has(path.resolve(full))) {
        try { fs.unlinkSync(full); } catch { }
      }
    }
  }
}

if (process.argv.includes('--prune')) {
  pruneOutboxQueue();
  console.log('[ig] pruned posted/ineligible outbox entries');
  process.exit(0);
}

if (process.argv.includes('--one')) {
  const st = loadSlotState();
  const forceVideoId = parseFlagValue(process.argv, '--video-id') || String(process.env.IG_FORCE_VIDEO_ID || '').trim();
  const forceTitleInput = parseFlagValue(process.argv, '--title') || String(process.env.IG_FORCE_TITLE || '').trim();
  const forceSlot = process.argv.includes('--force') || Boolean(forceVideoId);
  const onlyChannel = parseFlagValue(process.argv, '--channel') || String(process.env.IG_CHANNEL || '').trim();
  const allDirs = fs.existsSync('fb-outbox')
    ? fs.readdirSync('fb-outbox').filter((dir) => fs.statSync(path.join('fb-outbox', dir)).isDirectory())
    : [];
  const targetDirs = onlyChannel ? allDirs.filter((d) => d === onlyChannel) : allDirs;
  if (onlyChannel && !targetDirs.length) {
    console.log(`[ig] ${onlyChannel}: outbox empty — nothing pending for this slot`);
  }
  for (const dir of targetDirs) {
    if (!forceVideoId && isIgPaused(st, dir)) {
      console.log(`[ig] ${dir}: Instagram paused — skipped this slot`);
      continue;
    }
    if (forceVideoId && isIgPaused(st, dir)) {
      console.log(`[ig] ${dir}: force-publishing ${forceVideoId} (bypassing IG pause)`);
    }
    const d = path.join('fb-outbox', dir);
    const posted = new Set(st[dir]?.posted || []);
    const channelState = loadChannelState(dir);
    let entries = fs.readdirSync(d)
      .filter(f => (f.endsWith('.json') || f.endsWith('.fb-done')) && !f.endsWith('.done'))
      .map(f => {
        const mf = path.join(d, f);
        const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
        const resolvedId = resolveOutboxVideoId(m, channelState);
        const metaWithId = resolvedId && !m.videoId ? { ...m, videoId: resolvedId } : m;
        const vp = path.resolve(igVideoOf(metaWithId));
        const videoExists = fs.existsSync(vp);
        const fileBytes = videoExists ? fs.statSync(vp).size : 0;
        return { filename: f, metaFile: mf, meta: metaWithId, videoPath: vp, videoExists, fileBytes };
      });

    const unpostedIds = entries
      .filter((e) => !posted.has(e.filename.replace(/\.json.*$/, '')))
      .map((e) => e.meta?.videoId)
      .filter(Boolean);
    if (forceVideoId && !unpostedIds.includes(forceVideoId)) unpostedIds.push(forceVideoId);
    const ytById = await fetchYouTubeMap(dir, unpostedIds);
    if (ytById) {
      entries = entries.map((e) => {
        const vid = e.meta?.videoId;
        const hasLookup = Boolean(vid && Object.prototype.hasOwnProperty.call(ytById, vid));
        return applyLiveYouTubeMeta(e, hasLookup ? ytById[vid] : null, { hasLiveLookup: hasLookup, slug: dir });
      });
    }
    const forceTitles = [
      forceTitleInput,
      ytById?.[forceVideoId]?.snippet?.title || '',
    ].filter(Boolean);

    const { chosen: rawChosen, skippedIneligible, missingVideo, deferred, skippedTitle, skippedDeleted } = selectNextIgSlot(entries, posted, {
      force: forceSlot,
      forceVideoId,
      forceTitles,
      skipTitles: st[dir]?.skipTitles || [],
    });
    // Ensure a forced video matched by title also carries full live YT metadata & 9:16 cover URL.
    const chosen = rawChosen && forceVideoId && ytById?.[forceVideoId] && rawChosen.meta?.videoId !== forceVideoId
      ? applyLiveYouTubeMeta(rawChosen, ytById[forceVideoId], { hasLiveLookup: true, slug: dir })
      : rawChosen;
    // 12-10: a reel the owner removed (or deleted on YouTube) is marked done, never posted
    if (!forceVideoId) {
      for (const item of skippedTitle || []) {
        markOutboxSkipped(dir, st, item, d, 'skipped by owner');
      }
      for (const item of skippedDeleted || []) {
        markOutboxSkipped(dir, st, item, d, 'skipped — deleted on YouTube');
      }
    }
    for (const f of skippedIneligible) console.log(`[ig] ${dir}: skipped non-reel/oversized (${f})`);
    for (const f of missingVideo) console.log(`[ig] ${dir}: missing video for ${f} — skipped`);
    for (const item of deferred) {
      const why = item.ytPrivacyStatus && item.ytPrivacyStatus !== 'public'
        ? `YT status ${item.ytPrivacyStatus}, scheduled ${item.publishAt || 'unscheduled'}`
        : `scheduled ${item.publishAt}`;
      console.log(`[ig] ${dir}: deferred reel (${item.filename}, ${why})`);
    }

    if (!chosen) { console.log(`[ig] ${dir}: ${forceVideoId ? `no cached outbox match for ${forceVideoId}` : 'nothing pending for this slot'}`); continue; }
    const { metaFile, stampKey, meta, videoPath } = chosen;
    if (forceVideoId) {
      console.log(`[ig] ${dir}: matched ${stampKey} → videoId=${meta.videoId || forceVideoId} title="${meta.title}" isIgCut=${hasIgCut(meta)}`);
    }
    if (!PAGE_MAP[meta.slug]) { console.log(`[ig] ${dir}: no FB Page ID configured in PAGE_MAP — skipped`); continue; }
    let id = null;
    // #62 idempotency: a lost media_publish response or a crash between post
    // and mark must not double-publish — recent IG media captions are checked
    // first (matching live title or pre-edit cached title).
    const hit = (await findRecentIgMatch(meta.slug, meta.title))
      || (meta.originalTitle && meta.originalTitle !== meta.title ? await findRecentIgMatch(meta.slug, meta.originalTitle) : null);
    if (hit) {
      markOutboxSkipped(dir, st, { stampKey, filename: path.basename(metaFile), videoId: hit.id }, path.dirname(metaFile), `already published (media ${hit.id})`);
      continue;
    }
    let lastErr = '';
    for (let a = 1; a <= 2 && !id; a++) {
      try { id = await postIgReel(meta.slug, fs.readFileSync(videoPath), meta, { onError: (m) => { lastErr = m; } }); }
      catch (e) { lastErr = e.message; console.log(`  ✗ attempt ${a} network error: ${e.message}`); if (a < 2) await new Promise(r => setTimeout(r, 5000)); }
    }
    if (id) {
      st[dir] = st[dir] || { posted: [] };
      st[dir].posted.push(stampKey);
      if (st[dir].posted.length > 12) st[dir].posted = st[dir].posted.slice(-12);
      saveSlotState(st);
      try { fs.renameSync(metaFile, metaFile + '.done'); } catch (e) { console.log(`  ⚠ [ig] mark rename failed: ${e.message} — state marks it posted`); }
      console.log(`[ig] ${dir}: slot reel posted (${stampKey})`);
      await postSlack(publishedText({ name: channelName(meta.slug), kind: 'IG Reel' }), { slug: meta.slug });
    } else {
      console.log(`[ig] ${dir}: post failed — retrying at next slot`);
      await postSlack(igFailedText({ name: channelName(meta.slug), reason: lastErr }), { slug: meta.slug });
    }
    await new Promise(r => setTimeout(r, 3000));
  }
  process.exit(0);
}

const jobs = [];
for (const dir of fs.existsSync('fb-outbox') ? fs.readdirSync('fb-outbox') : []) {
  const d = path.join('fb-outbox', dir);
  if (!fs.statSync(d).isDirectory()) continue;
  for (const f of fs.readdirSync(d)) {
    if (f.endsWith('.json')) jobs.push(path.join(d, f));          // not yet posted anywhere
    if (f.endsWith('.fb-done')) jobs.push(path.join(d, f));       // FB done, IG pending
  }
}
if (!jobs.length) { console.log('[ig] outbox empty — nothing to cross-post'); process.exit(0); }

const fallbackState = loadSlotState();
for (const metaFile of jobs) {
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  if (isIgPaused(fallbackState, meta.slug)) {
    console.log(`[ig] ${meta.slug}: Instagram paused — skipped ${path.basename(metaFile)}`);
    continue;
  }
  const videoPath = path.resolve(igVideoOf(meta));
  if (!fs.existsSync(videoPath)) continue;
  const fileBytes = fs.statSync(videoPath).size;
  if (!isIgReelEligible({ filename: metaFile, meta, fileBytes })) {
    console.log(`[ig] skipped non-reel/oversized (${path.basename(metaFile)})`);
    continue;
  }
  let id = null;
  for (let a = 1; a <= 2 && !id; a++) {
    try {
      id = await postIgReel(meta.slug, fs.readFileSync(videoPath), meta);
    } catch (e) {
      console.log(`  ✗ attempt ${a} network error: ${e.message}`);
      if (a < 2) await new Promise(r => setTimeout(r, 5000));
    }
  }
  if (id) fs.renameSync(metaFile, metaFile + '.done');
  await new Promise(r => setTimeout(r, 3000));
}
console.log('[ig] cross-post pass complete');
