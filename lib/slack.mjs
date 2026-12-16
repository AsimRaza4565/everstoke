// Slack alerts (12-10, owner go). One Slack Incoming Webhook tells the owner,
// per channel: a video was scheduled, a video went live, a video will NOT go
// out, and why a run failed, in plain words.
//
// Webhook: secret SLACK_WEBHOOK_URL (CI) or a line in the local .env. An
// optional SLACK_WEBHOOK_URL_<SLUG> (e.g. SLACK_WEBHOOK_URL_ANKAHI_TAREEKH)
// sends that channel to its own Slack channel instead.
// Contract (same as lib/ntfy-alert.mjs): never throws, logs every outcome, a
// missing webhook is a logged no-op, so Slack can never break a run.
//
// Deferred mode: channel-pipeline.mjs sets SLACK_DEFER_FILE for itself and
// its child scripts. Alerts raised inside the pipeline are then collected in
// that file and sent as ONE end-of-run summary instead of a burst of messages.
import fs from 'node:fs';
import path from 'node:path';

const PKT_OFFSET_MS = 5 * 3600 * 1000; // Pakistan time = UTC+5, no DST
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function envSlug(slug) {
  return String(slug || '').toUpperCase().replace(/-/g, '_');
}

export function webhookFor(slug, env = process.env) {
  const own = slug ? env[`SLACK_WEBHOOK_URL_${envSlug(slug)}`] : '';
  return String(own || env.SLACK_WEBHOOK_URL || '').trim();
}

/** The channel's display name from the registry ("ankahi-tareekh" -> "Ankahi Tareekh"). */
export function channelName(slug, registryFile = path.join('yt-mcp', 'studio-channels.json')) {
  if (!slug) return 'Pipeline';
  try {
    const reg = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
    const c = (reg.channels || []).find((x) => x.slug === slug);
    if (c && (c.label || c.name)) return c.label || c.name;
  } catch { }
  return String(slug).split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

const pad = (n) => String(n).padStart(2, '0');

/** "Thu 11 Dec, 22:35 UTC (3:35 AM Fri PKT)". UTC is the system clock, PKT is what Studio shows. */
export function fmtTime(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return 'an unknown time';
  const p = new Date(d.getTime() + PKT_OFFSET_MS);
  const h = p.getUTCHours();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const pkt = `${h12}:${pad(p.getUTCMinutes())} ${h < 12 ? 'AM' : 'PM'}`;
  const pktDay = p.getUTCDate() !== d.getUTCDate() ? ` ${DAYS[p.getUTCDay()]}` : '';
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC (${pkt}${pktDay} PKT)`;
}

export function runUrl(env = process.env) {
  if (!env.GITHUB_RUN_ID || !env.GITHUB_REPOSITORY) return '';
  return `${env.GITHUB_SERVER_URL || 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
}

// Raw error text -> a brief plain reason. First match wins, so the specific
// patterns sit above the general ones (an AI "429" is not a YouTube limit).
const REASONS = [
  [/uploadLimitExceeded/i, 'YouTube upload limit reached for this channel'],
  [/RESOURCE_EXHAUSTED|gemini.*(429|quota|rate)|(429|quota|rate).*gemini|groq.*(429|rate)|tokens per (minute|day)/i, 'AI daily limit reached (Gemini/Groq)'],
  [/quotaExceeded|dailyLimitExceeded|daily upload budget|budget reached|quota budget/i, 'YouTube daily quota used up (resets 1 PM PKT)'],
  [/invalid_grant|expired or revoked|unauthorized_client|invalid_client|no token|token .*missing|login required|\b401\b/i, 'YouTube login expired, reconnect the channel'],
  [/secret .* is missing/i, 'a GitHub secret is missing'],
  [/heal ran but produced 0\/\d+ Short|heal failed.*not scheduled/i, "heal failed — today's Short is not scheduled"],
  [/produced only \d+\/\d+ expected uploads/i, 'no upload was produced'],
  [/MISSING from YouTube|could not verify/i, 'upload not found on YouTube'],
  [/duplicate|dup-gate|GATE-EXHAUSTED/i, 'every topic idea was a duplicate'],
  [/no researched topic|trend research failed|research unavailable/i, 'topic research failed'],
  [/pixabay/i, 'stock footage (Pixabay) failed'],
  [/ENOSPC|no space left/i, 'GitHub machine ran out of disk space'],
  [/edge-tts|narrate\.py|\btts\b|voice/i, 'voice-over failed'],
  [/ffmpeg|libass|render/i, 'video render failed'],
  [/template preflight/i, 'Studio template mismatch'],
  [/ProcessingFailedError|container ERROR|IG resumable upload failed/i, 'Instagram upload processing failed (will retry next slot)'],
  [/no linked account|OAuthException|Error validating access token/i, 'Meta/IG token expired or page unlinked'],
  [/ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|\b50[234]\b|Service Unavailable/i, 'network hiccup (usually fixes itself)'],
  [/timed out|timeout|SIGTERM/i, 'took too long and was stopped'],
];

export function plainReason(raw) {
  const s = String(raw || '');
  if (!s.trim()) return null;
  for (const [re, plain] of REASONS) if (re.test(s)) return plain;
  return null;
}

/** plainReason, else the raw text cut short (an unknown error is still shown). */
export function briefReason(raw, max = 100) {
  const plain = plainReason(raw);
  if (plain) return plain;
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 3) + '...' : s;
}

// Workflow step name -> what it means when that step fails.
const STEPS = [
  [/token/i, 'YouTube token secret missing'],
  [/checkout/i, "GitHub couldn't download the code (re-run it)"],
  [/install|npm|dependenc/i, 'installing packages failed (re-run it)'],
  [/ffmpeg|render env|fonts|tts engines|setup node/i, 'setting up video tools failed (re-run it)'],
  [/commit|state/i, 'saving progress failed (the video may be fine)'],
  [/pipeline|sweep|comment|publish/i, 'the script crashed (see the run log)'],
];

export function plainStep(name) {
  const s = String(name || '');
  for (const [re, plain] of STEPS) if (re.test(s)) return plain;
  return s ? `step "${s}" failed` : null;
}

/** The most telling line of a child process's output tail (last error-looking line). */
export function pickErrorLine(output) {
  const noise = /^\[verify\]\s+alert delivered\b|^\[alert\]\s+GitHub issue|^\[slack\]/i;
  const lines = String(output || '')
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !noise.test(l));
  const bad = /✗|✖|\berror\b|failed|FAILED|uncaught|unhandled|exception|\bALERT:|refus|denied|invalid|expired|quota|exhausted/i;
  const hit = [...lines].reverse().find((l) => bad.test(l));
  const line = hit || lines[lines.length - 1] || '';
  return line.length > 200 ? line.slice(0, 197) + '...' : line;
}

// 12-10 owner: one short line per message — channel, what happened, and for
// failures a brief reason. No titles, times or links.
export function scheduledText({ name, kind = 'Short' }) {
  return `:calendar: *${name}*: ${kind} scheduled`;
}

export function publishedText({ name, kind = 'Short', late = false }) {
  return `:white_check_mark: *${name}*: ${kind} published${late ? ' (late)' : ''}`;
}

export function missedText({ name, kind = 'Short', status }) {
  const why = status === 'missing' ? 'the video was removed from YouTube' : `YouTube didn't publish it (still ${status || 'private'})`;
  return `:x: *${name}*: ${kind} not published — ${why}`;
}

export function noVideoText({ name, kind = 'Short' }) {
  return `:x: *${name}*: ${kind} not published — nothing was uploaded for its slot`;
}

export function igFailedText({ name, kind = 'IG Reel', reason = '' }) {
  const why = reason ? briefReason(reason) : 'upload failed (will retry next slot)';
  return `:x: *${name}*: ${kind} not published — ${why}`;
}

/** An alert from sendAlert, as one line: the channel and a brief reason. */
export function alertText({ name = null, title, text }) {
  const what = String(title || '').replace(/^\[[a-z0-9-]+\]\s*/, '').trim();
  if (!name) return `:warning: *${what || 'Pipeline'}*: ${briefReason(text)}`;
  return `:warning: *${name}*: ${plainReason(`${what} ${text || ''}`) || briefReason(what || text)}`;
}

/**
 * End-of-run summary for channel-pipeline.mjs, as one line:
 * problems [{ what, detail }] -> distinct brief reasons; noShort / noDoc say
 * what will not go out.
 */
export function runSummaryText({ name, problems = [], noShort = false, noDoc = false, warningsOnly = false }) {
  const rawReasons = [...new Set(problems.map(({ what, detail }) => plainReason(`${what} ${detail || ''}`) || briefReason(detail || what)).filter(Boolean))];
  const reasons = noShort ? rawReasons.filter((r) => r !== 'no upload was produced') : rawReasons;
  if (!warningsOnly && noShort && reasons.length === 0) {
    return `:x: *${name}*: run failed — today's Short is not scheduled`;
  }
  const reason = reasons.join('; ') || 'see the run log';
  const misses = [noShort && "today's Short is not scheduled", noDoc && 'the documentary was not uploaded'].filter(Boolean);
  return warningsOnly
    ? `:warning: *${name}*: warning — ${reason}`
    : `:x: *${name}*: run failed — ${reason}${misses.length ? `. ${misses.join(', ').replace(/^./, (c) => c.toUpperCase())}.` : ''}`;
}

export function runFailedText({ workflow, name = null, step = null, status = 'failure' }) {
  // "🏭 Channel Autopilot — all channels" -> "Channel Autopilot"
  const wf = String(workflow || 'Workflow').replace(/^[^\p{L}\p{N}]+/u, '').split(/\s+[—-]\s+/)[0].trim() || 'Workflow';
  const why = status === 'cancelled' ? 'stopped (time limit or cancelled)' : (plainStep(step) || 'a step failed');
  return `:x: *${name || wf}*: ${name ? `${wf} ` : ''}run failed — ${why}`;
}

/** POST one message. Never throws. Returns { ok, skipped }. */
export async function postSlack(text, { slug = null, env = process.env, fetchImpl = globalThis.fetch, log = console.log } = {}) {
  const url = webhookFor(slug, env);
  if (!url) { log('[slack] SLACK_WEBHOOK_URL not set, message skipped'); return { ok: false, skipped: true }; }
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, unfurl_links: false, unfurl_media: false }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      log(`[slack] post failed: HTTP ${res.status}`);
      return { ok: false, skipped: false };
    }
    log('[slack] message sent');
    return { ok: true, skipped: false };
  } catch (e) {
    log(`[slack] post failed: ${String(e?.message || e).slice(0, 80)}`);
    return { ok: false, skipped: false };
  }
}

/** Slug carried in an alert title like "[ankahi-tareekh] daily upload budget reached". */
export function slugFromTitle(title) {
  const m = /^\[([a-z0-9-]+)\]/.exec(String(title || ''));
  return m ? m[1] : null;
}

/** An alert: collected for the pipeline's summary when deferred, else sent now. */
export async function slackAlert({ title, text, slug = null, env = process.env, fetchImpl, log = console.log } = {}) {
  const s = slug || slugFromTitle(title);
  if (env.SLACK_DEFER_FILE) {
    try {
      fs.appendFileSync(env.SLACK_DEFER_FILE, JSON.stringify({ title, text, slug: s }) + '\n');
      log('[slack] alert saved for the end-of-run summary');
      return { ok: true, deferred: true };
    } catch { /* fall through and send it now */ }
  }
  return postSlack(alertText({ name: s ? channelName(s) : null, title, text }), { slug: s, env, fetchImpl, log });
}

/** Alerts collected in deferred mode (bad lines are ignored). */
export function readDeferred(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
}

/** "Scheduled" notice right after an upload. Never throws. */
export async function notifyScheduled({ slug, name = null, kind = 'Short', title, videoId, publishAt, env = process.env, fetchImpl, log = console.log }) {
  try {
    return await postSlack(scheduledText({ name: name || channelName(slug), kind }), { slug, env, fetchImpl, log });
  } catch { return { ok: false, skipped: false }; }
}
