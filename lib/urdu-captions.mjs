// Urdu word-highlight captions for Shorts (12-17, owner request).
// libass reverses word order when inline {\c...} color tags split RTL Urdu runs,
// so per-word yellow highlighting (#FFD93D, matching chapter headings above)
// is rendered through Sharp/Pango (HarfBuzz RTL shaping) into a lightweight
// transparent ffconcat PNG overlay composited at y=1260.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

export const DEFAULT_URDU_HIGHLIGHT = '#FFD93D';
export const URDU_FONT_FILE = 'image-tools/fonts/NotoNastaliqUrdu-Bold.ttf';
export const LATIN_THUMB_FONT_FILE = 'image-tools/fonts/Oswald-700.ttf';
export const URDU_CAP_WIDTH = 1080;
export const URDU_CAP_BAND_H = 400;
export const URDU_CAP_CENTER_Y = 1260;
export const URDU_CAP_TOP = URDU_CAP_CENTER_Y - Math.round(URDU_CAP_BAND_H / 2);

const URDU_YEAR_WORDS = new Set(['سَن', 'سن', 'سنہ']);
const stripUrduPunct = (s) => String(s || '').replace(/[،۔؟؛٫٬.,!?;:"'’“”—–-]/g, '').trim();
const escXml = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const round3 = (n) => Math.round(n * 1000) / 1000;

/** Group timed Urdu words into readable RTL cues while keeping سَن + its year together. */
export function groupUrduCaptionCues(words) {
  const clean = (words || [])
    .map((w) => ({ ...w, t: stripUrduPunct(w.w) }))
    .filter((w) => w.t);
  const cues = [];
  let cur = [];
  const flush = () => {
    if (cur.length) cues.push({ start: cur[0].s, end: cur[cur.length - 1].s + cur[cur.length - 1].d, words: cur });
    cur = [];
  };
  for (let i = 0; i < clean.length; i++) {
    if (URDU_YEAR_WORDS.has(clean[i].t)) flush();
    cur.push(clean[i]);
    const punct = /[.!?…۔؟]$/.test(clean[i].w);
    const gap = i + 1 < clean.length ? clean[i + 1].s - (clean[i].s + clean[i].d) : 0;
    const yearCue = URDU_YEAR_WORDS.has(cur[0].t);
    const full = yearCue
      ? cur.length >= 5
      : cur.length >= 4 || (cur.length >= 3 && cur.reduce((n, w) => n + w.t.length, 0) > 12);
    const breaks = gap > 0.45 && !(yearCue && cur.length === 1);
    if (full || punct || breaks || i === clean.length - 1) flush();
  }
  return cues;
}

/**
 * Turn timed Urdu words into contiguous [0 .. dur] highlight states so each
 * spoken word glows yellow (#FFD93D) while the rest of its cue stays white.
 * Strictly contiguous across every transition (zero dropped ms) so long
 * 50-60s documentary chapters never drift ahead of narration.
 */
export function buildUrduHighlightSteps(words, dur) {
  const total = Math.max(0.5, Number(dur) || 0);
  const cues = groupUrduCaptionCues(words);
  if (!cues.length) return [];

  const steps = [];
  let cursor = 0;
  const pushStep = (cueWords, activeIdx, targetEnd) => {
    const end = Math.max(cursor + 0.001, Math.min(total, targetEnd));
    const qStart = round3(cursor);
    const qEnd = round3(end);
    const stepDur = round3(qEnd - qStart);
    if (stepDur <= 0) return;
    steps.push({ words: cueWords, activeIdx, start: qStart, end: qEnd, dur: stepDur });
    cursor = qEnd;
  };

  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    const m = c.words.length;
    const minWordDur = 0.04;
    const nextRawStart = i + 1 < cues.length ? Math.max(0, Number(cues[i + 1].words[0].s) || 0) : total;
    const rawCueStart = Math.max(cursor, Math.min(total - minWordDur * m, Number(c.words[0].s) || 0));
    if (rawCueStart - cursor >= 0.04) {
      pushStep([], -1, rawCueStart);
    }

    const cueStart = cursor;
    const rawEnd = Math.max(Number(c.end) || cueStart + 0.35, cueStart + minWordDur * m);
    const bridge = i + 1 < cues.length && nextRawStart - rawEnd > 0 && nextRawStart - rawEnd < 0.30;
    const cueEnd = Math.max(
      cueStart + minWordDur * m,
      Math.min(total, bridge ? nextRawStart : Math.min(nextRawStart, rawEnd))
    );
    const cueWords = c.words.map((x) => x.t);

    for (let j = 0; j < m; j++) {
      const remMin = minWordDur * (m - j - 1);
      const nextOnset = j + 1 < m
        ? Math.max(cursor + minWordDur, Number(c.words[j + 1].s) || (cursor + 0.05))
        : cueEnd;
      const targetEnd = j === m - 1
        ? cueEnd
        : Math.max(cursor + minWordDur, Math.min(cueEnd - remMin, nextOnset));
      pushStep(cueWords, j, targetEnd);
    }
  }
  if (total - cursor > 0.005) {
    pushStep([], -1, total);
  } else if (steps.length && Math.abs(total - cursor) > 0.001) {
    const last = steps[steps.length - 1];
    const finalEnd = round3(total);
    last.end = finalEnd;
    last.dur = round3(Math.max(0.001, finalEnd - last.start));
  }
  return steps;
}

/** Render one 1080x400 transparent RGBA caption PNG with circular black outline & active yellow word. */
export async function renderUrduCaptionPng(words, activeIdx, outPath, {
  width = URDU_CAP_WIDTH,
  height = URDU_CAP_BAND_H,
  fontSize = 72,
  outline = 8,
  highlight = DEFAULT_URDU_HIGHLIGHT,
  fontFile = URDU_FONT_FILE,
  sharpLib = sharp,
} = {}) {
  if (!words?.length || activeIdx < 0) {
    await sharpLib({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toFile(outPath);
    return outPath;
  }
  const renderFg = async (fsz) => {
    const markup = `\u200F` + words
      .map((w, i) => `<span foreground="${i === activeIdx ? highlight : '#FFFFFF'}">${escXml(w)}</span>`)
      .join(' ');
    return sharpLib({
      text: {
        text: `<span font="Noto Nastaliq Urdu Bold ${fsz}">${markup}</span>`,
        rgba: true,
        align: 'centre',
        fontfile: fontFile,
      },
    }).png().toBuffer({ resolveWithObject: true });
  };

  let { data: fgPng, info } = await renderFg(fontSize);
  const maxW = width - 120;
  const maxH = height - outline * 4 - 8;
  if (info.width > maxW || info.height > maxH) {
    const scale = Math.min(maxW / info.width, maxH / info.height);
    const smaller = Math.max(38, Math.floor(fontSize * scale));
    ({ data: fgPng, info } = await renderFg(smaller));
  }

  const pw = info.width + outline * 4;
  const ph = info.height + outline * 4;
  const dx = Math.round((pw - info.width) / 2);
  const dy = Math.round((ph - info.height) / 2);
  const outlineSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pw}" height="${ph}" viewBox="0 0 ${pw} ${ph}">
    <defs>
      <filter id="stroke" x="-30%" y="-30%" width="160%" height="160%">
        <feMorphology in="SourceAlpha" result="DILATED" operator="dilate" radius="${outline}"/>
        <feFlood flood-color="#000000" flood-opacity="1" result="BLACK"/>
        <feComposite in="BLACK" in2="DILATED" operator="in" result="OUTLINE"/>
        <feMerge>
          <feMergeNode in="OUTLINE"/>
          <feMergeNode in="SourceGraphic"/>
        </feMerge>
      </filter>
    </defs>
    <image href="data:image/png;base64,${fgPng.toString('base64')}" x="${dx}" y="${dy}" width="${info.width}" height="${info.height}" filter="url(#stroke)"/>
  </svg>`;
  const outlined = await sharpLib(Buffer.from(outlineSvg)).png().toBuffer();
  const top = Math.max(0, Math.min(height - ph, Math.round((height - ph) / 2)));
  const left = Math.max(0, Math.min(width - pw, Math.round((width - pw) / 2)));
  await sharpLib({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: outlined, left, top }])
    .png()
    .toFile(outPath);
  return outPath;
}

/** Render a 1280x720 Urdu documentary thumbnail JPEG with keyword-level yellow (#FFD93D) highlights and optional bilingual Latin hook badge. */
export async function renderUrduKeywordThumb(frameFile, spec, {
  width = 1280,
  height = 720,
  highlight = DEFAULT_URDU_HIGHLIGHT,
  fontFile = URDU_FONT_FILE,
  latinFontFile = LATIN_THUMB_FONT_FILE,
  badge: badgeOpt = '',
  sharpLib = sharp,
} = {}) {
  const { segments = [], size = 78, gap = 178, outline = 8, centerY = 355, badge: specBadge = '' } = spec || {};
  const badge = String(specBadge || badgeOpt || '').trim();
  const composites = [];

  // Subtle dark editorial gradient wash so white/gold text reads cleanly on bright skies/forts
  const scrimSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs>
      <linearGradient id="v" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#080F18" stop-opacity="${badge ? '0.58' : '0.36'}"/>
        <stop offset="48%" stop-color="#080F18" stop-opacity="0.54"/>
        <stop offset="100%" stop-color="#080F18" stop-opacity="0.46"/>
      </linearGradient>
    </defs>
    <rect width="${width}" height="${height}" fill="url(#v)"/>
  </svg>`;
  composites.push({ input: Buffer.from(scrimSvg), left: 0, top: 0 });

  let badgeBottom = 0;
  if (badge) {
    let bSize = 38;
    const renderBadge = async (bs) => sharpLib({
      text: {
        text: `<span font="Oswald Bold ${bs}" foreground="${highlight}" letter_spacing="1500">${escXml(badge)}</span>`,
        rgba: true,
        align: 'centre',
        fontfile: latinFontFile,
      },
    }).png().toBuffer({ resolveWithObject: true });

    let { data: bPng, info: bInfo } = await renderBadge(bSize);
    const maxBadgeW = width - 200;
    if (bInfo.width > maxBadgeW) {
      bSize = Math.max(22, Math.floor(bSize * (maxBadgeW / bInfo.width)));
      ({ data: bPng, info: bInfo } = await renderBadge(bSize));
    }
    const padX = 36;
    const padY = 12;
    const pillW = bInfo.width + padX * 2;
    const pillH = bInfo.height + padY * 2;
    const pillSvgW = pillW + 24;
    const pillSvgH = pillH + 24;
    const rx = Math.round(pillH / 2);
    const pillSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pillSvgW}" height="${pillSvgH}" viewBox="0 0 ${pillSvgW} ${pillSvgH}">
      <defs>
        <filter id="bshadow" x="-15%" y="-20%" width="130%" height="150%">
          <feDropShadow dx="0" dy="6" stdDeviation="6" flood-color="#000000" flood-opacity="0.65"/>
        </filter>
      </defs>
      <rect x="12" y="10" width="${pillW}" height="${pillH}" rx="${rx}" fill="#0D1520" fill-opacity="0.90" stroke="${highlight}" stroke-width="2.5" stroke-opacity="0.92" filter="url(#bshadow)"/>
      <image href="data:image/png;base64,${bPng.toString('base64')}" x="${12 + padX}" y="${10 + padY}" width="${bInfo.width}" height="${bInfo.height}"/>
    </svg>`;
    const pillBuf = await sharpLib(Buffer.from(pillSvg)).png().toBuffer();
    const pillTop = 28;
    composites.push({
      input: pillBuf,
      left: Math.max(0, Math.round((width - pillSvgW) / 2)),
      top: pillTop,
    });
    badgeBottom = pillTop + pillH + 14;
  }

  const renderLine = async (lineSegs, fsz) => {
    const markup = `\u200F` + lineSegs
      .map((s) => `<span foreground="${s.highlight ? highlight : '#FFFFFF'}">${escXml(s.text)}</span>`)
      .join(' ');
    return sharpLib({
      text: {
        text: `<span font="Noto Nastaliq Urdu Bold ${fsz}">${markup}</span>`,
        rgba: true,
        align: 'centre',
        fontfile: fontFile,
      },
    }).png().toBuffer({ resolveWithObject: true });
  };

  const rendered = [];
  let chosenSize = size;
  for (const lineSegs of segments) {
    if (!lineSegs?.length) continue;
    let { data: fgPng, info } = await renderLine(lineSegs, chosenSize);
    const maxLineW = width - 130;
    if (info.width > maxLineW) {
      chosenSize = Math.max(44, Math.floor(chosenSize * (maxLineW / info.width)));
      ({ data: fgPng, info } = await renderLine(lineSegs, chosenSize));
    }
    const lineOutline = Math.max(5, Math.min(outline, Math.round(chosenSize / 10)));
    const pw = info.width + lineOutline * 4 + 12;
    const ph = info.height + lineOutline * 4 + 12;
    const dx = Math.round((pw - info.width) / 2);
    const dy = Math.round((ph - info.height) / 2);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pw}" height="${ph}" viewBox="0 0 ${pw} ${ph}">
      <defs>
        <filter id="stroke" x="-30%" y="-30%" width="160%" height="160%">
          <feMorphology in="SourceAlpha" result="DILATED" operator="dilate" radius="${lineOutline}"/>
          <feFlood flood-color="#000000" flood-opacity="1" result="BLACK"/>
          <feComposite in="BLACK" in2="DILATED" operator="in" result="OUTLINE"/>
          <feDropShadow dx="0" dy="6" stdDeviation="4" flood-color="#000000" flood-opacity="0.65"/>
          <feMerge>
            <feMergeNode in="OUTLINE"/>
            <feMergeNode in="SourceGraphic"/>
          </feMerge>
        </filter>
      </defs>
      <image href="data:image/png;base64,${fgPng.toString('base64')}" x="${dx}" y="${dy}" width="${info.width}" height="${info.height}" filter="url(#stroke)"/>
    </svg>`;
    const buf = await sharpLib(Buffer.from(svg)).png().toBuffer();
    rendered.push({ buf, w: pw, h: ph });
  }

  if (rendered.length) {
    let lineGap = chosenSize < size ? Math.round(chosenSize * (badge ? 2.15 : 2.28)) : gap;
    const minTop = badge ? Math.max(badgeBottom - 20, 96) : 10;
    const maxBot = height - 10;
    const maxPossibleSpan = Math.max(0, maxBot - minTop - Math.round((rendered[0].h + rendered[rendered.length - 1].h) * 0.35));
    if (rendered.length > 1 && (rendered.length - 1) * lineGap > maxPossibleSpan && maxPossibleSpan > 0) {
      lineGap = Math.floor(maxPossibleSpan / (rendered.length - 1));
    }
    const totalSpan = (rendered.length - 1) * lineGap;
    let effectiveCenterY = centerY;
    const firstTop = effectiveCenterY - totalSpan / 2 - rendered[0].h / 2;
    if (badge && firstTop < badgeBottom - 36) {
      effectiveCenterY += (badgeBottom - 36) - firstTop;
    }
    const lastBot = effectiveCenterY + totalSpan / 2 + rendered[rendered.length - 1].h / 2;
    if (lastBot > height - 8) {
      effectiveCenterY -= lastBot - (height - 8);
    }

    for (let i = 0; i < rendered.length; i++) {
      const r = rendered[i];
      const cy = effectiveCenterY - totalSpan / 2 + i * lineGap;
      composites.push({
        input: r.buf,
        left: Math.max(0, Math.min(width - r.w, Math.round((width - r.w) / 2))),
        top: Math.max(0, Math.min(height - r.h, Math.round(cy - r.h / 2))),
      });
    }
  }

  return sharpLib(frameFile)
    .resize(width, height, { fit: 'cover', position: 'centre' })
    .modulate({ brightness: 0.84, saturation: 1.08 })
    .composite(composites)
    .jpeg({ quality: 92 })
    .toBuffer();
}

/** Generate per-word highlighted PNG frames + ffconcat demuxer file for one Urdu video section. */
export async function writeUrduHighlightOverlay(words, {
  dur,
  buildDir,
  tag,
  width = URDU_CAP_WIDTH,
  height = URDU_CAP_BAND_H,
  centerY = URDU_CAP_CENTER_Y,
  fontSize = 72,
  outline = 8,
  highlight = DEFAULT_URDU_HIGHLIGHT,
  fontFile = URDU_FONT_FILE,
  sharpLib = sharp,
} = {}) {
  const steps = buildUrduHighlightSteps(words, dur);
  if (!steps.length) return null;
  const capDir = path.join(buildDir, `urcap-${tag}`);
  fs.mkdirSync(capDir, { recursive: true });
  const cache = new Map();
  let seq = 0;

  const ensureFrame = async (step) => {
    const key = step.activeIdx < 0 ? 'blank' : `${step.words.join('\u0001')}|${step.activeIdx}`;
    if (cache.has(key)) return cache.get(key);
    const file = path.resolve(path.join(capDir, step.activeIdx < 0 ? 'blank.png' : `c-${seq++}.png`));
    await renderUrduCaptionPng(step.words, step.activeIdx, file, { width, height, fontSize, outline, highlight, fontFile, sharpLib });
    cache.set(key, file);
    return file;
  };

  const lines = ['ffconcat version 1.0'];
  const frames = [];
  let lastFile = null;
  for (const step of steps) {
    const file = await ensureFrame(step);
    frames.push({ ...step, file });
    const esc = file.replace(/\\/g, '/').replace(/'/g, "'\\''");
    lines.push(`file '${esc}'`, `duration ${step.dur.toFixed(3)}`);
    lastFile = esc;
  }
  if (lastFile) lines.push(`file '${lastFile}'`);
  const concatFile = path.join(buildDir, `urcap-${tag}.ffconcat`).replace(/\\/g, '/');
  fs.writeFileSync(concatFile, lines.join('\n') + '\n', 'utf8');
  return { file: concatFile, y: Math.max(0, Math.round(centerY - height / 2)), steps: frames };
}
