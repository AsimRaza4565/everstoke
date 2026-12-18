// HTML/CSS/SVG deterministic motion graphics renderer for Diffday Shorts.
// Uses Playwright + local Chrome/Chromium (with bundled repo fonts, zero CDN
// calls) to step a deterministic timeline frame-by-frame into FFmpeg, keeping
// visuals cleanly inside the 9:16 safe zone above Whisper captions (y=1260).
// Falls back cleanly to Sharp SVG + FFmpeg if no browser binary is available.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { chromium } from 'playwright-core';
import { resolveBinary } from './ffmpeg.mjs';
import { resolveLocalLogo } from './tech-logos.mjs';

export const MOTION_WIDTH = 1080;
export const MOTION_HEIGHT = 1920;
export const MOTION_FPS = 30;

const escHtml = (s) => String(s || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

let CACHED_FONT_CSS = null;
function loadEmbeddedDevFontsCss() {
  if (CACHED_FONT_CSS !== null) return CACHED_FONT_CSS;
  const fontDir = path.resolve('image-tools/fonts');
  const readB64 = (name) => {
    try {
      const p = path.join(fontDir, name);
      return fs.existsSync(p) ? fs.readFileSync(p).toString('base64') : '';
    } catch { return ''; }
  };
  const faces = [
    { fam: 'Inter', weight: 400, file: 'Inter-normal-400.woff', ttf: 'Inter-Regular.ttf' },
    { fam: 'Inter', weight: 600, file: 'Inter-normal-600.woff', ttf: 'Inter-SemiBold.ttf' },
    { fam: 'Inter', weight: 800, file: 'Inter-normal-800.woff', ttf: 'Inter-ExtraBold.ttf' },
    { fam: 'Space Mono', weight: 400, file: null, ttf: 'SpaceMono-Regular.ttf' },
    { fam: 'Space Mono', weight: 700, file: null, ttf: 'SpaceMono-Bold.ttf' },
    { fam: 'Anton', weight: 400, file: 'Anton-normal-400.woff', ttf: 'Anton-Regular.ttf' },
  ];
  const rules = [];
  for (const f of faces) {
    const woff = f.file ? readB64(f.file) : '';
    if (woff) {
      rules.push(`@font-face{font-family:'${f.fam}';font-weight:${f.weight};font-style:normal;src:url('data:font/woff;charset=utf-8;base64,${woff}') format('woff');}`);
      continue;
    }
    const ttf = f.ttf ? readB64(f.ttf) : '';
    if (ttf) {
      rules.push(`@font-face{font-family:'${f.fam}';font-weight:${f.weight};font-style:normal;src:url('data:font/ttf;charset=utf-8;base64,${ttf}') format('truetype');}`);
    }
  }
  CACHED_FONT_CSS = rules.join('\n');
  return CACHED_FONT_CSS;
}

/** Locate Playwright Chromium or a system Chrome/Edge binary. */
export function findBrowserExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    process.env.CHROME_BIN,
  ].filter(Boolean);
  try {
    const pwPath = chromium.executablePath();
    if (pwPath) candidates.push(pwPath);
  } catch { /* ignore */ }
  if (process.platform === 'win32') {
    candidates.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
    );
  }
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

function logoBadgeHtml(logo, size = 112, accent = '#22D3EE') {
  const c = logo?.color || accent;
  const svg = logo?.svg || '';
  return `<div class="dd-logo-box" style="width:${size}px;height:${size}px;border-color:${escHtml(c)}55;box-shadow:0 0 42px ${escHtml(c)}33;">
    <div class="dd-logo-inner" style="width:${Math.round(size * 0.6)}px;height:${Math.round(size * 0.6)}px;">${svg}</div>
  </div>`;
}

function renderSceneMarkup(scene, { accent = '#22D3EE', snapshotDataUri = '' } = {}) {
  const logo = scene.logo || resolveLocalLogo('code');
  const c = logo?.color || accent;

  switch (scene.type) {
    case 'hero_logo':
      return `<div class="dd-hero">
        <div class="dd-hero-ring" style="border-color:${escHtml(c)}44;"></div>
        <div class="dd-hero-ring r2" style="border-color:${escHtml(accent)}33;"></div>
        <div class="anim-pop" data-step="1">${logoBadgeHtml(logo, 168, accent)}</div>
        ${scene.badge ? `<div class="dd-badge anim-pop" data-step="1" style="border-color:${escHtml(accent)}66;color:${escHtml(accent)};"><span class="dd-dot" style="background:${escHtml(accent)};"></span>${escHtml(scene.badge)}</div>` : ''}
        <div class="dd-hero-title anim-slide-u" data-step="2">${escHtml(scene.headline || 'DEV UPDATE')}</div>
        ${scene.subline ? `<div class="dd-hero-sub anim-slide-u" data-step="3">${escHtml(scene.subline)}</div>` : ''}
        ${scene.domain ? `<div class="dd-domain anim-pop" data-step="3">${escHtml(scene.domain)}</div>` : ''}
      </div>`;

    case 'metaphor_svg':
      return `<div class="dd-card dd-svg-card">
        <div class="dd-win-bar"><i></i><i></i><i></i><span>${escHtml((logo?.title || 'scene').toLowerCase())}.svg</span></div>
        <div class="dd-svg-stage">${scene.svg || ''}</div>
        ${scene.label ? `<div class="dd-svg-cap anim-slide-u" data-step="2">${escHtml(scene.label)}</div>` : ''}
      </div>`;

    case 'diff_card': {
      const rem = (scene.removed || []).map((l, k) => `<div class="dd-diff-line rem anim-slide-l" data-step="${Math.min(3, k + 1)}"><span class="sig">-</span><span class="txt">${escHtml(l)}</span></div>`).join('');
      const add = (scene.added || []).map((l, k) => `<div class="dd-diff-line add anim-slide-r" data-step="${Math.min(3, k + 2)}"><span class="sig">+</span><span class="txt">${escHtml(l)}</span></div>`).join('');
      return `<div class="dd-card dd-diff">
        <div class="dd-win-bar"><i></i><i></i><i></i><span>${escHtml(scene.title || 'changes.diff')}</span><span class="dd-tag-pill">GIT DIFF</span></div>
        <div class="dd-diff-body">${rem}${add}</div>
      </div>`;
    }

    case 'stat_chart': {
      const bars = (scene.bars || []).map((b, k) => {
        const tone = b.tone === 'green' ? '#4ADE80' : b.tone === 'rose' ? '#F43F5E' : b.tone === 'accent' ? accent : '#64748B';
        return `<div class="dd-bar-row anim-slide-u" data-step="${Math.min(3, k + 1)}">
          <div class="dd-bar-meta"><span>${escHtml(b.label)}</span><span style="color:${tone}">${Math.round(b.value)}%</span></div>
          <div class="dd-bar-track"><div class="dd-bar-fill" data-target="${Math.max(8, Math.min(100, Number(b.value) || 50))}" style="background:${tone};box-shadow:0 0 20px ${tone}55;"></div></div>
        </div>`;
      }).join('');
      return `<div class="dd-card dd-stat">
        <div class="dd-stat-top anim-pop" data-step="1">
          ${logoBadgeHtml(logo, 88, accent)}
          <div class="dd-stat-num" style="color:${escHtml(accent)}">${escHtml(scene.headline || 'UPDATE')}</div>
        </div>
        <div class="dd-stat-bars">${bars}</div>
        ${scene.label ? `<div class="dd-stat-sub anim-slide-u" data-step="3">${escHtml(scene.label)}</div>` : ''}
      </div>`;
    }

    case 'code_terminal': {
      const lines = (scene.lines || []).map((l, k) => {
        const isCmd = l.startsWith('$');
        const isOk = l.startsWith('✓') || l.startsWith('+');
        const cls = isCmd ? 'cmd' : isOk ? 'ok' : 'out';
        return `<div class="dd-term-line ${cls} anim-slide-l" data-step="${Math.min(3, k + 1)}">${escHtml(l)}</div>`;
      }).join('');
      return `<div class="dd-card dd-term">
        <div class="dd-win-bar"><i></i><i></i><i></i><span>${escHtml(scene.tab || 'terminal')}</span><span class="dd-tag-pill">CLI</span></div>
        <div class="dd-term-body">${lines}<div class="dd-cursor"></div></div>
      </div>`;
    }

    case 'flow_diagram': {
      const nodes = scene.nodes || [];
      const row = nodes.map((n, k) => {
        const nLogo = resolveLocalLogo(n.icon || n.label);
        const nodeHtml = `<div class="dd-flow-node anim-pop" data-step="${Math.min(3, k + 1)}">
          ${logoBadgeHtml(nLogo, 96, accent)}
          <div class="dd-flow-label">${escHtml(n.label)}</div>
        </div>`;
        const connHtml = k < nodes.length - 1
          ? `<div class="dd-flow-conn anim-draw" data-step="${Math.min(3, k + 1)}"><span class="dd-packet"></span></div>`
          : '';
        return nodeHtml + connHtml;
      }).join('');
      return `<div class="dd-card dd-flow">
        <div class="dd-flow-row">${row}</div>
        ${scene.caption ? `<div class="dd-svg-cap anim-slide-u" data-step="3">${escHtml(scene.caption)}</div>` : ''}
      </div>`;
    }

    default: { // source_card
      const img = snapshotDataUri
        ? `<div class="dd-snap-wrap anim-pop" data-step="1"><img class="dd-snap" src="${snapshotDataUri}" alt=""/><div class="dd-snap-scan"></div></div>`
        : '';
      return `<div class="dd-card dd-source">
        <div class="dd-win-bar"><i></i><i></i><i></i><span>${escHtml(scene.source || 'Dev News')}</span><span class="dd-tag-pill">SOURCE</span></div>
        ${img}
        <div class="dd-src-body">
          <div class="dd-src-head anim-slide-u" data-step="1">${logoBadgeHtml(logo, 72, accent)}<div class="dd-src-title">${escHtml(scene.headline || '')}</div></div>
          ${scene.highlight ? `<div class="dd-src-hl anim-slide-r" data-step="2">${escHtml(scene.highlight)}</div>` : ''}
        </div>
      </div>`;
    }
  }
}

/**
 * Build a self-contained deterministic HTML document for one section (containing
 * 1 or 2 phrase scenes that switch seamlessly on `window.__seek(t)`).
 */
export function buildSectionMotionHtml({
  sectionIndex,
  totalSections,
  subject = 'DEV NEWS',
  brandLabel = 'Diffday',
  accent = '#22D3EE',
  dur = 5,
  phrases = [],
  globalStart = 0,
  totalVideoDur = 35,
  snapshotDataUri = '',
} = {}) {
  const fontCss = loadEmbeddedDevFontsCss();
  const stageClips = phrases.map((p, idx) => {
    const start = Number(p.startInSec) || 0;
    const end = idx < phrases.length - 1 ? Number(phrases[idx + 1].startInSec) : dur;
    return `
      <div class="dd-phrase" id="phrase-${idx}" data-start="${start}" data-end="${end}" data-dur="${Math.max(0.5, end - start)}">
        ${renderSceneMarkup(p, { accent, snapshotDataUri })}
      </div>`;
  }).join('\n');

  const primaryLogo = phrases[0]?.logo || resolveLocalLogo(subject);

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
${fontCss}
*{box-sizing:border-box;margin:0;padding:0;}
html,body{width:1080px;height:1920px;overflow:hidden;background:#070B16;color:#F8FAFC;font-family:'Inter',sans-serif;}
.dd-bg{position:absolute;inset:0;background:radial-gradient(960px 640px at 50% 24%,rgba(34,211,238,0.14),transparent 65%),radial-gradient(720px 600px at 80% 70%,rgba(167,139,250,0.10),transparent 65%),linear-gradient(180deg,#080D1B 0%,#050811 100%);}
.dd-grid{position:absolute;inset:0;background-image:linear-gradient(rgba(34,211,238,0.055) 1px,transparent 1px),linear-gradient(90deg,rgba(34,211,238,0.055) 1px,transparent 1px);background-size:64px 64px;mask-image:radial-gradient(ellipse 85% 75% at 50% 42%,#000 35%,transparent 92%);}
.dd-glow{position:absolute;width:680px;height:680px;border-radius:50%;filter:blur(90px);opacity:0.22;pointer-events:none;}
.dd-glow.a{background:${escHtml(accent)};left:-160px;top:160px;}
.dd-glow.b{background:#8B5CF6;right:-180px;top:640px;}
.dd-topbar{position:absolute;top:196px;left:96px;right:96px;display:flex;align-items:center;justify-content:space-between;gap:16px;z-index:10;}
.dd-subject-pill{display:inline-flex;align-items:center;gap:14px;padding:12px 24px;border-radius:999px;background:rgba(15,23,42,0.88);border:1.5px solid rgba(34,211,238,0.38);backdrop-filter:blur(10px);box-shadow:0 8px 30px rgba(0,0,0,0.45);}
.dd-subject-pill .mini-ic{width:30px;height:30px;display:flex;align-items:center;justify-content:center;}
.dd-subject-pill .mini-ic svg{width:100%;height:100%;}
.dd-subject-pill span{font:700 26px 'Space Mono',monospace;letter-spacing:0.12em;color:#F8FAFC;text-transform:uppercase;}
.dd-brand-pill{font:700 22px 'Space Mono',monospace;letter-spacing:0.22em;color:rgba(248,250,252,0.58);text-transform:uppercase;display:flex;align-items:center;gap:10px;}
.dd-brand-pill i{width:9px;height:9px;border-radius:50%;background:${escHtml(accent)};box-shadow:0 0 12px ${escHtml(accent)};display:inline-block;}
.dd-progress-track{position:absolute;top:278px;left:96px;right:96px;height:5px;border-radius:99px;background:rgba(255,255,255,0.09);overflow:hidden;z-index:10;}
.dd-progress-fill{height:100%;width:0%;border-radius:99px;background:linear-gradient(90deg,${escHtml(accent)},#4ADE80);box-shadow:0 0 14px ${escHtml(accent)};}
.dd-stage{position:absolute;top:320px;left:90px;right:90px;height:800px;display:flex;align-items:center;justify-content:center;z-index:8;}
.dd-phrase{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;opacity:0;}
.dd-logo-box{border-radius:30px;background:rgba(15,23,42,0.92);border:2px solid rgba(34,211,238,0.4);display:flex;align-items:center;justify-content:center;flex:none;}
.dd-logo-inner svg{width:100%;height:100%;display:block;}
.dd-hero{width:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:28px;text-align:center;position:relative;padding:24px;}
.dd-hero-ring{position:absolute;width:360px;height:360px;border-radius:50%;border:1.5px dashed;top:50%;left:50%;transform:translate(-50%,-72%);pointer-events:none;}
.dd-hero-ring.r2{width:480px;height:480px;border-style:solid;}
.dd-badge{display:inline-flex;align-items:center;gap:10px;padding:10px 22px;border-radius:999px;background:rgba(15,23,42,0.9);border:1.5px solid;font:700 22px 'Space Mono',monospace;letter-spacing:0.18em;}
.dd-dot{width:10px;height:10px;border-radius:50%;}
.dd-hero-title{font:800 72px/1.08 'Inter',sans-serif;letter-spacing:-0.02em;color:#FFFFFF;max-width:860px;text-shadow:0 8px 34px rgba(0,0,0,0.65);}
.dd-hero-sub{font:600 33px/1.35 'Inter',sans-serif;color:#CBD5E1;max-width:780px;}
.dd-domain{font:400 23px 'Space Mono',monospace;color:rgba(148,163,184,0.85);padding:8px 18px;border-radius:10px;background:rgba(15,23,42,0.75);border:1px solid rgba(148,163,184,0.2);}
.dd-card{width:880px;border-radius:28px;background:rgba(13,19,35,0.92);border:1.5px solid rgba(148,163,184,0.22);box-shadow:0 30px 90px rgba(0,0,0,0.65),inset 0 1px 0 rgba(255,255,255,0.06);overflow:hidden;}
.dd-win-bar{display:flex;align-items:center;gap:11px;padding:20px 26px;background:rgba(255,255,255,0.03);border-bottom:1px solid rgba(148,163,184,0.16);font:700 22px 'Space Mono',monospace;color:#94A3B8;}
.dd-win-bar i{width:13px;height:13px;border-radius:50%;background:#F43F5E;display:inline-block;}
.dd-win-bar i:nth-child(2){background:#FBBF24;}
.dd-win-bar i:nth-child(3){background:#4ADE80;}
.dd-win-bar span:first-of-type{margin-left:8px;}
.dd-tag-pill{margin-left:auto;font-size:17px;letter-spacing:0.16em;padding:5px 12px;border-radius:8px;background:rgba(34,211,238,0.12);color:${escHtml(accent)};border:1px solid rgba(34,211,238,0.3);}
.dd-svg-card{padding-bottom:24px;}
.dd-svg-stage{padding:18px 24px 8px;display:flex;align-items:center;justify-content:center;}
.dd-svg-stage svg{width:100%;max-width:740px;height:auto;max-height:520px;display:block;}
.dd-svg-cap{text-align:center;font:700 28px/1.3 'Inter',sans-serif;color:#E2E8F0;padding:4px 36px 8px;}
.dd-diff-body{padding:28px;display:flex;flex-direction:column;gap:16px;}
.dd-diff-line{display:flex;align-items:center;gap:18px;padding:22px 24px;border-radius:16px;font:700 28px/1.3 'Space Mono',monospace;border-left:6px solid;}
.dd-diff-line.rem{background:rgba(244,63,94,0.13);border-color:#F43F5E;color:#FECDD3;}
.dd-diff-line.add{background:rgba(74,222,128,0.13);border-color:#4ADE80;color:#DCFCE7;}
.dd-diff-line .sig{font-size:34px;font-weight:700;flex:none;}
.dd-stat{padding:36px;}
.dd-stat-top{display:flex;align-items:center;gap:28px;margin-bottom:32px;}
.dd-stat-num{font:800 76px/1 'Inter',sans-serif;letter-spacing:-0.02em;}
.dd-stat-bars{display:flex;flex-direction:column;gap:24px;}
.dd-bar-meta{display:flex;justify-content:space-between;font:700 26px 'Space Mono',monospace;color:#CBD5E1;margin-bottom:10px;}
.dd-bar-track{height:34px;border-radius:12px;background:rgba(255,255,255,0.08);overflow:hidden;}
.dd-bar-fill{height:100%;width:0%;border-radius:12px;}
.dd-stat-sub{margin-top:26px;font:600 27px/1.35 'Inter',sans-serif;color:#94A3B8;}
.dd-term-body{padding:32px;display:flex;flex-direction:column;gap:16px;min-height:300px;}
.dd-term-line{font:700 28px/1.4 'Space Mono',monospace;word-break:break-word;}
.dd-term-line.cmd{color:#22D3EE;}
.dd-term-line.ok{color:#4ADE80;}
.dd-term-line.out{color:#E2E8F0;}
.dd-cursor{width:16px;height:32px;background:${escHtml(accent)};border-radius:3px;margin-top:4px;}
.dd-flow{padding:46px 34px;}
.dd-flow-row{display:flex;align-items:center;justify-content:center;gap:14px;}
.dd-flow-node{display:flex;flex-direction:column;align-items:center;gap:14px;min-width:160px;}
.dd-flow-label{font:700 23px 'Space Mono',monospace;color:#E2E8F0;text-transform:uppercase;text-align:center;}
.dd-flow-conn{flex:1;min-width:70px;height:4px;background:repeating-linear-gradient(90deg,${escHtml(accent)} 0 12px,transparent 12px 22px);position:relative;margin-bottom:36px;}
.dd-packet{position:absolute;top:-7px;left:0%;width:18px;height:18px;border-radius:50%;background:#FFFFFF;box-shadow:0 0 18px ${escHtml(accent)};}
.dd-snap-wrap{position:relative;max-height:310px;overflow:hidden;border-bottom:1px solid rgba(148,163,184,0.18);}
.dd-snap{width:100%;display:block;object-fit:cover;}
.dd-snap-scan{position:absolute;left:0;right:0;height:4px;background:${escHtml(accent)};box-shadow:0 0 24px ${escHtml(accent)};top:20%;}
.dd-src-body{padding:32px;display:flex;flex-direction:column;gap:22px;}
.dd-src-head{display:flex;align-items:center;gap:22px;}
.dd-src-title{font:800 38px/1.2 'Inter',sans-serif;color:#FFFFFF;}
.dd-src-hl{padding:20px 24px;border-radius:16px;background:rgba(34,211,238,0.12);border-left:5px solid ${escHtml(accent)};font:600 27px/1.35 'Inter',sans-serif;color:#E2E8F0;}
</style>
</head>
<body>
  <div class="dd-bg"></div>
  <div class="dd-grid" id="grid"></div>
  <div class="dd-glow a" id="glowA"></div>
  <div class="dd-glow b" id="glowB"></div>

  <div class="dd-topbar">
    <div class="dd-subject-pill">
      <div class="mini-ic">${primaryLogo?.svg || ''}</div>
      <span>${escHtml(subject)}</span>
    </div>
    <div class="dd-brand-pill"><i></i>${escHtml(brandLabel)}</div>
  </div>
  <div class="dd-progress-track"><div class="dd-progress-fill" id="progFill"></div></div>

  <div class="dd-stage">
    ${stageClips}
  </div>

<script>
(function () {
  var totalDur = ${Number(totalVideoDur) || 35};
  var gStart = ${Number(globalStart) || 0};
  var phrases = Array.prototype.slice.call(document.querySelectorAll('.dd-phrase'));
  var grid = document.getElementById('grid');
  var glowA = document.getElementById('glowA');
  var glowB = document.getElementById('glowB');
  var progFill = document.getElementById('progFill');

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function easeOutCubic(x) { return 1 - Math.pow(1 - x, 3); }
  function easeOutBack(x) { var c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); }

  window.__seek = function (t) {
    var gt = gStart + t;
    if (progFill) progFill.style.width = (clamp01(gt / Math.max(1, totalDur)) * 100).toFixed(2) + '%';
    if (grid) grid.style.backgroundPosition = (gt * 14).toFixed(1) + 'px ' + (gt * 10).toFixed(1) + 'px';
    if (glowA) glowA.style.transform = 'translate(' + (Math.sin(gt * 0.7) * 55).toFixed(1) + 'px,' + (Math.cos(gt * 0.5) * 40).toFixed(1) + 'px)';
    if (glowB) glowB.style.transform = 'translate(' + (Math.cos(gt * 0.6) * -50).toFixed(1) + 'px,' + (Math.sin(gt * 0.4) * 35).toFixed(1) + 'px)';

    phrases.forEach(function (ph) {
      var st = parseFloat(ph.getAttribute('data-start')) || 0;
      var en = parseFloat(ph.getAttribute('data-end')) || 5;
      var pd = Math.max(0.4, en - st);
      var active = t >= st && (t < en || en >= ${Number(dur) || 5} - 0.01);
      if (!active) { ph.style.opacity = '0'; ph.style.pointerEvents = 'none'; return; }

      var lt = Math.max(0, t - st);
      var enterP = clamp01(lt / 0.34);
      var eEnter = easeOutBack(enterP);
      var drift = 1 + 0.018 * clamp01(lt / pd);
      ph.style.opacity = String(clamp01(lt / 0.16));
      ph.style.transform = 'translateY(' + ((1 - eEnter) * 34).toFixed(1) + 'px) scale(' + (drift * (0.94 + 0.06 * eEnter)).toFixed(4) + ')';

      var rings = ph.querySelectorAll('.dd-hero-ring');
      rings.forEach(function (r, idx) {
        var s = 1 + Math.sin(lt * 2.4 + idx) * 0.04;
        r.style.transform = 'translate(-50%,-72%) scale(' + s.toFixed(3) + ') rotate(' + (lt * (idx % 2 ? -12 : 14)).toFixed(1) + 'deg)';
      });

      var bars = ph.querySelectorAll('.dd-bar-fill');
      bars.forEach(function (bar, bi) {
        var target = parseFloat(bar.getAttribute('data-target')) || 50;
        var bp = easeOutCubic(clamp01((lt - 0.18 - bi * 0.14) / 0.55));
        bar.style.width = (target * bp).toFixed(1) + '%';
      });

      var pkts = ph.querySelectorAll('.dd-packet');
      pkts.forEach(function (pkt, k) {
        var prog = ((lt * 0.75 + k * 0.25) % 1) * 90;
        pkt.style.left = prog.toFixed(1) + '%';
      });

      var cur = ph.querySelector('.dd-cursor');
      if (cur) cur.style.opacity = Math.floor(lt * 3) % 2 === 0 ? '1' : '0.15';

      var scan = ph.querySelector('.dd-snap-scan');
      if (scan) scan.style.top = (15 + ((lt / pd) * 70)).toFixed(1) + '%';

      var steps = ph.querySelectorAll('[data-step]');
      steps.forEach(function (el) {
        var stepNum = Math.max(1, parseInt(el.getAttribute('data-step'), 10) || 1);
        var delay = stepNum === 1 ? 0.02 : stepNum === 2 ? Math.min(0.4, pd * 0.18) : Math.min(0.8, pd * 0.36);
        var sp = clamp01((lt - delay) / 0.32);
        var esp = easeOutCubic(sp);
        el.style.opacity = String(sp);
        if (el.classList.contains('anim-slide-l')) {
          el.style.transform = 'translateX(' + ((1 - esp) * -42).toFixed(1) + 'px)';
        } else if (el.classList.contains('anim-slide-r')) {
          el.style.transform = 'translateX(' + ((1 - esp) * 42).toFixed(1) + 'px)';
        } else if (el.classList.contains('anim-cut')) {
          var cutOsc = sp < 1 ? (1 - esp) * -28 : Math.sin(lt * 5) * 4;
          el.style.transform = 'translateY(' + cutOsc.toFixed(1) + 'px)';
        } else if (el.classList.contains('anim-pulse')) {
          var pulse = 1 + Math.sin(lt * 4.5) * 0.06;
          el.style.transform = 'scale(' + (esp * pulse).toFixed(3) + ')';
        } else if (el.classList.contains('anim-pop')) {
          var popS = 0.84 + 0.16 * easeOutBack(sp);
          // SVG <g> elements with existing transform attributes must preserve them via CSS/opacity rather than wiping transform attr
          if (!el.hasAttribute('transform')) el.style.transform = 'scale(' + popS.toFixed(3) + ')';
        } else {
          if (!el.hasAttribute('transform')) el.style.transform = 'translateY(' + ((1 - esp) * 24).toFixed(1) + 'px)';
        }
      });
    });
  };
  window.__seek(0);
})();
</script>
</body>
</html>`;
}

/** Capture a clean best-effort source screenshot for `source_card` (returns base64 data URI or ''). */
export async function captureSourceSnapshot(page, url) {
  if (!page || !url || /^https:\/\/example\./i.test(url)) return '';
  try {
    await page.setViewportSize({ width: 1080, height: 640 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 7000 });
    await page.evaluate(() => {
      for (const sel of ['[id*="cookie" i]', '[class*="cookie" i]', '[class*="banner" i]', '[role="dialog"]']) {
        document.querySelectorAll(sel).forEach((el) => { el.style.display = 'none'; });
      }
    }).catch(() => {});
    await page.waitForTimeout(350);
    const buf = await page.screenshot({ type: 'jpeg', quality: 82 });
    return buf && buf.length > 5000 ? `data:image/jpeg;base64,${buf.toString('base64')}` : '';
  } catch {
    return '';
  }
}

/** Pipe raw JPEG frames from Playwright deterministic `window.__seek(t)` directly into FFmpeg MP4. */
async function recordSectionViaBrowser(page, html, dur, outFile, { ff = resolveBinary('ffmpeg'), fps = MOTION_FPS } = {}) {
  await page.setViewportSize({ width: MOTION_WIDTH, height: MOTION_HEIGHT });
  await page.setContent(html, { waitUntil: 'load' });
  const totalFrames = Math.max(15, Math.ceil(dur * fps));

  await new Promise((resolve, reject) => {
    const proc = spawn(ff, [
      '-y', '-v', 'error',
      '-f', 'image2pipe', '-vcodec', 'mjpeg', '-r', String(fps), '-i', '-',
      '-t', String(dur), '-r', String(fps), '-pix_fmt', 'yuv420p',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
      outFile,
    ], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    proc.stderr.on('data', (d) => { err += String(d); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(outFile) && fs.statSync(outFile).size > 2000) resolve();
      else reject(new Error(`ffmpeg pipe exit ${code}: ${err.slice(-200)}`));
    });

    (async () => {
      try {
        for (let f = 0; f < totalFrames; f++) {
          const t = Math.round((f / fps) * 1000) / 1000;
          await page.evaluate((sec) => window.__seek(sec), t);
          const jpg = await page.screenshot({ type: 'jpeg', quality: 92 });
          if (!proc.stdin.write(jpg)) {
            await new Promise((r) => proc.stdin.once('drain', r));
          }
        }
        proc.stdin.end();
      } catch (e) {
        try { proc.kill(); } catch { }
        reject(e);
      }
    })();
  });
}

/** Crisp Sharp SVG -> FFmpeg fallback when no Chromium binary is installed. */
export async function renderFallbackMotionClip({ subject, scene, dur, outFile, accent = '#22D3EE', ff = resolveBinary('ffmpeg') }) {
  const logo = scene?.logo || resolveLocalLogo(subject);
  const headline = escHtml(scene?.headline || scene?.label || subject || 'DEV NEWS');
  const sub = escHtml(scene?.subline || scene?.highlight || scene?.text || '');
  const embeddedSvg = scene?.svg
    ? `<g transform="translate(200, 440)">${scene.svg}</g>`
    : `<g transform="translate(420, 520) scale(10)">${logo?.inner || ''}</g>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#080D1B"/><stop offset="1" stop-color="#050811"/></linearGradient>
    </defs>
    <rect width="1080" height="1920" fill="url(#bg)"/>
    <rect x="96" y="196" width="380" height="62" rx="31" fill="#0F172A" stroke="${escHtml(accent)}" stroke-width="2"/>
    <text x="286" y="236" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="26" fill="#F8FAFC">${escHtml(String(subject).toUpperCase().slice(0, 18))}</text>
    ${embeddedSvg}
    <text x="540" y="1020" text-anchor="middle" font-family="'Inter',sans-serif" font-weight="800" font-size="52" fill="#FFFFFF">${headline.slice(0, 28)}</text>
    <text x="540" y="1085" text-anchor="middle" font-family="'Inter',sans-serif" font-weight="600" font-size="30" fill="#CBD5E1">${sub.slice(0, 48)}</text>
  </svg>`;
  const pngFile = outFile.replace(/\.mp4$/i, '.fallback.png');
  await sharp(Buffer.from(svg)).png().toFile(pngFile);
  try {
    execFileSync(ff, [
      '-y', '-v', 'error', '-loop', '1', '-i', pngFile,
      '-vf', 'fps=30,scale=1134:2016,zoompan=z=\'min(1+0.0008*on,1.05)\':x=\'iw/2-(iw/zoom/2)\':y=\'ih/2-(ih/zoom/2)\':d=1:s=1080x1920:fps=30,format=yuv420p',
      '-t', String(dur), '-r', '30', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', outFile,
    ], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 45000 });
  } finally {
    fs.rmSync(pngFile, { force: true });
  }
}

/**
 * Render one MP4 visual clip per spoken section for a Diffday Short.
 * Returns array `{ file, start: 0, duration, sceneTypes }` matching `lineShots` contract.
 */
export async function renderDiffdayMotionShots({
  brand = {},
  script = {},
  sections = [],
  durs = [],
  plan = null,
  storyMeta = {},
  buildDir,
  browserExec = findBrowserExecutable(),
  ff = resolveBinary('ffmpeg'),
} = {}) {
  fs.mkdirSync(buildDir, { recursive: true });
  const accent = brand.accent || '#22D3EE';
  const subject = script.subject || 'DEV NEWS';
  const scenes = Array.isArray(plan?.scenes) ? plan.scenes : [];
  const totalVideoDur = durs.reduce((a, b) => a + (Number(b) || 0), 0) || 35;

  let browser = null;
  let page = null;
  let snapshotDataUri = '';
  if (browserExec) {
    try {
      browser = await chromium.launch({
        executablePath: browserExec,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      });
      page = await browser.newPage({ viewport: { width: MOTION_WIDTH, height: MOTION_HEIGHT } });
      if (storyMeta?.url && scenes.some((s) => s.type === 'source_card')) {
        const snapPage = await browser.newPage();
        snapshotDataUri = await captureSourceSnapshot(snapPage, storyMeta.url);
        await snapPage.close().catch(() => {});
      }
    } catch (e) {
      console.log(`  [motion] browser unavailable (${String(e?.message || e).slice(0, 80)}) — Sharp fallback`);
      try { if (browser) await browser.close(); } catch { }
      browser = null;
      page = null;
    }
  }

  const outShots = [];
  let globalStart = 0;
  try {
    for (let i = 0; i < sections.length; i++) {
      const dur = Math.max(1.2, Number(durs[i]) || 4);
      const phrases = scenes.filter((s) => s.sectionIndex === i);
      const usedPhrases = phrases.length ? phrases : [{
        type: 'hero_logo',
        startInSec: 0,
        duration: dur,
        headline: subject,
        subline: sections[i]?.text || '',
        logo: plan?.logo || resolveLocalLogo(subject),
      }];
      const outFile = path.resolve(`${buildDir}/motion-${i}.mp4`);
      if (page) {
        try {
          const html = buildSectionMotionHtml({
            sectionIndex: i,
            totalSections: sections.length,
            subject,
            brandLabel: brand.label || 'Diffday',
            accent,
            dur,
            phrases: usedPhrases,
            globalStart,
            totalVideoDur,
            snapshotDataUri,
          });
          await recordSectionViaBrowser(page, html, dur, outFile, { ff });
        } catch (e) {
          console.log(`  [motion] section ${i + 1} browser render failed (${String(e?.message || e).slice(0, 80)}) — fallback`);
          await renderFallbackMotionClip({ subject, scene: usedPhrases[0], dur, outFile, accent, ff });
        }
      } else {
        await renderFallbackMotionClip({ subject, scene: usedPhrases[0], dur, outFile, accent, ff });
      }
      outShots.push({
        file: outFile,
        start: 0,
        duration: dur,
        sceneTypes: usedPhrases.map((p) => p.type),
      });
      globalStart += dur;
    }
  } finally {
    try { if (browser) await browser.close(); } catch { }
  }
  return outShots;
}

/**
 * Build a subtle synthesized UI micro-SFX track (pop on phrase switches, soft
 * whoosh between sections, chime on closing) with zero external audio fetches.
 */
export function buildTechSfxTrack(scenes = [], sectionDurs = [], outWav, { ff = resolveBinary('ffmpeg'), execImpl = execFileSync } = {}) {
  const total = Math.max(2, sectionDurs.reduce((a, b) => a + (Number(b) || 0), 0));
  const sectionStarts = [];
  let acc = 0;
  for (const d of sectionDurs) { sectionStarts.push(acc); acc += Number(d) || 0; }

  const cues = [];
  for (const sc of scenes) {
    const base = sectionStarts[sc.sectionIndex] ?? 0;
    const t = Math.round((base + (Number(sc.startInSec) || 0)) * 100) / 100;
    if (t <= 0.05) continue;
    const kind = sc.sectionIndex === sectionDurs.length - 1 ? 'chime' : (sc.startInSec > 0.1 ? 'pop' : 'whoosh');
    cues.push({ t, kind });
  }
  if (!cues.length || !outWav) return null;

  const inputs = [];
  const delays = [];
  const maxCues = cues.slice(0, 10);
  maxCues.forEach((c, idx) => {
    const expr = c.kind === 'chime'
      ? `aevalsrc='sin(660*2*PI*t)*exp(-7*t)*0.32+sin(990*2*PI*(t-0.06))*exp(-7*(t-0.06))*gt(t,0.06)*0.28':d=0.35`
      : c.kind === 'whoosh'
        ? `anoisesrc=color=pink:d=0.22,bandpass=f=900:width_type=h:w=600,volume=0.28,afade=t=in:d=0.05,afade=t=out:st=0.09:d=0.13`
        : `aevalsrc='sin((440+t*2400)*2*PI*t)*exp(-28*t)*0.35':d=0.12`;
    inputs.push('-f', 'lavfi', '-i', expr);
    const ms = Math.round(c.t * 1000);
    delays.push(`[${idx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=${ms}|${ms}[sx${idx}]`);
  });
  const mix = maxCues.map((_, idx) => `[sx${idx}]`).join('') + `amix=inputs=${maxCues.length}:normalize=0,volume=0.38,apad,atrim=0:${total.toFixed(2)}[out]`;

  try {
    execImpl(ff, ['-y', '-v', 'error', ...inputs, '-filter_complex', `${delays.join(';')};${mix}`, '-map', '[out]', '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', outWav], {
      stdio: ['ignore', 'ignore', 'pipe'], timeout: 25000,
    });
    return fs.existsSync(outWav) && fs.statSync(outWav).size > 2000 ? outWav : null;
  } catch {
    return null;
  }
}

/**
 * Render a clean 9:16 backdrop (dark grid + glowing brand logo, no small text)
 * so renderYouTubeThumbnail can place the big Anton headline cleanly without overlap.
 */
export async function renderMotionThumbBackdrop({ logo, accent = '#22D3EE', outFile }) {
  const brandColor = logo?.color || accent;
  const inner = logo?.inner || '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
    <defs>
      <radialGradient id="rg" cx="0.5" cy="0.68" r="0.45">
        <stop offset="0%" stop-color="${escHtml(brandColor)}" stop-opacity="0.34"/>
        <stop offset="55%" stop-color="${escHtml(accent)}" stop-opacity="0.10"/>
        <stop offset="100%" stop-color="#050811" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#080D1B"/><stop offset="100%" stop-color="#050811"/>
      </linearGradient>
    </defs>
    <rect width="1080" height="1920" fill="url(#bg)"/>
    <rect width="1080" height="1920" fill="url(#rg)"/>
    <g opacity="0.16" stroke="${escHtml(accent)}" stroke-width="1">
      ${Array.from({ length: 16 }, (_, k) => `<line x1="${(k + 1) * 64}" y1="0" x2="${(k + 1) * 64}" y2="1920"/>`).join('')}
      ${Array.from({ length: 29 }, (_, k) => `<line x1="0" y1="${(k + 1) * 64}" x2="1080" y2="${(k + 1) * 64}"/>`).join('')}
    </g>
    <circle cx="540" cy="1340" r="165" fill="#0F172A" fill-opacity="0.88" stroke="${escHtml(brandColor)}" stroke-opacity="0.65" stroke-width="4"/>
    <g transform="translate(420, 1220) scale(10)">${inner}</g>
  </svg>`;
  await sharp(Buffer.from(svg)).jpeg({ quality: 92 }).toFile(outFile);
  return outFile;
}

