import { brands, state, trend, ytChannels, allLogs, MODE, bustCache } from '../../../lib/data.mjs';
import { readRepoJSON } from '@/lib/channels-registry';
import { getUser } from '@/lib/route-auth';
import { slugsForUser } from '@/lib/access';

export const dynamic = 'force-dynamic';

const IG_HANDLES = {
  everstoke: '@everstoke_a5h',
  'ankahi-tareekh': '@ankahi_tareekh_a5h',
};

export async function GET(req) {
  const fresh = new URL(req.url).searchParams.get('fresh') === '1';
  if (fresh) bustCache();
  const [yt, st, logs, igState] = await Promise.all([
    ytChannels(),
    state(),
    allLogs(),
    readRepoJSON('yt-mcp/ig-state.json').catch(() => ({})),
  ]);
  const b = brands();
  const todayStr = new Date().toISOString().slice(0, 10);
  const isIgPausedFor = (slug) => Boolean(
    IG_HANDLES[slug] && (
      igState?._allPaused === true ||
      igState?.[slug]?.paused === true ||
      ((igState?.[slug]?.pausedUntil || '') >= todayStr)
    )
  );
  const channels = Object.entries(b).map(([slug, k]) => {
    const ytRow = yt.find(c => c.slug === slug) || null;
    const s = st[slug] || {};
    return {
      slug, ...k,
      active: k.active,
      yt: ytRow ? (ytRow.error ? { error: ytRow.error } : { title: ytRow.ytTitle, handle: ytRow.ytCustomUrl, subs: ytRow.subs, views: ytRow.views, videos: ytRow.videos, error: null }) : null,
      ig: null,
      igEnabled: Boolean(IG_HANDLES[slug]),
      igHandle: IG_HANDLES[slug] || null,
      igPaused: isIgPausedFor(slug),
      lastRun: s.lastRunDate || null, imageDate: s.imageDate || null,
      deepdiveDate: s.deepdiveDate || null, todayVideos: (s.lastVideos || []).length,
      todayTopics: Array.isArray(s.todayTopics) ? s.todayTopics.map(t => t.topic) : null,
      episodeTopic: s.todayTopic?.topic || null,
      flowPaused: (s.pausedUntil || '') >= todayStr,
    };
  });
  // 10-08 CHANNEL FACTORY: wizard channels appear after the legacy brands
  try {
    const { registryChannels } = await import('../../../lib/channels-registry.js');
    const seenLabels = new Set(channels.map((c) => (c.label || '').toLowerCase()));
    for (const e of await registryChannels()) {
      if (b[e.slug]) continue;
      if (seenLabels.has((e.label || '').toLowerCase())) continue; // duplicate of a legacy brand (e.g. OLD MONEY CODE)
      seenLabels.add((e.label || '').toLowerCase());
      const ytRow = yt.find((c) => c.slug === e.slug) || null;
      const s = st[e.slug] || {};
      channels.push({
        slug: e.slug,
        short: (e.label || e.slug).slice(0, 2).toUpperCase(),
        label: e.label || e.slug,
        niche: e.niche || 'wizard channel — finish setup',
        accent: e.accent || '#38BDF8',
        active: true,
        fromRegistry: true,
        slots: e.slots || [],
        voice: e.voice || '',
        yt: ytRow ? { title: ytRow.ytTitle, handle: ytRow.ytCustomUrl, subs: ytRow.subs, views: ytRow.views, videos: ytRow.videos, error: ytRow.error || null } : (ytRow === null ? { error: 're-connect once in Studio to show live stats' } : null),
        ig: null,
        igEnabled: Boolean(IG_HANDLES[e.slug]),
        igHandle: IG_HANDLES[e.slug] || null,
        igPaused: isIgPausedFor(e.slug),
        lastRun: s.lastRunDate || null, imageDate: null,
        deepdiveDate: s.deepdiveDate || null, todayVideos: (s.lastVideos || []).length,
        todayTopics: Array.isArray(s.todayTopics) ? s.todayTopics.map((t) => t.topic) : null,
        episodeTopic: s.todayTopic?.topic || null,
        flowPaused: e.autopilot === false || (s.pausedUntil || '') >= todayStr,
      });
    }
  } catch { }
  // PRODUCTION FILTER: only show channels that are actively producing
  // (have YouTube data + recent run). Dormant/parked channels are hidden
  // from the default view — they clutter the dashboard and look unfinished.
  const producing = channels.filter((c) => c.yt && !c.yt.error && (c.yt.subs > 0 || c.yt.views > 0));

  // 10-08 P2 CLIENT ROLE: clients see only their own channels
  const user = await getUser(req).catch(() => null);
  const owned = user ? await slugsForUser(user).catch(() => null) : null;
  const visible = owned ? producing.filter((c) => owned.includes(c.slug)) : producing;
  const visibleLogs = owned ? logs.filter((l) => owned.includes(l.slug)) : logs;

  const totals = {
    ytSubs: visible.reduce((a, c) => a + (c.yt?.subs || 0), 0),
    ytViews: visible.reduce((a, c) => a + (c.yt?.views || 0), 0),
    ytVideos: visible.reduce((a, c) => a + (c.yt?.videos || 0), 0),
    igFollowers: visible.reduce((a, c) => a + (c.ig?.followers || 0), 0),
  };
  const trends = {};
  for (const c of visible) {
    const t = await trend(c.slug);
    if (t) trends[c.slug] = { keywords: (t.hotKeywords || []).slice(0, 8), viral: (t.videos || []).slice(0, 3) };
  }
  return Response.json({ channels: visible, totals, logs: visibleLogs.slice(0, 40), trends, mode: MODE });
}
