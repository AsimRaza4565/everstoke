// Posts each video's first comment once it is public. Uploads go up PRIVATE
// (YouTube rejects comments on private videos), so they only save the text in
// yt-mcp/state/<slug>.json; this job posts it after the slot.
// Trigger: cron-job.org -> repository_dispatch "first-comment", ~20 min after
// the slots (Shorts 22:35 UTC, docs 21:00 UTC). Safe to run any number of
// times: a video that already has a comment from the channel is skipped.
// Usage: node first-comments.mjs [--dry-run]
import fs from 'node:fs';
import path from 'node:path';
import { google } from 'googleapis';
import { loadEnv, envOf } from './lib/env.mjs';
import { loadAllStates } from './lib/state.mjs';
import { dueComments, hasOwnComment, mergeDueLiveVideos, savedCommentsById } from './lib/first-comments.mjs';
import { wrapYouTubeClient } from './lib/usage-ledger.mjs';

loadEnv();
const DRY = process.argv.includes('--dry-run');
const log = (m) => console.log(m);

function loadFallbackShortComments() {
  try {
    const reg = JSON.parse(fs.readFileSync(path.join('yt-mcp', 'studio-channels.json'), 'utf8'));
    return Object.fromEntries(
      (reg.channels || []).map((c) => [c.slug, String(c?.kit?.firstComment || '').trim()]),
    );
  } catch {
    return {};
  }
}

async function fetchRecentUploads(yt) {
  const ch = await yt.channels.list({ part: ['contentDetails'], mine: true });
  const uploads = ch.data.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) return [];
  const pl = await yt.playlistItems.list({ part: ['contentDetails'], playlistId: uploads, maxResults: 10 });
  const ids = (pl.data.items || []).map((i) => i.contentDetails?.videoId).filter(Boolean);
  if (!ids.length) return [];
  const vids = await yt.videos.list({ part: ['snippet', 'status', 'contentDetails'], id: ids });
  return vids.data.items || [];
}

function channelAuth(slug) {
  const raw = envOf(`YT_TOKEN_${slug.toUpperCase().replace(/-/g, '_')}`)
    || (fs.existsSync(path.join('yt-mcp', 'channels', slug, 'token.json'))
      ? fs.readFileSync(path.join('yt-mcp', 'channels', slug, 'token.json'), 'utf8') : '');
  const t = JSON.parse(raw || '{}');
  if (!t.refresh_token) throw new Error('no token for ' + slug);
  const a = new google.auth.OAuth2(envOf('YOUTUBE_CLIENT_ID'), envOf('YOUTUBE_CLIENT_SECRET'));
  a.setCredentials({ refresh_token: t.refresh_token });
  return a;
}

const fallbackComments = loadFallbackShortComments();
let failures = 0;
let checked = 0;
for (const [slug, st] of Object.entries(loadAllStates())) {
  let yt;
  try {
    yt = wrapYouTubeClient(google.youtube({ version: 'v3', auth: channelAuth(slug) }), slug);
  } catch (e) {
    log(`⏸ [${slug}] ${e.message} — skipped`);
    continue;
  }
  const stateDue = dueComments(st);
  const commentById = savedCommentsById(st);
  let liveItems = [];
  try {
    liveItems = await fetchRecentUploads(yt);
  } catch (e) {
    log(`  ⚠ [${slug}] recent uploads check unavailable (${String(e?.message || e).slice(0, 100)}) — using state only`);
  }
  const liveById = Object.fromEntries(liveItems.map((v) => [v.id, v]));
  const due = mergeDueLiveVideos(stateDue, liveItems, {
    commentById,
    fallbackShortComment: fallbackComments[slug] || '',
  });
  if (!due.length) continue;
  for (const { videoId, text } of due) {
    checked++;
    try {
      const video = liveById[videoId] || (await yt.videos.list({ part: ['status'], id: [videoId] })).data.items?.[0];
      if (!video) { log(`  [${slug}] ${videoId} no longer exists — skipped`); continue; }
      if (video.status?.privacyStatus !== 'public') { log(`  [${slug}] ${videoId} not public yet (${video.status?.privacyStatus}) — a later run will post`); continue; }
      const threads = (await yt.commentThreads.list({ part: ['snippet'], videoId, maxResults: 100 })).data.items || [];
      if (hasOwnComment(threads)) { log(`  [${slug}] ${videoId} already has the channel's comment`); continue; }
      if (DRY) { log(`  [${slug}] DRY RUN — would comment on ${videoId}: "${text}"`); continue; }
      await yt.commentThreads.insert({ part: ['snippet'], requestBody: { snippet: { videoId, topLevelComment: { snippet: { textOriginal: text } } } } });
      log(`  ✓ [${slug}] comment posted on ${videoId}: "${text}"`);
    } catch (e) {
      failures++;
      log(`  ✗ [${slug}] ${videoId}: ${String(e.message).slice(0, 120)}`);
    }
  }
}
log(checked ? `Checked ${checked} video(s), ${failures} failure(s).` : 'No video is due a first comment.');
if (failures) process.exitCode = 1; // a failed run emails the owner
