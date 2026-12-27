// Publish watch (12-10, owner go): after the slots, ask YouTube whether each
// scheduled video really went public and tell Slack: "is live", "did NOT go
// public", or "no video for this slot". Logic in lib/publish-watch.mjs.
// Trigger: cron-job.org -> repository_dispatch "publish-watch" at 13:50,
// 15:50 and 22:50 UTC (after Diffday 13:00, Ankahi 15:00, Everstoke 22:35).
// Safe to run any number of times: yt-mcp/slack-notified.json remembers what
// was already said. Costs 1 YouTube quota unit per channel per run.
// Usage: node publish-watch.mjs [--dry-run]   (dry run: prints, sends nothing, saves nothing)
import fs from 'node:fs';
import path from 'node:path';
import { google } from 'googleapis';
import { loadEnv, envOf } from './lib/env.mjs';
import { loadChannelState } from './lib/state.mjs';
import { resolveBrand } from './lib/brand-resolve.mjs';
import { dueVideos, videoEvents, missingSlots, pruneNotified } from './lib/publish-watch.mjs';
import { postSlack, publishedText, missedText, noVideoText } from './lib/slack.mjs';
import { wrapYouTubeClient } from './lib/usage-ledger.mjs';

loadEnv();
const DRY = process.argv.includes('--dry-run');
const NOTIFIED_FILE = path.join('yt-mcp', 'slack-notified.json');
const log = (m) => console.log(m);
const now = new Date();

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

let notified = {};
try { notified = JSON.parse(fs.readFileSync(NOTIFIED_FILE, 'utf8')); } catch { }
notified = pruneNotified(notified, now);

const reg = JSON.parse(fs.readFileSync(path.join('yt-mcp', 'studio-channels.json'), 'utf8'));
const channels = (reg.channels || []).filter((c) => c.autopilot !== false && c.active !== false && c.tokenSecretSaved !== false);

let failures = 0;
let sent = 0;
async function say(slug, key, text) {
  if (DRY) { log(`  DRY RUN — would send:\n${text.replace(/^/gm, '    ')}`); return; }
  const r = await postSlack(text, { slug });
  // remember it only when Slack took it (or Slack isn't set up yet), so a
  // failed post is retried by the next run
  if (r.ok || r.skipped) notified[key] = new Date().toISOString();
  if (r.ok) sent++;
}

for (const c of channels) {
  const slug = c.slug;
  const kit = await resolveBrand(slug);
  if (!kit) { log(`⏸ [${slug}] no brand kit — skipped`); continue; }
  const name = kit.label || c.label || slug;
  const st = loadChannelState(slug);

  // 1) scheduled videos whose slot has passed: live or not?
  const due = dueVideos(st, now).filter((v) => !notified[`published:${v.videoId}`]);
  if (due.length) {
    try {
      const yt = wrapYouTubeClient(google.youtube({ version: 'v3', auth: channelAuth(slug) }), slug);
      const res = await yt.videos.list({ part: ['status'], id: due.map((v) => v.videoId), maxResults: 50 });
      const statuses = Object.fromEntries((res.data.items || []).map((it) => [it.id, it.status?.privacyStatus]));
      for (const ev of videoEvents(due, statuses, notified)) {
        const v = ev.video;
        log(`  [${slug}] ${v.videoId} ${ev.type}${ev.type === 'missed' ? ` (${ev.status})` : ''}: ${v.title}`);
        const text = ev.type === 'published'
          ? publishedText({ name, kind: v.kind, title: v.title, videoId: v.videoId, publishAt: v.publishAt, late: ev.late })
          : missedText({ name, kind: v.kind, title: v.title, videoId: v.videoId, publishAt: v.publishAt, status: ev.status });
        await say(slug, ev.key, text);
      }
    } catch (e) {
      failures++;
      log(`  ✗ [${slug}] status check failed: ${String(e.message).slice(0, 120)}`);
    }
  }

  // 2) slots that should have had a video and have none
  for (const m of missingSlots({ slug, kit, state: st, now, notified })) {
    log(`  [${slug}] no ${m.kind} for slot ${m.slot}`);
    await say(slug, m.key, noVideoText({ name, kind: m.kind, slot: m.slot }));
  }
}

if (!DRY) fs.writeFileSync(NOTIFIED_FILE, JSON.stringify(notified, null, 2) + '\n');
log(`Publish watch done: ${sent} Slack message(s) sent, ${failures} failure(s)${DRY ? ' (dry run)' : ''}.`);
if (failures) process.exitCode = 1; // the workflow's failure step tells Slack
