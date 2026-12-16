// Cross-posts produced Shorts to the mapped Instagram accounts as Reels.
// Chain: public host (uguu/catbox/x0.at) -> IG media container (fallback: resumable upload) -> publish.
// Usage: node ig-crosspost.mjs                       # scan fb-outbox/
//        node ig-crosspost.mjs <video.mp4> <slug>    # post one file now
import fs from 'node:fs';
import path from 'node:path';
import { hostImagePublicly } from './threads-publisher.mjs';
import { ankahiBackfillSlotPolicy, buildIgCaption, buildIgMediaPayload, isIgReelEligible, selectNextIgSlot } from './lib/ig-format.mjs';
import { channelName, igFailedText, postSlack, publishedText } from './lib/slack.mjs';

import { loadEnv } from './lib/env.mjs';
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

async function createResumableReelContainer(igId, pageToken, videoBuffer, mediaType, caption, { slug = '', usedIgCut = false, onError } = {}) {
  console.log('  [ig] trying Meta resumable upload fallback...');
  const init = await createIgContainer(igId, pageToken, buildIgMediaPayload({
    slug,
    mediaType,
    caption,
    resumable: true,
    usedIgCut,
  }), onError);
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
  let creationId = null;

  console.log('  [ig] hosting video publicly...');
  const hosted = await hostImagePublicly(videoBuffer, 'video/mp4', 'reel.mp4');
  if (hosted) {
    const created = await createIgContainer(igId, pageToken, buildIgMediaPayload({
      slug,
      mediaType,
      caption,
      videoUrl: hosted,
      usedIgCut,
    }), onError);
    if (created?.id && await waitForIgContainer(pageToken, created.id, onError)) {
      creationId = created.id;
    }
  } else {
    console.log('  ✗ IG: public hosting unavailable');
  }

  if (!creationId) {
    creationId = await createResumableReelContainer(igId, pageToken, videoBuffer, mediaType, caption, { slug, usedIgCut, onError });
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

// ---------- main ----------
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
  const forceSlot = process.argv.includes('--force');
  for (const dir of fs.existsSync('fb-outbox') ? fs.readdirSync('fb-outbox') : []) {
    const d = path.join('fb-outbox', dir);
    if (!fs.statSync(d).isDirectory()) continue;
    // TEMP (ankahi-backfill, 2026-12-14): keep Ankahi on 03:05 UTC (old) + 15:05 UTC (new)
    // and skip Everstoke's 22:20 UTC slot. Remove these 3 lines + import once backlog clears.
    const backfill = ankahiBackfillSlotPolicy(dir, { force: forceSlot });
    if (backfill.skip) { console.log(`[ig] ${dir}: outside backfill slot window (03:05 / 15:05 UTC) — skipped`); continue; }
    const posted = new Set(st[dir]?.posted || []);
    const entries = fs.readdirSync(d)
      .filter(f => (f.endsWith('.json') || f.endsWith('.fb-done')) && !f.endsWith('.done'))
      .map(f => {
        const mf = path.join(d, f);
        const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
        const vp = path.resolve(igVideoOf(m));
        const videoExists = fs.existsSync(vp);
        const fileBytes = videoExists ? fs.statSync(vp).size : 0;
        return { filename: f, metaFile: mf, meta: m, videoPath: vp, videoExists, fileBytes };
      });

    const { chosen, skippedIneligible, missingVideo, deferred, skippedTitle } = selectNextIgSlot(entries, posted, {
      force: forceSlot,
      skipTitles: st[dir]?.skipTitles || [],
      newest: backfill.newest, // TEMP (ankahi-backfill, 2026-12-14): remove once backlog clears
    });
    // 12-10: a reel the owner removed (its YouTube video was deleted) is marked done, never posted
    for (const item of skippedTitle || []) {
      console.log(`[ig] ${dir}: skipped by owner (${item.filename})`);
      st[dir] = st[dir] || { posted: [] };
      if (!st[dir].posted.includes(item.stampKey)) st[dir].posted.push(item.stampKey);
      if (st[dir].posted.length > 12) st[dir].posted = st[dir].posted.slice(-12);
      saveSlotState(st);
    }
    for (const f of skippedIneligible) console.log(`[ig] ${dir}: skipped non-reel/oversized (${f})`);
    for (const f of missingVideo) console.log(`[ig] ${dir}: missing video for ${f} — skipped`);
    for (const item of deferred) console.log(`[ig] ${dir}: deferred early reel (${item.filename}, scheduled ${item.publishAt})`);

    if (!chosen) { console.log(`[ig] ${dir}: nothing pending for this slot`); continue; }
    const { metaFile, stampKey, meta, videoPath } = chosen;
    if (!PAGE_MAP[meta.slug]) { console.log(`[ig] ${dir}: no FB Page ID configured in PAGE_MAP — skipped`); continue; }
    let id = null;
    // #62 idempotency: a lost media_publish response or a crash between post
    // and mark must not double-publish — recent IG media captions are checked
    // first (the caption carries the same meta text every run).
    try {
      const { token: dedupToken, igId: dedupIg } = await getPageToken(PAGE_MAP[meta.slug] || '');
      if (dedupToken && dedupIg) {
        const mRes = await fetch(`https://graph.facebook.com/v21.0/${dedupIg}/media?fields=caption&limit=15&access_token=${encodeURIComponent(dedupToken)}`);
        const mJson = await mRes.json();
        const want = meta.title || '';
        const hit = (mJson.data || []).find((x) => want && String(x.caption || '').includes(want));
        if (hit) {
          console.log(`  = [ig] already published (media ${hit.id}) — marking done`);
          st[dir] = st[dir] || { posted: [] };
          st[dir].posted.push(stampKey);
          if (st[dir].posted.length > 12) st[dir].posted = st[dir].posted.slice(-12);
          saveSlotState(st);
          try { fs.renameSync(metaFile, metaFile + '.done'); } catch (e) { console.log(`  ⚠ [ig] mark rename failed: ${e.message} — state marks it posted`); }
          continue;
        }
      }
    } catch { }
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

for (const metaFile of jobs) {
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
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
