// Shared live key & YouTube quota usage ledger.
// Every external API call (Gemini, Groq, Pixabay, Cloudflare, daily.dev,
// YouTube Data API, etc.) writes one row to `key_usage_events` in Postgres
// with its logical `key_name` (never the secret value), channel, action,
// model, tokens, YouTube quota units, HTTP status, quota/429 error class,
// and provider rate-limit headers when present.
//
// Fail-soft invariant: never throws, never leaks secrets, skips cleanly when
// DATABASE_URL is absent or inside `node --test`, and uses idle_timeout=2 so
// short-lived CLI scripts exit promptly after finishing.

export const PT_TZ = 'America/Los_Angeles';

export const YT_METHOD_COSTS = Object.freeze({
  'videos.insert': 1600,
  'thumbnails.set': 50,
  'commentThreads.insert': 50,
  'search.list': 100,
  'videos.list': 1,
  'channels.list': 1,
  'playlistItems.list': 1,
  'commentThreads.list': 1,
});

export const ENSURE_KEY_USAGE_SQL = `CREATE TABLE IF NOT EXISTS key_usage_events (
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

export const ENSURE_KEY_USAGE_INDEX_SQL = [
  'CREATE INDEX IF NOT EXISTS key_usage_events_pt_day_idx ON key_usage_events (pt_day, key_name)',
  'CREATE INDEX IF NOT EXISTS key_usage_events_key_created_idx ON key_usage_events (key_name, created_at DESC, id DESC)',
];

/** Calendar date in Pacific Time (`YYYY-MM-DD`), matching Google/YouTube resets. */
export function ptDateKey(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: PT_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/**
 * Identify which configured Gemini env var name owns `apiKey` (never returns
 * secret values). Prefers dedicated channel keys over generic `GEMINI_API_KEY`.
 */
export function resolveGeminiKeyName(apiKey, env = process.env) {
  const k = String(apiKey || '').trim();
  const preferred = [
    'GEMINI_API_KEY_ANKAHI_TAREEKH_2',
    'GEMINI_API_KEY_ANKAHI_VISION',
    'GEMINI_API_KEY_ANKAHI_TAREEKH',
    'GEMINI_API_KEY_DIFFDAY',
  ];
  const dynamic = Object.keys(env || {})
    .filter((name) => name.startsWith('GEMINI_API_KEY_') && name !== 'GEMINI_API_KEY_SOURCE' && !preferred.includes(name))
    .sort((a, b) => b.length - a.length || a.localeCompare(b));
  for (const name of [...preferred, ...dynamic]) {
    if (k && String(env?.[name] || '').trim() === k) return name;
  }
  const src = String(env?.GEMINI_API_KEY_SOURCE || '').trim();
  if (src && (!k || String(env?.GEMINI_API_KEY || '').trim() === k)) return src;
  return 'GEMINI_API_KEY';
}

/** Parse standard rate-limit headers when returned by an API response. */
export function extractRateLimitHeaders(res) {
  const get = (name) => {
    try { return res?.headers?.get?.(name) ?? null; } catch { return null; }
  };
  const intOrNull = (v) => {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
  };
  const limitRaw = get('x-ratelimit-limit-requests') ?? get('x-ratelimit-limit') ?? get('ratelimit-limit');
  const remRaw = get('x-ratelimit-remaining-requests') ?? get('x-ratelimit-remaining') ?? get('ratelimit-remaining');
  const resetRaw = get('x-ratelimit-reset-requests') ?? get('x-ratelimit-reset') ?? get('ratelimit-reset');
  return {
    rate_limit_limit: intOrNull(limitRaw),
    rate_limit_remaining: intOrNull(remRaw),
    rate_limit_reset: resetRaw != null && String(resetRaw).trim() ? String(resetRaw).trim().slice(0, 48) : null,
  };
}

/** Classify HTTP failures into quota / rate-limit / http error classes. */
export function classifyQuotaError(status, detail = '') {
  const msg = String(detail || '');
  if (/per.?day|daily|RequestsPerDay|quotaExceeded|dailyLimitExceeded|userRateLimitExceeded|limit exceeded/i.test(msg)) {
    return 'daily_quota';
  }
  if (status === 429) return 'rate_limited';
  if (status === 403 && /quota/i.test(msg)) return 'daily_quota';
  if (typeof status === 'number' && status >= 400) return 'http_error';
  return 'network_error';
}

/** Injectable writer over `(sqlText, params) => Promise<rows>`. */
export function makeKeyUsageWriter(dbClient) {
  if (typeof dbClient !== 'function') {
    throw new TypeError('makeKeyUsageWriter: dbClient must be a function');
  }
  let ensured = false;

  async function ensureSchema() {
    if (ensured) return { ok: true };
    try {
      await dbClient(ENSURE_KEY_USAGE_SQL, []);
      for (const idxSql of ENSURE_KEY_USAGE_INDEX_SQL) await dbClient(idxSql, []);
      ensured = true;
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e?.message || e).slice(0, 160) };
    }
  }

  async function record(event) {
    try {
      if (!event?.key_name || !event?.provider || !event?.action) {
        return { ok: false, error: 'key_name_provider_action_required' };
      }
      await ensureSchema();
      const ptDay = event.pt_day || ptDateKey();
      const intVal = (v, min = 0) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.max(min, Math.trunc(n)) : min;
      };
      const optInt = (v) => {
        if (v == null || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) ? Math.trunc(n) : null;
      };
      await dbClient(
        `INSERT INTO key_usage_events
          (key_name, provider, channel_id, action, model, calls, tokens, quota_units, ok, http_status, error_class, rate_limit_limit, rate_limit_remaining, rate_limit_reset, pt_day)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          String(event.key_name).slice(0, 80),
          String(event.provider).slice(0, 40),
          event.channel_id ? String(event.channel_id).slice(0, 60) : null,
          String(event.action).slice(0, 48),
          event.model ? String(event.model).slice(0, 96) : null,
          intVal(event.calls ?? 1, 1),
          intVal(event.tokens ?? 0, 0),
          intVal(event.quota_units ?? 0, 0),
          event.ok !== false,
          optInt(event.http_status),
          event.error_class ? String(event.error_class).slice(0, 48) : null,
          optInt(event.rate_limit_limit),
          optInt(event.rate_limit_remaining),
          event.rate_limit_reset ? String(event.rate_limit_reset).slice(0, 48) : null,
          ptDay,
        ],
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e?.message || e).slice(0, 160) };
    }
  }

  return { ensureSchema, record };
}

const writersByUrl = new Map();

async function defaultWriterFor(url) {
  if (writersByUrl.has(url)) return writersByUrl.get(url);
  const p = (async () => {
    try {
      const { default: postgres } = await import('postgres');
      const sql = postgres(url, { ssl: 'require', max: 2, idle_timeout: 2, connect_timeout: 5, prepare: false, onnotice: () => {} });
      const client = (text, params = []) => sql.unsafe(text, params);
      const writer = makeKeyUsageWriter(client);
      const res = await writer.ensureSchema();
      return res.ok ? writer : null;
    } catch {
      return null;
    }
  })();
  writersByUrl.set(url, p);
  return p;
}

/**
 * Record one API key or YouTube quota event fail-softly.
 * Skips inside `node --test`, when `skip: true`, or without `DATABASE_URL`.
 */
export async function recordKeyUsage(event, { env = process.env, dbClient = null, skip = false, timeoutMs = 3500 } = {}) {
  try {
    if (skip) return { ok: true, skipped: true };
    if (!dbClient && (env?.NODE_TEST_CONTEXT || env?.DISABLE_USAGE_LEDGER === '1')) {
      return { ok: true, skipped: true };
    }
    if (dbClient) {
      return await makeKeyUsageWriter(dbClient).record(event);
    }
    const url = String(env?.DATABASE_URL || '').trim().replace(/^(['"])(.*)\1$/, '$2');
    if (!url.startsWith('postgres://') && !url.startsWith('postgresql://')) {
      return { ok: true, skipped: true };
    }
    const writer = await Promise.race([
      defaultWriterFor(url),
      new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (!writer) return { ok: false, error: 'ledger_unavailable' };
    return await Promise.race([
      writer.record(event),
      new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: 'ledger_timeout' }), timeoutMs)),
    ]);
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 160) };
  }
}

/**
 * Transparently wrap a `googleapis` YouTube v3 client so every Data API call
 * records its quota units against `YOUTUBE_DATA_API` without changing return
 * values or error behavior.
 */
export function wrapYouTubeClient(yt, slugOrFn = null, { record = recordKeyUsage, env = process.env, skip = false } = {}) {
  if (!yt || typeof yt !== 'object' || yt.__usageWrapped) return yt;
  const resolveSlug = () => {
    const val = typeof slugOrFn === 'function' ? slugOrFn() : slugOrFn;
    return val || env?.YT_CHANNEL_SLUG || null;
  };
  for (const [key, units] of Object.entries(YT_METHOD_COSTS)) {
    const [resource, method] = key.split('.');
    const target = yt[resource];
    if (!target || typeof target[method] !== 'function') continue;
    const orig = target[method].bind(target);
    target[method] = async (...args) => {
      const channel_id = resolveSlug();
      try {
        const res = await orig(...args);
        await record({
          key_name: 'YOUTUBE_DATA_API',
          provider: 'youtube',
          channel_id,
          action: key,
          model: key,
          quota_units: units,
          ok: true,
          http_status: res?.status || 200,
        }, { env, skip });
        return res;
      } catch (err) {
        const status = err?.code || err?.status || err?.response?.status || null;
        const msg = err?.errors?.[0]?.reason || err?.errors?.[0]?.message || err?.message || '';
        await record({
          key_name: 'YOUTUBE_DATA_API',
          provider: 'youtube',
          channel_id,
          action: key,
          model: key,
          quota_units: /quotaExceeded/i.test(String(msg)) ? 0 : units,
          ok: false,
          http_status: Number.isFinite(Number(status)) ? Number(status) : null,
          error_class: classifyQuotaError(Number(status), msg),
        }, { env, skip });
        throw err;
      }
    };
  }
  try {
    Object.defineProperty(yt, '__usageWrapped', { value: true, enumerable: false });
  } catch { /* frozen stub */ }
  return yt;
}
