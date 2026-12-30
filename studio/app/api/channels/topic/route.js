// Per-channel next-video topic override — persists in the existing Neon
// `topics_queue` table (id = "override:<slug>", kind = "override") so both
// localhost and Vercel Studio override the very next CI run without git commits.
//
// GET    /api/channels/topic?slug=<slug>  → { slug, override } (or { overrides })
// POST   /api/channels/topic              → { slug, topic } sets/replaces override
// DELETE /api/channels/topic              → { slug } (or ?slug=) clears override
import { getUser } from '@/lib/route-auth';
import { slugsForUser } from '@/lib/access';
import { db, dbReady } from '@/lib/db.mjs';
import { appendAudit } from '@/lib/audit';

export const dynamic = 'force-dynamic';

const MAX_TOPIC_LENGTH = 240;
const OVERRIDE_KIND = 'override';
const EXTERNAL_SLUGS = new Set(['tiny-whys']);
const ENSURE_TOPICS_QUEUE_SQL = `CREATE TABLE IF NOT EXISTS topics_queue (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'custom',
  text TEXT NOT NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`;

const overrideId = (slug) => `override:${slug}`;
const isValidSlug = (slug) => typeof slug === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(slug);
const sanitizeTopic = (raw) => String(raw || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TOPIC_LENGTH);

async function ensureRoleAndChannel(req, slug) {
  const user = await getUser(req);
  if (!user) return { error: Response.json({ error: 'not signed in' }, { status: 401 }) };
  if (!['owner', 'staff', 'client'].includes(user.role)) {
    return { error: Response.json({ error: 'not signed in' }, { status: 401 }) };
  }
  if (slug && user.role === 'client') {
    const owned = await slugsForUser(user).catch(() => null);
    if (!owned || !owned.includes(slug)) {
      return { error: Response.json({ error: 'not your channel' }, { status: 403 }) };
    }
  }
  return { user };
}

function dbErrorResponse() {
  return Response.json({ error: 'DATABASE_URL not configured on Studio server' }, { status: 503 });
}

export async function GET(req) {
  const slug = new URL(req.url).searchParams.get('slug') || '';
  if (slug && !isValidSlug(slug)) return Response.json({ error: 'invalid slug' }, { status: 400 });
  const auth = await ensureRoleAndChannel(req, slug);
  if (auth.error) return auth.error;
  if (!dbReady || !db) return dbErrorResponse();

  try {
    await db.unsafe(ENSURE_TOPICS_QUEUE_SQL);
    if (slug) {
      const rows = await db`
        SELECT slug, text, added_at
        FROM topics_queue
        WHERE id = ${overrideId(slug)} AND kind = ${OVERRIDE_KIND}
        LIMIT 1`;
      const row = rows[0];
      return Response.json({
        slug,
        override: row ? { text: row.text, addedAt: row.added_at ? new Date(row.added_at).toISOString() : null } : null,
      });
    }
    const owned = auth.user.role === 'client' ? await slugsForUser(auth.user).catch(() => []) : null;
    const rows = await db`
      SELECT slug, text, added_at
      FROM topics_queue
      WHERE kind = ${OVERRIDE_KIND}
      ORDER BY added_at DESC`;
    const overrides = {};
    for (const r of rows) {
      if (owned && !owned.includes(r.slug)) continue;
      overrides[r.slug] = { text: r.text, addedAt: r.added_at ? new Date(r.added_at).toISOString() : null };
    }
    return Response.json({ overrides });
  } catch (e) {
    return Response.json({ error: `topic-override: ${String(e?.message || e).slice(0, 120)}` }, { status: 500 });
  }
}

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const slug = String(body?.slug || '').trim();
  const topic = sanitizeTopic(body?.topic);
  if (!isValidSlug(slug)) return Response.json({ error: 'invalid slug' }, { status: 400 });
  if (EXTERNAL_SLUGS.has(slug)) {
    return Response.json({ error: 'topic override is not connected for this external repo channel' }, { status: 400 });
  }
  const auth = await ensureRoleAndChannel(req, slug);
  if (auth.error) return auth.error;
  if (!topic) return Response.json({ error: 'enter a topic or video title' }, { status: 400 });
  if (!dbReady || !db) return dbErrorResponse();

  try {
    await db.unsafe(ENSURE_TOPICS_QUEUE_SQL);
    const id = overrideId(slug);
    const rows = await db`
      INSERT INTO topics_queue (id, slug, kind, text, added_at)
      VALUES (${id}, ${slug}, ${OVERRIDE_KIND}, ${topic}, now())
      ON CONFLICT (id) DO UPDATE SET
        slug = EXCLUDED.slug,
        kind = EXCLUDED.kind,
        text = EXCLUDED.text,
        added_at = now()
      RETURNING text, added_at`;
    const row = rows[0];
    const override = {
      text: row?.text || topic,
      addedAt: row?.added_at ? new Date(row.added_at).toISOString() : new Date().toISOString(),
    };
    try { await appendAudit(auth.user.email, 'topic-override-set', `${slug}: ${topic.slice(0, 120)}`); } catch { }
    return Response.json({ ok: true, slug, override });
  } catch (e) {
    return Response.json({ error: `topic-override: ${String(e?.message || e).slice(0, 120)}` }, { status: 500 });
  }
}

export async function DELETE(req) {
  const urlSlug = new URL(req.url).searchParams.get('slug') || '';
  const body = urlSlug ? {} : await req.json().catch(() => ({}));
  const slug = String(urlSlug || body?.slug || '').trim();
  if (!isValidSlug(slug)) return Response.json({ error: 'invalid slug' }, { status: 400 });
  const auth = await ensureRoleAndChannel(req, slug);
  if (auth.error) return auth.error;
  if (!dbReady || !db) return dbErrorResponse();

  try {
    await db.unsafe(ENSURE_TOPICS_QUEUE_SQL);
    await db`DELETE FROM topics_queue WHERE id = ${overrideId(slug)} AND kind = ${OVERRIDE_KIND}`;
    try { await appendAudit(auth.user.email, 'topic-override-clear', slug); } catch { }
    return Response.json({ ok: true, slug, override: null });
  } catch (e) {
    return Response.json({ error: `topic-override: ${String(e?.message || e).slice(0, 120)}` }, { status: 500 });
  }
}
