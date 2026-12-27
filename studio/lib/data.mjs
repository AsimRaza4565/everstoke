// Server-side data loaders for the Everstoke Studio command center.
// Works in TWO modes automatically:
//  - LOCAL:  running on the PC (repo files exist) — reads yt-mcp/ + fb-outbox/ + .env
//  - CLOUD:  running on Vercel — reads state files from the GitHub repo API
//            using GITHUB_TOKEN, and everything else from environment vars.
// Set FORCE_GITHUB=1 to test cloud mode locally.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Next dev/Vercel runs with cwd = studio/; CLI/test scripts may run from repo root.
const __dir = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = [
  process.cwd(),
  path.resolve(process.cwd(), 'studio'),
  path.resolve(__dir, '..'),
].find((d) => !fs.existsSync(path.join(d, 'yt-mcp')) && fs.existsSync(path.join(d, 'lib', 'brands.json'))) || process.cwd();
const ROOT = path.resolve(STUDIO_DIR, '..');
const LIB = path.join(STUDIO_DIR, 'lib');

// process.env first (Vercel injects there), .env file overlaid (local dev keeps old behavior).
const envFromFile = (() => {
  try {
    return Object.fromEntries(
      [...fs.readFileSync(path.resolve(ROOT, '.env'), 'utf8').matchAll(/^([A-Z_0-9]+)=(.*)$/gm)].map((m) => [m[1], m[2].trim().replace(/^(['"])(.*)\1$/, '$2')])
    );
  } catch {
    return {};
  }
})();
export const ENV = { ...process.env, ...envFromFile };

const GITHUB_REPO = ENV.GITHUB_REPO || 'AsimRaza4565/everstoke';
const GH_TOKEN = ENV.GITHUB_TOKEN || ENV.GITHUB_PAT || '';
const HAS_LOCAL_REPO = fs.existsSync(path.resolve(ROOT, 'yt-mcp'));
const CLOUD = ENV.FORCE_GITHUB === '1' || !HAS_LOCAL_REPO;
export const MODE = CLOUD ? 'cloud' : 'local';

let cache = {};
const cached = (key, ms, fn) => {
  if (cache[key] && Date.now() - cache[key].at < ms) return cache[key].val;
  const p = Promise.resolve().then(fn).then(v => { cache[key] = { at: Date.now(), val: v }; return v; }).catch(e => { console.error('[data]', key, e.message); return null; });
  return p;
};

// ---------- GitHub file access (cloud mode) ----------

async function ghFile(repoPath) {
  if (!GH_TOKEN) throw new Error('no GITHUB_TOKEN — state files unavailable in cloud mode');
  return cached('gh:' + repoPath, 60_000, async () => {
    const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/contents/${repoPath}?ref=main`, {
      headers: {
        Authorization: `Bearer ${GH_TOKEN}`,
        Accept: 'application/vnd.github.raw',
        'User-Agent': 'quarry-studio',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (!res.ok) throw new Error(`github ${res.status} for ${repoPath}`);
    return JSON.parse(await res.text());
  });
}

// ---------- shared loaders ----------

export function brands() {
  return JSON.parse(fs.readFileSync(path.join(LIB, 'brands.json'), 'utf8'));
}

// Per-channel state files (yt-mcp/state/<slug>.json) are the source of truth
// since 09-20 — the legacy schedule-state.json is a best-effort mirror. Merge
// both, per-channel file wins, so episodes + QQ videos always show.
export async function state() {
  const merged = {};
  const legacy = await (async () => {
    if (!CLOUD) {
      try { return JSON.parse(fs.readFileSync(path.resolve(ROOT, 'yt-mcp/schedule-state.json'), 'utf8')); } catch { return {}; }
    }
    try { return (await ghFile('yt-mcp/schedule-state.json')) || {}; } catch { return {}; }
  })();
  Object.assign(merged, legacy);

  const slugs = []; // 12-05: legacy channels removed; registry channels load elsewhere
  for (const slug of slugs) {
    try {
      const per = CLOUD
        ? await ghFile(`yt-mcp/state/${slug}.json`)
        : JSON.parse(fs.readFileSync(path.resolve(ROOT, `yt-mcp/state/${slug}.json`), 'utf8'));
      merged[slug] = { ...(merged[slug] || {}), ...(per || {}) };
    } catch { }
  }
  return merged;
}

// Refresh button support: drop memoized data so the next fetch is truly fresh.
export function bustCache() {
  cache = {};
}

export async function trend(slug) {
  if (!CLOUD) {
    try { return JSON.parse(fs.readFileSync(path.resolve(ROOT, `yt-mcp/trends-${slug}.json`), 'utf8')); } catch { return null; }
  }
  try { return await ghFile(`yt-mcp/trends-${slug}.json`); } catch { return null; }
}

// Real viewer search terms (insightTrafficSourceDetail==YT_SEARCH, 28 days,
// written by viewer-terms.mjs in the CI engine). Cached 3 days by the writer.
export async function terms(slug) {
  if (!CLOUD) {
    try { return JSON.parse(fs.readFileSync(path.resolve(ROOT, `yt-mcp/terms-${slug}.json`), 'utf8')); } catch { return null; }
  }
  try { return await ghFile(`yt-mcp/terms-${slug}.json`); } catch { return null; }
}

export async function fbPages() {
  return cached('fb', 5 * 60000, async () => {
    const res = await fetch(`https://graph.facebook.com/v20.0/me/accounts?fields=id,name,username,fan_count,followers_count,about,instagram_business_account{username,name,followers_count,media_count,biography,profile_picture_url}&access_token=${encodeURIComponent(ENV.FB_PAGE_TOKEN || '')}`);
    const data = await res.json();
    return (data.data || []).map(p => ({
      id: p.id, name: p.name, username: p.username || null,
      followers: p.followers_count || 0,
      about: (p.about || '').slice(0, 90),
      ig: p.instagram_business_account ? { username: p.instagram_business_account.username, followers: p.instagram_business_account.followers_count || 0, posts: p.instagram_business_account.media_count || 0, bio: p.instagram_business_account.biography || '' } : null
    }));
  });
}

function parseEnvFile(filePath) {
  try {
    return Object.fromEntries(
      [...fs.readFileSync(filePath, 'utf8').matchAll(/^([A-Z_0-9]+)=(.*)$/gm)]
        .map((m) => [m[1], m[2].trim().replace(/^(['"])(.*)\1$/, '$2')])
    );
  } catch {
    return {};
  }
}

export function tinyWhysOAuthConfig() {
  const localEnv = !CLOUD ? parseEnvFile(path.resolve(ROOT, '../tiny-whys/.env')) : {};
  let refreshToken = '';
  const rawTok = String(ENV.YT_TOKEN_TINY_WHYS || ENV.TINY_WHYS_YOUTUBE_REFRESH_TOKEN || '').trim();
  if (rawTok) {
    try { refreshToken = JSON.parse(rawTok).refresh_token || rawTok; } catch { refreshToken = rawTok; }
  }
  if (!refreshToken && localEnv.YOUTUBE_REFRESH_TOKEN) refreshToken = localEnv.YOUTUBE_REFRESH_TOKEN;
  if (!refreshToken && !CLOUD) {
    try {
      const tok = JSON.parse(fs.readFileSync(path.resolve(ROOT, '../tiny-whys/youtube_token.json'), 'utf8'));
      refreshToken = String(tok?.refresh_token || '').trim();
    } catch { }
  }
  const clientId = String(ENV.TINY_WHYS_YOUTUBE_CLIENT_ID || localEnv.YOUTUBE_CLIENT_ID || ENV.YOUTUBE_CLIENT_ID || '').trim();
  const clientSecret = String(ENV.TINY_WHYS_YOUTUBE_CLIENT_SECRET || localEnv.YOUTUBE_CLIENT_SECRET || ENV.YOUTUBE_CLIENT_SECRET || '').trim();
  return { clientId, clientSecret, refreshToken };
}

export async function ytAccessToken(refreshToken, clientId = ENV.YOUTUBE_CLIENT_ID, clientSecret = ENV.YOUTUBE_CLIENT_SECRET) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' })
  });
  const d = await res.json();
  if (!d.access_token) throw new Error('no yt token');
  return d.access_token;
}

export async function ytAccessTokenFor(slug) {
  if (slug === 'tiny-whys') {
    const cfg = tinyWhysOAuthConfig();
    if (!cfg.refreshToken || !cfg.clientId || !cfg.clientSecret) throw new Error('no tiny-whys yt token');
    return ytAccessToken(cfg.refreshToken, cfg.clientId, cfg.clientSecret);
  }
  const raw = await ytTokenRaw(slug);
  if (!raw) throw new Error(`no token for ${slug}`);
  const t = JSON.parse(raw);
  return ytAccessToken(t.refresh_token);
}

// 10-08 CHANNEL FACTORY: one token source for any slug — Vercel env (legacy 4)
// → local gitignored token file (local dev) → encrypted registry token (wizard
// channels; AES-GCM with the STUDIO_PASSWORD key, private repo only).
export async function ytTokenRaw(slug) {
  let raw = ENV[`YT_TOKEN_${slug.toUpperCase().replace(/-/g, '_')}`] || '';
  if (!raw) {
    try { raw = fs.readFileSync(path.resolve(ROOT, `yt-mcp/channels/${slug}/token.json`), 'utf8'); } catch { }
  }
  if (!raw) {
    try {
      const { registryChannels, decryptJSON } = await import('./channels-registry.js');
      const e = (await registryChannels()).find((c) => c.slug === slug);
      if (e?.tokenEnc) {
        const t = decryptJSON(e.tokenEnc);
        if (t?.refresh_token) raw = JSON.stringify(t);
      }
    } catch { }
  }
  return raw || '';
}

// Legacy live channels (none since 12-05 — the owner's channels come from the registry).
const LIVE_SLUGS = [];

async function fetchYtMine(refreshToken, fallback = {}, clientId, clientSecret) {
  const at = await ytAccessToken(refreshToken, clientId, clientSecret);
  const res = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true', {
    headers: { Authorization: `Bearer ${at}` },
  });
  const d = await res.json();
  const c = d.items?.[0];
  return {
    ytTitle: c?.snippet?.title || fallback.title || '?',
    ytCustomUrl: c?.snippet?.customUrl || fallback.handle || '',
    avatar: c?.snippet?.thumbnails?.medium?.url || c?.snippet?.thumbnails?.default?.url || '',
    subs: Number(c?.statistics?.subscriberCount ?? fallback.subs ?? 0),
    views: Number(c?.statistics?.viewCount || 0),
    videos: Number(c?.statistics?.videoCount || 0),
  };
}

async function appendTinyWhysChannel(out) {
  const cfg = tinyWhysOAuthConfig();
  if (!cfg.refreshToken || !cfg.clientId || !cfg.clientSecret) return;
  try {
    out.push({
      slug: 'tiny-whys',
      external: true,
      ...(await fetchYtMine(cfg.refreshToken, { title: 'Tiny Whys' }, cfg.clientId, cfg.clientSecret)),
    });
  } catch (err) {
    out.push({ slug: 'tiny-whys', external: true, error: err.message.slice(0, 60) });
  }
}

export async function ytChannels() {
  return cached('yt', 5 * 60000, async () => {
    const out = [];
    if (!CLOUD) {
      const dir = path.resolve(ROOT, 'yt-mcp/channels');
      for (const slug of fs.readdirSync(dir)) {
        const tf = path.join(dir, slug, 'token.json');
        if (!fs.existsSync(tf)) continue;
        try {
          const t = JSON.parse(fs.readFileSync(tf, 'utf8'));
          out.push({ slug, ...(await fetchYtMine(t.refresh_token)) });
        } catch (e) { out.push({ slug, error: e.message.slice(0, 60) }); }
      }
      await appendTinyWhysChannel(out);
      return out;
    }
    for (const slug of LIVE_SLUGS) {
      try {
        // Cloud: per-channel tokens come from env (same YT_TOKEN_* secrets the
        // GitHub Actions workflows use). Repo token files are local-only.
        const raw = await ytTokenRaw(slug);
        if (!raw) throw new Error('no token on the server');
        const t = typeof raw === 'string' ? JSON.parse(raw) : raw;
        out.push({ slug, ...(await fetchYtMine(t.refresh_token)) });
      } catch (e) { out.push({ slug, error: e.message.slice(0, 60) }); }
    }
    // 10-08 CHANNEL FACTORY: wizard channels appended (token = encrypted registry copy or env YT_TOKEN_*)
    try {
      const { registryChannels, decryptJSON } = await import('./channels-registry.js');
      for (const e of await registryChannels()) {
        if (LIVE_SLUGS.includes(e.slug)) continue;
        try {
          let t = e.tokenEnc ? decryptJSON(e.tokenEnc) : null;
          if (!t?.refresh_token) {
            const raw = await ytTokenRaw(e.slug);
            if (raw) {
              try { t = JSON.parse(raw); } catch { t = { refresh_token: raw }; }
            }
          }
          if (!t?.refresh_token) throw new Error('no token available on server');
          out.push({
            slug: e.slug,
            registry: true,
            ...(await fetchYtMine(t.refresh_token, { title: e.label, handle: e.handle, subs: e.subs })),
          });
        } catch (err) { out.push({ slug: e.slug, registry: true, error: err.message.slice(0, 60) }); }
      }
    } catch { }
    await appendTinyWhysChannel(out);
    return out;
  });
}

export function outbox() {
  if (CLOUD) return []; // outbox lives in Actions caches; state files carry the publish history
  const dir = path.resolve(ROOT, 'fb-outbox');
  const out = [];
  try {
    for (const d of fs.readdirSync(dir)) {
      const dd = path.join(dir, d);
      if (!fs.statSync(dd).isDirectory()) continue;
      for (const f of fs.readdirSync(dd)) {
        if (f.endsWith('.json') || f.endsWith('.fb-done')) {
          try { const m = JSON.parse(fs.readFileSync(path.join(dd, f), 'utf8')); out.push({ ...m, state: f.endsWith('.fb-done') ? 'FB posted — IG pending' : 'pending', file: path.join(dd, f) }); } catch { }
        } else if (f.endsWith('.json.done')) {
          try { const m = JSON.parse(fs.readFileSync(path.join(dd, f), 'utf8')); out.push({ ...m, state: 'published FB+IG' }); } catch { }
        }
      }
    }
  } catch { }
  return out.sort((a, b) => (b.publishAt || '').localeCompare(a.publishAt || ''));
}

// Long-form episodes recorded by the CI uploader (state/longform-uploads.json,
// written by quarry-render's upload workflow) — this is where recent episodes
// live; the per-channel deepdiveVideo field only covers the legacy local path.
export async function longformUploads() {
  if (!CLOUD) {
    try { return JSON.parse(fs.readFileSync(path.resolve(ROOT, 'state/longform-uploads.json'), 'utf8')); } catch { return {}; }
  }
  try { return (await ghFile('state/longform-uploads.json')) || {}; } catch { return {}; }
}

export async function allLogs() {
  const st = await state();
  const logs = [];
  // legacy episode field (old local path) — collected first so CI records can override
  const legacyEpisodes = [];
  for (const [slug, s] of Object.entries(st)) {
    for (const v of s.lastVideos || []) logs.push({ platform: 'YouTube', slug, title: v.title, at: v.publishAt, videoId: v.videoId, kind: 'Short' });
    if (s.deepdiveVideo) legacyEpisodes.push({ platform: 'YouTube', slug, title: s.deepdiveVideo.title, at: s.deepdiveVideo.publishAt, videoId: s.deepdiveVideo.videoId, kind: 'Episode' });
  }
  // CI long-form uploads — the real episode record
  const lu = await longformUploads();
  const ciEpisodeIds = new Set();
  for (const [slug, arr] of Object.entries(lu)) {
    for (const e of arr || []) {
      if (!e.videoId) continue;
      ciEpisodeIds.add(e.videoId);
      logs.push({ platform: 'YouTube', slug, title: e.title, at: e.publishAt || (e.date ? e.date + 'T00:00:00Z' : null), videoId: e.videoId, kind: 'Episode' });
    }
  }
  // keep legacy episodes only if the CI record doesn't already have that video
  for (const l of legacyEpisodes) if (!ciEpisodeIds.has(l.videoId)) logs.push(l);

  for (const o of outbox()) logs.push({ platform: 'FB/IG', slug: o.slug, title: o.title, at: o.publishAt, videoId: null, kind: 'Cross-post (' + o.state + ')' });

  // status: publishAt in the future = still scheduled; past = published
  const now = Date.now();
  for (const l of logs) {
    const t = l.at ? Date.parse(l.at) : NaN;
    l.status = Number.isFinite(t) && t > now ? 'scheduled' : (l.at ? 'published' : null);
  }
  return logs.sort((a, b) => (b.at || '').localeCompare(a.at || ''));
}
