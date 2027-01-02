// YouTube Shorts Engine v2 — a DEDICATED YouTube format, deliberately different
// from the FB/IG cinematic reels but driven by the same content batch.
//
//   • Topic-matched 4K Pixabay footage per quote (Gemini picks the search query)
//   • Human-feel narration: OpenAI gpt-4o-mini-tts "documentary narrator"
//     instructions (Edge-TTS fallback) + whisper word-level alignment
//   • Trending "Hormozi" captions: ALL-CAPS Anton, thick black outline,
//     1-3 words per cue, yellow keyword, pop-in scale, burned via libass ASS
//   • Hook in frame 1 (<=7 words), loopable, ~12-30s, safe-zone layout
//   • SEO metadata + scheduled uploads at the 05:45/13:30/18:45 PKT slots
import fs from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path'; // restored — the #72 dead-code range accidentally cut this mid-file import (IC heal regression)
import sharp from 'sharp';
import { EMBEDDED_FONTS_CSS } from './typography-poster-engine.mjs';
import { ensurePoolClip } from './cinematic-engine.mjs';
import { getTopicClip, askQueryModel, ensureClipFile, loadUsed, markClipsUsed } from './youtube-clips.mjs';
import { planShortShots, sceneryClipCount } from './lib/shorts-shots.mjs';
import { compressPauses, buildKeepAudioFilter, igSection, planIgShots, clipStartOffset, buildIgSegmentFilter } from './lib/ig-short.mjs';
import { OFF_NICHE_TAG_RE, HISTORY_OFF_NICHE_RE, isCleanEverstokeSeed } from './lib/niche-guard.mjs';
import { routeAndCall } from './lib/ai-adapter.mjs';
import { capabilityProviders } from './studio/lib/provider-catalog.js';

import { resolveBinary } from './lib/ffmpeg.mjs';
import { loadEnv } from './lib/env.mjs';
// Urdu Shorts (12-05): used only when the kit sets language 'ur' / ttsEngine 'gemini'
import { urduThumbLines } from './lib/urdu-doc.mjs';
import { buildUrduShortsPrompt, buildUrduReviewPrompt, validUrduScript, validUrduReview, normalizeUrduScript, digitizeUrduYears } from './lib/urdu-script.mjs';
import { writeUrduHighlightOverlay, DEFAULT_URDU_HIGHLIGHT } from './lib/urdu-captions.mjs';
import { geminiJson, DEFAULT_URDU_MODELS } from './lib/gemini-text.mjs';
import { synthesizeSpeech, wavDurationSec } from './lib/gemini-tts.mjs';
import { compareTranscript, findRepeatedWordSpan, transcribeAudio } from './lib/voice-check.mjs';
import { parseSilenceDetect, expectedBoundaries, pickSectionCuts, speechWordTimings, wavLevelDb, quietSections } from './lib/voice-split.mjs';
import { planSectionTightening } from './lib/tight-pacing.mjs';
// 12-09 Everstoke story Shorts (kit script.storyKind 'moment') + per-line footage (kit brollMode 'per-line')
import { buildMomentStoryPrompt, momentScriptProblems, normalizeMomentScript, momentLines, buildMomentReviewPrompt, momentReviewProblems } from './lib/moment-script.mjs';
import { collectLineFootage, findLineClip, makeLineDeps, makeAskVision, splitPoint, cropFilter, pickFile, reviewPrompt, parseProblems, frameAt, MAX_VISION_CALLS, LINE_VISION_MODELS } from './lib/line-footage.mjs';
import { historyShortsShots } from './lib/history-footage.mjs';
import { planDiffdayVisuals } from './lib/dev-visuals.mjs';
import { renderDiffdayMotionShots, buildTechSfxTrack, renderMotionThumbBackdrop } from './lib/dev-motion-render.mjs';
import { alignWords, cutsFromWords, tempoFor, groqWords, groqUrduWords, snapWordsToSpeech } from './lib/word-align.mjs';

loadEnv();
const FF = resolveBinary('ffmpeg');
const POOL_DIR = 'pixabay-pool';
// BYOK (#104): provider keys for the script brain are applied per channel
// THROUGH the adapter (routeAndCall -> applyChannelKeys, capability-filtered)
// at call time — provider selection never reads env directly anymore.
import { resolveBrand as resolveBrandKit } from './lib/brand-resolve.mjs';

// Resolve the brand for a page/channel. Delegates to unified lib/brand-resolve.mjs.
function resolveBrand(page) {
  if (page?.ytBrand) {
    const b = page.ytBrand;
    const followName = b.followName || (b.label ? b.label.split(' ').map((w) => w[0] + w.slice(1).toLowerCase()).join(' ') : 'us');
    return { ...b, followName };
  }
  const slug = page?.ytSlug || page?.slug || page?.id;
  const brand = resolveBrandKit(slug);
  const followName = brand?.label ? brand.label.split(' ').map((w) => w[0] + w.slice(1).toLowerCase()).join(' ') : 'us';
  return { ...brand, followName };
}

const HOOK_STYLES = ['direct', 'emphasis', 'curiosity', 'negative'];
const CURIOSITY_PREFIX = ['NOBODY TELLS YOU THIS:', 'READ THIS TWICE:', 'THIS CHANGES EVERYTHING:'];
// ASS colour is &HAABBGGRR — #FFD93D yellow (BGR 3DD9FF)
const ASS_YELLOW = '&H3DD9FF&';
const ASS_WHITE = '&HFFFFFF&';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
// exported 2026-11-28 so the documentary lane can check that a thumbnail
// headline fits this same wrapping before rendering it
export function wrapTextToLines(text, maxChars) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let current = '';
  for (const w of words) {
    if ((current ? current + ' ' + w : w).length <= maxChars) {
      current = current ? current + ' ' + w : w;
    } else {
      if (current) lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

const escapeXml = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const titleCase = (s) => String(s || '').toLowerCase().replace(/(?<!['’])\b([a-z])/g, (m, p) => p.toUpperCase());
const stripPunct = (s) => String(s || '').replace(/[.,!?;:"'’"“”—–\u2010\u2011\u2012\u2212-]/g, '').trim();
// Urdu captions keep zer/zabar/pesh (they guide reading) and drop Urdu and
// Latin punctuation. URDU_FONT ships in image-tools/fonts (OFL licence).
const stripUrduPunct = (s) => String(s || '').replace(/[،۔؟؛٫٬.,!?;:"'’“”—–-]/g, '').trim();
const URDU_FONT = 'Noto Nastaliq Urdu';
// the year word: it starts a caption that also holds the year after it
const URDU_YEAR_WORDS = new Set(['سَن', 'سن', 'سنہ']);
// '#C9A227' -> '&H27A2C9&' (ASS colours are BGR)
const assColor = (hex) => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ''));
  return m ? `&H${m[3]}${m[2]}${m[1]}&`.toUpperCase() : ASS_YELLOW;
};

// ---------------------------------------------------------------------------
// Spoken script — written FOR the voice: contractions, short sentences, a
// pause marker before the takeaway (the "human twist" lives here as much as
// in the TTS instructions).
// ---------------------------------------------------------------------------
export function spokenScript(postData) {
  const headline = titleCase((postData?.headline || '').replace(/\.$/, ''));
  const insight = String(postData?.insight_body || '').trim();
  const takeaway = String(postData?.takeaway || '')
    .replace(/^Rule:\s*/i, '')
    .replace(/\.$/, '')
    .trim();
  const parts = [`Listen — ${headline}.`, insight];
  if (takeaway) parts.push(`Here's the rule... ${takeaway}.`);
  return parts.filter(Boolean).join(' ').split(/\s+/).slice(0, 55).join(' ');
}

// ---------------------------------------------------------------------------
// Narration — youtube-flow/narrate.py returns exact word timestamps
// ---------------------------------------------------------------------------
let cachedPython = null;
function resolvePython() {
  if (cachedPython !== null) return cachedPython;
  for (const cmd of ['python', 'python3']) {
    try {
      execFileSync(cmd, ['--version'], { stdio: 'ignore' });
      cachedPython = cmd;
      return cmd;
    } catch (e) { /* try next */ }
  }
  cachedPython = '';
  return '';
}

// opts.edgeVoice (12-09): the Edge voice narrate.py uses (YT_EDGE_VOICE);
// unset = its default (Brian). opts.keepCaps: acronyms stay capitals
// (YT_TTS_KEEP_CAPS) so "AUR" is spelled, not read as "aur".
// opts.speed / opts.tight (12-16): pace multiplier + tighter OpenAI instructions.
function narrate(scriptText, tag, voice = '', opts = {}) {
  const py = resolvePython();
  if (!py) return null;
  const base = `${POOL_DIR}/yt-tts-${tag}`;
  fs.mkdirSync(POOL_DIR, { recursive: true });
  fs.writeFileSync(`${base}.txt`, scriptText, 'utf8');
  try {
    const env = { ...process.env };
    if (voice) env.YT_KOKORO_VOICE = voice;
    if (opts.edgeVoice) env.YT_EDGE_VOICE = opts.edgeVoice;
    if (opts.keepCaps) env.YT_TTS_KEEP_CAPS = '1';
    if (Number.isFinite(Number(opts.speed)) && Number(opts.speed) > 0) {
      const spd = Number(opts.speed);
      env.YT_KOKORO_SPEED = String(spd);
      env.YT_OPENAI_SPEED = String(spd);
      const pct = Math.round((spd - 1) * 100);
      env.YT_EDGE_RATE = `${pct >= 0 ? '+' : ''}${pct}%`;
    }
    if (opts.tight) env.YT_NARRATOR_STYLE = 'tight';
    execFileSync(py, ['youtube-flow/narrate.py', `${base}.txt`, `${base}.mp3`, `${base}.words.json`],
      { stdio: ['ignore', 'ignore', 'pipe'], timeout: 180000, env });
    // narrate.py writes a meta file — audio may be .mp3 (openai/edge) or .wav (kokoro)
    const meta = JSON.parse(fs.readFileSync(`${base}.mp3.meta.json`, 'utf8'));
    if (!meta.words?.length || !fs.existsSync(meta.audio)) return null;
    return {
      file: meta.audio,
      words: meta.words,
      engine: meta.engine,
      ...(Number.isFinite(Number(meta.duration)) && Number(meta.duration) > 0 ? { duration: Number(meta.duration) } : {}),
    };
  } catch (e) {
    console.log(`      [YT Short] Narration unavailable (${String(e.message).slice(0, 120)}) — rendering text-only.`);
    return null;
  } finally {
    fs.rmSync(`${base}.txt`, { force: true });
    fs.rmSync(`${base}.mp3.meta.json`, { force: true });
  }
}

// Trim leading/trailing dead air and long pauses on YouTube narration (12-16,
// kit tightPacing) while keeping caption word timestamps synced. Never fails
// the run: returns original narration on error or empty trim.
function tightenNarration(narration, text, tag) {
  if (!narration?.file) return narration;
  try {
    let silences = [];
    let dur = narration.duration;
    if (narration.engine === 'kokoro') {
      if (!(dur > 0)) dur = wavDurationSec(fs.readFileSync(narration.file));
      const sd = spawnSync(FF, ['-hide_banner', '-nostats', '-i', narration.file, '-af', 'silencedetect=noise=-38dB:d=0.12', '-f', 'null', '-'], { encoding: 'utf8' });
      silences = parseSilenceDetect(sd.stderr);
    }
    const plan = planSectionTightening({ ...narration, ...(dur > 0 ? { duration: dur } : {}) }, text, silences);
    if (!plan) return narration;
    if (!plan.trimmed) {
      return {
        ...narration,
        ...(plan.words?.length ? { words: plan.words } : {}),
        ...(plan.duration > 0 ? { duration: plan.duration } : {}),
      };
    }
    const tightFile = path.resolve(`${POOL_DIR}/yt-tts-${tag}-tight.wav`);
    runFfmpeg(['-y', '-i', narration.file, '-filter_complex', buildKeepAudioFilter(plan.keep), '-map', '[out]', '-c:a', 'pcm_s16le', '-ar', '44100', tightFile]);
    const db = wavLevelDb(fs.readFileSync(tightFile));
    if (db !== null && db < -55) {
      fs.rmSync(tightFile, { force: true });
      return narration;
    }
    if (path.resolve(narration.file) !== tightFile) fs.rmSync(narration.file, { force: true });
    return { ...narration, file: tightFile, words: plan.words, duration: plan.duration };
  } catch (e) {
    console.log(`      [voice] tighten skipped (${String(e?.message || e).slice(0, 80)}) — keeping raw audio`);
    return narration;
  }
}

// 12-05 Gemini voice lane (kit ttsEngine 'gemini', e.g. the Urdu channel).
// ONE request per Short (free tier: 10 a day): the whole story is spoken in
// one take, then cut into sections at the pauses nearest each section's
// expected start (lib/voice-split.mjs). `text` is spoken; `cap` is what the
// captions show (Urdu script by default, Roman Urdu if the kit sets
// captions: 'roman'), timed on the section's SPEECH, skipping its pauses
// (12-05: the even spread ran ahead of the voice at every pause). Unlike
// narrate(), a failure THROWS: a silent or wrong-voice Short must never be
// uploaded on this channel.
// opts (12-09, injectable for tests): synth / transcribe replace the network calls.
// 12-10 (kit captionAlign 'whisper', diffday): when each word of a take is
// said, from youtube-flow/align_words.py (local faster-whisper model, no API
// quota). null when Python, the package or the model is missing: the caller
// then keeps the estimated times. YT_ALIGN_PYTHON picks another interpreter
// (a local virtual env).
export async function whisperWords(file) {
  const py = process.env.YT_ALIGN_PYTHON || resolvePython();
  if (py) {
    const wav = file.replace(/\.wav$/i, '') + '-16k.wav';
    const out = file.replace(/\.wav$/i, '') + '-words.json';
    try {
      runFfmpeg(['-y', '-i', file, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
      const r = spawnSync(py, ['youtube-flow/align_words.py', wav, out], { encoding: 'utf8', timeout: 300000 });
      if (r.status === 0) {
        const words = JSON.parse(fs.readFileSync(out, 'utf8'));
        if (Array.isArray(words) && words.length) return words;
      } else {
        console.log(`      [captions] local whisper unavailable (${String(r.stderr || r.error || '').trim().split('\n').pop().slice(0, 120)}) — trying Groq word timing`);
      }
    } catch (e) {
      console.log(`      [captions] local whisper unavailable (${String(e?.message || e).slice(0, 120)}) — trying Groq word timing`);
    } finally {
      fs.rmSync(wav, { force: true });
      fs.rmSync(out, { force: true });
    }
  }
  const groq = await groqWords(file, { language: 'en' });
  if (groq) { console.log(`      [captions] word timing via Groq Whisper (${groq.length} words)`); return groq; }
  return null;
}

export async function narrateGeminiStory(sections, tag, brand, { synth = synthesizeSpeech, transcribe = transcribeAudio, align = null } = {}) {
  fs.mkdirSync(POOL_DIR, { recursive: true });
  const full = path.resolve(`${POOL_DIR}/yt-tts-${tag}-full.wav`);
  const story = sections.map((s) => s.text).join('\n\n');
  // 12-09 TAKE CHECK (kit ttsVerify, lib/voice-check.mjs): the take is
  // transcribed and compared with the script; one fresh take on a slip, then
  // an error (the caller's backup voice speaks the Short). No transcript
  // (model outage) keeps the take.
  const attempts = brand.ttsVerify === true ? 2 : 1;
  let duration = 0;
  for (let take = 1; take <= attempts; take++) {
    ({ duration } = await synth(story, { voice: brand.voice, style: brand.ttsStyle || '', outFile: full }));
    if (!duration) throw new Error('gemini-tts returned audio of unknown length');
    if (brand.ttsVerify !== true) break;
    const heard = await transcribe(full);
    if (!heard) { console.log('      [voice] take check unavailable (no transcript) — take kept'); break; }
    const check = compareTranscript(story, heard.text);
    if (check.ok) { console.log(`      [voice] take ${take} checked (${heard.model}): every word matches the script`); break; }
    console.log(`      [voice] take ${take} says something else for: ${check.missing.slice(0, 6).join(', ')} (heard: "${heard.text.slice(0, 160)}")`);
    if (take === attempts) { fs.rmSync(full, { force: true }); throw new Error(`voice take does not match the script (${check.missing.slice(0, 4).join(', ')})`); }
  }
  const sdPre = spawnSync(FF, ['-hide_banner', '-nostats', '-i', full, '-af', 'silencedetect=noise=-35dB:d=0.14', '-f', 'null', '-'], { encoding: 'utf8' });
  let rawSilences = parseSilenceDetect(sdPre.stderr);
  // 12-10 REAL WORD TIMES + PACE (kit captionAlign 'whisper' | 'groq-ur').
  const sectionWords = sections.map((s) => String(s.cap || s.text).split(/\s+/).filter(Boolean));
  let wordTimes = null;
  if (brand.captionAlign === 'whisper' || brand.captionAlign === 'groq-ur') {
    const isUr = brand.captionAlign === 'groq-ur';
    const alignFn = align || (isUr ? groqUrduWords : whisperWords);
    let heard = await alignFn(full);
    // 2027-01-02 (Ankahi only): reuse the existing groqUrduWords transcript to
    // catch Gemini TTS hallucinating a repeated closing sentence (zEfyRRtFNRQ).
    // Zero extra API calls on clean takes; on a repeat, retake once and trim
    // any trailing duplicate as fallback so a repeated ending never uploads.
    if (isUr && heard) {
      let rep = findRepeatedWordSpan(story, heard);
      if (rep) {
        console.log(`      [voice] take 1 repeated phrase ("${rep.phrase}") — retaking`);
        const retryFile = full.replace(/\.wav$/i, '') + '-retry.wav';
        try {
          const retry = await synth(story, { voice: brand.voice, style: brand.ttsStyle || '', outFile: retryFile });
          if (retry?.duration > 0) {
            const retryHeard = await alignFn(retryFile);
            const retryRep = retryHeard ? findRepeatedWordSpan(story, retryHeard) : null;
            if (retryHeard && !retryRep) {
              fs.renameSync(retryFile, full);
              duration = retry.duration;
              heard = retryHeard;
              rep = null;
              console.log('      [voice] take 2 clean — duplicate removed');
            } else if (retryHeard && retryRep?.trimAt) {
              fs.renameSync(retryFile, full);
              duration = retry.duration;
              heard = retryHeard;
              rep = retryRep;
            } else if (!retryHeard && !rep.trimAt) {
              fs.renameSync(retryFile, full);
              duration = retry.duration;
              heard = null;
              rep = null;
            } else {
              fs.rmSync(retryFile, { force: true });
            }
          }
        } catch (e) {
          fs.rmSync(retryFile, { force: true });
          console.log(`      [voice] retake unavailable (${String(e?.message || e).slice(0, 80)}) — using take 1`);
        }
        if (rep && rep.trimAt && rep.trimAt < duration - 0.1) {
          const trimmed = full.replace(/\.wav$/i, '') + '-dedup.wav';
          runFfmpeg(['-y', '-i', full, '-af', `atrim=0:${rep.trimAt},asetpts=N/SR/TB,afade=t=out:st=${Math.max(0, rep.trimAt - 0.06).toFixed(3)}:d=0.06`, '-c:a', 'pcm_s16le', trimmed]);
          fs.renameSync(trimmed, full);
          duration = rep.trimAt;
          heard = heard.slice(0, rep.dupStartIdx);
          console.log(`      [voice] trimmed repeated closing ("${rep.phrase}") at ${rep.trimAt.toFixed(2)}s`);
        }
        const sdRe = spawnSync(FF, ['-hide_banner', '-nostats', '-i', full, '-af', 'silencedetect=noise=-35dB:d=0.14', '-f', 'null', '-'], { encoding: 'utf8' });
        rawSilences = parseSilenceDetect(sdRe.stderr);
      }
    }
    const all = sectionWords.flat();
    wordTimes = heard ? alignWords(all, heard, { start: 0, end: duration, minMatch: isUr ? 0.45 : 0.6 }) : null;
    if (wordTimes && isUr && rawSilences.length) wordTimes = snapWordsToSpeech(wordTimes, rawSilences);
    if (heard && !wordTimes) console.log('      [captions] word timing did not match the script — estimated times');
    if (wordTimes) {
      const spoken = wordTimes[wordTimes.length - 1].e - wordTimes[0].s;
      const tempo = tempoFor(all.length, spoken, Number(brand.ttsWordsPerSec) || 0);
      console.log(`      [voice] ${(all.length / spoken * 60).toFixed(0)} words/min${tempo < 1 ? ` — slowed to ${(tempo * 100).toFixed(0)}% (target ${(Number(brand.ttsWordsPerSec) * 60).toFixed(0)})` : ''}`);
      if (tempo < 1) {
        const slow = full.replace(/\.wav$/i, '') + '-slow.wav';
        runFfmpeg(['-y', '-i', full, '-af', `atempo=${tempo}`, '-c:a', 'pcm_s16le', slow]);
        fs.renameSync(slow, full);
        duration = duration / tempo;
        wordTimes = wordTimes.map((t) => ({ s: Math.round(t.s / tempo * 1000) / 1000, e: Math.round(t.e / tempo * 1000) / 1000 }));
      }
      // the voice stops right after the last word: the take was cut short
      const tail = duration - wordTimes[wordTimes.length - 1].e;
      if (tail < 0.15) console.log(`      [voice] the take ends ${tail.toFixed(2)}s after the last word (clipped ending) — soft fade + end hold`);
    }
  }
  const sd = spawnSync(FF, ['-hide_banner', '-nostats', '-i', full, '-af', 'silencedetect=noise=-35dB:d=0.2', '-f', 'null', '-'], { encoding: 'utf8' });
  const silences = parseSilenceDetect(sd.stderr);
  const cuts = (wordTimes && cutsFromWords(sectionWords.map((w) => w.length), wordTimes))
    || pickSectionCuts(expectedBoundaries(sections.map((s) => s.text), duration), silences, duration);
  const edges = [0, ...cuts, duration];
  console.log(`      [voice] one take ${duration.toFixed(1)}s, ${silences.length} pauses, cuts at ${cuts.map((c) => c.toFixed(1)).join(' / ')}s${wordTimes ? ' (word times)' : ''}`);
  let wordAt = 0;
  const parts = sections.map((s, i) => {
    const file = path.resolve(`${POOL_DIR}/yt-tts-${tag}-s${i}.wav`);
    const len = edges[i + 1] - edges[i];
    // 12-10 (kit endHold, diffday): the take's last sound fades over 60 ms, so
    // a voice cut off mid-word ends softly instead of with a click.
    // 12-12: this section is cut INSIDE the filter graph, on its own sample
    // clock (atrim gives the same samples as -ss/-to). Cut with -ss/-to and
    // faded in one command, the fade ran on the whole take's clock: by the
    // last section it had long ended, and the section came out silent (owner:
    // "the video is mute for the last sentence" — captions, no voice).
    if (brand.endHold > 0 && i === sections.length - 1 && len > 0.2) {
      runFfmpeg(['-y', '-i', full, '-af', `atrim=start=${edges[i]}:end=${edges[i + 1]},asetpts=N/SR/TB,afade=t=out:st=${(len - 0.06).toFixed(3)}:d=0.06`, '-c:a', 'pcm_s16le', file]);
    } else {
      runFfmpeg(['-y', '-i', full, '-ss', String(edges[i]), '-to', String(edges[i + 1]), '-c:a', 'pcm_s16le', file]);
    }
    const local = silences
      .filter((x) => x.end > edges[i] && x.start < edges[i + 1])
      .map((x) => ({ start: x.start - edges[i], end: x.end - edges[i] }));
    const mine = wordTimes ? wordTimes.slice(wordAt, wordAt + sectionWords[i].length) : null;
    wordAt += sectionWords[i].length;
    let words = mine
      ? sectionWords[i].map((w, k) => {
        const st = Math.max(0, mine[k].s - edges[i]);
        return { w, s: Math.round(st * 1000) / 1000, d: Math.round(Math.max(0.05, Math.min(len, mine[k].e - edges[i]) - st) * 1000) / 1000 };
      })
      : speechWordTimings(s.cap || s.text, len, local, { splitWithoutPause: true });
    // Urdu captions show years as digits ("سَن 958") while the voice says the words
    if (s.yearDigits !== undefined) {
      words = digitizeUrduYears(words, s.yearDigits, (spoken, roman) =>
        console.log(`      [captions] section ${i + 1}: spoken year ${spoken} is not in the Roman line (${roman.join(', ')}), caption keeps the words — check the year`));
    }
    return { file, words, duration: len, engine: 'gemini' };
  });
  // 12-12 (kit endHold, diffday): a section that came out silent must never
  // reach the upload. The take check above listens to the whole take, before
  // the cuts, so it cannot see this — the cut sections are measured instead.
  // A failure here makes the caller's backup voice speak the Short. Kits
  // without endHold skip it, as before.
  if (brand.endHold > 0) {
    const quiet = quietSections(parts.map((p) => wavLevelDb(fs.readFileSync(p.file))));
    if (quiet.length) {
      for (const p of parts) fs.rmSync(p.file, { force: true });
      fs.rmSync(full, { force: true });
      throw new Error(`voice section(s) ${quiet.map((i) => i + 1).join(', ')} of ${sections.length} came out silent`);
    }
  }
  fs.rmSync(full, { force: true });
  return parts;
}

// ---------------------------------------------------------------------------
// Trending caption template — "Hormozi" style ASS (research: ascynd.io 2025,
// EchoWave, libass docs). ALL-CAPS Anton 110, 9px black outline, 1-3 words
// per cue, yellow keyword, pop-in scale, centered at y=1260 (safe zone).
// ---------------------------------------------------------------------------
function assTime(sec) {
  const cs = Math.round(Math.max(0, sec) * 100); // integer centiseconds — 59.995+ carries into the next minute
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}
const escAss = (s) => String(s || '').replace(/[{}\\]/g, '');
// 12-09 CLEAN CAPTIONS (buildAssCaptions opts.clean, from kit cleanText —
// Diffday only, owner: other channels stay exactly as they are). A caption
// word keeps the point inside a number ("0.19", "1.92"); stripPunct turned it
// into "019"
// and the hyphen inside a word: "mini‑PC" showed as "MINIPC" (the AI
// writes U+2011 non-breaking hyphens); any dash between two letters/digits
// becomes a plain "-", dashes elsewhere are still dropped
const captionWord = (s) => stripPunct(String(s || '')
  .replace(/(\d)\.(?=\d)/g, '$1\u0000')
  .replace(/([\p{L}\p{N}])[-‐‑‒](?=[\p{L}\p{N}])/gu, '$1\u0001'))
  .replace(/\u0000/g, '.').replace(/\u0001/g, '-');

// 12-09 DIGIT NUMBERS (kit script.digitNumbers, first: diffday). The script
// keeps versions and decimals as digits ("GTK 0.19"); the voice gets
// "GTK 0 point 19" (said "zero point nineteen", as developers say versions)
// and the captions join those words back into "0.19". The first Tauri Short
// had "zero-point-nineteen" in the script, and the captions showed
// "ZEROPOINTNINETEEN". Money ("$2.50") is left to the voice as written.
export function speakableNumbers(text) {
  return String(text || '')
    // "v2.13" -> "2 point 13": no added word, so the caption word count holds
    .replace(/\b[vV](?=\d+\.\d)/g, '')
    .replace(/(^|[^\w$€£.])(\d+(?:\.\d+)+)(?=$|[^\w.]|\.(?!\d))/g, (m, pre, num) => pre + num.split('.').join(' point '));
}
export function joinSpokenNumbers(words) {
  const list = Array.isArray(words) ? words : [];
  const bare = (w) => String(w?.w || '').replace(/[.,!?;:]+$/, '');
  const isNum = (w) => /^\d+$/.test(bare(w));
  const out = [];
  for (let i = 0; i < list.length; i++) {
    if (isNum(list[i]) && list[i].w === bare(list[i]) && /^point$/i.test(bare(list[i + 1])) && isNum(list[i + 2])) {
      let j = i;
      const parts = [bare(list[i])];
      // "1 point 92 point 3" -> 1.92.3; stops at a token carrying punctuation
      while (list[j].w === bare(list[j]) && /^point$/i.test(bare(list[j + 1])) && list[j + 1].w === bare(list[j + 1]) && isNum(list[j + 2])) {
        parts.push(bare(list[j + 2]));
        j += 2;
      }
      const last = list[j];
      const tail = String(last.w).slice(bare(last).length);
      out.push({ ...list[i], w: parts.join('.') + tail, d: Math.round((last.s + last.d - list[i].s) * 1000) / 1000 });
      i = j;
    } else {
      out.push(list[i]);
    }
  }
  return out;
}

// Slash-unit pronunciation helpers for Edge TTS fallback on motionMode (Diffday).
// Gemini TTS already speaks "tok/s" as "tokens per second"; Edge reads the slash
// literally ("tok slash s"). Captions collapse the spoken phrase back to the unit.
const UNIT_SPEAK_MAP = [
  ['tok/s', 'tokens per second'],
  ['tokens/s', 'tokens per second'],
  ['token/s', 'token per second'],
  ['req/s', 'requests per second'],
  ['ops/s', 'operations per second'],
  ['kb/s', 'kilobytes per second'],
  ['mb/s', 'megabytes per second'],
  ['gb/s', 'gigabytes per second'],
  ['tb/s', 'terabytes per second'],
];

export function speakableUnits(text) {
  let out = String(text || '');
  for (const [unit, spoken] of UNIT_SPEAK_MAP) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${unit.replace('/', '\\/')}(?![\\p{L}\\p{N}])`, 'giu');
    out = out.replace(re, spoken);
  }
  return out;
}

export function joinSpokenUnits(words, originalText = '') {
  const list = Array.isArray(words) ? words : [];
  const orig = String(originalText || '');
  if (!orig || !orig.includes('/')) return list;
  const active = UNIT_SPEAK_MAP.filter(([unit]) => new RegExp(`(?<![\\p{L}\\p{N}])${unit.replace('/', '\\/')}(?![\\p{L}\\p{N}])`, 'iu').test(orig));
  if (!active.length) return list;
  const bare = (w) => String(w?.w || '').replace(/[.,!?;:]+$/, '');
  const out = [];
  for (let i = 0; i < list.length; i++) {
    let matched = false;
    for (const [unit, spoken] of active) {
      const parts = spoken.split(' ');
      if (i + parts.length > list.length) continue;
      const ok = parts.every((p, k) => {
        const tok = list[i + k];
        if (k < parts.length - 1 && tok.w !== bare(tok)) return false;
        return bare(tok).toLowerCase() === p;
      });
      if (ok) {
        const last = list[i + parts.length - 1];
        const tail = String(last.w).slice(bare(last).length);
        const origMatch = orig.match(new RegExp(`(?<![\\p{L}\\p{N}])${unit.replace('/', '\\/')}(?![\\p{L}\\p{N}])`, 'iu'));
        const display = origMatch ? origMatch[0] : unit;
        out.push({ ...list[i], w: display + tail, d: Math.round((last.s + last.d - list[i].s) * 1000) / 1000 });
        i += parts.length - 1;
        matched = true;
        break;
      }
    }
    if (!matched) out.push(list[i]);
  }
  return out;
}

// Build Nastaliq ASS heading specs for Urdu Shorts (shared between YouTube and IG cuts).
export function buildUrduHeadings(ur, brand = {}, { pop = true, shadow = undefined } = {}) {
  if (!ur) return [];
  const bigColor = brand.headingColor ? assColor(brand.headingColor) : ASS_YELLOW;
  const out = [];
  if (ur.kicker) out.push({ text: ur.kicker, y: 330, size: 84, color: assColor(brand.accent) });
  if (ur.big) {
    if (ur.multiline) {
      const lines = urduThumbLines(ur.big);
      const longest = Math.max(1, ...lines.map((l) => l.length));
      const size = Math.min(lines.length === 1 ? 280 : lines.length === 2 ? 235 : 195, Math.floor(4900 / longest));
      const gap = Math.round(size * 0.90);
      const center = ur.kicker ? 760 : 700;
      const top = center - ((lines.length - 1) * gap) / 2;
      lines.forEach((text, k) => {
        out.push({
          text,
          y: Math.round(top + k * gap),
          size,
          outline: Math.max(8, Math.round(size / 16)),
          shadow: shadow ?? 6,
          color: k === lines.length - 1 ? bigColor : ASS_WHITE,
          pop,
        });
      });
    } else {
      out.push({
        text: ur.big,
        y: ur.kicker ? 640 : 620,
        size: ur.kicker ? 150 : 170,
        color: bigColor,
        pop,
        ...(shadow !== undefined ? { shadow } : {}),
      });
    }
  }
  return out;
}

export function buildAssCaptions(words, opts = {}) {
  const W = opts.w || 1080;
  const H = opts.h || 1920;
  const CX = opts.x || Math.round(W / 2);
  const CY = opts.y || 1260;
  // 12-05 URDU CAPTIONS (opts.urdu): Nastaliq script, right to left. No case,
  // and no keyword colour: an inline colour change splits the line and libass
  // then lays the words out in reverse order (checked on a test frame).
  const urdu = opts.urdu === true;
  const SIZE = opts.size || (urdu ? 150 : 110); // Nastaliq reads ~0.6x the size of Anton
  const clean = words
    .map((w) => ({ ...w, t: urdu ? stripUrduPunct(w.w) : (opts.clean === true ? captionWord(w.w) : stripPunct(w.w)).toUpperCase() }))
    .filter((w) => w.t);
  // group into cues of <=3 words (Urdu: up to 4 when they are short, since
  // particles such as کی، نے، میں are words of their own); break on sentence
  // punctuation or a >0.45s gap
  const cues = [];
  let cur = [];
  const flush = () => {
    if (cur.length) cues.push({ start: cur[0].s, end: cur[cur.length - 1].s + cur[cur.length - 1].d, words: cur });
    cur = [];
  };
  for (let i = 0; i < clean.length; i++) {
    // 12-05 (owner): the year word سَن always STARTS a cue, and that cue holds
    // the whole year ("سَن نو سو اٹھاون"), so a year is never split across two
    // captions ("…فوج بھیج کر سَن" | "نو سو ساٹھ" in the second test video)
    if (urdu && URDU_YEAR_WORDS.has(clean[i].t)) flush();
    // 12-09: an English cue stays one readable line — "HYPER-THREADING
    // SINGLE-CHANNEL RAM" ran edge to edge on Diffday's preview
    // (opts.clean only — Diffday)
    if (opts.clean === true && !urdu && cur.length && cur.reduce((n, w) => n + w.t.length + 1, 0) + clean[i].t.length > 24) flush();
    cur.push(clean[i]);
    const punct = /[.!?…۔؟]$/.test(clean[i].w);
    const gap = i + 1 < clean.length ? clean[i + 1].s - (clean[i].s + clean[i].d) : 0;
    const yearCue = urdu && URDU_YEAR_WORDS.has(cur[0].t);
    const full = urdu
      ? (yearCue ? cur.length >= 5 : cur.length >= 4 || (cur.length >= 3 && cur.reduce((n, w) => n + w.t.length, 0) > 12))
      : cur.length >= 3;
    // a short breath right after سَن does not split it from its year
    const breaks = gap > 0.45 && !(yearCue && cur.length === 1);
    if (full || punct || breaks || i === clean.length - 1) flush();
  }

  // 12-09: opts.keyColor (ASS colour) paints the keyword; default Everstoke's
  // yellow. Diffday (kit captionAccent) uses its channel accent, the colour of
  // the point numbers on its cards.
  const keyColor = opts.keyColor || ASS_YELLOW;
  const lines = cues.map((c) => {
    const keyword = c.words.map((w) => w.t).reduce((a, b) => (b.length > a.length ? b : a), '');
    const body = urdu
      ? c.words.map((w) => escAss(w.t)).join(' ')
      : c.words.map((w) => (w.t === keyword && w.t.length > 2
        ? `{\\c${keyColor}}${escAss(w.t)}{\\c${ASS_WHITE}}`
        : escAss(w.t))).join(' ');
    const pop = `\\fad(30,30)\\t(0,90,\\fscx114\\fscy114)\\t(90,240,\\fscx100\\fscy100)`;
    return `Dialogue: 0,${assTime(c.start)},${assTime(Math.max(c.end, c.start + 0.35))},Hormozi,,0,0,0,,{\\an5\\pos(${CX},${CY})${pop}}${body}`;
  });
  // Urdu section headings (kicker + title) are drawn here too, for the whole
  // section: the card renderer (SVG) has no Urdu font, libass does (fontsdir).
  // Override tags only at the start of a line, so the word order stays right.
  // h.pop: the heading pops in at the section start (same pop as the
  // captions, slower) and carries a soft drop shadow, so a title reads as a
  // title and never as another caption line (owner, 12-05)
  const headStyles = [];
  for (const [k, h] of (opts.headings || []).entries()) {
    if (!h?.text) continue;
    const name = `Head${k}`;
    const size = h.size || 120;
    // h.outline / h.shadow override the defaults (12-06: the Urdu thumbnail)
    const shadow = h.shadow ?? (h.pop ? 5 : 0);
    const outline = h.outline ?? Math.max(4, Math.round(size / 14));
    headStyles.push(`Style: ${name},${URDU_FONT},${size},${h.color || ASS_WHITE},&H000000FF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,${outline},${shadow},5,90,90,0,1`);
    const fadeOut = Number(h.fadeOut) || 0;
    const pop = h.pop
      ? `\\fad(180,${fadeOut})\\t(0,160,\\fscx112\\fscy112)\\t(160,360,\\fscx100\\fscy100)`
      : (fadeOut ? `\\fad(0,${fadeOut})` : '');
    // h.align 'right'/'left' anchors the heading at h.x (12-06: Urdu documentary
    // bands read right to left); the default stays centred at the caption x
    const an = h.align === 'right' ? 6 : h.align === 'left' ? 4 : 5;
    const hStart = h.start ?? 0;
    const hEnd = h.end ?? (opts.dur || 60);
    // Prefix RLM when an Urdu heading begins with LTR math digits ("16 سالہ") so libass keeps RTL reading order
    const hBody = (urdu && /^[\s"'‘“(]*\d/.test(h.text) ? '\u200F' : '') + escAss(h.text);
    lines.unshift(`Dialogue: 1,${assTime(hStart)},${assTime(hEnd)},${name},,0,0,0,,{\\an${an}\\q0\\pos(${h.x ?? CX},${h.y})${pop}}${hBody}`);
  }

  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Hormozi,${urdu ? URDU_FONT : 'Anton'},${SIZE},${ASS_WHITE},&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,${Math.max(4, Math.round(SIZE / 14))},0,5,60,60,640,1
${headStyles.join('\n')}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.join('\n')}
`;
}

// ---------------------------------------------------------------------------
// Hook builder — style rotation (playbook Part 4: rotation beats one template)
// ---------------------------------------------------------------------------
function buildHook(postData, styleIndex) {
  const headline = (postData?.headline || 'STAY SILENT AND BUILD').toUpperCase();
  const style = HOOK_STYLES[styleIndex % HOOK_STYLES.length];
  let prefix = null;
  if (style === 'curiosity') prefix = CURIOSITY_PREFIX[styleIndex % CURIOSITY_PREFIX.length];
  if (style === 'negative' && !/^(STOP|NEVER|DON'T|DO NOT|QUIT)/.test(headline)) prefix = 'STOP.';
  let accentWord = null;
  if (style === 'emphasis') {
    accentWord = headline.split(/\s+/).filter((w) => w.length > 3).sort((a, b) => b.length - a.length)[0] || null;
  }
  const hookLines = wrapTextToLines(headline, 11).slice(0, 3);
  return { style, prefix, hookLines, accentWord };
}

// ---------------------------------------------------------------------------
// Overlay PNG — channel identity: eyebrow + huge hook.
// (The spoken words live in the ASS captions, so no body text needed when
// narration is present.)
// ---------------------------------------------------------------------------
async function renderOverlay(pageId, brand, hook, bodyLines, takeaway, withNarration) {
  const hlLines = hook.hookLines;
  const hSize = hlLines.some((l) => l.length > 9) ? 100 : 122;
  const hSp = Math.round(hSize * 1.04);
  const prefixY = 430;
  const hookTop = hook.prefix ? 540 : 470;
  const anchor = 'text-anchor="middle" x="540"';

  const hlEls = hlLines.map((line, i) => {
    let inner = escapeXml(line);
    if (hook.accentWord && line.includes(hook.accentWord)) {
      const esc = hook.accentWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      inner = line.split(new RegExp(`(${esc})`)).map((p) => (p === hook.accentWord
        ? `<tspan fill="${brand.accent}">${escapeXml(p)}</tspan>`
        : escapeXml(p))).join('');
    }
    return `<text ${anchor} y="${hookTop + i * hSp}" font-family="'Anton', 'Impact', 'Arial Black', sans-serif" font-size="${hSize}" fill="#FFFFFF">${inner}</text>`;
  }).join('\n  ');

  let bodyEls = '';
  let takeawayEl = '';
  if (!withNarration) {
    const bSize = 50;
    const bSp = Math.round(bSize * 1.4);
    const bodyTop = Math.min(1210, hookTop + hlLines.length * hSp + 200);
    bodyEls = (bodyLines || []).map((line, i) =>
      `<text ${anchor} y="${bodyTop + i * bSp}" font-family="'Oswald', 'Arial Narrow', sans-serif" font-size="${bSize}" fill="#E8E8E8">${escapeXml(line)}</text>`).join('\n  ');
    if (takeaway) {
      takeawayEl = `<text ${anchor} y="${Math.min(1600, bodyTop + (bodyLines || []).length * bSp + 110)}" font-family="'Oswald', 'Arial Narrow', sans-serif" font-weight="600" font-size="44" fill="${brand.accent}">${escapeXml(takeaway)}</text>`;
    }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
  <defs><style>${EMBEDDED_FONTS_CSS}</style></defs>
  <text ${anchor} y="300" font-family="'Oswald', 'Arial Narrow', sans-serif" font-weight="500" font-size="28" letter-spacing="7" fill="${brand.accent}">${escapeXml(brand.eyebrow || brand.label)}</text>
  ${hook.prefix ? `<text ${anchor} y="${prefixY}" font-family="'Oswald', 'Arial Narrow', sans-serif" font-weight="600" font-size="40" letter-spacing="5" fill="${brand.accent}">${escapeXml(hook.prefix)}</text>` : ''}
  ${hlEls}
  ${bodyEls}
  ${takeawayEl}
</svg>`;
  const file = `${POOL_DIR}/yt-overlay-${pageId}.png`;
  await sharp(Buffer.from(svg)).png().toFile(file);
  return file;
}

// ---------------------------------------------------------------------------
// SEO metadata (playbook Part 3)
// ---------------------------------------------------------------------------
const capitalized = (s) => titleCase(s);

/**
 * Urdu Short thumbnail (owner, 12-06: the Short's thumbnail showed the Roman
 * headline while the documentary's shows Urdu). The Urdu headline, big, in
 * even lines (urduThumbLines), over a darkened clean frame, the last line in
 * yellow — the documentary look on the 9:16 canvas, lines centred inside the
 * Shorts safe zone. libass draws it (the SVG renderer has no Urdu font).
 * Returns a 1080x1920 JPEG buffer.
 */
export function urduShortThumbLayout(title) {
  const lines = urduThumbLines(title);
  // Nastaliq draws at ~0.4x its size: these fill ~60-70% of the width
  // and a long line shrinks so it never wraps (wide letters such as س ط take
  // up to ~0.16 x size px per character; the style leaves 900px for a line)
  const longest = Math.max(1, ...lines.map((l) => l.length));
  const size = Math.min(lines.length === 1 ? 520 : lines.length === 2 ? 480 : 380, Math.floor(5600 / longest));
  const gap = Math.round(size * 0.72);
  const top = 900 - ((lines.length - 1) * gap) / 2;
  return lines.map((text, k) => ({
    text, y: Math.round(top + k * gap), size, outline: 14, shadow: 8,
    color: k === lines.length - 1 ? ASS_YELLOW : ASS_WHITE,
  }));
}

export function renderUrduShortThumbnail(title, frameFile, outFile) {
  const headings = urduShortThumbLayout(title);
  if (!headings.length || !headings[0].text) throw new Error('no Urdu thumbnail headline');
  const assFile = outFile.replace(/\.jpe?g$/i, '') + '.ass';
  fs.writeFileSync(assFile, buildAssCaptions([], { urdu: true, w: 1080, h: 1920, headings, dur: 5 }), 'utf8');
  const ass = path.relative(process.cwd(), assFile).replace(/\\/g, '/');
  execFileSync(FF, ['-y', '-v', 'error', '-i', frameFile, '-vf',
    `scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,eq=brightness=-0.12:saturation=1.08,ass=${ass}:fontsdir=image-tools/fonts`,
    '-frames:v', '1', '-q:v', '2', outFile]);
  fs.rmSync(assFile, { force: true });
  return fs.readFileSync(outFile);
}

/**
 * Build the SVG for a YouTube thumbnail (1280x720 landscape default, or 1080x1920 9:16 vertical for Shorts).
 */
export function buildThumbnailSvg(headline, imageB64 = '', opts = {}) {
  const accent = opts.accent || '#F5E31C';
  const eyebrow = opts.eyebrow || '';
  const vertical = Boolean(opts.vertical);
  // label: false: omit eyebrow text and the bar under it (used by
  // documentaries since 11-29 and Everstoke Shorts since 12-18).
  const labelled = opts.label !== false;
  const W = vertical ? 1080 : 1280;
  const H = vertical ? 1920 : 720;

  const raw = String(headline || 'DAILY MOTIVATION')
    .replace(/#[\w]+/g, '').replace(/[—|].*$/, '').trim().toUpperCase();
  // opts.lines: a headline the caller has already broken (documentaries break
  // it evenly, see balancedLines), cleaned the same way as a plain headline
  const given = (Array.isArray(opts.lines) ? opts.lines : [])
    .map((l) => String(l || '').replace(/#[\w]+/g, '').replace(/[—|].*$/, '').replace(/\s+/g, ' ').trim().toUpperCase())
    .filter(Boolean);
  const lines = (given.length ? given : wrapTextToLines(raw, vertical ? 11 : 13)).slice(0, vertical ? 4 : 3);
  let size, eyeY, barY, step, startY;
  if (vertical) {
    // 9:16 Shorts thumbnail: centered inside YouTube Shorts mobile/Studio safe zone.
    size = lines.some((l) => l.length > 9) ? 140 : 165;
    if (lines.length === 1 && lines[0].length <= 8) size = 200;
    eyeY = 420;
    barY = 455;
    step = size + 16;
    startY = lines.length === 1 ? 940 : lines.length === 2 ? 820 : lines.length === 3 ? 720 : 650;
  } else {
    // 2026-11-11 THUMB BUMP: bigger title type (search/shelf/channel-grid clicks)
    // — fits 720px: 3 lines @150 → baselines 300/464/628; 2 @175 → 300/487; 1 @210.
    // Without the label the title has the full height and is centred, so lines
    // up to 12 characters keep the larger size (12 characters ≈ 1000 of 1280).
    size = lines.some((l) => l.length > (labelled ? 10 : 12)) ? 150 : 175;
    if (lines.length === 1 && lines[0].length <= 8) size = 210;
    eyeY = 120;
    barY = 150;
    step = size + 12;
    // centred on the cap height of a line (Anton caps ≈ 0.714 em)
    const blockH = (lines.length - 1) * step + Math.round(size * 0.714);
    startY = labelled ? 300 : Math.round((H - blockH) / 2 + size * 0.714);
  }
  const accentWord = lines.join(' ').split(/\s+/).filter((w) => w.length > 3).sort((a, b) => b.length - a.length)[0] || null;
  const esc = accentWord ? accentWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : null;
  const cx = W / 2;
  // (landscape without a label: nothing between the gradient and the title)
  const eyeLen = String(eyebrow).length;
  const eyeSize = vertical ? (eyeLen > 28 ? 44 : eyeLen > 23 ? 50 : 58) : 34;
  const eyeTracking = vertical ? 4 : 10;
  const barW = vertical ? 240 : 160;
  const barH = vertical ? 8 : 7;
  const labelBlock = labelled
    ? vertical
      ? `  <text text-anchor="middle" x="${cx}" y="${eyeY}" font-family="'Oswald', 'Arial Narrow', sans-serif" font-weight="700" font-size="${eyeSize}" letter-spacing="${eyeTracking}" fill="#000000" opacity="0.7" filter="url(#soft)" transform="translate(0,6)">${escapeXml(eyebrow)}</text>\n  <text text-anchor="middle" x="${cx}" y="${eyeY}" font-family="'Oswald', 'Arial Narrow', sans-serif" font-weight="700" font-size="${eyeSize}" letter-spacing="${eyeTracking}" fill="${accent}" stroke="#000000" stroke-width="6" stroke-linejoin="round" paint-order="stroke">${escapeXml(eyebrow)}</text>\n  <rect x="${cx - barW / 2}" y="${barY}" width="${barW}" height="${barH}" rx="${barH / 2}" fill="${accent}"/>\n`
      : `  <text text-anchor="middle" x="${cx}" y="${eyeY}" font-family="'Oswald', 'Arial Narrow', sans-serif" font-weight="600" font-size="${eyeSize}" letter-spacing="${eyeTracking}" fill="${accent}">${escapeXml(eyebrow)}</text>\n  <rect x="${cx - barW / 2}" y="${barY}" width="${barW}" height="${barH}" rx="3.5" fill="${accent}"/>\n`
    : '';
  const lineEls = lines.map((line, i) => {
    let inner = escapeXml(line);
    if (esc && line.includes(accentWord)) {
      inner = line.split(new RegExp(`(${esc})`)).map((p) => (p === accentWord
        ? `<tspan fill="${accent}">${escapeXml(p)}</tspan>`
        : escapeXml(p))).join('');
    }
    const y = startY + i * step;
    return `<text text-anchor="middle" x="${cx}" y="${y}" font-family="'Anton', 'Impact', 'Arial Black', sans-serif" font-size="${size}" fill="#000000" opacity="0.65" filter="url(#soft)" transform="translate(0,10)">${inner}</text>
  <text text-anchor="middle" x="${cx}" y="${y}" font-family="'Anton', 'Impact', 'Arial Black', sans-serif" font-size="${size}" fill="#FFFFFF">${inner}</text>`;
  }).join('\n  ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs><style>${EMBEDDED_FONTS_CSS}</style>
    <filter id="soft" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="12"/></filter>
    <linearGradient id="vg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="rgba(0,0,0,0.42)"/><stop offset="0.55" stop-color="rgba(0,0,0,0.62)"/><stop offset="1" stop-color="rgba(0,0,0,0.85)"/>
    </linearGradient>
  </defs>
  <image href="data:image/jpeg;base64,${imageB64}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice"/>
  <rect width="${W}" height="${H}" fill="url(#vg)"/>
${labelBlock}  ${lineEls}
</svg>`;
}

export async function renderYouTubeThumbnail(headline, cleanFrameFile, opts = {}) {
  const vertical = Boolean(opts.vertical);
  const W = vertical ? 1080 : 1280;
  const H = vertical ? 1920 : 720;
  const b64 = await sharp(cleanFrameFile).resize(W, H, { fit: 'cover', position: 'attention' }).jpeg({ quality: 88 }).toBuffer();
  const svg = buildThumbnailSvg(headline, b64.toString('base64'), opts);
  return sharp(Buffer.from(svg), { density: 150 }).resize(W, H).jpeg({ quality: vertical ? 90 : 92 }).toBuffer();
}

// ---------------------------------------------------------------------------
// Main renderer — returns { buffer, meta } for the YouTube Short
// ---------------------------------------------------------------------------
// Emergency-script line templates — varied copy per theme (see #12/#91: the
// fallback is kit-driven and must never throw; it is the last line of defense
// when every LLM provider fails)
const FALLBACK_LINE_TEMPLATES = [
  (t) => `Most people treat "${t}" as an idea. Winners treat it as a daily practice — small, deliberate, repeatable.`,
  (t) => `Nobody is coming to hand you "${t}". You build it in silence, one decision at a time.`,
  (t) => `Protect your "${t}" like an asset. The moment you guard it, everything downstream gets easier.`,
  (t) => `"${t}" looks boring on day one. On day one hundred it looks like a superpower.`,
  (t) => `Cut one thing that drains your "${t}" today. Subtraction is the fastest form of progress.`,
];

function fallbackScriptFor(brand) {
  const niche = String(brand?.niche || 'timeless wisdom and self-mastery');
  const themes = (brand?.tags || []).slice(0, 5);
  for (const t of niche.split(/[,&]/).map((x) => x.trim()).filter((x) => x.length > 3)) {
    if (themes.length >= 5) break;
    if (!themes.includes(t)) themes.push(t);
  }
  const spare = ['discipline', 'focus', 'patience', 'purpose', 'consistency'];
  while (themes.length < 5) themes.push(spare[themes.length]);
  return {
    hook: `5 principles of ${niche.split(/[,&]/)[0].trim().toLowerCase()} that separate you from 99% of people.`,
    points: themes.map((t, i) => ({ title: String(t).toUpperCase().slice(0, 36), line: FALLBACK_LINE_TEMPLATES[i % FALLBACK_LINE_TEMPLATES.length](t) })),
    closing: 'Which one do you live by? Comment the number.',
    thumbHeadline: '5 PRINCIPLES THAT SEPARATE YOU FROM 99%',
  };
}

// ---------------------------------------------------------------------------
// #104 Task 6 — the script brain routes through the capability registry
// (lib/ai-adapter.mjs). The hand-coded provider chains (doc: gemini → groq →
// cloudflare; shorts: gemini → groq → cerebras → mistral → hf) are GONE per
// AC-P2-10: provider ORDER and FALLBACK now belong to routeAndCall('script-gen')
// — channel routes → workspace default → catalog baseline. What stays
// caller-owned is the JSON CONTRACT (prompt + shape validation — only the
// brain knows what a usable script looks like) and the escalation-retry walk
// (the retired per-provider "reply with raw JSON ONLY" retries, now
// chain-wide). Two seams preserve the retired chains' semantics across the
// swap:
//   - scriptGenRouting(): hf is FILTERED at the selection seam (dead paid
//     lane — zero free credits, Task 1 review carry-forward) and openai is
//     only ever reachable via an EXPLICIT route (a paid lane must never enter
//     the zero-config baseline);
//   - scriptShapeGate(): a provider reply that parses but fails the brain's
//     shape check is surfaced to the adapter as unusable content, so
//     fail-continue still walks to the next provider (the retired chains'
//     bad-shape fall-through).
// ---------------------------------------------------------------------------

// Shared loose parse (deepdive's old parseLoose): tolerates code fences and
// prose around the JSON object. Throws when no JSON object is present.
export function parseScriptJson(content) {
  const t = String(content || '').replace(/```json|```/g, '').trim();
  return JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
}

// Dead paid lane — never routed, never a fallback candidate (research
// 2026-10-28: HF free tier ships zero monthly credits; Llama-3.1-8B was the
// known long-JSON truncator).
export const SCRIPT_GEN_DEAD_LANES = ['hf'];
// Paid lanes excluded from the IMPLICIT baseline only: with zero routes
// configured the brain stays on today's free behavior; an explicit route
// (user story 10's slot-0 UI action) reaches openai's adapter-pinned chat lane.
export const SCRIPT_GEN_BASELINE_PAID = ['openai'];

export function filterScriptGenRoutes(routes) {
  return (Array.isArray(routes) ? routes : []).filter((r) => r && !SCRIPT_GEN_DEAD_LANES.includes(r.providerId));
}

export function baselineScriptGenRoutes() {
  return capabilityProviders('script-gen')
    .filter((id) => !SCRIPT_GEN_DEAD_LANES.includes(id) && !SCRIPT_GEN_BASELINE_PAID.includes(id))
    .map((providerId, i) => ({ providerId, priority: i + 1, source: 'baseline' }));
}

// Routing wrapper passed to routeAndCall as injected.routing: delegates to the
// real Task-3 routing (lazy — importing this module never touches the DB),
// filters the dead lanes, and substitutes the FILTERED baseline whenever
// routing is unavailable or empty (otherwise routeAndCall would build its own
// UNfiltered baseline). Non-script-gen capabilities delegate verbatim and
// return [] on failure — routeAndCall's own baseline is correct for those.
export function scriptGenRouting(realRouting = null) {
  return {
    async resolveCapability(capability, channelId) {
      if (capability !== 'script-gen') {
        if (!realRouting) return [];
        try { return await realRouting.resolveCapability(capability, channelId); } catch { return []; }
      }
      let routes = [];
      try {
        if (!realRouting) {
          const { getProviderRouting } = await import('./studio/lib/provider-routing.js');
          realRouting = await getProviderRouting();
        }
        routes = await realRouting.resolveCapability(capability, channelId);
      } catch (e) {
        console.log(`[script-brain] routing unavailable — filtered baseline (${String(e?.message || e).slice(0, 80)})`);
        routes = [];
      }
      const filtered = filterScriptGenRoutes(routes);
      return filtered.length > 0 ? filtered : baselineScriptGenRoutes();
    },
  };
}

// Mirror of the adapter's content extraction (callGemini reads
// candidates[0].content.parts[0].text; the one OpenAI-compatible client reads
// choices[0].message.content) so the gate inspects exactly what the adapter
// will return. Returns null for non-JSON bodies — those pass through and the
// adapter classifies parse_error itself.
export function extractScriptText(url, text) {
  let j;
  try { j = JSON.parse(text); } catch { return null; }
  if (String(url).includes('generativelanguage.googleapis.com')) {
    return j?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }
  return j?.choices?.[0]?.message?.content || '';
}

// Fetch wrapper: a usable reply passes through byte-identical; a reply whose
// content fails the brain's shape check is rebuilt with an EMPTY body at the
// same status, which the adapter reads as parse_error and fail-continues to
// the next provider (no doomed retries, no lost fallback).
export function scriptShapeGate(fetchImpl, isUsableContent) {
  const rebuild = (text, res) => {
    try {
      return new Response(text, { status: res.status || 200, statusText: res.statusText || '', headers: res.headers || undefined });
    } catch { return res; }
  };
  const usable = (content) => {
    try { return isUsableContent(content); } catch { return false; } // a throwing validator = unusable
  };
  return async (url, init) => {
    const res = await fetchImpl(url, init);
    if (!res || !res.ok) return res;
    const text = await res.text();
    const extracted = extractScriptText(url, text);
    if (extracted === null || usable(extracted)) return rebuild(text, res);
    return rebuild('', res);
  };
}

// Adapter error classes worth an escalation walk: the provider RESPONDED but
// the payload was unusable, so the raw-JSON-only suffix can help. HTTP/network
// failures never re-walk (outage economics preserved: one walk, fail fast).
const SHAPE_RETRY_CLASSES = new Set(['parse_error', 'empty_response']);

/**
 * One script-brain request over the capability registry. Walks routeAndCall
 * up to maxAttempts times (attempt n>1 appends `suffix` to the prompt chain-
 * wide — the retired per-provider escalation retries). The shape gate keeps
 * bad-shape replies flowing to later providers WITHIN a walk. Never throws.
 * @param {object} o { slug, jobId, prompt, isValidJson(parsed)=>bool, maxAttempts, suffix, injected }
 * @returns {Promise<{ ok: true, parsed: object, provider: string, model: string|null, attempts: object[], walk: number }
 *                   |{ ok: false, attempts: object[], error: string }>}
 */
export async function callScriptBrain({ slug = null, jobId = null, prompt, isValidJson, maxAttempts = 1, suffix = '', injected = null }) {
  const isUsableContent = (content) => {
    try { return isValidJson(parseScriptJson(content)); } catch { return false; }
  };
  const injectedAdapter = {
    routing: scriptGenRouting(injected?.realRouting || null),
    keys: injected?.keys,
    writer: injected?.writer,
    fetch: scriptShapeGate(injected?.fetch || fetch, isUsableContent),
    env: injected?.env,
  };
  let last = null;
  for (let attempt = 1; attempt <= Math.max(1, maxAttempts); attempt++) {
    const res = await routeAndCall('script-gen', {
      slug: slug || undefined,
      jobId: jobId || undefined,
      prompt: attempt > 1 ? prompt + suffix : prompt,
      injected: injectedAdapter,
    });
    last = res;
    if (res.ok) {
      let parsed = null;
      try { parsed = parseScriptJson(res.content); } catch { parsed = null; }
      if (parsed && isValidJson(parsed)) {
        return { ok: true, parsed, provider: res.usage?.provider || 'unknown', model: res.usage?.model || null, attempts: res.attempts, walk: attempt };
      }
    }
    if (!(res.attempts || []).some((a) => SHAPE_RETRY_CLASSES.has(a.error_class))) break;
  }
  return { ok: false, attempts: last?.attempts || [], error: last?.error || 'script_brain_exhausted' };
}

// The shorts JSON contract — identical check across every retired provider arm.
const validShortsScript = (p) => p?.hook && Array.isArray(p.points) && p.points.length >= 4;
// 12-09 STORY FORMAT (kit script.format 'story', first: diffday, owner go):
// one news story told in beats, no numbered points. Each beat is one spoken
// line (no title), and a short subject tag ("TAURI 2.13") rides on screen.
export const validStoryScript = (p) => Boolean(p?.hook && p?.subject && Array.isArray(p.points) && p.points.length >= 3 &&
  p.points.every((b) => typeof b?.line === 'string' && b.line.trim()) && String(p.closing || '').trim());
export function normalizeStoryScript(p, source) {
  const subject = String(p.subject || '').toUpperCase().replace(/\s+/g, ' ').trim().slice(0, 24);
  return {
    ...p,
    format: 'story',
    subject,
    points: p.points.slice(0, 4).map((b) => ({ title: '', line: String(b.line).trim() })),
    closing: String(p.closing || '').trim(),
    thumbHeadline: p.thumb_headline || subject,
    source,
  };
}

export async function generateYouTubeScript(page, forcedTheme = null, opts = {}) {
  const brand = resolveBrand(page);
  const fallback = fallbackScriptFor(brand);
  // The retired `if (!geminiKey()) return fallback` gate died with the chain
  // config: eligibility is whatever the registry resolves. With nothing
  // configured the walk below still lands on the template fallback — the
  // zero-config terminal behavior is unchanged (source 'fallback').
  // 09-30: static theme lists are gone. The caller passes a research-derived
  // topic directive; without one, the model chooses from the live trend
  // signals (or the niche itself as last resort).
  const themeLine = forcedTheme
    ? `Topic for this script (MUST be about exactly this): ${forcedTheme}`
    : page.trend
      ? `Choose the single most compelling topic for today's video yourself, derived from the viral signals below. Do NOT copy any existing title.`
      : `Choose the single most compelling, most searched topic in the niche for today's video.`;
  // 12-05 URDU SHORTS: Urdu channels get their own prompt and JSON contract
  // (Urdu script for the voice + Roman Urdu for captions/titles). English
  // channels skip this block entirely.
  if (brand.language === 'ur') {
    // history kits drop meme, map-animation and drama titles (12-05: a
    // "countryballs" cartoon seeded the first test video)
    const urVideos = (page.trend?.videos || []).filter((v) => brand.theme !== 'History' || !HISTORY_OFF_NICHE_RE.test(String(v.title || '')));
    const urTrend = urVideos.length ? `\nPopular right now in this niche (for the topic's direction only; never copy a title or its wording): ${urVideos.slice(0, 5).map((v) => `"${v.title}"`).join(' | ')}` : '';
    // Gemini only (lib/gemini-text.mjs explains why not the shared brain):
    // draft -> strict review (fix or reject) -> render. Two drafts at most.
    const models = Array.isArray(brand.scriptModels) && brand.scriptModels.length ? brand.scriptModels : DEFAULT_URDU_MODELS;
    const ask = opts.geminiJson || geminiJson; // injectable for tests
    try {
      for (let draftNo = 1; draftNo <= 2; draftNo++) {
        const draft = await ask(buildUrduShortsPrompt({ brand, themeLine, trendBlock: urTrend }), { models, accept: validUrduScript, temperature: 0.8 });
        if (!draft.ok) { console.log(`      [YT Script] Urdu draft failed: ${draft.errors.join('; ')}`); break; }
        const review = await ask(buildUrduReviewPrompt(draft.parsed), { models, accept: validUrduReview, temperature: 0.2 });
        if (!review.ok) { console.log(`      [YT Script] Urdu review unavailable: ${review.errors.join('; ')} — not publishing an unreviewed script`); break; }
        if (review.parsed.issues?.length) console.log(`      [YT Script] review (${review.parsed.verdict}): ${review.parsed.issues.join(' | ')}`);
        if (review.parsed.verdict === 'reject') { console.log(`      [YT Script] draft ${draftNo} rejected by review`); continue; }
        // the reviewer may leave out "religious" (footage choice): the draft's answer then stands
        const s = normalizeUrduScript({ religious: draft.parsed.religious, ...review.parsed.script });
        console.log(`      [YT Script] Urdu script OK (draft ${draft.model}, review ${review.model}: ${review.parsed.verdict})`);
        if (s.facts.length) console.log(`      [YT Script] facts to check: ${s.facts.join(' | ')}`);
        return { ...s, review: { verdict: review.parsed.verdict, issues: review.parsed.issues || [] }, source: `gemini:${draft.model}` };
      }
    } catch (e) {
      console.log(`      [YT Script] Urdu script failed (${String(e?.message || e).slice(0, 80)})`);
    }
    // never the English template fallback on an Urdu channel: source 'fallback'
    // makes yt-daily skip the slot
    return { ...fallback, source: 'fallback' };
  }
  const subNichesStr = Array.isArray(brand.niches) && brand.niches.length ? brand.niches.join(', ') : (brand.niche || 'self improvement');
  const styleLine = `You write viral, high-retention YouTube Shorts scripts for "${page.name || brand.label}" (Niche: ${brand.niche}).
Target content pillars: ${subNichesStr}.
Write in EASY, CLEAR, punchy English with high curiosity and immediate practical payoff. The points must deliver concrete insider-level insights that feel like real knowledge, not generic surface-level fluff.`;
  const SC = brand.script || null;
  const story = SC?.format === 'story';
  const trendVideos = page.trend?.videos
    ? (story && SC.storyKind === 'moment'
      ? page.trend.videos.filter((v) => isCleanEverstokeSeed(v?.title))
      : page.trend.videos)
    : [];
  const trendHot = (page.trend?.hotKeywords || []).filter((k) => !OFF_NICHE_TAG_RE.test(k));
  const trendBlock = page.trend && (trendVideos.length || trendHot.length)
    ? `${trendVideos.length ? `\nGOING VIRAL RIGHT NOW in this exact niche (ride this wave — align your angle and wording with what is working): ${trendVideos.slice(0, 5).map(v => `"${v.title}"`).join(' | ')}` : ''}${trendHot.length ? `\nHot search keywords to weave in naturally: ${trendHot.join(', ')}.` : ''}`
    : '';
  // RETENTION ENGINE (09-19: IC/MR/DFD sat at 35-54% avg-watched and the Shorts
  // feed buried them; QQ's 86% proves the format works when viewers stay)
  const hookRule = SC ? `\nHOOK RULES (the first 2 seconds decide the swipe — obey ALL):
• Open with a question, a shocking number, or a stake that involves "you". NEVER a definition, a greeting, a setup, or a list announcement ("here are N things..." is BANNED).
• The hook must open a loop that only closes at the end.` : '';
  // 12-09 EVERSTOKE STORY (kit script.storyKind 'moment', owner go): one real,
  // checkable moment told line by line, each line with what must be on screen
  // (lib/moment-script.mjs). Diffday's news prompt below is not touched.
  if (story && SC.storyKind === 'moment') return generateMomentScript({ page, brand, SC, themeLine, trendBlock, pillars: subNichesStr, avoidFigures: opts.avoidFigures || page.avoidFigures || [], fallback, injected: opts.injected || null, review: opts.geminiJson || null });
  const beatCount = Number(SC?.beats) || 3;
  const pacingRule = story ? `\nPACING RULES (viewers swipe away at the first weak line):
• Tell ONE story, not a list: never number anything, never say "first", "number one" or "point two".
• Exactly ${beatCount} beats, each ONE spoken line of ${SC.lineWords} words: beat 1 = what changed, beat 2 = the detail developers care about most, beat 3 = why it matters to "you" or what to do next. Each beat flows on from the one before, like a developer telling a friend the news. Zero filler, never repeat the hook.
• Closing: a short, specific question to the viewer about THIS story (≤12 words) that makes them comment. NEVER a summary and never "follow for more".` : SC ? `\nPACING RULES (viewers swipe away at the first weak line):
• Exactly ${SC.points} points. Each point line: ${SC.lineWords} words. One concrete idea per line, opened with the payoff itself — zero filler, zero transitions, no repeating an earlier point.
• Closing: a punchline, challenge, or mic-drop line (≤10 words) that makes the viewer rewatch or comment. NEVER a summary and never "follow for more".` : '';
  // 12-09 (kit script.digitNumbers, first: diffday): numbers stay digits in
  // the script; the renderer makes them speakable (speakableNumbers)
  const numbersRule = SC?.digitNumbers ? `\nNUMBERS: write every number, version, percentage and amount in DIGITS exactly as the story gives it (e.g. "GTK 0.19", "Rust 1.92", "45%", "3x faster"). NEVER spell a number out in words ("zero-point-nineteen", "forty-five percent" are BANNED).` : '';
  // 2026-11-23 TITLE QUALITY: generic "Do This Daily" titles consistently got
  // 13-53 views while character-anchored titles ("Marcus Aurelius' Rule…",
  // "Samurai Discipline Code") hit 500-1100 views. The prompt now explicitly
  // bans generic openers and requires a named authority or concept anchor.
  // 12-08 (first: diffday): a kit with script.titleRules replaces the stoic
  // title block below with its own rules; kits without it are unchanged.
  const titleRule = SC && SC.titleRules ? `\nthumb_headline MUST use this proven ${SC.titleStyle} pattern: ${SC.titleExamples}. Max 8 words.
TITLE RULES (critical for algorithm reach — obey ALL):
${SC.titleRules}` : SC ? `\nthumb_headline MUST use this proven ${SC.titleStyle} pattern: ${SC.titleExamples}. Max 8 words.
TITLE RULES (critical for algorithm reach — obey ALL):
• The title MUST anchor on a specific character, philosophy, or concept (Marcus Aurelius, Samurai, Seneca, Epictetus, Bushido, Stoic, Spartan, etc.) — NEVER a generic command.
• BANNED generic title openers: "Do This", "Do That", "Rise Every Morning", "Try This Daily", "Do This Daily", "Every Morning". These patterns consistently get buried by the algorithm.
• The title must attack a deep emotional pain point (failure, weakness, laziness, addiction, self-doubt) — NOT describe a chore or routine.
• VARY THE SHAPE: never reuse the structure of a recent title (e.g. a run of "Marcus' Code", "Marcus' Cure", "Marcus' Reboot"). Rotate between a question, a why/how line, a bold claim, a number, and a named figure.
• Good: "Why Discipline Beats Motivation", "What Seneca Did When He Felt Lazy", "The Hardest Thing Is Starting", "Can You Train Yourself To Wake Early?"
• Bad: "Do This Every Morning", "Do This Daily — No Excuses", "Rise Every Morning"` : '';
  const structureLine = story
    ? `Structure: hook (≤12 words: the news itself, as a stake for "you"), ${beatCount} story beats (each ${SC.lineWords} words), closing question (≤12 words). Target: ~${SC.targetSeconds} seconds spoken.`
    : SC
    ?`Structure: hook (≤10 words), ${SC.points} numbered points (each line ${SC.lineWords} words), closing (≤10 words). Target: ~${SC.targetSeconds} seconds spoken.`
    : 'Structure: a curiosity-gap hook, 5 numbered points, a memorable closing line.';
  const prompt = `${styleLine}
Write in EASY, CLEAR, punchy English.
${themeLine}${trendBlock}${hookRule}${pacingRule}${numbersRule}${titleRule}
${structureLine}
Return ONLY valid JSON:
${story
    ? `{"hook":"<=12 words","thumb_headline":"<=6 word ALL CAPS thumbnail headline","subject":"1-3 word ALL CAPS on-screen tag naming the product or company (with the version if the story has one), e.g. TAURI 2.13","points":[${Array.from({ length: beatCount }, () => '{"line":"one spoken sentence"}').join(',')}],"closing":"<=12 word question"}`
    : '{"hook":"<=12 words","thumb_headline":"<=6 word ALL CAPS thumbnail headline","points":[{"title":"2-5 word ALL CAPS title","line":"1-2 short sentences"},{"title":"...","line":"..."},{"title":"...","line":"..."},{"title":"...","line":"..."}],"closing":"<=12 words"}'}`;
  try {
    const slug = page?.ytSlug || page?.slug || page?.id || null;
    const res = await callScriptBrain({
      slug,
      jobId: `ytscript:${slug || 'unknown'}:${new Date().toISOString().slice(0, 10)}`,
      prompt,
      isValidJson: story ? validStoryScript : validShortsScript,
      // the retired HF second-try escalation, now chain-wide (walk 2 appends
      // the suffix to whichever providers are routed)
      maxAttempts: 2,
      suffix: '\nIMPORTANT: reply with the raw JSON object ONLY, no other text.',
      injected: opts.injected || null, // real path: registry routing + vault keys + usage ledger
    });
    if (res.ok) {
      console.log(`      [YT Script] ${res.provider} script OK${res.walk > 1 ? ` (attempt ${res.walk})` : ''}`);
      if (story) return normalizeStoryScript(res.parsed, res.provider);
      return { ...res.parsed, points: res.parsed.points.slice(0, 5), closing: res.parsed.closing || '', thumbHeadline: res.parsed.thumb_headline || `${res.parsed.points.length} RULES`, source: res.provider };
    }
  } catch (e) {
    console.log(`      [YT Script] script brain failed (${String(e?.message || e).slice(0, 80)}) — template fallback`);
  }
  return { ...fallback, source: 'fallback' };
}

// Everstoke's fact check (12-10, owner go): Gemini models in turn, so one
// model that is busy (503) or out of quota just hands over to the next.
export const MOMENT_REVIEW_MODELS = [...DEFAULT_URDU_MODELS, 'gemini-flash-lite-latest'];

async function generateMomentScript({ page, brand, SC, themeLine, trendBlock, pillars, avoidFigures = [], fallback, injected, review: reviewImpl }) {
  const prompt = buildMomentStoryPrompt({ label: page.name || brand.label, niche: brand.niche, pillars, themeLine, trendBlock, avoidFigures, SC });
  const slug = page?.ytSlug || page?.slug || page?.id || null;
  const ask = reviewImpl || geminiJson; // injectable for tests
  // draft (shared script brain) -> strict Gemini fact check (ok / fixed / reject); two drafts at most
  for (let draftNo = 1; draftNo <= 2; draftNo++) {
    let lastProblems = [];
    let res;
    try {
      res = await callScriptBrain({
        slug,
        jobId: `ytscript:${slug || 'unknown'}:${new Date().toISOString().slice(0, 10)}${draftNo > 1 ? `:d${draftNo}` : ''}`,
        prompt,
        isValidJson: (p) => {
          const problems = momentScriptProblems(p, SC);
          if (problems.length) lastProblems = problems;
          return problems.length === 0;
        },
        maxAttempts: 2,
        suffix: '\nIMPORTANT: reply with the raw JSON object ONLY, no other text.',
        injected,
      });
    } catch (e) {
      console.log(`      [YT Script] story script failed (${String(e?.message || e).slice(0, 80)})`);
      break;
    }
    if (!res?.ok) {
      console.log(`      [YT Script] no usable story script${lastProblems.length ? ` (last reply: ${lastProblems.slice(0, 4).join('; ')})` : ''}`);
      break;
    }
    const draft = normalizeMomentScript(res.parsed, res.provider);
    console.log(`      [YT Script] ${res.provider} story draft ${draftNo}${res.walk > 1 ? ` (attempt ${res.walk})` : ''}: ${draft.figure || draft.subject} — ${draft.moment}`);
    let rv;
    try {
      rv = await ask(buildMomentReviewPrompt(res.parsed, SC), { models: MOMENT_REVIEW_MODELS, accept: (r) => momentReviewProblems(r, SC).length === 0, temperature: 0.2 });
    } catch (e) {
      rv = { ok: false, errors: [String(e?.message || e).slice(0, 80)] };
    }
    if (!rv?.ok) {
      // never lose a day: an unreviewed draft is used, and the log says so
      console.log(`      [YT Script] fact check unavailable (${(rv?.errors || []).join('; ').slice(0, 200)}) — using the UNREVIEWED draft`);
      console.log(`      [YT Script] facts to check: ${draft.facts.join(' | ')}`);
      return { ...draft, review: { verdict: 'unavailable', issues: [] } };
    }
    const { verdict, issues = [] } = rv.parsed;
    if (issues.length) console.log(`      [YT Script] fact check (${verdict}, ${rv.model}): ${issues.join(' | ')}`);
    if (verdict === 'reject') { console.log(`      [YT Script] draft ${draftNo} rejected by the fact check`); continue; }
    const s = verdict === 'fixed' ? normalizeMomentScript(rv.parsed.script, res.provider) : draft;
    console.log(`      [YT Script] story script OK (draft ${res.provider}, fact check ${rv.model}: ${verdict}): ${s.figure || s.subject} — ${s.moment}`);
    console.log(`      [YT Script] facts to check: ${s.facts.join(' | ')}`);
    return { ...s, review: { verdict, issues } };
  }
  return { ...fallback, source: 'fallback' };
}

/**
 * Which footage a Short's shots come from (12-09; pure, unit-tested):
 *   'per-line' kit brollMode 'per-line' (everstoke): one matching clip per line
 *   'library'  history kits (ankahi-tareekh): the vetted clip library first
 *   'brand'    kit brollMode 'brand' (diffday): the kit's own footage list
 *   'scenery'  everything else: topic-matched opening + scenery shots
 */
export function shortsFootageMode(brand) {
  if (brand?.brollMode === 'per-line' && brand?.language !== 'ur') return 'per-line';
  if (brand?.brollMode === 'motion' && brand?.language !== 'ur') return 'motion';
  if (brand?.brollMode === 'history' && brand?.language === 'ur') return 'history';
  if (brand?.theme === 'History') return 'library';
  if (brand?.brollMode === 'brand') return 'brand';
  return 'scenery';
}

/**
 * Build the SVG overlay for a YouTube Short section card.
 * Progressively scales down font size on longer hooks so the final punchline word is never sliced off.
 */
export function buildSectionCardSvg(accent, section = {}, handle, kwShort) {
  const anchor = 'text-anchor="middle" x="540"';
  const els = [];
  if (section.kicker) {
    els.push(`<text ${anchor} y="330" font-family="'Oswald', 'Arial Narrow', sans-serif" font-weight="600" font-size="38" letter-spacing="6" fill="${accent}">${escapeXml(section.kicker)}</text>`);
  }
  const upper = String(section.big || '').toUpperCase();
  const maxLines = section.num ? 3 : 4;
  let bigLines = wrapTextToLines(upper, 14);
  let bSize = bigLines.some((l) => l.length > 11) ? 76 : 96;
  if (bigLines.length > maxLines) {
    const wide = wrapTextToLines(upper, 17);
    if (wide.length <= maxLines) {
      bigLines = wide;
      bSize = 68;
    } else {
      bigLines = wrapTextToLines(upper, 20).slice(0, maxLines + 1);
      bSize = 58;
    }
  }
  // 2026-11-03 rebalance + 2026-11-27 overflow guard: block sits centered and
  // clears the ASS caption band (y≈1260) even on 5-line hooks.
  let y = section.num ? 740 : (section.kicker ? (bigLines.length > 4 ? 580 : 640) : 560);
  if (section.num) {
    els.push(`<text ${anchor} y="520" font-family="'Anton', 'Impact', 'Arial Black', sans-serif" font-size="200" fill="${accent}">${escapeXml(section.num)}</text>`);
  }
  const strokeW = section.accentLastLine ? 11 : 8;
  bigLines.forEach((l, i) => {
    const fill = section.accentLastLine && bigLines.length >= 2 && i === bigLines.length - 1 ? accent : '#FFFFFF';
    els.push(`<text ${anchor} y="${y + i * (bSize + 12)}" font-family="'Anton', 'Impact', 'Arial Black', sans-serif" font-size="${bSize}" fill="${fill}" stroke="#000000" stroke-width="${strokeW}" stroke-linejoin="round" paint-order="stroke">${escapeXml(l)}</text>`);
  });
  y += bigLines.length * (bSize + 12) + (bigLines.length ? 70 : 0);
  if (section.sub) {
    const subLines = wrapTextToLines(section.sub, 30).slice(0, 4);
    subLines.forEach((l, i) => els.push(
      `<text ${anchor} y="${y + i * 64}" font-family="'Oswald', 'Arial Narrow', sans-serif" font-size="46" fill="#E8E8E8">${escapeXml(l)}</text>`));
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
  <defs><style>${EMBEDDED_FONTS_CSS}</style></defs>
  ${els.join('\n  ')}
</svg>`;
}

async function renderSectionCard(pageId, accent, section, handle, kwShort) {
  const svg = buildSectionCardSvg(accent, section, handle, kwShort);
  const file = `${POOL_DIR}/yt-script-card-${Math.random().toString(36).slice(2, 7)}.png`;
  await sharp(Buffer.from(svg)).png().toFile(file);
  return file;
}

function runFfmpeg(args, opts = {}) {
  try {
    return execFileSync(FF, args, { stdio: ['ignore', 'ignore', 'pipe'], ...opts });
  } catch (e) {
    const stderr = e.stderr ? String(e.stderr).trim().split('\n').slice(-12).join(' | ') : '';
    if (stderr) console.error(`[ffmpeg] stderr: ${stderr}`);
    throw new Error(stderr ? `${e.message}\n${stderr}` : e.message);
  }
}

/**
 * Build the per-section FFmpeg filtergraph, normalizing aspect ratio, SAR 1:1,
 * 30fps CFR, yuv420p, and audio timing so heterogeneous clips concatenate cleanly.
 */
// cut (12-09, per-line footage): hard cuts, no fade from black on the first
// frame and no dip to black at the end of each ~3 s shot. Off = unchanged.
export function buildShortSegmentFilter({ index, dur, assFile = null, cut = false, scrim = true, zoomHook = false, noFadeIn = false, capOverlay = false, capY = 1060 }) {
  // min(iw,ih*9/16) handles both landscape and narrow/portrait clips; setsar=1 +
  // fps=30 + format=yuv420p prevent SAR/timebase mismatches in concat when sections
  // use different source clips (yuv420p odd-width crop rounds 1215->1214 and shifts SAR).
  const frame = `[0:v]crop='min(iw,ih*9/16)':'min(ih,iw*16/9)',` +
    (zoomHook && index === 0
      ? `fps=30,scale=1620:2880,zoompan=z='min(1+0.0009*on,1.12)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1080x1920:fps=30,`
      : `scale=1080:1920,`);
  const grade = scrim ? `,eq=saturation=1.04:contrast=1.06` : '';
  const overlayBg = scrim
    ? `[1:v]scale=1080:1920,setsar=1[sc];[bv][sc]overlay=0:0[base];[base][3:v]overlay=0:0[ov]`
    : `[bv][3:v]overlay=0:0[ov]`;
  const chain = frame + `setsar=1,setpts=PTS-STARTPTS,format=yuv420p${grade}` +
    (cut ? '' : (index === 0 && !noFadeIn ? `,fade=t=in:st=0:d=0.4` : ``) + `,fade=t=out:st=${Math.max(0, dur - 0.35).toFixed(1)}:d=0.35`) + `[bv];` +
    overlayBg;
  if (assFile && capOverlay) {
    return chain + `;[ov]ass=${assFile}:fontsdir=image-tools/fonts[va];[va][4:v]overlay=0:${capY}:format=auto:eof_action=pass,fps=fps=30:round=near,setsar=1,format=yuv420p[v];[2:a]apad,atrim=0:${dur},asetpts=PTS-STARTPTS[a]`;
  }
  if (assFile) {
    return chain + `;[ov]ass=${assFile}:fontsdir=image-tools/fonts,fps=fps=30:round=near,setsar=1,format=yuv420p[v];[2:a]apad,atrim=0:${dur},asetpts=PTS-STARTPTS[a]`;
  }
  if (capOverlay) {
    return chain + `;[ov][4:v]overlay=0:${capY}:format=auto:eof_action=pass,fps=fps=30:round=near,setsar=1,format=yuv420p[v];[2:a]apad,atrim=0:${dur},asetpts=PTS-STARTPTS[a]`;
  }
  return chain + `;[ov]fps=fps=30:round=near,setsar=1,format=yuv420p[v];anullsrc=r=44100:cl=stereo,atrim=0:${dur}[a]`;
}

/**
 * Build the Short concatenation + music-bed filtergraph with belt-and-suspenders
 * stream normalization before concat.
 */
export function buildShortConcatFilter({ segmentCount, total, musicVolume = 0.13, duck = false, musicFadeIn = 0, musicFadeOut = 1.2, hasSfx = false }) {
  const normInputs = Array.from({ length: segmentCount }, (_, i) =>
    `[${i}:v]setsar=1,fps=fps=30:round=near,setpts=PTS-STARTPTS,format=yuv420p[sv${i}];` +
    `[${i}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[sa${i}];`
  ).join('');
  const concatStreams = Array.from({ length: segmentCount }, (_, i) => `[sv${i}][sa${i}]`).join('');
  const vol = Number(musicVolume) > 0 && Number(musicVolume) <= 1 ? Number(musicVolume) : 0.13;
  const fadeInDur = Number.isFinite(Number(musicFadeIn)) && Number(musicFadeIn) > 0
    ? Math.min(Number(musicFadeIn), Math.max(0, total / 2))
    : 0;
  const fadeIn = fadeInDur > 0 ? `afade=t=in:st=0:d=${fadeInDur < 0.2 ? fadeInDur.toFixed(2) : fadeInDur.toFixed(1)},` : '';
  const fadeDur = Number.isFinite(Number(musicFadeOut)) && Number(musicFadeOut) >= 0 ? Number(musicFadeOut) : 1.2;
  const fade = fadeDur > 0
    ? `atrim=0:${total},afade=t=out:st=${Math.max(0, total - fadeDur).toFixed(fadeDur < 0.2 ? 2 : 1)}:d=${fadeDur < 0.2 ? fadeDur.toFixed(2) : fadeDur.toFixed(1)}`
    : `atrim=0:${total}`;
  const sfxFilter = hasSfx
    ? `;[${segmentCount + 1}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${total},asetpts=PTS-STARTPTS[asfx]`
    : '';
  const mixInputs = hasSfx ? '[acg][am][asfx]' : '[acg][am]';
  const mixCount = hasSfx ? 3 : 2;
  // 12-05 DUCKING (kit musicDucking, owner: "the music must not be louder than
  // the narration"). The voice drives a sidechain compressor on the music, so
  // the bed drops ~6-8 dB while the narrator speaks and comes back in the
  // pauses; a gentle dip around 2.5 kHz keeps the music out of the speech band
  // (the second test's brass track masked the voice there although it was
  // 12 dB quieter overall). Each track is first brought to one loudness
  // (-16 LUFS; the approved tracks measured up to ~9 dB apart), so the bed
  // volume means the same level whatever track is picked.
  // Off = the original mix, byte for byte.
  if (duck) {
    return `${normInputs}${concatStreams}concat=n=${segmentCount}:v=1:a=1[vc][ac];` +
      `[vc]format=yuv420p[v];[${segmentCount}:a]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${vol},equalizer=f=2500:t=q:w=1.2:g=-4,${fadeIn}${fade}[am0];` +
      `[ac]volume=1.414,asplit=2[acg][sc];[am0][sc]sidechaincompress=threshold=0.05:ratio=3:attack=15:release=350[am]${sfxFilter};` +
      `${mixInputs}amix=inputs=${mixCount}:duration=first:normalize=0[aout]`;
  }
  // 2026-11-27: mono TTS upmixed via -ac 2 loses -3.01 dB under FFmpeg pan law;
  // restore +3 dB (1.414x) on [ac] so narration matches pre-stereo -21 dB loudness.
  return `${normInputs}${concatStreams}concat=n=${segmentCount}:v=1:a=1[vc][ac];` +
    `[vc]format=yuv420p[v];[${segmentCount}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${vol},${fadeIn}${fade}[am]${sfxFilter};` +
    `[ac]volume=1.414[acg];${mixInputs}amix=inputs=${mixCount}:duration=first:normalize=0[aout]`;
}

// Per-line footage (12-09, kit brollMode 'per-line'): how long a line's
// section lasts. Tighter than the classic layout (no 3.5 s minimum, 0.45 s
// after the last word instead of 0.8 s): a new picture every 2-4 s.
export function perLineDuration(narration, { tail = 0.45, min = 1.8 } = {}) {
  if (narration?.duration) return Math.min(20, Math.ceil(narration.duration * 10) / 10);
  const lastW = narration?.words?.[narration.words.length - 1];
  return lastW ? Math.max(min, Math.min(20, Math.round((lastW.s + lastW.d + tail) * 10) / 10)) : 3;
}

// One 9:16 file per line from its one or two clips, each at the crop and start
// the AI chose; the last part runs 0.8 s long so the section never loops it.
function cutLineShot(parts, dur, out) {
  try {
    return cutLineShotFile(parts, dur, out);
  } catch (e) {
    // never lose a day over one shot: play its first clip uncut (centre crop)
    console.log(`  [broll] cutting ${path.basename(out)} failed (${String(e?.message || e).slice(0, 80)}) — first clip used as it is`);
    return { file: parts[0].file, start: Number(parts[0].start) || 0, duration: parts[0].duration || dur + 0.8 };
  }
}
function cutLineShotFile(parts, dur, out) {
  const args = ['-y'];
  const chains = [];
  let used = 0;
  parts.forEach((p, k) => {
    const last = k === parts.length - 1;
    const len = Math.round((last ? Math.max(0.5, dur - used) + 0.8 : p.seconds) * 100) / 100;
    used += p.seconds;
    args.push('-ss', Math.max(0, Number(p.start) || 0).toFixed(2), '-t', (len + 1).toFixed(2), '-i', p.file);
    chains.push(`[${k}:v]${cropFilter(p.focusX)},scale=1080:1920,setsar=1,fps=30,format=yuv420p,tpad=stop_mode=clone:stop_duration=${len},trim=duration=${len},setpts=PTS-STARTPTS[v${k}]`);
  });
  const filter = `${chains.join(';')};${parts.map((_, k) => `[v${k}]`).join('')}concat=n=${parts.length}:v=1:a=0[v]`;
  runFfmpeg([...args, '-filter_complex', filter, '-map', '[v]', '-an', '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', out]);
  return { file: path.resolve(out), duration: Math.round((dur + 0.8) * 100) / 100 };
}

async function perLineShots({ page, brand, script, sections, voices, durs, buildDir }) {
  const pics = momentLines(script);
  const aligned = pics.length === sections.length;
  const lines = sections.map((sec, i) => ({
    text: sec.text,
    visual: (aligned && pics[i].visual) || sec.text,
    queries: (aligned && pics[i].queries) || [],
    seconds: durs[i],
    split: splitPoint(voices[i]?.words, durs[i]),
  }));
  const narration = lines.map((l) => l.text).join(' ');
  const budget = { vision: 0, max: MAX_VISION_CALLS, requests: 0, text: 0 };
  const askVision = makeAskVision({ geminiJson, models: LINE_VISION_MODELS, budget });
  const askText = (prompt) => askQueryModel(prompt, (o) => Array.isArray(o?.queries) && o.queries.some((q) => typeof q === 'string' && q.trim()));
  const download = async (hit) => ensureClipFile(hit, hit._query || 'per-line', pickFile(hit).url);
  const deps = await makeLineDeps({ budget, askVision, askText, download, fontsCss: EMBEDDED_FONTS_CSS });
  // clips used by earlier Shorts are not offered again
  const taken = new Set(loadUsed().map(String));
  // never lose a day: no clip scored high enough -> today's scenery-pool clip
  // for that line (the opening keeps the old topic-matched search)
  const fallback = async (i, takenNow) => {
    return i === 0
      ? getTopicClip(page, { headline: script.thumbHeadline, insight_body: script.hook }, 15, [...takenNow], {})
      : getTopicClip(page, { headline: script.thumbHeadline, insight_body: brand.niche }, 15, [...takenNow], { preferBrandQuery: true, strictTone: true });
  };
  console.log(`  [broll] per-line footage: ${lines.length} lines (${lines.filter((l) => l.split).length} take two clips), at most ${budget.max} vision calls`);
  const { shots, stats } = await collectLineFootage({ lines, script: narration, deps, fallback, taken, budget });
  const files = shots.map((parts, i) => cutLineShot(parts, durs[i], `${buildDir}/shot-${i}.mp4`));

  // final review (the other channel's finished-video check, done on the shots
  // before rendering): one look at a frame of every line; a flagged line gets
  // one more pick, never a clip already looked at
  const reviewed = [];
  if (budget.vision < budget.max) {
    const frames = files.map((f) => { try { return frameAt(f.file, Math.max(0.3, (f.duration - 0.8) / 2), 360); } catch { return null; } });
    if (frames.every(Boolean)) {
      budget.vision++;
      const reply = await askVision(reviewPrompt(lines), frames);
      const flagged = parseProblems(reply, lines.length);
      if (!reply) console.log('  [broll] review: unavailable (no answer from the vision models) — shots kept as picked');
      else if (!flagged.size) console.log('  [broll] review: every line\'s picture fits its words');
      for (const [i, why] of [...flagged].sort(([a], [b]) => a - b).slice(0, 3)) {
        console.log(`  [broll] review: line ${i + 1} "${lines[i].text.slice(0, 50)}" — ${why}`);
        reviewed.push({ line: i + 1, problem: why });
        if (budget.vision >= budget.max) { console.log('  [broll] review: no vision calls left — kept'); continue; }
        let changed = false;
        const parts = [];
        for (const [k, old] of shots[i].entries()) {
          const r = await findLineClip(lines[i], { isHook: i === 0 && k === 0, seconds: old.seconds + 0.4, script: narration, taken, budget, deps, log: (m) => console.log(`  [broll] line ${i + 1}: ${m}`) })
            .catch((e) => ({ status: 'none', why: String(e?.message || e) }));
          if (r.status === 'match' || (r.status === 'spare' && old.status !== 'match' && (old.score ?? 0) < r.score)) {
            parts.push({ file: r.file, start: r.start, seconds: old.seconds, duration: r.duration, focusX: r.focusX, id: r.id, status: r.status, score: r.score, shows: r.shows, query: r.query });
            changed = true;
          } else parts.push(old);
        }
        if (changed) {
          shots[i] = parts;
          files[i] = cutLineShot(parts, durs[i], `${buildDir}/shot-${i}.mp4`);
          console.log(`  [broll] review: line ${i + 1} re-picked -> ${parts.map((p) => `[${p.score ?? '-'}/10] ${p.shows}`).join(' + ')}`);
        } else console.log(`  [broll] review: line ${i + 1} — no better clip found, kept`);
      }
    }
  }
  for (const k of Object.keys(stats)) stats[k] = 0; // count the final shots (after the review's re-picks)
  for (const p of shots.flat()) stats[p.status] = (stats[p.status] || 0) + 1;
  const ids = shots.flat().map((p) => p.id).filter((id) => id !== undefined && id !== null && id !== 'local-pool');
  try { markClipsUsed(ids); } catch (e) { console.log(`  [broll] used clips not saved: ${String(e?.message || e).slice(0, 60)}`); }
  console.log(`  [broll] per-line summary: ${stats.match} matched, ${stats.spare} best-at-6+, ${stats.fallback} scenery fallback, ${stats.kept} kept previous shot, ${stats.borrowed || 0} opening borrowed; ` +
    `vision calls ${budget.vision} (${budget.requests} requests), new searches asked ${budget.text}${budget.down ? ` — ${budget.down}` : ''}`);
  let at = 0;
  const report = lines.map((l, i) => {
    const row = { line: i + 1, text: l.text, visual: l.visual, start: Math.round(at * 10) / 10, seconds: durs[i], clips: shots[i].map((p) => ({ id: p.id, status: p.status, score: p.score, shows: p.shows, query: p.query })) };
    at += durs[i];
    return row;
  });
  const out = files.map((f, i) => ({ file: f.file, start: f.start || 0, duration: f.duration, id: shots[i][0]?.id, query: shots[i][0]?.query || '' }));
  out.report = { lines: report, stats, review: reviewed, visionCalls: budget.vision, requests: budget.requests, queryRewrites: budget.text };
  return out;
}

/**
 * Build the ordered render sections (hook, body beats/points, closing) for a Short.
 * Pure helper so tests verify per-channel overlay behavior without running ffmpeg.
 */
export function buildShortSections(script, brand = {}) {
  const isUrdu = brand.language === 'ur' && script.language === 'ur';
  const urduCaps = isUrdu && brand.captions !== 'roman';
  const kick = brand.cardKickers || {};
  const cleanCards = brand.cleanCards === true;
  const storyClosingKicker = brand.cardKickers?.closing !== undefined
    ? brand.cardKickers.closing
    : cleanCards
      ? (script.subject || '')
      : (script.storyKind === 'moment' ? 'REMEMBER THIS' : 'YOUR TAKE?');
  if (isUrdu) {
    const frame0Hook = brand.frame0Hook === true;
    const hookKicker = kick.hook !== undefined ? kick.hook : 'AAKHIR TAK DEKHEIN';
    const hookKickerUr = kick.hookUr !== undefined ? kick.hookUr : 'آخر تک دیکھیں';
    const hookUrBig = frame0Hook ? (script.hookUr || script.screenHookUr || '') : (script.screenHookUr || '');
    return [
      { text: script.hookUr, cap: urduCaps ? script.hookUr : script.hook, kicker: hookKicker, big: script.hook,
        yearDigits: urduCaps ? script.hook : undefined,
        hideCaptions: frame0Hook && urduCaps && Boolean(hookUrBig),
        noPopFade: frame0Hook,
        ur: urduCaps ? { kicker: hookKickerUr, big: hookUrBig, ...(frame0Hook ? { multiline: true } : {}) } : null },
      ...(script.points || []).map((p) => ({ text: p.ur, cap: urduCaps ? p.ur : p.line, big: p.title,
        yearDigits: urduCaps ? p.line : undefined,
        ur: urduCaps && p.titleUr ? { big: p.titleUr } : null })),
      { text: script.closingUr, cap: urduCaps ? script.closingUr : script.closing,
        kicker: kick.closing !== undefined ? kick.closing : 'SOCHIYE', big: script.closing,
        yearDigits: urduCaps ? script.closing : undefined,
        ur: urduCaps ? { kicker: kick.closingUr !== undefined ? kick.closingUr : 'سوچیے', big: '' } : null },
    ].filter((s) => s.text);
  }
  if (script.format === 'story') {
    const showHookCard = brand.hookCard === true || !cleanCards;
    const hookBig = showHookCard ? (script.cardHeadline || script.thumbHeadline || '') : '';
    const hideHookCaps = brand.hideHookCaptions === true && Boolean(hookBig);
    return [
      {
        text: script.hook,
        kicker: script.subject || '',
        big: hookBig,
        ...(hideHookCaps ? { hideCaptions: true } : {}),
        ...(brand.accentHookCard === true && hookBig ? { accentLastLine: true } : {}),
      },
      ...(script.points || []).map((p) => ({ text: p.line, kicker: script.subject || '', big: '' })),
      { text: script.closing, kicker: storyClosingKicker, big: '' },
    ].filter((s) => s.text);
  }
  return [
    { text: script.hook, kicker: 'WATCH TILL THE END', big: script.hook },
    ...(script.points || []).map((p, i) => {
      const clean = String(p.title || '').replace(/^\s*(?:\d+\s*[.)]|point\s*\d+\s*[.:)]?)\s*/i, '').trim();
      return {
        text: `${i + 1}. ${clean}. ${p.line}`,
        num: String(i + 1), big: clean,
        capSkip: `${i + 1}. ${clean}.`.split(/\s+/).filter(Boolean).length,
      };
    }),
    { text: script.closing, kicker: 'REMEMBER THIS', big: script.closing },
  ].filter((s) => s.text);
}

// opts.igVariant = { handle } (12-06): also build the Instagram cut
// (lib/ig-short.mjs) from the same voice and clips, returned as igBuffer.
// Every YouTube step below runs exactly as without it; an Instagram failure
// only logs and leaves igBuffer null (the reel then posts the YouTube file).
export async function renderYouTubeScriptShort(page, script, musicOverride = null, opts = {}) {
  const brand = resolveBrand(page);
  if (!brand) throw new Error('no YouTube config for page ' + page?.id);
  console.log(`[YouTube Script Short] ${brand.label} ("${script.thumbHeadline}", ${script.source})...`);
  // 12-05 URDU SHORTS: the voice speaks the Urdu-script line (text). Captions
  // and on-screen headings are in Urdu script too (owner, 12-05), drawn by
  // libass with the Nastaliq font; a kit with captions: 'roman' keeps the
  // first version's Roman Urdu captions and cards. Story beats, not a list:
  // no big number on the card and the title is not spoken.
  const isUrdu = brand.language === 'ur' && script.language === 'ur';
  const urduCaps = isUrdu && brand.captions !== 'roman';
  // 12-09 (diffday): caption keyword in the channel accent, numbers as digits
  // (kit cleanText: digits, hyphens and one-line cues in captions — Diffday only)
  const capStyle = {
    ...(brand.captionAccent === true && brand.accent ? { keyColor: assColor(brand.accent) } : {}),
    ...(brand.cleanText === true ? { clean: true } : {}),
  };
  const digitNumbers = !isUrdu && brand.script?.digitNumbers === true;
  const sections = buildShortSections(script, brand);

  const scrimSvg = brand.lightScrim === true
    ? `<svg width="1080" height="1920" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="rgba(8,8,10,0.38)"/><stop offset="0.40" stop-color="rgba(8,8,10,0.16)"/><stop offset="0.62" stop-color="rgba(8,8,10,0.22)"/><stop offset="1" stop-color="rgba(8,8,10,0.68)"/>
  </linearGradient></defs><rect width="1080" height="1920" fill="url(#g)"/></svg>`
    : `<svg width="1080" height="1920" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="rgba(8,8,10,0.45)"/><stop offset="0.45" stop-color="rgba(8,8,10,0.64)"/><stop offset="1" stop-color="rgba(8,8,10,0.84)"/>
  </linearGradient></defs><rect width="1080" height="1920" fill="url(#g)"/></svg>`;
  const scrimFile = `${POOL_DIR}/yt-script-scrim-${page.id}.png`;
  await sharp(Buffer.from(scrimSvg)).png().toFile(scrimFile);
  // Gemini-voice channels narrate the whole story first (one request), so a
  // voice failure stops the Short before any footage is downloaded
  // 12-09 (diffday): a kit with ttsFallbackVoice (an Edge voice) falls back to
  // it when the Gemini voice fails (daily quota, outage). Kits without it
  // (Ankahi) still stop: there a wrong voice is worse than a missing Short.
  let storyVoice = null;
  if (brand.ttsEngine === 'gemini') {
    try {
      storyVoice = await narrateGeminiStory(sections, page.id, brand);
    } catch (e) {
      if (!brand.ttsFallbackVoice) throw e;
      console.log(`      [voice] Gemini voice failed (${String(e?.message || e).slice(0, 120)}) — backup voice ${brand.ttsFallbackVoice}`);
    }
  }
  const kokoroVoice = brand.ttsEngine === 'gemini' ? '' : brand.voice;

  // 2026-11-29 FOUR CURATED SHOTS (owner go). Replaces the 11-27 two-clip
  // layout, which held each clip for about 20 seconds:
  //   1. Hook + point 1 keep the topic-matched clip — the opening that decides
  //      swipe-away, and the thumbnail frame. Unchanged.
  //   2. Points 2-4 each take a different clip from the channel's own scenery
  //      list (fetched the way the old second clip was), never a literal
  //      per-point AI search: that is where the off-mood footage came from.
  //   3. The closing continues the last shot.
  // strictTone rejects junk, holiday and crowd clips; a failed fetch keeps the
  // previous shot, so the video always renders.
  // Urdu: the stock search needs English words, so the script's own
  // broll_query leads (Roman Urdu would search badly)
  const topicPost = isUrdu && script.brollQuery
    ? { headline: script.brollQuery, insight_body: script.brollQuery }
    : { headline: script.thumbHeadline, insight_body: script.hook };
  // History kits (12-05): no people and nothing modern in any shot. The first
  // test opened on a student in a bookshop, from "ancient baghdad manuscript
  // library", and that frame also became the thumbnail.
  const timeless = brand.theme === 'History';
  const buildDir = `${POOL_DIR}/yt-script-build`;
  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.mkdirSync(buildDir, { recursive: true });
  // 12-09 PER-LINE FOOTAGE (kit brollMode 'per-line', everstoke only, owner
  // go): one matching clip per spoken line, chosen by search + AI vision check
  // (lib/line-footage.mjs). Each line's length decides its clip, so the voice
  // is recorded first; the shots are cut to 9:16 files up front.
  let perLine = shortsFootageMode(brand) === 'per-line';
  let historyMode = shortsFootageMode(brand) === 'history';
  let motionMode = shortsFootageMode(brand) === 'motion';
  const tightPacing = brand.tightPacing === true;
  const speak = (sec, i) => {
    const tag = `${page.id}-s${i}`;
    const unitText = motionMode ? speakableUnits(sec.text) : sec.text;
    const raw = narrate(digitNumbers ? speakableNumbers(unitText) : unitText, tag, kokoroVoice, {
      edgeVoice: brand.ttsFallbackVoice,
      keepCaps: brand.ttsKeepCaps === true,
      speed: brand.ttsSpeed,
      tight: tightPacing,
    });
    return tightPacing ? tightenNarration(raw, unitText, tag) : raw;
  };
  let preVoice = null;
  let preDur = null;
  let lineShots = null;
  let motionPlan = null;
  let motionSfxFile = null;
  if (perLine || historyMode || motionMode) {
    if (motionMode && !storyVoice) {
      // Diffday fallback: retry transient Edge TTS failures instead of silently rendering mute sections
      preVoice = [];
      for (let i = 0; i < sections.length; i++) {
        let n = null;
        for (let attempt = 1; attempt <= 3 && !n; attempt++) {
          if (attempt > 1) await new Promise((r) => setTimeout(r, 1500 * (attempt - 1)));
          n = speak(sections[i], i);
        }
        if (!n) throw new Error(`narration failed for section ${i + 1} of ${sections.length} after 3 attempts (refusing silent Short)`);
        preVoice.push(n);
      }
    } else {
      preVoice = sections.map((sec, i) => (storyVoice ? storyVoice[i] : speak(sec, i)));
    }
    preDur = preVoice.map((n, i) => {
      if (perLine) return perLineDuration(n, tightPacing ? { tail: 0.1, min: 1.2 } : undefined);
      if (motionMode) {
        const after = Number(i === sections.length - 1 ? brand.endHold : brand.sectionGap) || 0;
        const lastW = n?.words?.[n.words.length - 1];
        return n?.duration
          ? Math.min(20, Math.ceil((n.duration + after) * 10) / 10)
          : (lastW ? Math.max(2.5, Math.min(20, Math.round((lastW.s + lastW.d + after + 0.3) * 10) / 10)) : 4.0);
      }
      const lastW = n?.words?.[n.words.length - 1];
      return n?.duration ? Math.min(20, Math.ceil(n.duration * 10) / 10) : (lastW ? Math.max(3.5, Math.min(20, Math.round((lastW.s + lastW.d + 0.8) * 10) / 10)) : 4.5);
    });
    try {
      if (motionMode) {
        const storyMeta = {
          title: script.storyTitle || script.thumbHeadline || '',
          summary: script.storySummary || '',
          url: script.sourceUrl || '',
          tags: script.storyTags || [],
          source: script.storySource || '',
        };
        motionPlan = await planDiffdayVisuals({ script, sections, voices: preVoice, durs: preDur, storyMeta, accent: brand.accent });
        console.log(`  [motion] ${motionPlan.scenes.length} phrases (${motionPlan.source}, logo: ${motionPlan.logo?.title || 'none'}): ${motionPlan.scenes.map((s) => s.type).join(' -> ')}`);
        lineShots = await renderDiffdayMotionShots({ brand, script, sections, durs: preDur, plan: motionPlan, buildDir });
        motionSfxFile = buildTechSfxTrack(motionPlan.scenes, preDur, `${buildDir}/motion-sfx.wav`);
      } else {
        lineShots = historyMode
          ? await historyShortsShots({ page, brand, script, voices: preVoice, durs: preDur, buildDir, fontsCss: EMBEDDED_FONTS_CSS })
          : await perLineShots({ page, brand, script, sections, voices: preVoice, durs: preDur, buildDir });
      }
    } catch (e) {
      console.log(`  [broll] ${motionMode ? 'motion' : historyMode ? 'history' : 'per-line'} footage failed (${String(e?.message || e).slice(0, 120)}) — fallback shots instead`);
      perLine = false;
      historyMode = false;
      motionMode = false;
      motionPlan = null;
      motionSfxFile = null;
    }
  }
  const cutShots = perLine || historyMode || motionMode;
  let baseClip;
  let scenery = [];
  if (cutShots) {
    baseClip = lineShots[0];
  } else {
    // 12-08 (kit brollMode 'brand', first: diffday): the opening shot also
    // comes from the channel's own footage list. The default AI clip query
    // asks for moody motivational scenery, which never fits tech news.
    // 12-09: a kit with brollTags (diffday) takes only clips whose tags carry
    // one of those words, in every shot, and never the random pool clip
    const requireTags = Array.isArray(brand.brollTags) && brand.brollTags.length ? brand.brollTags : null;
    const openingOpts = isUrdu && script.brollQuery
      ? { query: script.brollQuery, strictTone: true, timeless }
      : (timeless ? { timeless } : (brand.brollMode === 'brand' ? { preferBrandQuery: true, ...(requireTags ? { requireTags } : {}) } : {}));
    baseClip = (await getTopicClip(page, topicPost, 15, [], openingOpts)) || (timeless || requireTags ? null : await ensurePoolClip(page.id));
    if (!baseClip) throw new Error(requireTags ? `no b-roll clip tagged ${requireTags.slice(0, 4).join('/')}… found for the opening shot` : 'no timeless b-roll clip found for the opening shot');
    scenery = [];
    const taken = baseClip?.id ? [baseClip.id] : [];
    for (let k = 0; k < sceneryClipCount(sections.length); k++) {
      let clip = null;
      try {
        clip = await getTopicClip(
          page,
          { headline: script.thumbHeadline, insight_body: brand.niche },
          15,
          taken,
          { preferBrandQuery: true, strictTone: true, timeless, ...(requireTags ? { requireTags } : {}) },
        );
      } catch (e) {
        console.log(`  [broll] scenery clip ${k + 1} fetch failed: ${String(e?.message || e).slice(0, 80)} — keeping the previous shot`);
      }
      if (clip?.file) {
        taken.push(clip.id);
        console.log(`  [broll] scenery clip ${k + 1} ready: "${clip.query || ''}" ${clip.file}`);
      } else {
        console.log(`  [broll] scenery clip ${k + 1}: nothing suitable — keeping the previous shot`);
      }
      scenery.push(clip?.file ? clip : null);
    }
  }
  const sectionClips = cutShots ? lineShots : planShortShots({ sectionCount: sections.length, baseClip, extraClips: scenery });

  // Instagram cut state (built whenever opts.igVariant is passed; null = not built)
  const ig = opts?.igVariant
    ? { handle: opts.igVariant.handle || brand.handle, shots: planIgShots(sectionClips, cutShots ? [] : scenery), segs: [], used: new Map(), cum: 0, failed: false }
    : null;
  const igFail = (why) => {
    if (ig && !ig.failed) console.log(`      [IG cut] skipped (${String(why).slice(0, 120)}) — the reel will post the YouTube file`);
    if (ig) ig.failed = true;
  };
  const urHighlightHex = /^#[0-9a-f]{6}$/i.test(String(brand.headingColor || '').trim())
    ? String(brand.headingColor).trim()
    : DEFAULT_URDU_HIGHLIGHT;
  // One Instagram section: voice with shortened pauses, captions moved onto it,
  // IG card, IG footage. Runs after the YouTube section is already rendered.
  const renderIgSegment = async (i, sec, narration) => {
    if (!narration) throw new Error('no voice for this section');
    const igPlan = igSection(sec, i, { fallbackUrHook: isUrdu ? script.thumbHeadlineUr : '' });
    const squeezed = compressPauses(narration.words, { duration: narration.duration });
    if (!squeezed) throw new Error('voice has no word timings');
    const igVoice = path.resolve(`${buildDir}/ig-voice-${i}.wav`);
    runFfmpeg(['-y', '-i', narration.file, '-filter_complex', buildKeepAudioFilter(squeezed.keep), '-map', '[out]', '-c:a', 'pcm_s16le', '-ar', '44100', igVoice]);
    const dur = Math.max(1.5, Math.min(20, Math.ceil(squeezed.duration * 10) / 10));
    const igAss = `${buildDir}/ig-cap-${i}.ass`;
    const capWords = !igPlan.captions ? [] : (sec.capSkip ? squeezed.words.slice(sec.capSkip) : squeezed.words);
    const igUr = igPlan.card.ur;
    // Hook heading renders without fade-in (pop: false) so frame 0 shows the title cleanly
    const igHeadings = buildUrduHeadings(igUr, brand, { pop: i > 0, ...(igUr?.multiline ? { shadow: 6 } : {}) });
    const igCapOverlay = urduCaps && capWords.length
      ? await writeUrduHighlightOverlay(capWords, { dur, buildDir, tag: `ig-${i}`, highlight: urHighlightHex }).catch(() => null)
      : null;
    fs.writeFileSync(igAss, buildAssCaptions(igCapOverlay ? [] : capWords, urduCaps ? { urdu: true, headings: igHeadings, dur } : capStyle), 'utf8');
    const igCard = await renderSectionCard(page.id, brand.accent, (igUr || motionMode) ? { kicker: '', big: '' } : igPlan.card, ig.handle, brand.kwShort);
    const clip = ig.shots[i] || baseClip;
    const used = ig.used.get(clip.file) || 0;
    const igSeg = path.resolve(`${buildDir}/ig-seg-${String(i).padStart(2, '0')}.mp4`);
    try {
      runFfmpeg(['-y', '-stream_loop', '-1', '-ss', String(clipStartOffset(clip, used)), '-i', clip.file, '-i', scrimFile,
        '-i', igVoice, '-i', igCard, ...(igCapOverlay ? ['-f', 'concat', '-safe', '0', '-i', igCapOverlay.file] : []),
        '-filter_complex', buildIgSegmentFilter({ index: i, dur, assFile: igAss, cut: cutShots, scrim: !motionMode, capOverlay: Boolean(igCapOverlay), capY: igCapOverlay?.y }), '-map', '[v]', '-map', '[a]',
        '-t', String(dur), '-r', '30', '-fps_mode', 'cfr', '-pix_fmt', 'yuv420p',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
        '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2', '-video_track_timescale', '15360', igSeg]);
    } finally {
      fs.rmSync(igCard, { force: true });
    }
    ig.used.set(clip.file, used + dur);
    ig.segs.push(igSeg);
    ig.cum += dur;
  };

  let cum = 0;
  const segFiles = [];
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    const narration = preVoice ? preVoice[i] : storyVoice ? storyVoice[i] : speak(sec, i);
    // the voice said "0 point 19": the captions show "0.19" again (word count
    // then matches the display text, so capSkip still skips the spoken title)
    if (digitNumbers && narration?.words) narration.words = joinSpokenNumbers(narration.words);
    if (motionMode && narration?.engine !== 'gemini' && narration?.words) narration.words = joinSpokenUnits(narration.words, sec.text);
    const lastW = narration ? narration.words[narration.words.length - 1] : null;
    // one-take voice: the section is exactly its slice of the take (its pauses
    // are already in it), so the story flows without added gaps
    // 12-10 (kit sectionGap / endHold, diffday): a short breath after each
    // beat and the music playing on after the last word (owner: the end
    // "sounds like the video is cut off"). Kits without them: 0, as before.
    const after = Number(i === sections.length - 1 ? brand.endHold : brand.sectionGap) || 0;
    const dur = preDur ? preDur[i] : narration?.duration
      ? Math.min(20, Math.ceil((narration.duration + after) * 10) / 10)
      : lastW
        ? Math.max(tightPacing ? 1.2 : 3.5, Math.min(20, Math.round((lastW.s + lastW.d + (tightPacing ? 0.1 : 0.8)) * 10) / 10))
        : (tightPacing ? 3 : 4.5);
    // Urdu headings go into the captions file; motionMode owns its own HTML header/cards
    const card = await renderSectionCard(page.id, brand.accent, (sec.ur || motionMode) ? { kicker: '', big: '' } : sec, brand.handle, brand.kwShort);
    const segFile = path.resolve(`${buildDir}/seg-${String(i).padStart(2, '0')}.mp4`);
    let assFile = null;
    let capOverlay = null;
    let inputs;
    if (narration) {
      // relative path only — a Windows drive colon breaks the filtergraph parser
      assFile = `${buildDir}/cap-${i}.ass`;
      // kicker in the channel accent; the title (beat title or the hook's short
      // text hook) in Everstoke's caption yellow with shadow + pop, while the
      // captions stay white: title and captions never look alike
      const headings = buildUrduHeadings(sec.ur, brand, { pop: !sec.noPopFade, ...(sec.noPopFade ? { shadow: 6 } : {}) });
      const capWords = sec.hideCaptions ? [] : (sec.capSkip ? narration.words.slice(sec.capSkip) : narration.words);
      if (urduCaps && capWords.length) {
        capOverlay = await writeUrduHighlightOverlay(capWords, { dur, buildDir, tag: `yt-${i}`, highlight: urHighlightHex }).catch(() => null);
      }
      fs.writeFileSync(assFile, buildAssCaptions(capOverlay ? [] : capWords, urduCaps ? { urdu: true, headings, dur } : capStyle), 'utf8');
      inputs = ['-i', narration.file];
    } else {
      inputs = ['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo'];
    }
    const secClip = sectionClips[i] || baseClip; // per-section themed footage
    const filter = buildShortSegmentFilter({
      index: i,
      dur,
      assFile,
      cut: cutShots,
      scrim: !motionMode,
      zoomHook: brand.zoomHook === true || (historyMode && !secClip?.hasArt && secClip?.kind !== 'art' && secClip?.kind !== 'cf-art'),
      noFadeIn: brand.frame0Hook === true,
      capOverlay: Boolean(capOverlay),
      capY: capOverlay?.y,
    });
    runFfmpeg(['-y', '-stream_loop', '-1', '-ss', String(secClip.start), '-i', secClip.file, '-i', scrimFile,
      ...inputs, '-i', card, ...(capOverlay ? ['-f', 'concat', '-safe', '0', '-i', capOverlay.file] : []),
      '-filter_complex', filter, '-map', '[v]', '-map', '[a]',
      '-t', String(dur), '-r', '30', '-fps_mode', 'cfr', '-pix_fmt', 'yuv420p',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
      '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2', '-video_track_timescale', '15360', segFile]);
    fs.rmSync(card, { force: true });
    if (ig && !ig.failed) {
      try { await renderIgSegment(i, sec, narration); } catch (e) { igFail(e?.message || e); }
    }
    if (narration) fs.rmSync(narration.file, { force: true });
    segFiles.push(segFile);
    cum += dur;
  }

  const total = Math.min(60, Math.round(cum * 10) / 10);
  const musicArgs = musicOverride?.file ? ['-stream_loop', '-1', '-i', musicOverride.file] : ['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo'];
  const hasSfx = Boolean(motionSfxFile && fs.existsSync(motionSfxFile));
  const filter = buildShortConcatFilter({ segmentCount: segFiles.length, total, musicVolume: brand.musicVolume, duck: brand.musicDucking === true, musicFadeIn: brand.musicFadeIn, musicFadeOut: brand.musicFadeOut, hasSfx });
  const outFile = `${POOL_DIR}/yt-script-short-${page.id}.tmp.mp4`;
  runFfmpeg(['-y', ...segFiles.map((f) => ['-i', f]).flat(), ...musicArgs, ...(hasSfx ? ['-i', motionSfxFile] : []),
    '-filter_complex', filter, '-map', '[v]', '-map', '[aout]',
    '-t', String(total), '-r', '30', '-fps_mode', 'cfr', '-pix_fmt', 'yuv420p',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '20',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2', '-movflags', '+faststart', outFile],
    { timeout: 15 * 60 * 1000 });
  const buf = fs.readFileSync(outFile);
  fs.rmSync(outFile, { force: true });

  // Instagram cut: same curated music mix as the YouTube Short
  let igBuffer = null;
  if (ig && !ig.failed && ig.segs.length === segFiles.length) {
    try {
      const igTotal = Math.min(60, Math.round(ig.cum * 10) / 10);
      const igOut = `${POOL_DIR}/yt-script-short-${page.id}.ig.tmp.mp4`;
      runFfmpeg(['-y', ...ig.segs.map((f) => ['-i', f]).flat(), ...musicArgs, ...(hasSfx ? ['-i', motionSfxFile] : []),
        '-filter_complex', buildShortConcatFilter({ segmentCount: ig.segs.length, total: igTotal, musicVolume: brand.musicVolume, duck: brand.musicDucking === true, musicFadeIn: brand.musicFadeIn, hasSfx }),
        '-map', '[v]', '-map', '[aout]',
        '-t', String(igTotal), '-r', '30', '-fps_mode', 'cfr', '-pix_fmt', 'yuv420p',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '20',
        '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2', '-movflags', '+faststart', igOut],
        { timeout: 15 * 60 * 1000 });
      const b = fs.readFileSync(igOut);
      fs.rmSync(igOut, { force: true });
      if (b.length < 200 * 1024) throw new Error(`IG cut too small (${b.length} bytes)`);
      igBuffer = b;
      console.log(`      ✓ Instagram cut rendered (${Math.round(b.length / 1024)} KB, ${igTotal}s vs ${total}s on YouTube)`);
    } catch (e) { igFail(e?.message || e); }
  } else if (ig && !ig.failed) {
    igFail('not every section rendered');
  }
  // cutShots: the opening shot lives in buildDir, so it is removed after the thumbnail
  if (!cutShots) fs.rmSync(buildDir, { recursive: true, force: true });

  let thumb = null;
  try {
    const frameFile = `${POOL_DIR}/yt-thumb-frame-${page.id}.jpg`;
    let extracted = false;
    if (motionMode && motionPlan?.logo) {
      await renderMotionThumbBackdrop({ logo: motionPlan.logo, accent: brand.accent, outFile: frameFile });
      extracted = fs.existsSync(frameFile) && fs.statSync(frameFile).size > 0;
    }
    // Thumbnail backdrop must represent the video's content (owner, 11-11):
    // the frame comes from the TOPIC-matched clip, preferring a mid-clip
    // moment (the most representative) with fixed offsets as fallback.
    const midOffset = Math.max(1, Math.min(6, Math.round((baseClip.duration || 12) * 0.35) - 2));
    // cutShots: the opening shot's first moment IS the thumbnail (the AI chose it for that)
    for (const off of (cutShots ? [0.4, 0, 1] : [midOffset, 3, 1, 0])) {
      if (extracted) break;
      try {
        execFileSync(FF, ['-y', '-v', 'error', '-ss', String(baseClip.start + off), '-i', baseClip.file, '-frames:v', '1', frameFile]);
        extracted = fs.existsSync(frameFile) && fs.statSync(frameFile).size > 0;
      } catch { extracted = false; }
    }
    if (!extracted) throw new Error('no frame extracted from b-roll clip');
    // Urdu Shorts: the Urdu headline (owner, 12-06), never the Roman one
    thumb = isUrdu && script.thumbHeadlineUr
      ? renderUrduShortThumbnail(script.thumbHeadlineUr, frameFile, `${POOL_DIR}/yt-thumb-ur-${page.id}.jpg`)
      : await renderYouTubeThumbnail(script.cardHeadline || script.thumbHeadline || script.hook, frameFile, { accent: brand.accent, eyebrow: brand.eyebrow || brand.label, vertical: true, ...(brand.thumbLabel === false ? { label: false } : {}) });
    if (isUrdu && !script.thumbHeadlineUr) console.log('      [YT Script] ⚠ no Urdu thumbnail headline — Roman thumbnail used');
    fs.rmSync(frameFile, { force: true });
  } catch (e) { console.log(`      [YT Script] Thumbnail skipped (${String(e.message).slice(0, 80)})`); }

  if (cutShots) fs.rmSync(buildDir, { recursive: true, force: true });
  const meta = buildScriptMeta(page, script, musicOverride ? `${musicOverride.title} — ${musicOverride.credit}` : '');
  console.log(`      ✓ Script Short rendered (${Math.round(buf.length / 1024)} KB, ${total}s, ${sections.length} sections)`);
  return { buffer: buf, thumb, meta, duration: total, igBuffer, ...(lineShots ? { footage: lineShots.report } : {}) };
}

export function buildScriptMeta(page, script, musicLabel = '') {
  const brand = resolveBrand(page);
  if (brand.language === 'ur' && script.language === 'ur') return buildUrduScriptMeta(brand, page, script, musicLabel);
  const authority = brand.authority || `${brand.niche || 'Daily'} Wisdom`;
  // 12-05: a kit can drop the fixed " | authority" suffix (identical endings
  // on every title read as templated/mass-produced to YouTube's reviewers).
  // 12-09 (story format, diffday): an acronym the script writes in capitals
  // ("PC", "AUR", "GTK") stays in capitals in the title (was "N100 Mini Pc Limits?")
  const storyCaps = script.format === 'story'
    ? new Set(String([script.hook, ...(script.points || []).map((p) => p.line), script.closing].join(' ')).match(/\b[A-Z][A-Z0-9]{1,6}\b/g) || [])
    : null;
  const headCase = (s) => {
    const t = titleCase(s);
    return storyCaps ? t.replace(/\b[A-Za-z][A-Za-z0-9]{1,6}\b/g, (w) => (storyCaps.has(w.toUpperCase()) ? w.toUpperCase() : w)) : t;
  };
  const title = (brand.titleSuffix === false ? headCase(script.thumbHeadline) : `${headCase(script.thumbHeadline)} | ${authority}`).replace(/\s+/g, ' ').slice(0, 95);
  const visibleTags = (brand.tags?.length ? brand.tags : [brand.niche || 'shorts']).slice(0, 3).map((t) => '#' + String(t).replace(/\s+/g, '').replace(/[^a-zA-Z0-9]/g, ''));
  const musicSuffix = musicLabel ? `\n🎵 ${musicLabel}` : '';
  const maxCoreLen = Math.max(0, 4900 - musicSuffix.length);
  const rawCore = [
    // 12-09 (kit cleanText, Diffday only): a hook that already ends in "." no
    // longer gets ".."; other channels keep the original line
    // 12-10 (Everstoke moment stories): the hook as written, one full stop, no Title Case
    script.storyKind === 'moment'
      ? String(script.hook || '').trim().replace(/([.?!])[.?!]*$/, '$1').replace(/([^.?!])$/, '$1.')
      : `${titleCase(script.hook)}.`.replace(brand.cleanText === true ? /([.?!])\.+$/ : /([?!])\.+$/, '$1'),
    '',
    // 12-09 story format: the beats read as one paragraph, no numbered list
    ...(script.format === 'story'
      ? [script.points.map((p) => String(p.line || '').trim()).filter(Boolean).join(' ')]
      : script.points.map((p, i) => `${i + 1}. ${titleCase(p.title)} — ${p.line}`)),
    '',
    String(script.closing || ''),
    // 12-08 (diffday): news Shorts cite their source, as dev news channels do
    ...(script.sourceUrl ? ['', `Source: ${script.sourceUrl}`] : []),
    `Follow ${brand.followName || brand.label || 'us'} for daily ${brand.kwShort || 'insights'}.`,
    visibleTags.join(' ')
  ].join('\n');
  const descCore = rawCore.length <= maxCoreLen
    ? rawCore
    : rawCore.slice(0, maxCoreLen).replace(/\s+\S*$/, '').trim();
  const description = (descCore + musicSuffix).slice(0, 4900);
  // 2026-11-23 TAG PRIORITY FIX: brand tags FIRST (stoicism, discipline, etc.)
  // so YouTube's initial test pool matches the channel's actual audience.
  // Trend keywords fill the remaining slots (up to 12) but are filtered for
  // off-niche contaminants that derailed audience matching (cooking, gaming,
  // foreign-language tags from scraped viral videos).
  const brandTags = (brand.tags || []).filter(Boolean);
  const trendTags = (page.trend?.hotKeywords || [])
    .filter(t => !OFF_NICHE_TAG_RE.test(t) && !brandTags.includes(t));
  // 12-08 (diffday): a news Short adds its story's own tags (script.storyTags,
  // e.g. "react", "rust") and drops the motivational "life lessons" filler
  const storyTags = (script.storyTags || []).map((t) => String(t).toLowerCase()).filter((t) => t && !OFF_NICHE_TAG_RE.test(t));
  const tags = [...brandTags, ...storyTags, ...trendTags, ...(brand.topicSource === 'dailydev' ? [] : ['life lessons'])]
    .filter((t, i, a) => a.indexOf(t) === i).slice(0, 12);
  return { title, description, tags, format: 'script', keyword: brand.keyword };
}

// 12-05 URDU SHORTS metadata: Roman Urdu title and description (the way the
// audience searches), the story told as plain paragraphs (no numbered list),
// the Urdu-script hook for viewers who read Urdu, and the kit's AI-voice note.
function buildUrduScriptMeta(brand, page, script, musicLabel = '') {
  const authority = brand.authority || brand.label || 'Tareekh';
  // 12-06 (owner): titleSuffix:false kits drop the fixed " | authority" ending, as on Everstoke
  const title = (brand.titleSuffix === false ? titleCase(script.thumbHeadline) : `${titleCase(script.thumbHeadline)} | ${authority}`).replace(/\s+/g, ' ').slice(0, 95);
  const visibleTags = (brand.tags?.length ? brand.tags : ['tareekh']).slice(0, 3).map((t) => '#' + String(t).replace(/\s+/g, '').replace(/[^a-zA-Z0-9]/g, ''));
  const musicSuffix = musicLabel ? `\n🎵 ${musicLabel}` : '';
  const rawCore = [
    String(script.hook || '').trim(),
    '',
    ...script.points.map((p) => String(p.line || '').trim()),
    String(script.closing || '').trim(),
    '',
    script.hookUr ? String(script.hookUr).trim() : '',
    '',
    brand.followLine || `Aisi aur kahaniyon ke liye ${brand.followName || brand.label} ko follow karein.`,
    brand.aiVoiceNote || '',
    visibleTags.join(' '),
  ].filter((l, i, a) => l !== '' || (a[i - 1] !== '' && i > 0)).join('\n');
  const maxCoreLen = Math.max(0, 4900 - musicSuffix.length);
  const descCore = rawCore.length <= maxCoreLen ? rawCore : rawCore.slice(0, maxCoreLen).replace(/\s+\S*$/, '').trim();
  // 12-05: channel-wide kit tags + this story's own tags (script.tags). Trend
  // keywords are NOT added here: they name other videos' subjects (the first
  // test carried "ottoman" and "empire" on an Abbasid story).
  const brandTags = (brand.tags || []).filter(Boolean);
  const storyTags = (script.tags || []).filter((t) => !OFF_NICHE_TAG_RE.test(t));
  const tags = [...brandTags, ...storyTags].filter((t, i, a) => a.indexOf(t) === i).slice(0, 12);
  return { title, description: (descCore + musicSuffix).slice(0, 4900), tags, format: 'script', keyword: brand.keyword };
}
