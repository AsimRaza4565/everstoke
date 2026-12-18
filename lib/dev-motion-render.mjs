// HTML/CSS/SVG deterministic motion graphics renderer for Diffday Shorts.
// Uses Playwright + local Chrome/Chromium (with bundled repo fonts, zero CDN
// calls) to step a deterministic timeline frame-by-frame into FFmpeg, keeping
// visuals bold and readable inside the 9:16 safe zone above captions (y=1260).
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

function renderSceneMarkup(scene, { accent = '#22D3EE' } = {}) {
  const logo = scene.logo || resolveLocalLogo('code');
  const c = logo?.color || accent;

  switch (scene.type) {
    case 'hero_logo':
      return `<div class="dd-hero">
        <div class="dd-hero-ring" style="border-color:${escHtml(c)}44;"></div>
        <div class="dd-hero-ring r2" style="border-color:${escHtml(accent)}33;"></div>
        <div class="anim-pop" data-step="1">${logoBadgeHtml(logo, 184, accent)}</div>
        ${scene.badge ? `<div class="dd-badge anim-pop" data-step="1" style="border-color:${escHtml(accent)}66;color:${escHtml(accent)};"><span class="dd-dot" style="background:${escHtml(accent)};"></span>${escHtml(scene.badge)}</div>` : ''}
        <div class="dd-hero-title anim-slide-u" data-step="2">${escHtml(scene.headline || 'DEV UPDATE')}</div>
        ${scene.domain ? `<div class="dd-domain anim-pop" data-step="3">${escHtml(scene.domain)}</div>` : ''}
      </div>`;

    case 'metaphor_svg':
      return `<div class="dd-card dd-svg-card">
        <div class="dd-win-bar"><i></i><i></i><i></i><span>${escHtml((logo?.title || 'scene').toLowerCase())}.svg</span></div>
        <div class="dd-svg-stage">${scene.svg || ''}</div>
        ${scene.label ? `<div class="dd-svg-cap anim-slide-u" data-step="2">${escHtml(scene.label)}</div>` : ''}
      </div>`;

    case 'plan_card': {
      const rows = (scene.items || []).map((it, k) => {
        const itLogo = resolveLocalLogo(it.icon || 'check');
        const tone = it.tone === 'green' ? '#4ADE80' : it.tone === 'amber' ? '#FBBF24' : it.tone === 'rose' ? '#F43F5E' : accent;
        return `<div class="dd-plan-row anim-slide-r" data-step="${Math.min(3, k + 1)}">
          ${logoBadgeHtml(itLogo, 84, tone)}
          <div class="dd-plan-label">${escHtml(it.label)}</div>
          <div class="dd-plan-status" style="color:${tone};border-color:${tone}55;background:${tone}1A;">${escHtml(it.status)}</div>
        </div>`;
      }).join('');
      return `<div class="dd-card dd-plan">
        <div class="dd-win-bar"><i></i><i></i><i></i><span>${escHtml(scene.title || 'ROLLOUT')}</span><span class="dd-tag-pill">STATUS</span></div>
        <div class="dd-plan-body">${rows}</div>
        ${scene.caption ? `<div class="dd-svg-cap anim-slide-u" data-step="3">${escHtml(scene.caption)}</div>` : ''}
      </div>`;
    }

    case 'diff_card': {
      const rem = (scene.removed || []).map((l, k) => `<div class="dd-diff-line rem anim-slide-l" data-step="${Math.min(3, k + 1)}"><span class="sig">-</span><span class="txt">${escHtml(l)}</span></div>`).join('');
      const add = (scene.added || []).map((l, k) => `<div class="dd-diff-line add anim-slide-r" data-step="${Math.min(3, k + 2)}"><span class="sig">+</span><span class="txt">${escHtml(l)}</span></div>`).join('');
      return `<div class="dd-card dd-diff">
        <div class="dd-win-bar"><i></i><i></i><i></i><span>${escHtml(scene.title || 'diff.txt')}</span><span class="dd-tag-pill">DIFF</span></div>
        <div class="dd-diff-body">${rem}${add}</div>
      </div>`;
    }

    case 'stat_chart': {
      const headline = String(scene.headline || 'UPDATE');
      const numSize = headline.length > 16 ? 40 : headline.length > 11 ? 52 : 74;
      const bars = (scene.bars || []).map((b, k) => {
        const tone = b.tone === 'green' ? '#4ADE80' : b.tone === 'rose' ? '#F43F5E' : b.tone === 'accent' ? accent : '#64748B';
        return `<div class="dd-bar-row anim-slide-u" data-step="${Math.min(3, k + 1)}">
          <div class="dd-bar-meta"><span>${escHtml(b.label)}</span><span style="color:${tone}">${Math.round(b.value)}%</span></div>
          <div class="dd-bar-track"><div class="dd-bar-fill" data-target="${Math.max(8, Math.min(100, Number(b.value) || 50))}" style="background:${tone};box-shadow:0 0 20px ${tone}55;"></div></div>
        </div>`;
      }).join('');
      return `<div class="dd-card dd-stat">
        <div class="dd-stat-top anim-pop" data-step="1">
          ${logoBadgeHtml(logo, 96, accent)}
          <div class="dd-stat-num" style="color:${escHtml(accent)};font-size:${numSize}px">${escHtml(headline)}</div>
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
        <div class="dd-win-bar"><i></i><i></i><i></i><span>${escHtml(scene.tab || 'terminal')}</span><span class="dd-tag-pill">CODE</span></div>
        <div class="dd-term-body">${lines}<div class="dd-cursor"></div></div>
      </div>`;
    }

    case 'flow_diagram': {
      const nodes = scene.nodes || [];
      const row = nodes.map((n, k) => {
        const nLogo = resolveLocalLogo(n.icon || n.label);
        const nodeHtml = `<div class="dd-flow-node anim-pop" data-step="${Math.min(3, k + 1)}">
          ${logoBadgeHtml(nLogo, 112, accent)}
          <div class="dd-flow-label">${escHtml(n.label)}</div>
        </div>`;
        const connHtml = k < nodes.length - 1
          ? `<div class="dd-flow-conn anim-draw" data-step="${Math.min(3, k + 1)}"><span class="dd-packet"></span></div>`
          : '';
        return nodeHtml + connHtml;
      }).join('');
      return `<div class="dd-card dd-flow">
        <div class="dd-flow-row">${row}</div>
        ${scene.caption ? `<div class="dd-svg-cap dd-flow-cap anim-slide-u" data-step="3">${escHtml(scene.caption)}</div>` : ''}
      </div>`;
    }

    default: { // source_card — crisp bold editorial card readable at mobile size
      return `<div class="dd-card dd-source">
        <div class="dd-win-bar"><i></i><i></i><i></i><span>${escHtml(scene.source || 'Dev News')}</span><span class="dd-tag-pill">SOURCE</span></div>
        <div class="dd-src-body">
          <div class="dd-src-head anim-slide-u" data-step="1">${logoBadgeHtml(logo, 98, accent)}<div class="dd-src-title">${escHtml(scene.headline || '')}</div></div>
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
  subject = 'DEV NEWS',
  brandLabel = 'Diffday',
  accent = '#22D3EE',
  dur = 5,
  phrases = [],
  globalStart = 0,
} = {}) {
  const fontCss = loadEmbeddedDevFontsCss();
  const stageClips = phrases.map((p, idx) => {
    const start = Number(p.startInSec) || 0;
    const end = idx < phrases.length - 1 ? Number(phrases[idx + 1].startInSec) : dur;
    return `
      <div class="dd-phrase" id="phrase-${idx}" data-start="${start}" data-end="${end}" data-dur="${Math.max(0.5, end - start)}">
        ${renderSceneMarkup(p, { accent })}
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
.dd-topbar{position:absolute;top:176px;left:80px;right:80px;display:flex;align-items:center;justify-content:space-between;gap:16px;z-index:10;}
.dd-subject-pill{display:inline-flex;align-items:center;gap:14px;padding:13px 26px;border-radius:999px;background:rgba(15,23,42,0.88);border:1.5px solid rgba(34,211,238,0.42);backdrop-filter:blur(10px);box-shadow:0 8px 30px rgba(0,0,0,0.45);}
.dd-subject-pill .mini-ic{width:34px;height:34px;display:flex;align-items:center;justify-content:center;}
.dd-subject-pill .mini-ic svg{width:100%;height:100%;}
.dd-subject-pill span{font:700 28px 'Space Mono',monospace;letter-spacing:0.12em;color:#F8FAFC;text-transform:uppercase;}
.dd-brand-pill{font:700 24px 'Space Mono',monospace;letter-spacing:0.22em;color:rgba(248,250,252,0.62);text-transform:uppercase;display:flex;align-items:center;gap:10px;}
.dd-brand-pill i{width:10px;height:10px;border-radius:50%;background:${escHtml(accent)};box-shadow:0 0 12px ${escHtml(accent)};display:inline-block;}
.dd-stage{position:absolute;top:280px;left:70px;right:70px;height:860px;display:flex;align-items:center;justify-content:center;z-index:8;}
.dd-phrase{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;opacity:0;}
.dd-logo-box{border-radius:30px;background:rgba(15,23,42,0.94);border:2px solid rgba(34,211,238,0.42);display:flex;align-items:center;justify-content:center;flex:none;}
.dd-logo-inner svg{width:100%;height:100%;display:block;}
.dd-hero{width:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:30px;text-align:center;position:relative;padding:24px;}
.dd-hero-ring{position:absolute;width:390px;height:390px;border-radius:50%;border:1.5px dashed;top:50%;left:50%;transform:translate(-50%,-72%);pointer-events:none;}
.dd-hero-ring.r2{width:520px;height:520px;border-style:solid;}
.dd-badge{display:inline-flex;align-items:center;gap:10px;padding:12px 26px;border-radius:999px;background:rgba(15,23,42,0.9);border:1.5px solid;font:700 24px 'Space Mono',monospace;letter-spacing:0.18em;}
.dd-dot{width:10px;height:10px;border-radius:50%;}
.dd-hero-title{font:800 76px/1.08 'Inter',sans-serif;letter-spacing:-0.02em;color:#FFFFFF;max-width:880px;text-shadow:0 8px 34px rgba(0,0,0,0.65);}
.dd-domain{font:400 25px 'Space Mono',monospace;color:rgba(148,163,184,0.88);padding:10px 20px;border-radius:10px;background:rgba(15,23,42,0.75);border:1px solid rgba(148,163,184,0.22);}
.dd-card{width:920px;border-radius:30px;background:rgba(13,19,35,0.94);border:1.5px solid rgba(148,163,184,0.24);box-shadow:0 30px 90px rgba(0,0,0,0.65),inset 0 1px 0 rgba(255,255,255,0.06);overflow:hidden;}
.dd-win-bar{display:flex;align-items:center;gap:12px;padding:22px 28px;background:rgba(255,255,255,0.03);border-bottom:1px solid rgba(148,163,184,0.16);font:700 24px 'Space Mono',monospace;color:#94A3B8;}
.dd-win-bar i{width:14px;height:14px;border-radius:50%;background:#F43F5E;display:inline-block;}
.dd-win-bar i:nth-child(2){background:#FBBF24;}
.dd-win-bar i:nth-child(3){background:#4ADE80;}
.dd-win-bar span:first-of-type{margin-left:8px;}
.dd-tag-pill{margin-left:auto;font-size:18px;letter-spacing:0.16em;padding:6px 14px;border-radius:8px;background:rgba(34,211,238,0.12);color:${escHtml(accent)};border:1px solid rgba(34,211,238,0.3);}
.dd-svg-card{display:flex;flex-direction:column;padding-bottom:28px;}
.dd-svg-stage{padding:24px 28px 12px;display:flex;align-items:center;justify-content:center;}
.dd-svg-stage svg{width:100%;max-width:780px;height:auto;max-height:540px;display:block;}
.dd-svg-cap{text-align:center;font:700 32px/1.3 'Inter',sans-serif;color:#F1F5F9;padding:8px 38px 10px;}
.dd-plan{display:flex;flex-direction:column;padding-bottom:28px;}
.dd-plan-body{padding:32px;display:flex;flex-direction:column;gap:20px;}
.dd-plan-row{display:flex;align-items:center;gap:22px;padding:20px 24px;border-radius:20px;background:rgba(255,255,255,0.035);border:1.5px solid rgba(148,163,184,0.18);}
.dd-plan-label{font:700 34px/1.2 'Inter',sans-serif;color:#F8FAFC;}
.dd-plan-status{margin-left:auto;padding:10px 18px;border-radius:12px;border:1.5px solid;font:700 22px 'Space Mono',monospace;letter-spacing:0.06em;white-space:nowrap;}
.dd-diff-body{padding:32px;display:flex;flex-direction:column;gap:18px;}
.dd-diff-line{display:flex;align-items:center;gap:18px;padding:24px 26px;border-radius:18px;font:700 31px/1.32 'Space Mono',monospace;border-left:6px solid;}
.dd-diff-line.rem{background:rgba(244,63,94,0.14);border-color:#F43F5E;color:#FECDD3;}
.dd-diff-line.add{background:rgba(74,222,128,0.14);border-color:#4ADE80;color:#DCFCE7;}
.dd-diff-line .sig{font-size:36px;font-weight:700;flex:none;}
.dd-stat{padding:40px;}
.dd-stat-top{display:flex;align-items:center;gap:28px;margin-bottom:34px;}
.dd-stat-num{font:800 72px/1.05 'Inter',sans-serif;letter-spacing:-0.02em;word-break:normal;}
.dd-stat-bars{display:flex;flex-direction:column;gap:26px;}
.dd-bar-meta{display:flex;justify-content:space-between;font:700 28px 'Space Mono',monospace;color:#CBD5E1;margin-bottom:12px;}
.dd-bar-track{height:38px;border-radius:12px;background:rgba(255,255,255,0.08);overflow:hidden;}
.dd-bar-fill{height:100%;width:0%;border-radius:12px;}
.dd-stat-sub{margin-top:30px;font:600 30px/1.35 'Inter',sans-serif;color:#CBD5E1;}
.dd-term-body{padding:36px;display:flex;flex-direction:column;gap:18px;min-height:310px;}
.dd-term-line{font:700 30px/1.4 'Space Mono',monospace;word-break:break-word;}
.dd-term-line.cmd{color:#22D3EE;}
.dd-term-line.ok{color:#4ADE80;}
.dd-term-line.out{color:#E2E8F0;}
.dd-cursor{width:16px;height:34px;background:${escHtml(accent)};border-radius:3px;margin-top:4px;}
.dd-flow{padding:48px 36px 36px;display:flex;flex-direction:column;gap:38px;}
.dd-flow-row{display:flex;align-items:center;justify-content:center;gap:16px;}
.dd-flow-node{display:flex;flex-direction:column;align-items:center;gap:18px;min-width:170px;}
.dd-flow-label{font:700 24px 'Space Mono',monospace;color:#E2E8F0;text-transform:uppercase;text-align:center;}
.dd-flow-conn{flex:1;min-width:66px;height:4px;background:repeating-linear-gradient(90deg,${escHtml(accent)} 0 12px,transparent 12px 22px);position:relative;margin-bottom:46px;}
.dd-packet{position:absolute;top:-7px;left:0%;width:18px;height:18px;border-radius:50%;background:#FFFFFF;box-shadow:0 0 18px ${escHtml(accent)};}
.dd-flow-cap{margin-top:4px;}
.dd-src-body{padding:40px 36px;display:flex;flex-direction:column;gap:28px;}
.dd-src-head{display:flex;align-items:center;gap:26px;}
.dd-src-title{font:800 44px/1.18 'Inter',sans-serif;color:#FFFFFF;}
.dd-src-hl{padding:26px 28px;border-radius:18px;background:rgba(34,211,238,0.12);border-left:6px solid ${escHtml(accent)};font:600 32px/1.35 'Inter',sans-serif;color:#F1F5F9;}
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

  <div class="dd-stage">
    ${stageClips}
  </div>

<script>
(function () {
  var gStart = ${Number(globalStart) || 0};
  var phrases = Array.prototype.slice.call(document.querySelectorAll('.dd-phrase'));
  var grid = document.getElementById('grid');
  var glowA = document.getElementById('glowA');
  var glowB = document.getElementById('glowB');

  document.querySelectorAll('[data-step]').forEach(function (el) {
    if (el instanceof SVGElement) {
      el.setAttribute('data-base-tf', el.getAttribute('transform') || '');
    }
  });

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function easeOutCubic(x) { return 1 - Math.pow(1 - x, 3); }
  function easeOutBack(x) { var c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); }

  window.__seek = function (t) {
    var gt = gStart + t;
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
        var bp = easeOutCubic(clamp01((lt - 0.14 - bi * 0.12) / 0.5));
        bar.style.width = (target * bp).toFixed(1) + '%';
      });

      var pkts = ph.querySelectorAll('.dd-packet');
      pkts.forEach(function (pkt, k) {
        var prog = ((lt * 0.75 + k * 0.25) % 1) * 90;
        pkt.style.left = prog.toFixed(1) + '%';
      });

      var cur = ph.querySelector('.dd-cursor');
      if (cur) cur.style.opacity = Math.floor(lt * 3) % 2 === 0 ? '1' : '0.15';

      var steps = ph.querySelectorAll('[data-step]');
      steps.forEach(function (el) {
        var stepNum = Math.max(1, parseInt(el.getAttribute('data-step'), 10) || 1);
        var delay = stepNum === 1 ? 0.02 : stepNum === 2 ? Math.min(0.4, pd * 0.18) : Math.min(0.8, pd * 0.36);
        var sp = clamp01((lt - delay) / 0.32);
        var esp = easeOutCubic(sp);
        el.style.opacity = String(sp);

        if (el instanceof SVGElement) {
          var base = el.getAttribute('data-base-tf') || '';
          var dx = 0, dy = 0, extra = '';
          if (el.classList.contains('anim-slide-l')) dx = (1 - esp) * -36;
          else if (el.classList.contains('anim-slide-r')) dx = (1 - esp) * 36;
          else if (el.classList.contains('anim-cut')) dy = sp < 1 ? (1 - esp) * -24 : Math.sin(lt * 5) * 4;
          else if (el.classList.contains('anim-pulse') && !base) extra = ' scale(' + (0.9 + 0.1 * esp + Math.sin(lt * 4.5) * 0.04).toFixed(3) + ')';
          var tf = (dx || dy ? 'translate(' + dx.toFixed(1) + ',' + dy.toFixed(1) + ') ' : '') + base + extra;
          if (tf.trim()) el.setAttribute('transform', tf.trim());
          else el.removeAttribute('transform');
          return;
        }

        if (el.classList.contains('anim-slide-l')) {
          el.style.transform = 'translateX(' + ((1 - esp) * -42).toFixed(1) + 'px)';
        } else if (el.classList.contains('anim-slide-r')) {
          el.style.transform = 'translateX(' + ((1 - esp) * 42).toFixed(1) + 'px)';
        } else if (el.classList.contains('anim-pulse')) {
          var pulse = 1 + Math.sin(lt * 4.5) * 0.06;
          el.style.transform = 'scale(' + (esp * pulse).toFixed(3) + ')';
        } else if (el.classList.contains('anim-pop')) {
          var popS = 0.84 + 0.16 * easeOutBack(sp);
          el.style.transform = 'scale(' + popS.toFixed(3) + ')';
        } else {
          el.style.transform = 'translateY(' + ((1 - esp) * 24).toFixed(1) + 'px)';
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
  const sub = escHtml(scene?.type === 'hero_logo' ? (scene?.domain || '') : (scene?.highlight || scene?.caption || ''));
  const embeddedSvg = scene?.svg
    ? `<g transform="translate(200, 420)">${scene.svg}</g>`
    : `<g transform="translate(420, 480) scale(10)">${logo?.inner || ''}</g>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#080D1B"/><stop offset="1" stop-color="#050811"/></linearGradient>
    </defs>
    <rect width="1080" height="1920" fill="url(#bg)"/>
    <rect x="80" y="176" width="380" height="64" rx="32" fill="#0F172A" stroke="${escHtml(accent)}" stroke-width="2"/>
    <text x="270" y="218" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="28" fill="#F8FAFC">${escHtml(String(subject).toUpperCase().slice(0, 18))}</text>
    ${embeddedSvg}
    <text x="540" y="1000" text-anchor="middle" font-family="'Inter',sans-serif" font-weight="800" font-size="54" fill="#FFFFFF">${headline.slice(0, 28)}</text>
    <text x="540" y="1070" text-anchor="middle" font-family="'Inter',sans-serif" font-weight="600" font-size="32" fill="#CBD5E1">${sub.slice(0, 48)}</text>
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
  buildDir,
  browserExec = findBrowserExecutable(),
  ff = resolveBinary('ffmpeg'),
} = {}) {
  fs.mkdirSync(buildDir, { recursive: true });
  const accent = brand.accent || '#22D3EE';
  const subject = script.subject || 'DEV NEWS';
  const scenes = Array.isArray(plan?.scenes) ? plan.scenes : [];

  let browser = null;
  let page = null;
  if (browserExec) {
    try {
      browser = await chromium.launch({
        executablePath: browserExec,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      });
      page = await browser.newPage({ viewport: { width: MOTION_WIDTH, height: MOTION_HEIGHT } });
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
        logo: plan?.logo || resolveLocalLogo(subject),
      }];
      const outFile = path.resolve(`${buildDir}/motion-${i}.mp4`);
      if (page) {
        try {
          const html = buildSectionMotionHtml({
            subject,
            brandLabel: brand.label || 'Diffday',
            accent,
            dur,
            phrases: usedPhrases,
            globalStart,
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
