// Next-video topic override — backed by the existing `topics_queue` table in
// Neon Postgres so localhost Studio, Vercel Studio, and GitHub Actions CI all
// share one source of truth with zero git commits or merge conflicts.
//
// Each channel has at most ONE pending override row:
//   id   = "override:<slug>"
//   kind = "override"
//   text = owner's requested topic / video title (<= 240 chars)
//
// Producers peek before generating and delete ONLY after upload succeeds,
// matching the exact text that was peeked so a newer override set mid-render
// is never wiped. All DB calls fail soft: missing DATABASE_URL, unreachable DB,
// or running under `node --test` simply behaves as "no override".

export const MAX_TOPIC_LENGTH = 240;
export const OVERRIDE_KIND = 'override';

export const ENSURE_TOPICS_QUEUE_SQL = `CREATE TABLE IF NOT EXISTS topics_queue (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'custom',
  text TEXT NOT NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`;

export const ENSURE_TOPICS_QUEUE_INDEX_SQL =
  'CREATE INDEX IF NOT EXISTS topics_slug_idx ON topics_queue (slug, added_at DESC)';

/** Deterministic primary key for a channel's single pending override. */
export function overrideId(slug) {
  return `override:${String(slug || '').trim()}`;
}

/** Normalize user-entered topic/title text (single line, trimmed, capped). */
export function sanitizeTopicText(raw) {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TOPIC_LENGTH);
}

/** Validate a channel slug for override storage. */
export function isValidOverrideSlug(slug) {
  return typeof slug === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(slug);
}

/**
 * Build the Short script directive for an owner-supplied topic/title override.
 * Works across Everstoke (moment story), Ankahi Tareekh (Urdu), and Diffday (dev news).
 */
export function buildShortOverridePrompt(topicText, {
  label = 'this channel',
  avoidTitles = [],
  topicSource = '',
} = {}) {
  const topic = sanitizeTopicText(topicText);
  const avoid = (avoidTitles || []).filter(Boolean).slice(0, 12);
  const grounding = topicSource === 'dailydev'
    ? ' Treat this as the exact news story or angle to cover. Do NOT invent version numbers, dates, prices, benchmarks, or quotes that you cannot verify.'
    : ' Center the entire script specifically on this requested topic/title, reimagined naturally for the channel format, while strictly obeying all factual accuracy rules (never invent quotes, dates, or fake claims).';
  const avoidBlock = avoid.length
    ? `\nEXISTING VIDEO TITLES on this channel — keep your title clearly worded differently from these: ${avoid.join(' | ')}.`
    : '';
  return `OWNER TOPIC OVERRIDE (MANDATORY — ignore default trend ideas and make the video specifically about this): "${topic}".${grounding} For ${label}.${avoidBlock}`;
}

/**
 * Build the documentary theme directive for an owner-supplied topic/title override.
 * Used by both yt-deepdive.mjs (English) and yt-deepdive-ur.mjs (Urdu).
 */
export function buildDocOverridePrompt(topicText, { label = 'this channel', language = 'en' } = {}) {
  const topic = sanitizeTopicText(topicText);
  if (language === 'ur') {
    return `OWNER TOPIC OVERRIDE (MANDATORY — build this week's documentary specifically on this topic/title requested by the channel owner): "${topic}". Tell a deep, well-documented, compelling true story directly about this subject for ${label}. Strictly obey all factual, safety, and Urdu language rules; never invent dates, quotes, or claims.`;
  }
  return `OWNER TOPIC OVERRIDE (MANDATORY — build this documentary specifically on this topic/title requested by the channel owner): "${topic}". Go deep with a gripping, well-researched, story-driven episode directly about this subject for ${label}. Strictly obey all factual accuracy rules; never invent dates, quotes, or claims.`;
}

function cleanDbUrl(env = process.env) {
  const raw = String(env?.DATABASE_URL || '').trim().replace(/^(['"])(.*)\1$/, '$2');
  return raw.startsWith('postgres://') || raw.startsWith('postgresql://') ? raw : '';
}

function runningInTests(env = process.env) {
  return Boolean(env?.NODE_TEST_CONTEXT) || process.execArgv.includes('--test');
}

async function openClient(env = process.env) {
  if (runningInTests(env)) return null;
  const url = cleanDbUrl(env);
  if (!url) return null;
  const { default: postgres } = await import('postgres');
  return postgres(url, { ssl: 'require', max: 1, idle_timeout: 2, prepare: false });
}

/**
 * Read the pending topic override for `slug`, or null if none / unavailable.
 * Accepts an optional injected `client` (postgres.js tagged-template function)
 * for unit testing.
 */
export async function peekTopicOverride(slug, { env = process.env, client = null } = {}) {
  if (!isValidOverrideSlug(slug)) return null;
  const ownsClient = !client;
  const sql = client || (await openClient(env).catch(() => null));
  if (!sql) return null;
  try {
    const id = overrideId(slug);
    const rows = await sql`
      SELECT id, slug, text, added_at
      FROM topics_queue
      WHERE id = ${id} AND kind = ${OVERRIDE_KIND}
      LIMIT 1`;
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row || !sanitizeTopicText(row.text)) return null;
    return {
      id: row.id,
      slug: row.slug,
      text: sanitizeTopicText(row.text),
      addedAt: row.added_at ? new Date(row.added_at).toISOString() : null,
    };
  } catch (e) {
    console.log(`[override] peek skipped (${String(e?.message || e).slice(0, 100)})`);
    return null;
  } finally {
    if (ownsClient) {
      try { await sql.end(); } catch { }
    }
  }
}

/**
 * Delete the override row after a successful upload. Matches `expectedText`
 * when provided so a newer override written mid-render is preserved.
 */
export async function consumeTopicOverride(slug, expectedText = null, { env = process.env, client = null } = {}) {
  if (!isValidOverrideSlug(slug)) return false;
  const ownsClient = !client;
  const sql = client || (await openClient(env).catch(() => null));
  if (!sql) return false;
  try {
    const id = overrideId(slug);
    const expected = expectedText != null ? sanitizeTopicText(expectedText) : null;
    const rows = expected
      ? await sql`
          DELETE FROM topics_queue
          WHERE id = ${id} AND kind = ${OVERRIDE_KIND} AND text = ${expected}
          RETURNING id`
      : await sql`
          DELETE FROM topics_queue
          WHERE id = ${id} AND kind = ${OVERRIDE_KIND}
          RETURNING id`;
    return Array.isArray(rows) && rows.length > 0;
  } catch (e) {
    console.log(`[override] consume failed (${String(e?.message || e).slice(0, 100)})`);
    return false;
  } finally {
    if (ownsClient) {
      try { await sql.end(); } catch { }
    }
  }
}
