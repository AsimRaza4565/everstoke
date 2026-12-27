// 12-08 DIFFDAY — daily.dev as the topic source for a dev-news Shorts channel
// (kit topicSource: 'dailydev'). One request per production run: the popular
// feed returns each post with an AI `summary`, so the script is written from
// real facts instead of a bare headline. Free daily.dev plan = 200 requests per
// 30 days (shared with the parked daily-dev-digest job); Diffday uses ~1 per
// short day. API docs: https://docs.daily.dev/public-api/
//
// fetchDailyDevPosts is the only network call; everything else is pure and
// unit-tested in tests/dailydev.test.mjs.

import { recordKeyUsage, extractRateLimitHeaders, classifyQuotaError } from './usage-ledger.mjs';

export const DAILY_DEV_API = 'https://api.daily.dev/public/v1';

/**
 * Fetch the popular feed. Throws on a missing token or a non-OK response
 * (the caller falls back to YouTube trend research).
 * @param {{ token?: string, limit?: number, fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<object[]>} raw feed posts
 */
export async function fetchDailyDevPosts({ token = process.env.DAILY_DEV_TOKEN, limit = 40, fetchImpl = fetch, channelId = process.env.YT_CHANNEL_SLUG || 'diffday' } = {}) {
  const t = String(token || '').trim();
  if (!t) throw new Error('no DAILY_DEV_TOKEN');
  const res = await fetchImpl(`${DAILY_DEV_API}/feeds/popular?limit=${Math.min(50, Math.max(1, limit))}`, {
    headers: { Authorization: 'Bearer ' + t },
  });
  await recordKeyUsage({
    key_name: 'DAILY_DEV_TOKEN', provider: 'dailydev', channel_id: channelId, action: 'feed', model: 'public-v1',
    ok: res.ok, http_status: res.status, error_class: res.ok ? null : classifyQuotaError(res.status),
    ...extractRateLimitHeaders(res),
  }, { skip: fetchImpl !== fetch });
  if (!res.ok) throw new Error('daily.dev popular feed HTTP ' + res.status);
  const json = await res.json();
  const raw = Array.isArray(json?.data) ? json.data : (json?.data?.edges ? json.data.edges.map((e) => e.node || e) : []);
  return raw.filter((p) => p && p.title);
}

// X/Twitter reposts carry multi-line embed text: keep the first line only
export function cleanTitle(t) {
  return String(t || '').split('\n')[0].replace(/\s+/g, ' ').trim().slice(0, 160);
}

/** State seed key for a story: stable across runs, never collides with trend seeds. */
export function storySeed(post) {
  return `dd:${post?.id || cleanTitle(post?.title).toLowerCase().slice(0, 60)}`;
}

/**
 * Choose the day's stories: real articles from the last `hours` hours that
 * carry a summary (the script's facts), not used before, most upvoted first.
 * @param {object[]} posts raw feed posts
 * @param {{ usedSeeds?: string[], now?: number, hours?: number }} [opts]
 * @returns {Array<{ seed: string, id: string, title: string, summary: string, url: string, tags: string[], source: string, upvotes: number }>}
 */
export function pickDevStories(posts, { usedSeeds = [], now = Date.now(), hours = 48 } = {}) {
  const used = new Set(usedSeeds);
  const cutoff = now - hours * 3600 * 1000;
  const seenTitles = new Set();
  const out = [];
  for (const p of posts || []) {
    const title = cleanTitle(p?.title);
    const summary = String(p?.summary || '').replace(/\s+/g, ' ').trim();
    if (!title || summary.length < 60 || !p?.url) continue;
    if (p.type === 'freeform') continue; // community threads, not news
    const when = new Date(p.publishedAt || p.createdAt || 0).getTime();
    if (!Number.isFinite(when) || when < cutoff) continue;
    const seed = storySeed(p);
    if (used.has(seed) || seenTitles.has(title.toLowerCase())) continue;
    seenTitles.add(title.toLowerCase());
    out.push({
      seed,
      id: String(p.id || ''),
      title,
      summary: summary.slice(0, 900),
      url: String(p.url),
      tags: Array.isArray(p.tags) ? p.tags.slice(0, 6).map(String) : [],
      source: String(p.source?.name || ''),
      upvotes: Number(p.numUpvotes) || 0,
    });
  }
  return out.sort((a, b) => b.upvotes - a.upvotes);
}

/**
 * The script brief for one story. The facts come from the daily.dev summary
 * only; the model must not add versions, numbers, dates or claims.
 * @param {{ title: string, summary: string, tags: string[], source: string }} story
 * @param {{ label: string, avoidTitles?: string[] }} opts
 */
export function devNewsTopic(story, { label, avoidTitles = [] }) {
  const avoid = avoidTitles.filter(Boolean).slice(0, 12);
  return `Today's developer news story for ${label} (trending on daily.dev${story.source ? `, originally from ${story.source}` : ''}):
HEADLINE: "${story.title}"
FACTS (from the article summary — the ONLY facts you may use): ${story.summary}
${story.tags.length ? `TAGS: ${story.tags.join(', ')}\n` : ''}Explain this news to developers in a fast Short: the hook says what happened or why it matters to "you"; the rest of the story covers what changed, who it affects, and what a developer should do or watch next. Use ONLY the facts above: never invent version numbers, dates, benchmarks, prices, quotes or features that are not in them. If a detail is not in the facts, leave it out. Write your own wording; do not copy the headline.${avoid.length ? `\nEXISTING VIDEO TITLES on this channel — your thumb_headline must not repeat or nearly repeat any of these: ${avoid.join(' | ')}` : ''}`;
}
