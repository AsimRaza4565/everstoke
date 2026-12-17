// CC0 / Public-Domain historical SFX pool & beat audio mixer (12-17, ankahi-tareekh).
// Fetches short CC0/PDM sound effects via Openverse Audio (no API key needed),
// normalizes them cleanly to 44.1kHz stereo WAVs in pixabay-pool/sfx-cache/,
// synthesizes clean FFmpeg impact/whoosh fallbacks if offline, and mixes cue
// events into a subtle dramatic SFX bed under the voiceover.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolveBinary } from './ffmpeg.mjs';

export const SFX_CACHE_DIR = 'pixabay-pool/sfx-cache';
export const SFX_CATEGORIES = {
  battle: ['medieval sword battle', 'warriors shouting clash', 'catapult war'],
  horses: ['horse gallop hooves', 'cavalry horses running', 'horse neighing'],
  sword: ['sword unsheathe metal', 'sword clash steel', 'blade slash'],
  fire: ['crackling campfire fire', 'torch fire flame', 'burning wood blaze'],
  wind: ['desert wind howling', 'cinematic wind storm', 'cold wind'],
  water: ['ocean waves storm', 'river water rushing', 'sea waves'],
  drums: ['war drum taiko hit', 'deep cinematic drum', 'ancient drum beat'],
  crowd: ['medieval crowd murmur', 'army marching boots', 'market crowd ambient'],
  scroll: ['parchment paper turn', 'turning old book page', 'quill writing paper'],
  tension: ['deep bass cinematic hit', 'whoosh cinematic dark', 'suspense boom'],
};
const UA = 'AnkahiTareekh/1.0 (https://github.com/AsimRaza4565/everstoke)';
const MAX_VARIANTS_PER_CAT = 4;

/** Verify strictly CC0 or Public Domain Mark (no attribution / NC / SA risk). */
export function isCc0AudioItem(item) {
  if (!item || !item.url) return false;
  const lic = String(item.license || '').toLowerCase().trim();
  if (lic !== 'cc0' && lic !== 'pdm') return false;
  const durMs = Number(item.duration);
  // Skip empty (<250ms) or long ambient songs (>45s) unless trimmed cleanly
  if (Number.isFinite(durMs) && durMs > 0 && (durMs < 250 || durMs > 60000)) return false;
  return true;
}

function catalogFile(dir = SFX_CACHE_DIR) {
  return path.join(dir, 'catalog.json');
}

export function loadSfxCatalog(dir = SFX_CACHE_DIR) {
  try {
    const j = JSON.parse(fs.readFileSync(catalogFile(dir), 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch {
    return {};
  }
}

export function saveSfxCatalog(cat, dir = SFX_CACHE_DIR) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(catalogFile(dir), JSON.stringify(cat, null, 2) + '\n');
  } catch { /* best effort */ }
}

/** Trim leading silence, cap length, normalize volume cleanly into a 44.1kHz WAV. */
export function normalizeSfxFile(rawFile, outWav, maxDur = 3.5, { ff = resolveBinary('ffmpeg'), execImpl = execFileSync } = {}) {
  execImpl(ff, [
    '-y', '-v', 'error', '-i', rawFile,
    '-af', `silenceremove=start_periods=1:start_threshold=-42dB,atrim=0:${maxDur},asetpts=PTS-STARTPTS,aresample=44100,aformat=sample_fmts=s16:channel_layouts=stereo,loudnorm=I=-20:TP=-2:LRA=9,afade=t=in:d=0.04,afade=t=out:st=${Math.max(0.2, maxDur - 0.35).toFixed(2)}:d=0.35`,
    '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', outWav,
  ], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 25000 });
  return fs.existsSync(outWav) && fs.statSync(outWav).size > 4000;
}

/** Generate a clean synthetic FFmpeg impact/whoosh fallback when Openverse is unreachable. */
export function synthesizeFallbackSfx(category, outWav, { ff = resolveBinary('ffmpeg'), execImpl = execFileSync } = {}) {
  const cat = String(category || 'tension').toLowerCase();
  let filter;
  if (cat === 'drums' || cat === 'battle' || cat === 'tension') {
    // Deep cinematic sub-bass war drum hit (1.4s)
    filter = `aevalsrc=sin(55*2*PI*t)*exp(-4.2*t)*0.7+sin(110*2*PI*t)*exp(-7*t)*0.3:d=1.4,lowpass=f=220,afade=t=in:d=0.015,afade=t=out:st=1.0:d=0.4`;
  } else {
    // Filtered air/whoosh transition (1.1s)
    filter = `anoisesrc=color=pink:d=1.1,bandpass=f=650:width_type=h:w=500,volume=0.5,afade=t=in:d=0.2,afade=t=out:st=0.5:d=0.6`;
  }
  execImpl(ff, [
    '-y', '-v', 'error', '-f', 'lavfi', '-i', filter,
    '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', outWav,
  ], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 15000 });
  return fs.existsSync(outWav) ? outWav : null;
}

/** Search Openverse Audio for CC0/PDM SFX clips for a category and cache up to MAX_VARIANTS_PER_CAT. */
export async function ensureCategorySfx(category, {
  dir = SFX_CACHE_DIR,
  fetchImpl = fetch,
  ff = resolveBinary('ffmpeg'),
  execImpl = execFileSync,
} = {}) {
  const cat = SFX_CATEGORIES[category] ? category : 'tension';
  const catalog = loadSfxCatalog(dir);
  const existing = (catalog[cat] || []).filter((f) => fs.existsSync(f) && fs.statSync(f).size > 4000);
  if (existing.length >= 2) return existing;

  fs.mkdirSync(dir, { recursive: true });
  const terms = SFX_CATEGORIES[cat];
  const collected = new Set(existing);
  for (const q of terms) {
    if (collected.size >= MAX_VARIANTS_PER_CAT) break;
    try {
      const res = await fetchImpl(
        `https://api.openverse.org/v1/audio/?q=${encodeURIComponent(q)}&license=cc0,pdm&page_size=10`,
        { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10000) }
      );
      if (!res.ok) continue;
      const results = (await res.json())?.results || [];
      for (const item of results.filter(isCc0AudioItem)) {
        if (collected.size >= MAX_VARIANTS_PER_CAT) break;
        const hash = crypto.createHash('sha1').update(String(item.id || item.url)).digest('hex').slice(0, 12);
        const wav = path.join(dir, `${cat}-${hash}.wav`);
        if (fs.existsSync(wav) && fs.statSync(wav).size > 4000) { collected.add(wav); continue; }
        const tmpRaw = path.join(dir, `raw-${hash}.bin`);
        try {
          const dl = await fetchImpl(item.url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
          if (!dl.ok) continue;
          const buf = Buffer.from(await dl.arrayBuffer());
          if (buf.length < 2000) continue;
          fs.writeFileSync(tmpRaw, buf);
          if (normalizeSfxFile(tmpRaw, wav, 3.5, { ff, execImpl })) collected.add(wav);
        } catch { /* skip broken sample */ } finally {
          fs.rmSync(tmpRaw, { force: true });
        }
      }
    } catch { /* network error: next search / fallback */ }
  }

  if (!collected.size) {
    const fb = path.join(dir, `${cat}-synth.wav`);
    try {
      if (synthesizeFallbackSfx(cat, fb, { ff, execImpl })) collected.add(fb);
    } catch { /* ignore */ }
  }

  catalog[cat] = [...collected];
  saveSfxCatalog(catalog, dir);
  return catalog[cat];
}

/**
 * Filter & pace SFX cues so back-to-back shots never feel noisy, and assign
 * distinct variants with subtle pitch variation.
 */
export function selectSfxSchedule(cues = [], variantsByCat = {}, { minGapSec = 2.6, maxCues = 6, rand = Math.random } = {}) {
  const out = [];
  let lastAt = -10;
  let lastFile = '';
  for (const cue of cues || []) {
    if (!cue || !cue.category || cue.category === 'none') continue;
    const at = Number(cue.at);
    if (!Number.isFinite(at) || at < 0) continue;
    if (out.length > 0 && at - lastAt < minGapSec) continue;
    const pool = variantsByCat[cue.category] || variantsByCat.tension || [];
    if (!pool.length) continue;
    const choices = pool.length > 1 ? pool.filter((f) => f !== lastFile) : pool;
    const file = choices[Math.floor(rand() * choices.length)];
    // Subtle +/- 5% pitch/rate drift so reused categories stay organic
    const pitch = Math.round((0.95 + rand() * 0.1) * 1000) / 1000;
    const dur = Math.min(3.5, Math.max(0.8, Number(cue.dur) || 2.5));
    out.push({ at: Math.round(at * 100) / 100, category: cue.category, file, pitch, dur });
    lastAt = at;
    lastFile = file;
    if (out.length >= maxCues) break;
  }
  return out;
}

/** Build FFmpeg filtergraph mixing selected SFX cues over a silent stereo timeline. */
export function buildSfxTrackFilter(schedule, totalDur) {
  if (!Array.isArray(schedule) || !schedule.length) return null;
  const total = Math.max(1, Number(totalDur) || 30);
  const channels = schedule.map((ev, i) => {
    const ms = Math.max(0, Math.round(ev.at * 1000));
    const rate = Math.round(44100 * (Number(ev.pitch) || 1));
    const dur = Math.min(3.5, Math.max(0.6, Number(ev.dur) || 2.5));
    return `[${i}:a]asetrate=${rate},aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${dur.toFixed(2)},afade=t=in:d=0.04,afade=t=out:st=${Math.max(0.1, dur - 0.35).toFixed(2)}:d=0.35,volume=0.22,adelay=${ms}|${ms}[s${i}]`;
  });
  const inputs = schedule.map((_, i) => `[s${i}]`).join('');
  return `${channels.join(';')};anullsrc=r=44100:cl=stereo:d=${total.toFixed(2)}[base];[base]${inputs}amix=inputs=${schedule.length + 1}:duration=first:normalize=0,alimiter=limit=0.85[sfxout]`;
}

/** Prepare normalized SFX mix track ready to layer beneath the narration + music. */
export async function buildHistorySfxTrack(cues, totalDur, outWav, opts = {}) {
  const uniqueCats = [...new Set((cues || []).map((c) => c?.category).filter((c) => c && c !== 'none'))];
  if (!uniqueCats.length) return null;
  const ff = opts.ff || resolveBinary('ffmpeg');
  const execImpl = opts.execImpl || execFileSync;
  const variantsByCat = {};
  for (const cat of uniqueCats) {
    variantsByCat[cat] = await ensureCategorySfx(cat, { dir: opts.dir || SFX_CACHE_DIR, fetchImpl: opts.fetchImpl, ff, execImpl });
  }
  const schedule = selectSfxSchedule(cues, variantsByCat, opts);
  const filter = buildSfxTrackFilter(schedule, totalDur);
  if (!filter) return null;
  const inputs = schedule.flatMap((ev) => ['-i', ev.file]);
  execImpl(ff, [
    '-y', '-v', 'error', ...inputs,
    '-filter_complex', filter, '-map', '[sfxout]',
    '-t', String(Math.max(1, totalDur).toFixed(2)),
    '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', outWav,
  ], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 30000 });
  return fs.existsSync(outWav) ? { file: path.resolve(outWav), schedule } : null;
}
