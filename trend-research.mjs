// Trend research — finds what's going viral RIGHT NOW in a brand's niche and sub-niches.
// search.list (own 100-calls/day bucket) over the last 14 days, ordered by
// views, US region -> pulls full stats/tags -> extracts hot keywords.
// 10-16 PRODUCT SCALE: sub-niche aware rotation — cycles through channel sub-niches
// so every day / slot targets a distinct content pillar instead of repeating static topics.
import fs from 'node:fs';
import { google } from 'googleapis';
import { SHARED_OFF_NICHE_WORDS } from './lib/niche-guard.mjs';
import { wrapYouTubeClient } from './lib/usage-ledger.mjs';

const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'for', 'your', 'you', 'this', 'that', 'with', 'how', 'why', 'what', 'is', 'are', 'on', 'my', 'it', 'be', 'not', 'do', 'dont', 'if', 'they', 'their', 'from', 'at', 'as', 'was', 'will', 'no', 'ever', 'best', 'top', 'vs', 'new', '2024', '2025', '2026']);

// 2026-11-23 OFF-NICHE FILTER: scraped trend tags from unrelated viral videos
// (cooking vlogs, gaming, devotional music, foreign-language content) poisoned
// YouTube's audience matching — Shorts tagged "kimchi" or "roblox" were shown
// to cooking/gaming audiences who swiped away instantly (13-31 views).
// This blocklist catches the most common contaminants observed in production.
const OFF_NICHE = new Set([
  ...SHARED_OFF_NICHE_WORDS,
  // cooking / gaming / animation / meme extras
  'eating', 'kitchen', 'gameplay', 'xbox', 'playstation', 'twitch', 'streaming', 'manga', 'cosplay',
  'animation', 'animated', 'cartoon', 'cartoons', 'stickman', 'meme', 'memes',
  'status', 'whatsapp',
  // foreign-language / regional (mismatched audience)
  'hindi', 'kannada', 'marathi', 'bengali', 'minutos', 'primeros', 'bitos',
  'kasadara', 'shamani', 'karka', 'biblia', 'estoicismo', 'disciplina',
  'dopamina', 'azmaik',
  // music / instruments (unless actually niche-relevant)
  'songs', 'song', 'singer', 'album', 'concert', 'playlist', 'spotify', 'ambient',
  // vlogs / lifestyle noise
  'vlog', 'vlogging', 'haul', 'grwm', 'ootd', 'unboxing', 'review',
  'travel', 'tourism', 'hotel',
  // other noise observed in production tag sets
  'quibi', 'billion', 'airlines', 'kingfisher', 'nokia', 'upsc',
]);

// 12-05: opts lets a channel research its own market (the Urdu channel:
// regionCode PK, relevanceLanguage ur, its own query suffixes). Defaults keep
// the original US/English behavior for every other caller.
export async function researchTrend(slug, auth, seeds, cacheDays = 1, opts = {}) {
  const regionCode = opts.regionCode || 'US';
  const relevanceLanguage = opts.relevanceLanguage || 'en';
  const suffixes = Array.isArray(opts.suffixes) && opts.suffixes.length ? opts.suffixes : ['', ' explained', ' rules', ' habits'];
  const file = `yt-mcp/trends-${slug}.json`;
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Date.now() - c.at < cacheDays * 86400000) return c;
  } catch { }

  const yt = wrapYouTubeClient(google.youtube({ version: 'v3', auth }), slug);
  const after = new Date(Date.now() - 14 * 86400000).toISOString();

  // 10-16 PRODUCT SCALE: Rotate starting sub-niche by day of year so each day's
  // research targets a fresh pillar from the channel's sub-niches.
  const rawSubNiches = (Array.isArray(seeds) ? seeds : [seeds]).map((s) => String(s || '').trim()).filter(Boolean);
  if (!rawSubNiches.length) rawSubNiches.push('daily motivation');

  const daySlot = Math.floor(Date.now() / 86400000);
  const startIdx = daySlot % rawSubNiches.length;
  const queries = [];

  for (let i = 0; i < rawSubNiches.length; i++) {
    const sn = rawSubNiches[(startIdx + i) % rawSubNiches.length];
    for (const sfx of suffixes) queries.push(`${sn}${sfx}`);
  }

  let ids = null;
  let usedQuery = '';
  let lastErr = null;
  for (const q of queries) {
    try {
      const search = await yt.search.list({
        part: 'snippet', q, order: 'viewCount', publishedAfter: after,
        maxResults: 10, type: 'video', regionCode, relevanceLanguage
      });
      const found = search.data.items.map(i => i.id.videoId).filter(Boolean);
      if (found.length >= 3) { ids = found; usedQuery = q; break; }
      if (found.length && !ids) { ids = found; usedQuery = q; } // keep best-effort
    } catch (e) {
      lastErr = e;
      console.log(`[trend] q="${q}" failed: ${String(e.message).slice(0, 60)}`);
      // quota exhausted / key dead -> every remaining query will fail too; stop now
      if (String(e.message).includes('quotaExceeded') || String(e.message).includes('403')) break;
    }
  }
  if (!ids?.length) throw new Error(lastErr ? `trend search failed: ${String(lastErr.message).slice(0, 60)}` : 'no trend results for any seed');

  const vids = await yt.videos.list({ part: 'snippet,statistics', id: ids.join(',') });
  const videos = vids.data.items.map(v => ({
    title: v.snippet.title,
    channel: v.snippet.channelTitle,
    views: Number(v.statistics.viewCount || 0),
    tags: v.snippet.tags || [],
    videoId: v.id
  })).sort((a, b) => b.views - a.views);

  // hot keyword frequency from viral titles + tags
  const freq = {};
  for (const v of videos) {
    const words = (v.title + ' ' + v.tags.slice(0, 10).join(' ')).toLowerCase().match(/[a-z][a-z' ]{2,}/g) || [];
    for (const w of words.join(' ').split(/\s+/)) {
      const t = w.trim();
      if (t.length < 4 || STOP.has(t)) continue;
      freq[t] = (freq[t] || 0) + 1;
    }
  }
  // 2026-11-23: filter OFF_NICHE contaminants before ranking — a single
  // "kimchi" or "roblox" in the top-12 derails YouTube's audience matching.
  const hotKeywords = Object.entries(freq)
    .filter(([w]) => !OFF_NICHE.has(w))
    .sort((a, b) => b[1] - a[1]).slice(0, 12).map(e => e[0]);
  const activeSubNiche = rawSubNiches.find((sn) => usedQuery.toLowerCase().includes(sn.toLowerCase())) || rawSubNiches[startIdx];

  const trend = {
    at: Date.now(),
    seed: usedQuery,
    activeSubNiche,
    hotKeywords,
    viralChannels: [...new Set(videos.map(v => v.channel))].slice(0, 8),
    videos: videos.slice(0, 10).map(v => ({ title: v.title, channel: v.channel, views: v.views, videoId: v.videoId }))
  };
  fs.writeFileSync(file, JSON.stringify(trend, null, 2));
  return trend;
}
