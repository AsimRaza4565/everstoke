#!/usr/bin/env node
// Weekly refill of the vetted clip libraries (yt-brands/clip-library.json).
// Runs from .github/workflows/clip-library-refill.yml, no manual step.
//
//   node clip-library-refill.mjs [--slug=ankahi-tareekh] [--dry-run] [--max-calls=8]
//
// For each channel with a "refill" block: search the stock site with a few of
// the channel's queries (a different few each week), drop hits whose tags rule
// them out, then show the rest to a Gemini vision model as 2x2 frame grids,
// 4 clips per request, at most --max-calls requests. Clips that pass are
// added; clips that fail go to "rejected" and are never offered again. When
// the model is unavailable (quota, outage) the run stops and keeps what it
// has: nothing is added unchecked. Daily Shorts do not depend on this run.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { loadEnv, envOf } from './lib/env.mjs';
import { resolveBinary } from './lib/ffmpeg.mjs';
import { VISION_MODELS } from './lib/clip-vision.mjs';
import { loadLibrary, saveLibrary, isRefillCandidate, libraryVisionPrompt, parseBatchVerdicts } from './lib/clip-library.mjs';
import { isTimelessHit } from './youtube-clips.mjs';
import { recordKeyUsage, resolveGeminiKeyName, extractRateLimitHeaders, classifyQuotaError } from './lib/usage-ledger.mjs';

loadEnv();
const args = process.argv.slice(2);
const arg = (name, def) => { const a = args.find((x) => x.startsWith(`--${name}=`)); return a ? a.split('=')[1] : def; };
const DRY = args.includes('--dry-run');
const ONLY = arg('slug', '');
const MAX_CALLS = Math.max(1, Number(arg('max-calls', 8)) || 8);
const BATCH = 4;
const PIXABAY = envOf('PIXABAY_API_KEY');
// a channel's own key (GEMINI_API_KEY_<SLUG>) checks that channel's clips;
// otherwise the shared GEMINI_API_KEY
const geminiKeyFor = (slug) => envOf(`GEMINI_API_KEY_${slug.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`) || envOf('GEMINI_API_KEY');
const ff = resolveBinary('ffmpeg');
const today = new Date().toISOString().slice(0, 10);
const week = Math.floor(Date.now() / (7 * 86400000));

if (!PIXABAY) { console.log('::error::PIXABAY_API_KEY missing'); process.exit(1); }

async function search(q, page) {
  const url = `https://pixabay.com/api/videos/?key=${PIXABAY}&q=${encodeURIComponent(q)}&per_page=40&page=${page}&safesearch=true&order=popular`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    await recordKeyUsage({
      key_name: 'PIXABAY_API_KEY', provider: 'pixabay', channel_id: ONLY || 'ankahi-tareekh',
      action: 'refill-search', model: 'pixabay-video', ok: res.ok, http_status: res.status,
      error_class: res.ok ? null : classifyQuotaError(res.status), ...extractRateLimitHeaders(res),
    });
    return res.ok ? (await res.json()).hits || [] : [];
  } catch { return []; }
}

// four frames from across the clip as one 2x2 grid (1024x576 JPEG)
async function frameGrid(hit, dir) {
  const file = path.join(dir, `${hit.id}.mp4`);
  execFileSync('curl', ['-s', '-L', '--max-time', '90', '-o', file, hit.videos.tiny.url]);
  const dur = hit.duration || 10;
  const frames = [];
  for (const p of [0.08, 0.36, 0.64, 0.92]) {
    try {
      const b = execFileSync(ff, ['-v', 'error', '-ss', String(dur * p), '-i', file, '-frames:v', '1', '-vf', 'scale=512:288:force_original_aspect_ratio=increase,crop=512:288', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-'], { maxBuffer: 8 * 1024 * 1024 });
      if (b.length > 500) frames.push(b);
    } catch { /* past the end */ }
  }
  fs.rmSync(file, { force: true });
  if (frames.length < 3) return null;
  return sharp({ create: { width: 1024, height: 576, channels: 3, background: '#000' } })
    .composite(frames.map((b, i) => ({ input: b, left: (i % 2) * 512, top: Math.floor(i / 2) * 288 })))
    .jpeg({ quality: 80 }).toBuffer();
}

// one request for up to BATCH clips; {checked:false} when no model answers
async function askBatch(grids, GEMINI) {
  const parts = [{ text: libraryVisionPrompt(grids.length) }, ...grids.map((b) => ({ inline_data: { mime_type: 'image/jpeg', data: b.toString('base64') } }))];
  const errors = [];
  for (let round = 0; round < 2; round++) {
    if (round) await new Promise((r) => setTimeout(r, 30000)); // per-minute limit
    for (const m of VISION_MODELS) {
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${GEMINI}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(90000),
          body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0, responseMimeType: 'application/json' } }),
        });
        const rl = extractRateLimitHeaders(res);
        const keyName = resolveGeminiKeyName(GEMINI);
        if (!res.ok) {
          await recordKeyUsage({
            key_name: keyName, provider: 'gemini', channel_id: ONLY || 'ankahi-tareekh',
            action: 'refill-vision', model: m, ok: false, http_status: res.status,
            error_class: classifyQuotaError(res.status), ...rl,
          });
          errors.push(`${m}: HTTP ${res.status}`); continue;
        }
        const data = await res.json();
        const tokens = Number(data?.usageMetadata?.totalTokenCount) || 0;
        const text = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
        const verdicts = parseBatchVerdicts(text, grids.length);
        const ok = verdicts.some(Boolean);
        await recordKeyUsage({
          key_name: keyName, provider: 'gemini', channel_id: ONLY || 'ankahi-tareekh',
          action: 'refill-vision', model: m, tokens, ok, http_status: res.status,
          error_class: ok ? null : 'parse_error', ...rl,
        });
        if (ok) return { checked: true, verdicts, model: m };
        errors.push(`${m}: unusable reply`);
      } catch (e) { errors.push(`${m}: ${String(e?.message || e).slice(0, 60)}`); }
    }
    if (!errors.some((e) => / 429|timeout|aborted/i.test(e))) break;
  }
  return { checked: false, reason: errors.join('; ') };
}

const lib = loadLibrary();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-refill-'));
let calls = 0;
let changed = false;
const summary = [];

for (const [slug, ch] of Object.entries(lib.channels)) {
  if (ONLY && slug !== ONLY) continue;
  const cfg = ch.refill;
  if (!cfg?.queries) continue;
  ch.clips = ch.clips || [];
  ch.rejected = ch.rejected || [];
  if (ch.clips.length >= (cfg.maxSize || 400)) { summary.push(`${slug}: library full (${ch.clips.length})`); continue; }
  const gemini = geminiKeyFor(slug);
  if (!gemini) { summary.push(`${slug}: no Gemini key — nothing can be checked, library unchanged`); continue; }
  const known = new Set([...ch.clips.map((c) => String(c.id)), ...ch.rejected.map(String)]);

  // a different few queries (and result page) each week; Islamic first, it is the scarce kind
  const cands = [];
  for (const cat of ['islamic', 'history']) {
    const qs = cfg.queries[cat] || [];
    if (!qs.length) continue;
    const page = 1 + (Math.floor(week / Math.ceil(qs.length / 3)) % 3);
    for (let k = 0; k < 3; k++) {
      const q = qs[(week * 3 + k) % qs.length];
      const hits = (await search(q, page)).filter((h) => isRefillCandidate(h, known, { isTimelessHit }));
      hits.sort((a, b) => (b.downloads || 0) - (a.downloads || 0));
      for (const h of hits.slice(0, 6)) { known.add(String(h.id)); cands.push({ hit: h, q }); }
      console.log(`[refill] ${slug} "${q}" page ${page}: ${hits.length} pass the tag screen`);
    }
  }

  const perRun = cfg.perRun || 15;
  let added = 0, rejected = 0, stopped = '';
  for (let i = 0; i < cands.length && added < perRun && !stopped; i += BATCH) {
    if (calls >= MAX_CALLS) { stopped = `request cap (${MAX_CALLS})`; break; }
    const group = [];
    for (const c of cands.slice(i, i + BATCH)) {
      try { const g = await frameGrid(c.hit, tmp); if (g) group.push({ ...c, grid: g }); } catch { /* download failed: skip */ }
    }
    if (!group.length) continue;
    calls++;
    const v = await askBatch(group.map((g) => g.grid), gemini);
    if (!v.checked) { stopped = `AI check unavailable (${v.reason})`; break; }
    group.forEach((g, j) => {
      const verdict = v.verdicts[j];
      if (!verdict) return;
      if (verdict.ok && added < perRun) {
        ch.clips.push({
          id: g.hit.id, cat: verdict.cat,
          tags: [...new Set(String(g.hit.tags || '').toLowerCase().split(',').map((s) => s.trim()).filter((s) => s && s !== 'ai generated'))].slice(0, 8),
          dur: g.hit.duration, added: today, check: `ai:${v.model}`,
        });
        added++;
        console.log(`[refill] ✓ ${g.hit.id} added (${verdict.cat}) — ${verdict.reason}`);
      } else if (!verdict.ok) {
        ch.rejected.push(String(g.hit.id));
        rejected++;
        console.log(`[refill] ✗ ${g.hit.id} rejected — ${verdict.reason}`);
      }
    });
  }
  ch.rejected = ch.rejected.slice(-3000);
  if (added || rejected) changed = true;
  const line = `${slug}: +${added} clips, ${rejected} rejected, library now ${ch.clips.length} (${ch.clips.filter((c) => c.cat === 'islamic').length} Islamic)${stopped ? ` — stopped: ${stopped}` : ''}`;
  summary.push(line);
  if (stopped.startsWith('AI check')) console.log(`::warning::${line}`);
}

fs.rmSync(tmp, { recursive: true, force: true });
for (const s of summary) console.log(`[refill] ${s}`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Clip library refill\n${summary.map((s) => `- ${s}`).join('\n')}\n`);
if (changed && !DRY) saveLibrary(lib);
else if (DRY) console.log('[refill] dry run — library file not written');
