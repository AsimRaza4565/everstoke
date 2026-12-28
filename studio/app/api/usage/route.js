// Live Quota & Key Usage API — YouTube shared daily pool + every pipeline key's
// latest usage, quota headers, PT-day counts, and recent events.
import { requireRole } from '@/lib/route-auth';
import { db, dbReady } from '@/lib/db.mjs';
import { ENV, MODE, ytChannels } from '@/lib/data.mjs';
import { readRepoJSON, registryChannels } from '@/lib/channels-registry';
import { BRAND_META } from '@/lib/site-data';

export const dynamic = 'force-dynamic';

const PT_TZ = 'America/Los_Angeles';
const PKT_TZ = 'Asia/Karachi';
const CHANNEL_ORDER = ['everstoke', 'ankahi-tareekh', 'diffday', 'tiny-whys'];
const channelRank = (slug) => {
  const i = CHANNEL_ORDER.indexOf(slug);
  return i === -1 ? CHANNEL_ORDER.length : i;
};

const ENSURE_KEY_USAGE_SQL = `CREATE TABLE IF NOT EXISTS key_usage_events (
  id bigserial PRIMARY KEY,
  key_name TEXT NOT NULL,
  provider TEXT NOT NULL,
  channel_id TEXT,
  action TEXT NOT NULL,
  model TEXT,
  calls INTEGER NOT NULL DEFAULT 1,
  tokens INTEGER NOT NULL DEFAULT 0,
  quota_units INTEGER NOT NULL DEFAULT 0,
  ok BOOLEAN NOT NULL DEFAULT true,
  http_status INTEGER,
  error_class TEXT,
  rate_limit_limit INTEGER,
  rate_limit_remaining INTEGER,
  rate_limit_reset TEXT,
  pt_day TEXT NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
)`;

const ENSURE_KEY_USAGE_INDEXES = [
  'CREATE INDEX IF NOT EXISTS key_usage_events_pt_day_idx ON key_usage_events (pt_day, key_name)',
  'CREATE INDEX IF NOT EXISTS key_usage_events_key_created_idx ON key_usage_events (key_name, created_at DESC, id DESC)',
];

const KEY_DEFS = [
  {
    keyName: 'GEMINI_API_KEY',
    label: 'Gemini — Everstoke (Shared)',
    provider: 'gemini',
    channels: ['everstoke'],
    resetKind: 'midnight_pt',
    resetLabel: 'Midnight PT',
  },
  {
    keyName: 'GEMINI_API_KEY_ANKAHI_TAREEKH',
    label: 'Gemini — Ankahi Tareekh',
    provider: 'gemini',
    channels: ['ankahi-tareekh'],
    resetKind: 'midnight_pt',
    resetLabel: 'Midnight PT',
    ttsDailyLimit: 10,
  },
  {
    keyName: 'GEMINI_API_KEY_ANKAHI_TAREEKH_2',
    label: 'Gemini — Ankahi Tareekh (Vision)',
    provider: 'gemini',
    channels: ['ankahi-tareekh'],
    resetKind: 'midnight_pt',
    resetLabel: 'Midnight PT',
  },
  {
    keyName: 'GEMINI_API_KEY_ANKAHI_VISION',
    label: 'Gemini — Ankahi Tareekh (Vision Alt)',
    provider: 'gemini',
    channels: ['ankahi-tareekh'],
    resetKind: 'midnight_pt',
    resetLabel: 'Midnight PT',
    optional: true,
  },
  {
    keyName: 'GEMINI_API_KEY_DIFFDAY',
    label: 'Gemini — Diffday',
    provider: 'gemini',
    channels: ['diffday'],
    resetKind: 'midnight_pt',
    resetLabel: 'Midnight PT',
    ttsDailyLimit: 10,
  },
  {
    keyName: 'GROQ_API_KEY',
    label: 'Groq — Shared',
    provider: 'groq',
    channels: ['everstoke', 'ankahi-tareekh', 'diffday'],
    resetKind: 'header',
    resetLabel: 'Rolling window',
    dailyLimit: 1000,
  },
  {
    keyName: 'PIXABAY_API_KEY',
    label: 'Pixabay — Shared',
    provider: 'pixabay',
    channels: ['everstoke', 'ankahi-tareekh', 'diffday'],
    resetKind: 'header',
    resetLabel: 'Resets every 60s',
  },
  {
    keyName: 'CLOUDFLARE_API_TOKEN',
    memberKeys: ['CLOUDFLARE_API_TOKEN', 'TINY_WHYS_CLOUDFLARE_API_TOKEN'],
    label: 'Cloudflare AI — Shared',
    provider: 'cloudflare',
    channels: ['ankahi-tareekh', 'tiny-whys'],
    resetKind: 'midnight_utc',
    resetLabel: 'Midnight UTC',
    channelBreakdown: [
      { keyName: 'CLOUDFLARE_API_TOKEN', label: 'Ankahi Tareekh' },
      { keyName: 'TINY_WHYS_CLOUDFLARE_API_TOKEN', label: 'Tiny Whys' },
    ],
  },
  {
    keyName: 'DAILY_DEV_TOKEN',
    label: 'daily.dev — Diffday',
    provider: 'dailydev',
    channels: ['diffday'],
    resetKind: 'header',
    resetLabel: 'Rolling 30 days',
    window30Limit: 200,
  },
  {
    keyName: 'TINY_WHYS_GEMINI_API_KEY',
    label: 'Gemini — Tiny Whys',
    provider: 'gemini',
    channels: ['tiny-whys'],
    resetKind: 'midnight_pt',
    resetLabel: 'Midnight PT',
  },
  {
    keyName: 'TINY_WHYS_GROQ_API_KEY',
    label: 'Groq — Tiny Whys',
    provider: 'groq',
    channels: ['tiny-whys'],
    resetKind: 'header',
    resetLabel: 'Rolling window',
    dailyLimit: 1000,
  },
  {
    keyName: 'TINY_WHYS_PIXABAY_API_KEY',
    label: 'Pixabay — Tiny Whys',
    provider: 'pixabay',
    channels: ['tiny-whys'],
    resetKind: 'header',
    resetLabel: 'Resets every 60s',
  },
  {
    keyName: 'CEREBRAS_API_KEY',
    label: 'Cerebras',
    provider: 'cerebras',
    channels: [],
    scope: 'Script LLM fallback',
    resetLabel: 'Credits window',
    optional: true,
    limitsNote: 'Free trial credits',
  },
  {
    keyName: 'MISTRAL_API_KEY',
    label: 'Mistral',
    provider: 'mistral',
    channels: [],
    scope: 'Script LLM fallback',
    resetLabel: 'Monthly console quota',
    optional: true,
    limitsNote: 'Free monthly tier',
  },
  {
    keyName: 'HF_TOKEN',
    label: 'HuggingFace Router',
    provider: 'hf',
    channels: [],
    scope: 'Script LLM fallback',
    resetLabel: 'Monthly credits',
    optional: true,
    limitsNote: 'Pay-per-token router',
  },
  {
    keyName: 'OPENROUTER_API_KEY',
    label: 'OpenRouter',
    provider: 'openrouter',
    channels: [],
    scope: 'Script LLM last-resort fallback',
    resetLabel: 'Midnight UTC',
    dailyLimit: 50,
    optional: true,
    limitsNote: '50 RPD on :free models',
  },
  {
    keyName: 'OPENAI_API_KEY',
    label: 'OpenAI',
    provider: 'openai',
    channels: [],
    scope: 'Paid LLM / TTS / Whisper fallback',
    resetLabel: 'Billing cycle',
    optional: true,
    limitsNote: 'Paid tier',
  },
  {
    keyName: 'ELEVENLABS_API_KEY',
    label: 'ElevenLabs',
    provider: 'elevenlabs',
    channels: [],
    scope: 'Optional hosted TTS',
    resetLabel: 'Monthly credits',
    optional: true,
    limitsNote: 'Credit-based',
  },
];

const KEY_DEF_MAP = Object.fromEntries(KEY_DEFS.map((k) => [k.keyName, k]));

function ptDateKey(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: PT_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function nextMidnightPtInfo(now = new Date()) {
  const todayPt = ptDateKey(now);
  const nextDayUtc = new Date(`${todayPt}T00:00:00Z`);
  nextDayUtc.setUTCDate(nextDayUtc.getUTCDate() + 1);
  const nextPtStr = nextDayUtc.toISOString().slice(0, 10);

  // Probe UTC 08:00 of nextPtStr and measure exact PT wall clock to handle PST/PDT cleanly.
  const probe = new Date(`${nextPtStr}T08:00:00Z`);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: PT_TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(probe).map((p) => [p.type, p.value]),
  );
  const hourNum = Number(parts.hour) % 24;
  const minNum = Number(parts.minute) || 0;
  const resetMs = probe.getTime() - (hourNum * 60 + minNum) * 60000;
  const resetDate = new Date(resetMs);
  const pktLabel = new Intl.DateTimeFormat('en-US', {
    timeZone: PKT_TZ,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(resetDate);
  const minutesLeft = Math.max(0, Math.round((resetMs - now.getTime()) / 60000));
  return { ptDay: todayPt, iso: resetDate.toISOString(), pktLabel, minutesLeft };
}

function nextMidnightUtcInfo(now = new Date()) {
  const nextUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));
  const timeLabel = new Intl.DateTimeFormat('en-US', {
    timeZone: PKT_TZ,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(nextUtc);
  const minutesLeft = Math.max(0, Math.round((nextUtc.getTime() - now.getTime()) / 60000));
  return { iso: nextUtc.toISOString(), timeLabel, minutesLeft };
}

function fmtMins(minutes) {
  const m = Math.max(0, Math.round(Number(minutes || 0)));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const rem = m % 60;
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
  return h > 0 ? `${h}h ${rem}m` : `${rem}m`;
}

function fmtPkTimeOnly(ms) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: PKT_TZ,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(ms));
}

function fmtPkDateTime(ms) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: PKT_TZ,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(ms));
}

function parseResetMs(rawReset, lastAtIso) {
  const s = String(rawReset || '').trim();
  const baseMs = Date.parse(lastAtIso || '');
  if (!s) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n)) return null;
    if (n > 1_000_000_000) return n * 1000;
    return Number.isFinite(baseMs) ? baseMs + n * 1000 : null;
  }
  if (!Number.isFinite(baseMs)) return null;
  let totalMs = 0;
  let matched = false;
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)(d|h|m|ms|s)/gi)) {
    const v = Number(m[1]);
    const u = m[2].toLowerCase();
    if (!Number.isFinite(v)) continue;
    matched = true;
    if (u === 'd') totalMs += v * 86_400_000;
    else if (u === 'h') totalMs += v * 3_600_000;
    else if (u === 'm') totalMs += v * 60_000;
    else if (u === 's') totalMs += v * 1000;
    else if (u === 'ms') totalMs += v;
  }
  return matched ? baseMs + totalMs : null;
}

function computeResetText(def, last, now, ptReset, utcReset) {
  if (def.resetKind === 'midnight_utc') {
    return `Resets ${utcReset.timeLabel} (in ${fmtMins(utcReset.minutesLeft)})`;
  }
  if (def.resetKind === 'header') {
    const targetMs = last ? parseResetMs(last.rate_limit_reset, last.created_at) : null;
    if (targetMs != null) {
      const diffSec = Math.round((targetMs - now.getTime()) / 1000);
      if (diffSec <= 0) return 'Window cleared';
      if (diffSec < 60) return `Resets in ${diffSec}s`;
      const diffMins = Math.max(1, Math.round(diffSec / 60));
      if (diffMins >= 1440) {
        return `Resets ${fmtPkDateTime(targetMs)} (in ${fmtMins(diffMins)})`;
      }
      return `Resets ${fmtPkTimeOnly(targetMs)} (in ${fmtMins(diffMins)})`;
    }
    return def.resetLabel || 'Rolling window';
  }
  return `Resets ${ptReset.pktLabel} (in ${fmtMins(ptReset.minutesLeft)})`;
}

function maskTail(val) {
  const s = String(val || '').trim();
  if (!s) return null;
  return s.length > 8 ? `••••${s.slice(-4)}` : 'set';
}

export async function GET(req) {
  if (!(await requireRole(req, ['owner', 'staff']))) {
    return Response.json({ error: 'not signed in' }, { status: 401 });
  }

  const now = new Date();
  const resetInfo = nextMidnightPtInfo(now);
  const utcResetInfo = nextMidnightUtcInfo(now);
  const ptDay = resetInfo.ptDay;

  // Read channel list + per-channel upload counters from state files (always works, even with 0 DB rows)
  let channelEntries = [];
  try {
    channelEntries = (await registryChannels()).filter((c) => c.active !== false);
  } catch { }
  if (!channelEntries.length) {
    channelEntries = [
      { slug: 'everstoke', label: 'Everstoke', accent: '#FF6B1A' },
      { slug: 'ankahi-tareekh', label: 'Ankahi Tareekh', accent: '#C9A227' },
      { slug: 'diffday', label: 'Diffday', accent: '#22D3EE' },
    ];
  }
  if (!channelEntries.some((c) => c.slug === 'tiny-whys')) {
    channelEntries.push({ slug: 'tiny-whys', label: 'Tiny Whys', accent: '#F59E0B', external: true });
  }
  channelEntries = [...channelEntries].sort((a, b) => channelRank(a.slug) - channelRank(b.slug) || a.slug.localeCompare(b.slug));

  const stateBySlug = {};
  const [, ytRows] = await Promise.all([
    Promise.all(
      channelEntries.filter((c) => !c.external).map(async (c) => {
        try {
          stateBySlug[c.slug] = (await readRepoJSON(`yt-mcp/state/${c.slug}.json`)) || {};
        } catch {
          stateBySlug[c.slug] = {};
        }
      }),
    ),
    ytChannels().catch(() => []),
  ]);
  const ytAvatarMap = Object.fromEntries((ytRows || []).map((r) => [r.slug, r.avatar || '']));
  const channels = Object.fromEntries(
    channelEntries.map((c) => [
      c.slug,
      {
        slug: c.slug,
        label: c.label || BRAND_META[c.slug]?.label || c.slug,
        short: BRAND_META[c.slug]?.short || c.short || c.slug.slice(0, 2).toUpperCase(),
        accent: c.accent || BRAND_META[c.slug]?.accent || '#888',
        avatar: ytAvatarMap[c.slug] || '',
      },
    ]),
  );

  let dbError = null;
  let todayRows = [];
  let modelRows = [];
  let rows30d = [];
  let latestRows = [];
  let ytTodayRows = [];
  let twYtTodayRows = [];
  let ytByChannelRows = [];
  let recentRows = [];

  if (dbReady && db) {
    try {
      await db.unsafe(ENSURE_KEY_USAGE_SQL);
      for (const idxSql of ENSURE_KEY_USAGE_INDEXES) await db.unsafe(idxSql);

      [todayRows, modelRows, rows30d, latestRows, ytTodayRows, twYtTodayRows, ytByChannelRows, recentRows] = await Promise.all([
        db`
          SELECT key_name, provider,
            COALESCE(SUM(calls), 0)::int AS calls,
            COALESCE(SUM(calls) FILTER (WHERE ok), 0)::int AS ok_calls,
            COALESCE(SUM(calls) FILTER (WHERE NOT ok), 0)::int AS fail_calls,
            COALESCE(SUM(calls) FILTER (WHERE error_class IN ('daily_quota', 'rate_limited') OR http_status = 429), 0)::int AS quota_hits,
            COALESCE(SUM(calls) FILTER (WHERE action = 'tts'), 0)::int AS tts_calls,
            COALESCE(SUM(tokens), 0)::int AS tokens
          FROM key_usage_events
          WHERE pt_day = ${ptDay} AND provider <> 'youtube'
          GROUP BY key_name, provider`,
        db`
          SELECT key_name, COALESCE(model, '(default)') AS model,
            COALESCE(SUM(calls), 0)::int AS calls,
            COALESCE(SUM(calls) FILTER (WHERE ok), 0)::int AS ok_calls,
            COALESCE(SUM(calls) FILTER (WHERE error_class IN ('daily_quota', 'rate_limited') OR http_status = 429), 0)::int AS quota_hits,
            COALESCE(SUM(tokens), 0)::int AS tokens
          FROM key_usage_events
          WHERE pt_day = ${ptDay} AND provider <> 'youtube'
          GROUP BY key_name, COALESCE(model, '(default)')
          ORDER BY calls DESC`,
        db`
          SELECT key_name, provider,
            COALESCE(SUM(calls), 0)::int AS calls_30d,
            COALESCE(SUM(tokens), 0)::int AS tokens_30d
          FROM key_usage_events
          WHERE created_at >= now() - interval '30 days' AND provider <> 'youtube'
          GROUP BY key_name, provider`,
        db`
          SELECT DISTINCT ON (key_name)
            key_name, provider, channel_id, action, model, ok, http_status, error_class,
            rate_limit_limit, rate_limit_remaining, rate_limit_reset, pt_day, created_at
          FROM key_usage_events
          ORDER BY key_name, created_at DESC, id DESC`,
        db`
          SELECT
            COALESCE(SUM(quota_units), 0)::int AS units,
            COALESCE(SUM(calls), 0)::int AS calls,
            COALESCE(SUM(calls) FILTER (WHERE action = 'videos.insert' AND ok), 0)::int AS uploads,
            COALESCE(SUM(calls) FILTER (WHERE action = 'search.list'), 0)::int AS searches,
            COALESCE(SUM(calls) FILTER (WHERE error_class = 'daily_quota' OR http_status = 403), 0)::int AS quota_hits
          FROM key_usage_events
          WHERE provider = 'youtube' AND pt_day = ${ptDay} AND key_name <> 'TINY_WHYS_YOUTUBE_DATA_API'`,
        db`
          SELECT
            COALESCE(SUM(quota_units), 0)::int AS units,
            COALESCE(SUM(calls), 0)::int AS calls,
            COALESCE(SUM(calls) FILTER (WHERE action = 'videos.insert' AND ok), 0)::int AS uploads,
            COALESCE(SUM(calls) FILTER (WHERE action = 'search.list'), 0)::int AS searches,
            COALESCE(SUM(calls) FILTER (WHERE error_class = 'daily_quota' OR http_status = 403), 0)::int AS quota_hits
          FROM key_usage_events
          WHERE provider = 'youtube' AND pt_day = ${ptDay} AND key_name = 'TINY_WHYS_YOUTUBE_DATA_API'`,
        db`
          SELECT COALESCE(channel_id, 'shared') AS slug,
            COALESCE(SUM(quota_units), 0)::int AS units,
            COALESCE(SUM(calls), 0)::int AS calls,
            COALESCE(SUM(calls) FILTER (WHERE action = 'videos.insert' AND ok), 0)::int AS uploads
          FROM key_usage_events
          WHERE provider = 'youtube' AND pt_day = ${ptDay}
          GROUP BY COALESCE(channel_id, 'shared')`,
        db`
          SELECT id::text AS id, key_name, provider, channel_id, action, model, tokens::int AS tokens,
            quota_units::int AS quota_units, ok, http_status, error_class, pt_day, created_at
          FROM key_usage_events
          ORDER BY created_at DESC, id DESC
          LIMIT 25`,
      ]);
    } catch (e) {
      dbError = String(e?.message || e).slice(0, 180);
    }
  } else {
    dbError = 'DATABASE_URL not configured';
  }

  // ---- Build YouTube shared daily quota summary ----
  const ytToday = ytTodayRows[0] || { units: 0, calls: 0, uploads: 0, searches: 0, quota_hits: 0 };
  const ytLatest = latestRows.find((r) => r.key_name === 'YOUTUBE_DATA_API') || null;
  const ytDbBySlug = Object.fromEntries(ytByChannelRows.map((r) => [r.slug, r]));

  let totalStateUploads = 0;
  let untrackedUploadUnits = 0;
  const ytByChannel = channelEntries.filter((c) => !c.external).map((c) => {
    const st = stateBySlug[c.slug] || {};
    const stateUploads = st.uploadsToday?.date === ptDay ? Number(st.uploadsToday.count || 0) : 0;
    const dbRow = ytDbBySlug[c.slug] || { units: 0, calls: 0, uploads: 0 };
    const dbUploads = Number(dbRow.uploads || 0);
    const uploads = Math.max(stateUploads, dbUploads);
    if (stateUploads > dbUploads) {
      untrackedUploadUnits += (stateUploads - dbUploads) * 1700;
    }
    totalStateUploads += uploads;
    return {
      slug: c.slug,
      label: c.label || BRAND_META[c.slug]?.label || c.slug,
      accent: c.accent || BRAND_META[c.slug]?.accent || '#888',
      uploadsToday: uploads,
      unitsToday: Number(dbRow.units || 0) + Math.max(0, stateUploads - dbUploads) * 1700,
      callsToday: Number(dbRow.calls || 0),
    };
  });

  if (ytDbBySlug.shared) {
    ytByChannel.push({
      slug: 'shared',
      label: 'Shared checks',
      accent: '#94A3B8',
      uploadsToday: Number(ytDbBySlug.shared.uploads || 0),
      unitsToday: Number(ytDbBySlug.shared.units || 0),
      callsToday: Number(ytDbBySlug.shared.calls || 0),
    });
  }

  const ytUsedUnits = Number(ytToday.units || 0) + untrackedUploadUnits;
  const youtube = {
    ptDay,
    resetAt: resetInfo.iso,
    resetPkt: resetInfo.pktLabel,
    minutesUntilReset: resetInfo.minutesLeft,
    dailyLimit: 10000,
    margin: 100,
    usedUnits: ytUsedUnits,
    dbUnits: Number(ytToday.units || 0),
    estimatedStateUnits: untrackedUploadUnits,
    remainingUnits: Math.max(0, 10000 - ytUsedUnits),
    uploadsToday: Math.max(totalStateUploads, Number(ytToday.uploads || 0)),
    uploadsLimit: 100,
    searchesToday: Number(ytToday.searches || 0),
    searchesLimit: 100,
    callsToday: Number(ytToday.calls || 0),
    quotaHit: Number(ytToday.quota_hits || 0) > 0,
    lastUsedAt: ytLatest?.created_at || null,
    lastChannel: ytLatest?.channel_id || null,
    lastAction: ytLatest?.action || null,
    lastOk: ytLatest ? ytLatest.ok !== false : null,
    lastErrorClass: ytLatest?.error_class || null,
    byChannel: ytByChannel,
  };

  const twYtToday = twYtTodayRows[0] || { units: 0, calls: 0, uploads: 0, searches: 0, quota_hits: 0 };
  const twYtUsedUnits = Number(twYtToday.units || 0);
  const youtubeTinyWhys = {
    ptDay,
    resetAt: resetInfo.iso,
    resetPkt: resetInfo.pktLabel,
    minutesUntilReset: resetInfo.minutesLeft,
    dailyLimit: 10000,
    usedUnits: twYtUsedUnits,
    remainingUnits: Math.max(0, 10000 - twYtUsedUnits),
    uploadsToday: Number(twYtToday.uploads || 0),
    callsToday: Number(twYtToday.calls || 0),
    quotaHit: Number(twYtToday.quota_hits || 0) > 0,
  };

  // ---- Build per-key live usage list ----
  const todayMap = Object.fromEntries(todayRows.map((r) => [r.key_name, r]));
  const map30d = Object.fromEntries(rows30d.map((r) => [r.key_name, r]));
  const latestMap = Object.fromEntries(latestRows.filter((r) => r.key_name !== 'YOUTUBE_DATA_API' && r.key_name !== 'TINY_WHYS_YOUTUBE_DATA_API').map((r) => [r.key_name, r]));
  const modelsMap = {};
  for (const r of modelRows) {
    modelsMap[r.key_name] = modelsMap[r.key_name] || [];
    modelsMap[r.key_name].push({
      model: r.model,
      calls: Number(r.calls || 0),
      okCalls: Number(r.ok_calls || 0),
      quotaHits: Number(r.quota_hits || 0),
      tokens: Number(r.tokens || 0),
    });
  }

  const mergedMemberKeys = new Set();
  for (const def of KEY_DEFS) {
    if (Array.isArray(def.memberKeys)) {
      for (const mk of def.memberKeys) {
        if (mk !== def.keyName) mergedMemberKeys.add(mk);
      }
    }
  }

  const allKeyNames = new Set(KEY_DEFS.map((k) => k.keyName));
  for (const k of [...Object.keys(todayMap), ...Object.keys(map30d), ...Object.keys(latestMap)]) {
    if (!mergedMemberKeys.has(k)) allKeyNames.add(k);
  }

  const keys = [];
  for (const keyName of allKeyNames) {
    const def = KEY_DEF_MAP[keyName] || {
      keyName,
      label: keyName,
      provider: latestMap[keyName]?.provider || map30d[keyName]?.provider || 'custom',
      channels: [],
      scope: 'Pipeline API key',
      resetLabel: 'Midnight PT',
      limitsNote: '',
      optional: false,
    };
    const memberKeys = Array.isArray(def.memberKeys) && def.memberKeys.length ? def.memberKeys : [keyName];
    const inEnv = memberKeys.some((mk) => Boolean(String(ENV[mk] || '').trim()));
    const rawEnv = memberKeys.map((mk) => ENV[mk]).find((v) => String(v || '').trim()) || '';
    const t = memberKeys.reduce((acc, mk) => {
      const r = todayMap[mk];
      if (!r) return acc;
      acc.calls += Number(r.calls || 0);
      acc.ok_calls += Number(r.ok_calls || 0);
      acc.fail_calls += Number(r.fail_calls || 0);
      acc.quota_hits += Number(r.quota_hits || 0);
      acc.tts_calls += Number(r.tts_calls || 0);
      acc.tokens += Number(r.tokens || 0);
      return acc;
    }, { calls: 0, ok_calls: 0, fail_calls: 0, quota_hits: 0, tts_calls: 0, tokens: 0 });
    const w30 = memberKeys.reduce((acc, mk) => {
      const r = map30d[mk];
      if (!r) return acc;
      acc.calls_30d += Number(r.calls_30d || 0);
      acc.tokens_30d += Number(r.tokens_30d || 0);
      return acc;
    }, { calls_30d: 0, tokens_30d: 0 });
    const last = memberKeys
      .map((mk) => latestMap[mk])
      .filter(Boolean)
      .sort((a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0))[0] || null;
    const modelTotals = new Map();
    for (const mk of memberKeys) {
      for (const m of modelsMap[mk] || []) {
        const cur = modelTotals.get(m.model) || { model: m.model, calls: 0, okCalls: 0, quotaHits: 0, tokens: 0 };
        cur.calls += m.calls;
        cur.okCalls += m.okCalls;
        cur.quotaHits += m.quotaHits;
        cur.tokens += m.tokens;
        modelTotals.set(m.model, cur);
      }
    }
    const mergedModels = [...modelTotals.values()].sort((a, b) => b.calls - a.calls);
    const callsByChannel = Array.isArray(def.channelBreakdown)
      ? def.channelBreakdown.map((cb) => ({
          label: cb.label,
          callsToday: Number(todayMap[cb.keyName]?.calls || 0),
        }))
      : null;

    if (def.optional && !inEnv && !last && w30.calls_30d === 0) continue;

    const latestIsToday = last?.pt_day === ptDay;
    const latestQuotaHit = Boolean(
      last && !last.ok && (last.error_class === 'daily_quota' || last.error_class === 'rate_limited' || last.http_status === 429),
    );
    const ttsExhausted = Boolean(def.ttsDailyLimit && Number(t.tts_calls || 0) >= def.ttsDailyLimit);
    const headerExhausted = Boolean(latestIsToday && last?.rate_limit_remaining === 0);

    let status = 'idle';
    if ((latestIsToday && latestQuotaHit) || ttsExhausted || headerExhausted) status = 'quota';
    else if (latestIsToday && last && !last.ok) status = 'warn';
    else if (Number(t.calls || 0) > 0 || last) status = 'ok';

    keys.push({
      keyName,
      label: def.label,
      provider: def.provider,
      channels: def.channels || [],
      scope: def.scope || '',
      resetLabel: def.resetLabel || 'Midnight PT',
      resetText: computeResetText(def, last, now, resetInfo, utcResetInfo),
      limitsNote: def.limitsNote || '',
      dailyLimit: def.dailyLimit || null,
      ttsDailyLimit: def.ttsDailyLimit || null,
      window30Limit: def.window30Limit || null,
      inEnv,
      masked: maskTail(rawEnv),
      status,
      callsToday: Number(t.calls || 0),
      ...(callsByChannel ? { callsByChannel } : {}),
      okToday: Number(t.ok_calls || 0),
      failToday: Number(t.fail_calls || 0),
      quotaHitsToday: Number(t.quota_hits || 0),
      ttsCallsToday: Number(t.tts_calls || 0),
      tokensToday: Number(t.tokens || 0),
      calls30d: Number(w30.calls_30d || 0),
      tokens30d: Number(w30.tokens_30d || 0),
      modelsToday: mergedModels,
      lastUsed: last
        ? {
            at: last.created_at,
            channel: last.channel_id || null,
            action: last.action,
            model: last.model || null,
            ok: last.ok !== false,
            httpStatus: last.http_status || null,
            errorClass: last.error_class || null,
            ptDay: last.pt_day,
            rateLimitLimit: last.rate_limit_limit ?? null,
            rateLimitRemaining: last.rate_limit_remaining ?? null,
            rateLimitReset: last.rate_limit_reset || null,
          }
        : null,
    });
  }

  return Response.json({
    mode: MODE,
    ptDay,
    generatedAt: now.toISOString(),
    dbReady: Boolean(dbReady && db && !dbError),
    dbError,
    channels,
    youtube,
    youtubeTinyWhys,
    keys,
    recent: recentRows,
  });
}
