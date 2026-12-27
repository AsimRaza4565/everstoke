// Curated platform data for pages that don't have a live API yet.
// Real numbers come from the repo's audits + state files (Sep 2026).

export const BRAND_META = {
  'everstoke': { short: 'ES', accent: '#FF6B1A' },
  'ankahi-tareekh': { short: 'AT', accent: '#C9A227' },
  'diffday': { short: 'DD', accent: '#22D3EE' },
  'tiny-whys': { short: 'TW', accent: '#F59E0B' },
  'escrow-estate': { short: 'EE', accent: '#D98E4A' },
  'policy-brief': { short: 'PB', accent: '#58A6C9' },
  'old-money-code': { short: 'OM', accent: '#D9C7A7' },
  'founders-margin': { short: 'FM', accent: '#9EE04F' },
  'closing-table': { short: 'CT', accent: '#E14D6B' },
  'corner-office': { short: 'CO', accent: '#C0C6D0' },
  'tax-shield': { short: 'TS', accent: '#4ECDC4' },
  'ai-observer': { short: 'AI', accent: '#39D5FF' },
  'deep-work-os': { short: 'DW', accent: '#C8B6FF' },
  'longevity-code': { short: 'LC', accent: '#7ED957' },
  'iron-discipline': { short: 'ID', accent: '#CCFF00' },
  'sleep-architect': { short: 'SA', accent: '#8C9EFF' },
};

// Avg % watched — Analytics audit, Sep 19 2026
export const RETENTION = []; // everstoke adoption: friend-era audit data removed
export const RETENTION_GOAL = 70;

export const ALERTS = []; // everstoke adoption: friend-era alerts cleared
export const PIPELINES = [
  {
    id: 'yt-daily',
    name: 'Daily Shorts',
    desc: 'AI script → voice → render → upload — 1 quality short per channel, best ET-prime slot only',
    icon: 'clapperboard',
    engine: 'GitHub Actions · yt-daily.yml',
    schedule: 'Everstoke 22:35 · Ankahi Tareekh 15:00 (UTC)',
    actions: [
      { action: 'yt-daily', slug: 'everstoke', label: 'Everstoke Shorts' },
      { action: 'yt-daily', slug: 'ankahi-tareekh', label: 'Ankahi Tareekh Shorts' },
    ],
    stages: ['Script brain', 'Voice', 'Render', 'Poster', 'Upload'],
  },
  {
    id: 'deepdive',
    name: 'Weekly episode',
    desc: '10+ min documentary per channel — ONE fixed day a week, appointment viewing',
    icon: 'film',
    engine: 'yt-deepdive in the daily channel run',
    schedule: 'Everstoke: per cadence docDays (21:00 UTC)',
    note: 'The daily run produces the episode on each channel\'s doc day (yt-mcp/cadence.json).',
    actions: [
      { action: 'deepdive', slug: 'everstoke', label: 'Everstoke episode' },
    ],
    stages: ['Research', 'Script', 'Voice', 'Scenes', 'Render', 'Upload'],
  },
  {
    id: 'tiktok',
    name: 'TikTok clips',
    name2: 'Zernio',
    desc: 'Long-forms auto-cut into 1-min sentence-aligned parts, 1 part/day + 4 shorts slots',
    icon: 'music2',
    engine: 'tiktok-post.yml · Zernio app',
    schedule: '4×/day + 1 clip part/day',
    actions: [{ action: 'tiktok', label: 'Post TikTok now' }],
    stages: ['Source video', 'Cut parts', 'Caption align', 'Post via Zernio'],
  },
];

// 14-day views sample series per channel (labels: D-13..today). Sample data —
// the Analytics page labels it as such until the metrics API is wired.
const seed = (n) => {
  let s = n * 2654435761 % 4294967296;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
};
const SERIES_BASE = {}; // 12-05: previous owner's sample channels removed
export const VIEWS_SERIES = Object.fromEntries(
  Object.entries(SERIES_BASE).map(([slug, base], ci) => {
    const rnd = seed(ci + 7);
    let v = base;
    return [slug, Array.from({ length: 14 }, (_, i) => {
      v = Math.max(200, v * (0.82 + rnd() * 0.5));
      return Math.round(v);
    })];
  })
);

export const TRACKED_KEYWORDS = []; // 12-05: previous owner's sample keywords removed

// Music — locked 13-track pool (approved Sep 16) + per-brand moods.
export const MUSIC_POOL = [
  { name: 'Skye Cuillin', mood: 'EPIC', brand: 'shared' },
  { name: 'Heroic Age', mood: 'EPIC', brand: 'everstoke' },
  { name: 'Strength of the Titans', mood: 'EPIC', brand: 'everstoke' },
  { name: 'Fanfare for Space', mood: 'EPIC', brand: 'shared' },
  { name: 'Frozen Star', mood: 'CALM', brand: 'shared' },
  { name: 'Gymnopedie No. 1', mood: 'CALM', brand: 'shared' },
  { name: 'Deliberate Thought', mood: 'TECH', brand: 'tech' },
  { name: 'Cut Trance', mood: 'TECH', brand: 'tech' },
  { name: 'Voltaic', mood: 'TECH', brand: 'tech' },
  { name: 'Bass Walker', mood: 'DRIVE', brand: 'shared' },
];

export const MUSIC_MOODS = {
  everstoke: ['Epic', 'Inspiring', 'Driving'],
  'ankahi-tareekh': ['Epic', 'Mystical', 'Heroic'],
};

export const ROADMAP = [
  {
    group: 'Fix now',
    icon: 'alert',
    items: [
      { t: 'Script brain fallback — Groq 429 + Gemini 403 fail ~1 channel/day', state: 'waiting-you' },
      { t: 'FB reels blackout plan — native re-render + page renames', state: 'waiting-you' },
      { t: 'Refresh Threads token before ~Oct 29', state: 'waiting-you' },
      { t: 'Premium upgrade groups 1–3 (SFX, ducking, loudnorm) — plan ready', state: 'waiting-you' },
    ],
  },
  {
    group: 'Running live',
    icon: 'zap',
    items: [
      { t: 'Daily Shorts — 1 quality short per channel (best ET slot), Sunday break', state: 'live' },
      { t: 'Weekly doc episode per channel (QQ Tue · IC Wed · MR Thu · OMC Fri)', state: 'live' },
      { t: 'Channel Factory — wizard channels run on the nightly Autopilot automatically', state: 'live' },
      { t: 'Topic Desk — research proposes, you approve, machine runs your picks first', state: 'live' },
      { t: 'Flow switches — per-channel pause/resume + network master switch', state: 'live' },
      { t: 'TikTok via Zernio — 4 slots/day + 1 clip part/day (QQ)', state: 'live' },
      { t: 'FB reels + posters, IG reels ×4 accounts, Threads ×1/day (legacy channels)', state: 'live' },
      { t: 'SEO pack live + in-pipeline US keyword checker', state: 'live' },
      { t: 'Photo-poster thumbnails live + 34 old videos backfilled', state: 'live' },
      { t: 'Role-based access — Google sign-in, owner/staff/client roles', state: 'live' },
    ],
  },
  {
    group: 'Waiting on you',
    icon: 'user',
    items: [
      { t: 'Check YouTube Studio on QQ for any recovery/policy notice', state: 'pending' },
      { t: 'Refresh Threads token before ~Oct 29', state: 'pending' },
      { t: 'FB reels blackout plan — native re-render + page renames', state: 'pending' },
      { t: 'Premium upgrade groups 1–3 (SFX, ducking, loudnorm) — plan ready', state: 'waiting-you' },
      { t: 'Affiliate money — Payoneer KYC + network signups', state: 'pending' },
      { t: 'Buy blog domain (~$10/yr) for AdSense route', state: 'pending' },
    ],
  },
  {
    group: 'Next up',
    icon: 'rocket',
    items: [
      { t: 'Feeder "views machine" channel — blocked on you creating it', state: 'next' },
      { t: 'daily.dev API digest — waiting for your API token', state: 'next' },
      { t: 'Blog + auto-articles once domain is bought', state: 'next' },
      { t: 'Retention re-judge after 10 videos on new scripts', state: 'next' },
    ],
  },
  {
    group: 'Decided / parked',
    icon: 'archive',
    items: [
      { t: 'Weekly QQ compilation — disabled, awaiting your call', state: 'parked' },
      { t: 'DFD fix vs pause decision — open', state: 'parked' },
      { t: 'Bluesky — do not integrate (your call, Sep 1)', state: 'parked' },
      { t: 'Recycler (same-file re-uploads) — removed forever (strike risk)', state: 'parked' },
    ],
  },
];

export const INTEGRATIONS = [
  { name: 'YouTube Data API', status: 'ok', note: '5 channels linked (4 legacy + FAJR OF QUR\'AN) · uploads own bucket', icon: 'youtube' },
  { name: 'Channel Autopilot', status: 'ok', note: 'nightly 02:33 UTC · wizard channels run automatically', icon: 'cloud' },
  { name: 'Weekly docs', status: 'ok', note: 'docDay per channel: QQ Tue · IC Wed · MR Thu · OMC Fri', icon: 'film' },
  { name: 'Facebook Pages', status: 'ok', note: '4 legacy pages wired · reels + posters', icon: 'facebook' },
  { name: 'Instagram Graph', status: 'ok', note: '4 legacy accounts · reels daily', icon: 'instagram' },
  { name: 'TikTok (Zernio)', status: 'ok', note: '@arzo22345 · 4 slots/day + clips (QQ)', icon: 'music2' },
  { name: 'Threads', status: 'warn', note: 'Token valid until ~Oct 29', icon: 'at-sign' },
  { name: 'Roles (Google sign-in)', status: 'ok', note: 'owner: asimr4558 · staff/client via access.json', icon: 'zap' },
  { name: 'Script brain', status: 'bad', note: 'Groq 429 bursts — fallback fix pending', icon: 'sparkles' },
  { name: 'GitHub issue alerts', status: 'ok', note: 'failures file issues via gh (ntfy removed 11-11)', icon: 'bell' },
];

export const DAILY_REPORTS = [
  { name: 'daily-report-2026-09-19.xlsx', when: 'Sep 19, 2026' },
  { name: 'daily-report-2026-09-12.xlsx', when: 'Sep 12, 2026' },
];
