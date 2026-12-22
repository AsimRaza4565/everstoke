// Retention feedback loop for Shorts (12-16, Everstoke: kit retentionFeedback).
// Pulls per-Short metrics from YouTube Analytics (engagedViews / views stay proxy,
// watch %, duration), joins them with uploaded script metadata in channel state,
// diagnoses weak hooks vs. weak middles, and feeds winners / patterns to avoid /
// length hints back into the next Short's topic and prompt generation.
//
// Fail-safe by design: any API or quota failure degrades cleanly to cached state
// or no-op without ever blocking daily publishing.

const round1 = (n) => Math.round(n * 10) / 10;
const MAX_LOG = 30;

/** Parse ISO-8601 YouTube video duration (`PT24S`, `PT1M5S`) into whole seconds. */
export function durSeconds(iso) {
  const m = String(iso || '').match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return 0;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
}

/** Count spoken words in a rendered script shape (story or classic). */
export function countScriptWords(script) {
  if (!script) return 0;
  const parts = [
    script.hook,
    ...(script.points || []).map((p) => p?.line || p?.title || ''),
    script.closing,
  ];
  return parts.join(' ').trim().split(/\s+/).filter(Boolean).length;
}

/** Create a compact log record stored in `state[slug].shortsLog` on upload. */
export function buildShortLogEntry({ videoId, title, script, subNiche = '', seed = '', seconds = 0, publishAt = '' }) {
  const figure = String(script?.figure || script?.subject || '').trim();
  return {
    videoId,
    title: String(title || '').trim(),
    ...(figure ? { figure } : {}),
    hook: String(script?.hook || '').trim(),
    subNiche: String(subNiche || '').trim(),
    seed: String(seed || '').trim(),
    beats: Array.isArray(script?.points) ? script.points.length : 0,
    words: countScriptWords(script),
    seconds: Number.isFinite(Number(seconds)) ? round1(Number(seconds)) : 0,
    at: publishAt || new Date().toISOString(),
  };
}

const KNOWN_TITLE_FIGURES = [
  ['marcus aurelius', /\bmarcus(?:\s+aurelius)?\b/i],
  ['seneca', /\bseneca\b/i],
  ['miyamoto musashi', /\bmusashi\b/i],
  ['epictetus', /\bepictetus\b/i],
  ['diogenes', /\bdiogenes\b/i],
  ['cato', /\bcato\b/i],
  ['socrates', /\bsocrates\b/i],
  ['zeno', /\bzeno\b/i],
  ['cicero', /\bcicero\b/i],
  ['theodore roosevelt', /\broosevelt\b/i],
  ['benjamin franklin', /\bfranklin\b/i],
  ['abraham lincoln', /\blincoln\b/i],
  ['ernest shackleton', /\bshackleton\b/i],
  ['winston churchill', /\bchurchill\b/i],
  ['nelson mandela', /\bmandela\b/i],
  ['alexander the great', /\balexander\b/i],
  ['leonidas', /\bleonidas\b/i],
  ['julius caesar', /\bcaesar\b/i],
  ['napoleon', /\bnapoleon\b/i],
  ['samurai', /\b(?:samurai|bushido)\b/i],
];

/**
 * Extract recently used historical figures (newest first) from `shortsLog`
 * plus recognizable names in recent upload titles, so the story prompt rotates
 * figures instead of repeating the same person back-to-back.
 */
export function extractRecentFigures(shortsLog = [], recentTitles = [], { subjectHistory = [], limit = 6 } = {}) {
  const seen = new Set();
  const out = [];
  const add = (name) => {
    const raw = String(name || '').trim();
    if (!raw) return;
    const key = raw.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(raw);
  };
  for (const row of [...(shortsLog || [])].reverse()) {
    if (row?.figure) add(row.figure);
    if (out.length >= limit) return out.slice(0, limit);
  }
  for (const row of [...(subjectHistory || [])].reverse()) {
    if (row?.subject) add(row.subject);
    if (out.length >= limit) return out.slice(0, limit);
  }
  for (const item of recentTitles || []) {
    const t = typeof item === 'string' ? item : item?.t;
    if (!t) continue;
    for (const [label, re] of KNOWN_TITLE_FIGURES) {
      if (re.test(t)) {
        add(label.replace(/\b\w/g, (c) => c.toUpperCase()));
        break;
      }
    }
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

/** Append new log entries into `shortsLog`, preserving existing entries and capping at MAX_LOG. */
export function appendShortsLog(existing = [], additions = []) {
  const byId = new Map();
  for (const row of existing || []) if (row?.videoId) byId.set(row.videoId, row);
  for (const row of additions || []) if (row?.videoId) byId.set(row.videoId, { ...(byId.get(row.videoId) || {}), ...row });
  return [...byId.values()]
    .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')))
    .slice(-MAX_LOG);
}

/**
 * Merge YouTube Analytics per-video rows + Data API duration metadata into `shortsLog`.
 * Excludes documentaries (> 61s) and honors optional `manualStayedPct` overrides.
 */
export function mergeShortsMetrics({
  shortsLog = [],
  analyticsRows = [],
  videoDetails = {},
  deepdiveId = null,
  manualStayedPct = {},
} = {}) {
  const byVideo = new Map();
  for (const r of analyticsRows || []) if (r?.videoId) byVideo.set(r.videoId, r);

  const merged = new Map();
  for (const row of shortsLog || []) {
    if (!row?.videoId) continue;
    const det = videoDetails[row.videoId];
    if (det?.durationSec > 61 || (deepdiveId && row.videoId === deepdiveId)) continue;
    const a = byVideo.get(row.videoId);
    const views = a ? Number(a.views || 0) : row.views;
    const engagedViews = a && Number.isFinite(Number(a.engagedViews)) ? Number(a.engagedViews) : row.engagedViews;
    const manual = manualStayedPct?.[row.videoId] ?? row.stayedPct;
    const stayPct = Number.isFinite(Number(manual))
      ? round1(Number(manual))
      : (views > 0 && Number.isFinite(Number(engagedViews)))
        ? round1((Number(engagedViews) / views) * 100)
        : (Number.isFinite(Number(row.stayPct)) ? Number(row.stayPct) : null);

    merged.set(row.videoId, {
      ...row,
      ...(det?.title && !row.title ? { title: det.title } : {}),
      ...(det?.durationSec > 0 && !(row.seconds > 0) ? { seconds: det.durationSec } : {}),
      ...(a ? {
        views,
        ...(Number.isFinite(Number(engagedViews)) ? { engagedViews } : {}),
        ...(Number.isFinite(Number(a.avgSec)) ? { avgSec: round1(Number(a.avgSec)) } : {}),
        ...(Number.isFinite(Number(a.avgPct)) ? { avgPct: round1(Number(a.avgPct)) } : {}),
        ...(Number.isFinite(Number(a.subsGained)) ? { subsGained: Number(a.subsGained) } : {}),
      } : {}),
      ...(stayPct !== null ? { stayPct } : {}),
    });
  }

  // Include recent Shorts already live on YouTube even before shortsLog tracked them.
  for (const a of analyticsRows || []) {
    if (!a?.videoId || merged.has(a.videoId)) continue;
    if (deepdiveId && a.videoId === deepdiveId) continue;
    const det = videoDetails[a.videoId];
    if (!det || !(det.durationSec > 0 && det.durationSec <= 61)) continue;
    const views = Number(a.views || 0);
    const engagedViews = Number.isFinite(Number(a.engagedViews)) ? Number(a.engagedViews) : null;
    const manual = manualStayedPct?.[a.videoId];
    const stayPct = Number.isFinite(Number(manual))
      ? round1(Number(manual))
      : (views > 0 && engagedViews !== null)
        ? round1((engagedViews / views) * 100)
        : null;
    merged.set(a.videoId, {
      videoId: a.videoId,
      title: det.title || a.videoId,
      hook: '',
      subNiche: '',
      seed: '',
      beats: 0,
      words: 0,
      seconds: det.durationSec,
      at: det.publishedAt || '',
      views,
      ...(engagedViews !== null ? { engagedViews } : {}),
      ...(Number.isFinite(Number(a.avgSec)) ? { avgSec: round1(Number(a.avgSec)) } : {}),
      ...(Number.isFinite(Number(a.avgPct)) ? { avgPct: round1(Number(a.avgPct)) } : {}),
      ...(Number.isFinite(Number(a.subsGained)) ? { subsGained: Number(a.subsGained) } : {}),
      ...(stayPct !== null ? { stayPct } : {}),
    });
  }

  return [...merged.values()]
    .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')))
    .slice(-MAX_LOG);
}

/** Score and diagnose Shorts to extract winners, weak hooks/middles, sub-niche scores, and length cues. */
export function analyzeShortsRetention(records = [], { minViews = 15, shortThresholdSec = 26, minHooked = 3, now = Date.now() } = {}) {
  const eligible = [];
  for (const r of records || []) {
    const views = Number(r?.views || 0);
    if (views < minViews) continue;
    const stayPct = Number.isFinite(Number(r.stayPct)) ? Number(r.stayPct) : null;
    const avgPct = Number.isFinite(Number(r.avgPct)) ? Number(r.avgPct) : null;
    if (stayPct === null && avgPct === null) continue;
    eligible.push(r);
  }

  // Prefer story-era Shorts with stored hooks once enough reach minViews; before
  // that threshold, drop legacy " | " listicle titles once >=3 story-era ones exist.
  const hooked = eligible.filter((r) => String(r?.hook || '').trim().length > 0);
  const nonLegacy = eligible.filter((r) => !/\s\|\s/.test(String(r?.title || '')));
  const pool = hooked.length >= minHooked
    ? hooked
    : (nonLegacy.length >= minHooked ? nonLegacy : eligible);

  const scored = [];
  for (const r of pool) {
    const views = Number(r?.views || 0);
    const stayPct = Number.isFinite(Number(r.stayPct)) ? Number(r.stayPct) : null;
    const avgPct = Number.isFinite(Number(r.avgPct)) ? Number(r.avgPct) : null;

    const diagnosis = stayPct !== null && stayPct < 55
      ? 'weak_hook'
      : avgPct !== null && avgPct < 65
        ? 'weak_middle'
        : (stayPct === null || stayPct >= 62) && (avgPct === null || avgPct >= 75)
          ? 'winner'
          : 'average';

    const score = stayPct !== null && avgPct !== null
      ? round1(0.6 * stayPct + 0.4 * Math.min(avgPct, 110))
      : (stayPct ?? avgPct ?? 0);

    scored.push({
      videoId: r.videoId,
      title: r.title || '',
      hook: r.hook || '',
      subNiche: r.subNiche || '',
      seed: r.seed || '',
      seconds: Number(r.seconds || 0),
      views,
      stayPct,
      avgPct,
      diagnosis,
      score,
    });
  }

  if (!scored.length) {
    return {
      version: 2,
      at: now,
      analyzedCount: 0,
      avgStayPct: null,
      avgWatchPct: null,
      winners: [],
      weakHooks: [],
      weakMiddles: [],
      weakSeeds: [],
      subNicheScores: {},
      lengthInsight: null,
    };
  }

  const byDesc = [...scored].sort((a, b) => b.score - a.score);
  const winnersPool = byDesc.filter((x) => x.diagnosis === 'winner');
  const winners = (winnersPool.length ? winnersPool : byDesc.slice(0, Math.min(2, byDesc.length))).slice(0, 3);
  const winnerIds = new Set(winners.map((w) => w.videoId));

  const weakHooksExplicit = scored
    .filter((x) => !winnerIds.has(x.videoId) && x.diagnosis === 'weak_hook')
    .sort((a, b) => (a.stayPct ?? a.score) - (b.stayPct ?? b.score));
  const weakHooks = (weakHooksExplicit.length
    ? weakHooksExplicit
    : scored.length >= 4
      ? [...scored].filter((x) => !winnerIds.has(x.videoId)).sort((a, b) => a.score - b.score).slice(0, 2)
      : []
  ).slice(0, 3);

  const weakMiddles = scored
    .filter((x) => !winnerIds.has(x.videoId) && x.diagnosis === 'weak_middle')
    .sort((a, b) => (a.avgPct ?? a.score) - (b.avgPct ?? b.score))
    .slice(0, 2);

  const weakSeeds = [...new Set(
    weakHooks
      .filter((x) => x.seed && ((x.stayPct !== null && x.stayPct < 55) || x.score < 55))
      .map((x) => x.seed),
  )];

  const subNicheAgg = new Map();
  for (const s of scored) {
    if (!s.subNiche) continue;
    const cur = subNicheAgg.get(s.subNiche) || { sumScore: 0, sumStay: 0, stayN: 0, sumWatch: 0, watchN: 0, count: 0 };
    cur.sumScore += s.score;
    cur.count++;
    if (s.stayPct !== null) { cur.sumStay += s.stayPct; cur.stayN++; }
    if (s.avgPct !== null) { cur.sumWatch += s.avgPct; cur.watchN++; }
    subNicheAgg.set(s.subNiche, cur);
  }
  const subNicheScores = {};
  for (const [k, v] of subNicheAgg.entries()) {
    subNicheScores[k] = {
      count: v.count,
      avgScore: round1(v.sumScore / v.count),
      avgStayPct: v.stayN ? round1(v.sumStay / v.stayN) : null,
      avgWatchPct: v.watchN ? round1(v.sumWatch / v.watchN) : null,
    };
  }

  const stayVals = scored.map((s) => s.stayPct).filter((v) => v !== null);
  const watchVals = scored.map((s) => s.avgPct).filter((v) => v !== null);
  const avgStayPct = stayVals.length ? round1(stayVals.reduce((a, b) => a + b, 0) / stayVals.length) : null;
  const avgWatchPct = watchVals.length ? round1(watchVals.reduce((a, b) => a + b, 0) / watchVals.length) : null;

  const shortBucket = scored.filter((s) => s.seconds > 0 && s.seconds <= shortThresholdSec && s.avgPct !== null);
  const longBucket = scored.filter((s) => s.seconds > shortThresholdSec && s.avgPct !== null);
  let lengthInsight = null;
  if (shortBucket.length >= 2 && longBucket.length >= 2) {
    const shortAvg = shortBucket.reduce((a, b) => a + b.avgPct, 0) / shortBucket.length;
    const longAvg = longBucket.reduce((a, b) => a + b.avgPct, 0) / longBucket.length;
    if (shortAvg >= longAvg + 5) lengthInsight = 'shorter';
    else if (longAvg >= shortAvg + 5) lengthInsight = 'longer';
    else lengthInsight = 'balanced';
  } else if (scored.length >= 3 && avgWatchPct !== null && avgWatchPct < 68) {
    lengthInsight = 'shorter';
  }

  const trimCard = (x) => ({
    videoId: x.videoId,
    title: x.title,
    hook: x.hook,
    subNiche: x.subNiche,
    seed: x.seed,
    seconds: x.seconds,
    views: x.views,
    stayPct: x.stayPct,
    avgPct: x.avgPct,
    score: x.score,
  });

  return {
    version: 2,
    at: now,
    analyzedCount: scored.length,
    avgStayPct,
    avgWatchPct,
    winners: winners.map(trimCard),
    weakHooks: weakHooks.map(trimCard),
    weakMiddles: weakMiddles.map(trimCard),
    weakSeeds,
    subNicheScores,
    lengthInsight,
  };
}

/**
 * Choose a sub-niche biased away from lagging pillars while rotating so no single
 * pillar repeats back-to-back and untested sub-niches still get exploration runs.
 */
export function pickFeedbackSubNiche({ niches = [], summary = null, recentSubNiches = [], dayIdx = 0, slotIdx = 0, slotsCount = 1 } = {}) {
  const list = Array.isArray(niches) && niches.length ? niches : [];
  if (!list.length) return '';
  const fallback = list[(dayIdx * Math.max(1, slotsCount) + slotIdx) % list.length];
  const scores = summary?.subNicheScores || {};
  const scoredEntries = list
    .map((n) => ({ n, s: scores[n] }))
    .filter((x) => x.s && x.s.count >= 1);
  if (scoredEntries.length < 2) return fallback;

  const topScore = Math.max(...scoredEntries.map((x) => x.s.avgScore));
  const worst = [...scoredEntries].sort((a, b) => a.s.avgScore - b.s.avgScore)[0];
  let pool = list;
  if (list.length >= 3 && worst && topScore - worst.s.avgScore >= 10) {
    pool = list.filter((n) => n !== worst.n);
  }
  const lastUsed = recentSubNiches[0];
  if (pool.length > 1 && lastUsed) {
    const nonRepeat = pool.filter((n) => n !== lastUsed);
    if (nonRepeat.length) pool = nonRepeat;
  }
  // Prefer higher-scoring + untested pillars sorted deterministically, then rotate.
  const ranked = [...pool].sort((a, b) => {
    const sa = scores[a]?.avgScore ?? topScore; // untested gets topScore so it gets tried
    const sb = scores[b]?.avgScore ?? topScore;
    return sb - sa;
  });
  return ranked[(dayIdx + slotIdx) % ranked.length];
}

/** Format retention summary into concise guidance injected into script prompts. */
export function buildRetentionPromptBlock(summary) {
  if (!summary || (summary.analyzedCount || 0) < 2) return '';
  const lines = [];
  const fmtStats = (x) => [
    x.stayPct !== null ? `${x.stayPct}% stayed` : '',
    x.avgPct !== null ? `${x.avgPct}% watched` : '',
    x.seconds > 0 ? `${Math.round(x.seconds)}s` : '',
  ].filter(Boolean).join(', ');

  if (summary.winners?.length) {
    lines.push('WHAT STOPPED SWIPES RECENTLY (mirror this hook tension and tight pace):');
    for (const w of summary.winners.slice(0, 3)) {
      lines.push(`• "${w.title}"${w.hook ? ` (hook: "${w.hook}")` : ''} — ${fmtStats(w)}`);
    }
  }
  const weak = [...(summary.weakHooks || []), ...(summary.weakMiddles || [])].slice(0, 3);
  if (weak.length) {
    lines.push('WHAT LOST VIEWERS RECENTLY (do NOT repeat these hook structures or angles):');
    for (const b of weak) {
      const reason = b.stayPct !== null && b.stayPct < 55 ? 'swiped in 1-2s' : 'dropped mid-video';
      lines.push(`• "${b.title}"${b.hook ? ` (hook: "${b.hook}")` : ''} — ${fmtStats(b)} (${reason})`);
    }
  }
  if (summary.lengthInsight === 'shorter') {
    lines.push('LENGTH FEEDBACK: Shorter Shorts retained viewers better recently — stay tight (4-5 beats, ~18-24s, 45-70 words).');
  } else if (summary.lengthInsight === 'longer') {
    lines.push('LENGTH FEEDBACK: Slightly fuller stories retained well — 6-7 beats (~26-32s) is working when every line adds a new turn.');
  }
  return lines.length ? `\nRETENTION FEEDBACK FROM YOUR OWN RECENT SHORTS:\n${lines.join('\n')}` : '';
}

/** Query YouTube Analytics + video durations for recent channel Shorts. */
export async function fetchChannelShortsMetrics({ auth, yt, fetchImpl = fetch, days = 28 } = {}) {
  const end = new Date().toISOString().slice(0, 10);
  const start = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const atObj = await auth.getAccessToken();
  const token = typeof atObj === 'string' ? atObj : atObj?.token;
  if (!token) throw new Error('missing access token');

  const queryReport = async (metrics) => {
    const qs = new URLSearchParams({
      ids: 'channel==MINE',
      startDate: start,
      endDate: end,
      metrics,
      dimensions: 'video',
      sort: '-views',
      maxResults: '50',
    });
    const res = await fetchImpl(`https://youtubeanalytics.googleapis.com/v2/reports?${qs}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return { res, metrics };
  };

  let { res } = await queryReport('views,engagedViews,averageViewDuration,averageViewPercentage,subscribersGained');
  let hasEngaged = true;
  if (!res.ok && (res.status === 400 || res.status === 500)) {
    hasEngaged = false;
    ({ res } = await queryReport('views,averageViewDuration,averageViewPercentage,subscribersGained'));
  }
  if (!res.ok) {
    const msg = await res.text().catch(() => '');
    throw new Error(`analytics ${res.status}: ${msg.slice(0, 100)}`);
  }
  const data = await res.json();
  const analyticsRows = (data.rows || []).map((r) => hasEngaged
    ? { videoId: r[0], views: Number(r[1] || 0), engagedViews: Number(r[2] || 0), avgSec: Number(r[3] || 0), avgPct: Number(r[4] || 0), subsGained: Number(r[5] || 0) }
    : { videoId: r[0], views: Number(r[1] || 0), engagedViews: null, avgSec: Number(r[2] || 0), avgPct: Number(r[3] || 0), subsGained: Number(r[4] || 0) }
  ).filter((r) => r.videoId);

  const videoDetails = {};
  const ids = analyticsRows.map((r) => r.videoId).slice(0, 50);
  if (yt && ids.length) {
    try {
      const vr = await yt.videos.list({ part: 'contentDetails,snippet', id: ids.join(',') });
      for (const item of vr?.data?.items || []) {
        videoDetails[item.id] = {
          durationSec: durSeconds(item.contentDetails?.duration),
          title: item.snippet?.title || '',
          publishedAt: item.snippet?.publishedAt || '',
        };
      }
    } catch (e) {
      console.log(`[retention] video duration filter skipped (${String(e?.message || e).slice(0, 60)})`);
    }
  }
  return { analyticsRows, videoDetails };
}

/**
 * Refresh Shorts metrics + summary for one channel state object, using `cacheHours`
 * cache so retries/topups reuse existing data. Never throws.
 */
export async function refreshRetentionFeedback({
  slug,
  auth,
  yt,
  channelState = {},
  cacheHours = 12,
  now = Date.now(),
  fetchImpl = fetch,
} = {}) {
  const existingLog = Array.isArray(channelState?.shortsLog) ? channelState.shortsLog : [];
  const existingSummary = channelState?.retentionSummary || null;
  if (existingSummary?.version === 2 && existingSummary?.at && now - Number(existingSummary.at) < cacheHours * 3600_000) {
    console.log(`[retention] cached (${existingSummary.analyzedCount || 0} Shorts${existingSummary.avgStayPct !== null ? `, avg ${existingSummary.avgStayPct}% stayed` : ''}${existingSummary.avgWatchPct !== null ? `, ${existingSummary.avgWatchPct}% watched` : ''})`);
    return { shortsLog: existingLog, retentionSummary: existingSummary };
  }

  try {
    const { analyticsRows, videoDetails } = await fetchChannelShortsMetrics({ auth, yt, fetchImpl });
    const shortsLog = mergeShortsMetrics({
      shortsLog: existingLog,
      analyticsRows,
      videoDetails,
      deepdiveId: channelState?.deepdiveVideo?.videoId || null,
      manualStayedPct: channelState?.manualStayedPct || {},
    });
    const retentionSummary = analyzeShortsRetention(shortsLog, { now });
    if (retentionSummary.analyzedCount) {
      const top = retentionSummary.winners[0];
      console.log(`[retention] learned from ${retentionSummary.analyzedCount} Shorts (avg ${retentionSummary.avgStayPct ?? '?'}% stayed, ${retentionSummary.avgWatchPct ?? '?'}% watched${top ? `; top: "${top.title.slice(0, 35)}"` : ''})`);
    } else {
      console.log('[retention] no Shorts with >=15 views in 28d window yet');
    }
    return { shortsLog, retentionSummary };
  } catch (e) {
    console.log(`[retention] skipped (${String(e?.message || e).slice(0, 80)})`);
    return { shortsLog: existingLog, retentionSummary: existingSummary };
  }
}
