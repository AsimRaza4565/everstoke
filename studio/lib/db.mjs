// 10-08 PHASE R2 — Neon Postgres (serverless) via postgres.js.
// The URL lives in DATABASE_URL (root .env locally / Vercel env in prod) —
// NEVER in the repo. Every table here mirrors a JSON file the system used
// before: users=access.json, channels=studio-channels registry,
// topics_queue=topics-<slug>.json, audit_log=audit.json.
import postgres from 'postgres';
import { ENV } from './data.mjs';

const url = String(process.env.DATABASE_URL || ENV.DATABASE_URL || '').trim().replace(/^(['"])(.*)\1$/, '$2');

const isPostgres = typeof url === 'string' && (url.startsWith('postgres://') || url.startsWith('postgresql://'));

export const dbReady = isPostgres;
// idle_timeout: 2 lets CLI scripts (yt-daily, yt-deepdive, etc.) exit cleanly
// after finishing instead of hanging on open pooled sockets (matches usage-ledger.mjs).
export const db = isPostgres
  ? postgres(url, { ssl: 'require', max: 5, idle_timeout: 2, prepare: false })
  : null;

export function dbUnavailable(res) {
  return res.json({ error: 'database not configured on this server' }, { status: 500 });
}
