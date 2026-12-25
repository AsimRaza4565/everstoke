// 12-10: hand a reel to the IG slot poster by hand. The poster only sees what
// the nightly channel run put in its outbox cache; a Short uploaded outside
// that run (e.g. the owner swapped the scheduled video) is listed in
// yt-mcp/ig-inject.json instead:
//   { "<slug>": [{ "stamp", "videoId", "title", "description", "tags", "publishAt" }] }
// Its Instagram cut is archived as the Release asset "<videoId>.ig.mp4"
// (yt-archive.mjs). This step downloads it into fb-outbox/<slug>/ with the same
// .json marker the nightly run writes, so ig-crosspost.mjs posts it at the
// normal slot (after publishAt, oldest first, skipped once posted).
import fs from 'node:fs';
import path from 'node:path';
import { downloadFromArchive } from './yt-archive.mjs';
import { pendingIgInjects } from './lib/ig-format.mjs';

const INJECT_FILE = 'yt-mcp/ig-inject.json';
const STATE_FILE = 'yt-mcp/ig-state.json';
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };

const chIdx = process.argv.indexOf('--channel');
const onlyChannel = (chIdx !== -1 && process.argv[chIdx + 1] && !process.argv[chIdx + 1].startsWith('--')
  ? process.argv[chIdx + 1]
  : (process.argv.find((a) => a.startsWith('--channel='))?.slice(10) || process.env.IG_CHANNEL || '')).trim();

const inject = read(INJECT_FILE);
const state = read(STATE_FILE);
for (const [slug, list] of Object.entries(inject)) {
  if (onlyChannel && slug !== onlyChannel) continue;
  const dir = path.join('fb-outbox', slug);
  fs.mkdirSync(dir, { recursive: true });
  const queued = new Set(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')));
  for (const e of pendingIgInjects(list, new Set(state[slug]?.posted || []), queued)) {
    const video = path.join(dir, `${e.stamp}.ig.mp4`).replace(/\\/g, '/');
    try {
      const ok = await downloadFromArchive(`${e.videoId}.ig`, video, (m) => console.log(`[ig-inject] ${m}`));
      if (!ok) { console.log(`[ig-inject] ${slug}: no archived IG cut for ${e.videoId} — skipped`); continue; }
      fs.writeFileSync(path.join(dir, `${e.stamp}.json`), JSON.stringify({ videoId: e.videoId, videoFile: video, igVideoFile: video, publishAt: e.publishAt, title: e.title, description: e.description || '', tags: e.tags || [], slug }, null, 2));
      console.log(`[ig-inject] ${slug}: queued ${e.stamp} "${e.title}"`);
    } catch (err) {
      console.log(`[ig-inject] ${slug}: ${e.videoId} failed (${String(err?.message || err).slice(0, 100)})`);
    }
  }
}
