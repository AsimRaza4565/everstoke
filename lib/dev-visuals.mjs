// Per-phrase developer motion visual planner for Diffday (brollMode: 'motion').
// Splits spoken sections along Whisper word boundaries into ~2.5-4.5s phrases,
// resolves real brand/tech logos, asks Gemini for a varied visual storyboard
// (including bespoke animated SVG drawings with injected real logos), validates
// every SVG cleanly, and falls back deterministically so no video ever fails.
import { splitPoint } from './line-footage.mjs';
import { geminiJson, DEFAULT_URDU_MODELS } from './gemini-text.mjs';
import { resolveLocalLogo, resolveStoryLogos, resolveTopicLogo } from './tech-logos.mjs';

export const PHRASE_SPLIT_SECONDS = 4.4;
export const SCENE_TYPES = new Set([
  'hero_logo',
  'metaphor_svg',
  'diff_card',
  'stat_chart',
  'code_terminal',
  'flow_diagram',
  'source_card',
]);

const escXml = (s) => String(s || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

/**
 * Split each spoken section into 1 or 2 timed phrase cues using Whisper word
 * boundaries (via splitPoint) so visuals change cleanly with spoken phrases.
 */
export function planVisualPhrases(sections = [], voices = [], durs = [], { splitSeconds = PHRASE_SPLIT_SECONDS } = {}) {
  const out = [];
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i] || {};
    const text = String(sec.cap || sec.text || '').trim();
    const dur = Math.max(1.2, Number(durs[i]) || 3.5);
    const words = Array.isArray(voices[i]?.words) ? voices[i].words : [];
    const allowSplit = i > 0 && i < sections.length - 1;
    const cutAt = allowSplit ? splitPoint(words, dur, splitSeconds) : null;

    if (cutAt && words.length >= 4) {
      const splitIdx = words.findIndex((w) => Number(w?.s) >= cutAt);
      const cutWordIdx = splitIdx > 0 ? splitIdx : Math.floor(words.length / 2);
      const w1 = words.slice(0, cutWordIdx);
      const w2 = words.slice(cutWordIdx).map((w) => ({
        ...w,
        s: Math.max(0, Math.round((Number(w.s) - cutAt) * 1000) / 1000),
      }));
      const t1 = w1.map((w) => w.w).join(' ').trim() || text;
      const t2 = w2.map((w) => w.w).join(' ').trim() || text;
      const d1 = Math.round(cutAt * 100) / 100;
      const d2 = Math.max(1.2, Math.round((dur - cutAt) * 100) / 100);
      out.push({ id: `s${i}p0`, sectionIndex: i, phraseIndex: 0, text: t1, fullSectionText: text, words: w1, startInSec: 0, duration: d1 });
      out.push({ id: `s${i}p1`, sectionIndex: i, phraseIndex: 1, text: t2, fullSectionText: text, words: w2, startInSec: d1, duration: d2 });
    } else {
      out.push({ id: `s${i}p0`, sectionIndex: i, phraseIndex: 0, text, fullSectionText: text, words, startInSec: 0, duration: Math.round(dur * 100) / 100 });
    }
  }
  return out;
}

/**
 * Validate and sanitize a Gemini-authored SVG drawing (`680x480`), injecting the
 * real vector brand logo into `{{LOGO}}` (or top-left badge if omitted).
 */
export function sanitizeSceneSvg(rawSvg, logo, { accent = '#22D3EE' } = {}) {
  let s = String(rawSvg || '').trim();
  if (!s) return null;
  const start = s.indexOf('<svg');
  const end = s.lastIndexOf('</svg>');
  if (start < 0 || end < 0) return null;
  s = s.slice(start, end + 6);

  // Security & determinism checks
  if (/<script|<foreignObject|<iframe|<embed|<object|javascript:|on[a-z]+\s*=|https?:\/\//i.test(s)) return null;
  const shapeCount = (s.match(/<(rect|circle|ellipse|path|line|polygon|polyline)\b/gi) || []).length;
  if (shapeCount < 3) return null;

  // Normalize outer <svg> header to consistent 680x480 drawing canvas
  s = s.replace(/^<svg\b[^>]*>/i, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 480" width="680" height="480">');

  const safeInner = logo?.inner || '';
  const logoGroup = `<g class="injected-brand-logo">${safeInner}</g>`;
  if (/\{\{\s*LOGO\s*\}\}/i.test(s)) {
    // Wrap inside scaled 24->84px badge centered around local origin unless placed inside transform
    s = s.replace(/\{\{\s*LOGO\s*\}\}/gi, `<g transform="translate(-42,-42) scale(3.5)">${logoGroup}</g>`);
  } else if (safeInner) {
    // Auto-place real brand mark in a clean corner badge so brand accuracy stays high
    const badge = `<g class="anim-pop" data-step="1" transform="translate(36, 26)">
      <rect x="0" y="0" width="76" height="76" rx="18" fill="rgba(15,23,42,0.92)" stroke="${escXml(logo?.color || accent)}" stroke-width="2.5"/>
      <g transform="translate(14,14) scale(2)">${logoGroup}</g>
    </g>`;
    s = s.replace(/<\/svg>$/i, `${badge}</svg>`);
  }
  return s;
}

/**
 * Hand-crafted animated SVG metaphors (680x480) with real brand logo injected.
 * Used as a crisp deterministic fallback or when LLM SVG is omitted/rejected.
 */
export function buildFallbackMetaphorSvg(kind, { logo, secondaryLogo = null, accent = '#22D3EE', labels = [] } = {}) {
  const brandColor = logo?.color || accent;
  const secColor = secondaryLogo?.color || '#4ADE80';
  const l0 = escXml(labels[0] || 'INPUT');
  const l1 = escXml(labels[1] || 'OUTPUT');
  const badge = (x, y, scale, item, glow) => `
    <g class="anim-pop" data-step="1" transform="translate(${x},${y})">
      <rect x="-58" y="-58" width="116" height="116" rx="28" fill="#0F172A" stroke="${escXml(glow)}" stroke-width="3"/>
      <g transform="translate(${-12 * scale},${-12 * scale}) scale(${scale})">${item?.inner || ''}</g>
    </g>`;

  switch (kind) {
    case 'cut_tokens':
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 480" width="680" height="480">
        ${badge(128, 225, 2.8, logo, brandColor)}
        <g class="anim-slide-l" data-step="1">
          <rect x="228" y="128" width="96" height="54" rx="12" fill="rgba(34,211,238,0.16)" stroke="#22D3EE" stroke-width="2.2"/>
          <text x="276" y="161" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="18" fill="#E2E8F0">TOK</text>
          <rect x="228" y="198" width="96" height="54" rx="12" fill="rgba(34,211,238,0.16)" stroke="#22D3EE" stroke-width="2.2"/>
          <text x="276" y="231" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="18" fill="#E2E8F0">TOK</text>
          <rect x="228" y="268" width="96" height="54" rx="12" fill="rgba(34,211,238,0.16)" stroke="#22D3EE" stroke-width="2.2"/>
          <text x="276" y="301" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="18" fill="#E2E8F0">TOK</text>
        </g>
        <g class="anim-cut" data-step="2">
          <line x1="364" y1="92" x2="364" y2="358" stroke="#F43F5E" stroke-width="5" stroke-dasharray="10 8" stroke-linecap="round"/>
          <circle cx="364" cy="92" r="10" fill="#F43F5E"/>
          <g transform="translate(340,368) scale(2)">
            <circle cx="6.5" cy="7.5" r="2.5" fill="none" stroke="#F43F5E" stroke-width="2"/>
            <circle cx="6.5" cy="16.5" r="2.5" fill="none" stroke="#F43F5E" stroke-width="2"/>
            <path d="M8.8 9.2 20 17.5M8.8 14.8 20 6.5" stroke="#F43F5E" stroke-width="2.2" stroke-linecap="round"/>
          </g>
        </g>
        <g class="anim-slide-r" data-step="3" opacity="0.48">
          <rect x="408" y="128" width="76" height="54" rx="12" fill="rgba(244,63,94,0.14)" stroke="#F43F5E" stroke-width="2" stroke-dasharray="5 4"/>
          <rect x="408" y="198" width="76" height="54" rx="12" fill="rgba(244,63,94,0.14)" stroke="#F43F5E" stroke-width="2" stroke-dasharray="5 4"/>
          <rect x="408" y="268" width="76" height="54" rx="12" fill="rgba(244,63,94,0.14)" stroke="#F43F5E" stroke-width="2" stroke-dasharray="5 4"/>
        </g>
        <g class="anim-pop" data-step="3">
          <rect x="506" y="192" width="136" height="66" rx="16" fill="rgba(74,222,128,0.18)" stroke="#4ADE80" stroke-width="2.5"/>
          <text x="574" y="233" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="24" fill="#4ADE80">${l1 || 'TRIMMED'}</text>
        </g>
      </svg>`;

    case 'cache_hit':
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 480" width="680" height="480">
        ${badge(126, 235, 2.8, logo, brandColor)}
        <g class="anim-draw" data-step="1">
          <path d="M196 235 L312 235" stroke="${escXml(accent)}" stroke-width="5" stroke-dasharray="10 8" stroke-linecap="round"/>
        </g>
        <g class="anim-pop" data-step="2">
          <rect x="322" y="135" width="150" height="200" rx="22" fill="#0F172A" stroke="#4ADE80" stroke-width="3"/>
          <ellipse cx="397" cy="175" rx="44" ry="16" fill="rgba(74,222,128,0.2)" stroke="#4ADE80" stroke-width="2.5"/>
          <path d="M353 175v70c0 9 20 16 44 16s44-7 44-16v-70" fill="none" stroke="#4ADE80" stroke-width="2.5"/>
          <text x="397" y="305" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="20" fill="#4ADE80">CACHED</text>
        </g>
        <g class="anim-slide-r" data-step="3">
          <path d="M482 235 L546 235" stroke="#4ADE80" stroke-width="5" stroke-linecap="round"/>
          <rect x="546" y="198" width="110" height="74" rx="16" fill="rgba(74,222,128,0.18)" stroke="#4ADE80" stroke-width="2.5"/>
          <text x="601" y="242" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="20" fill="#F8FAFC">${l1 || 'FAST'}</text>
        </g>
      </svg>`;

    case 'shield_fix':
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 480" width="680" height="480">
        ${badge(140, 235, 2.8, logo, brandColor)}
        <g class="anim-pop" data-step="2">
          <path d="M348 112 L252 152 V234 C252 300 293 356 348 376 C403 356 444 300 444 234 V152 Z" fill="rgba(74,222,128,0.14)" stroke="#4ADE80" stroke-width="4"/>
          <path d="M312 242 L338 268 L392 208" fill="none" stroke="#4ADE80" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>
        </g>
        <g class="anim-slide-r" data-step="3">
          <rect x="484" y="182" width="160" height="106" rx="18" fill="rgba(244,63,94,0.14)" stroke="#F43F5E" stroke-width="2.5"/>
          <line x1="518" y1="210" x2="610" y2="260" stroke="#F43F5E" stroke-width="5" stroke-linecap="round"/>
          <line x1="610" y1="210" x2="518" y2="260" stroke="#F43F5E" stroke-width="5" stroke-linecap="round"/>
          <text x="564" y="318" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="18" fill="#FDA4AF">${l0 || 'BLOCKED'}</text>
        </g>
      </svg>`;

    case 'speed_boost':
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 480" width="680" height="480">
        ${badge(132, 235, 2.8, logo, brandColor)}
        <g class="anim-slide-l" data-step="1">
          <text x="230" y="156" font-family="'Space Mono',monospace" font-weight="700" font-size="20" fill="#94A3B8">OLD</text>
          <rect x="230" y="170" width="380" height="36" rx="10" fill="rgba(148,163,184,0.22)" stroke="#64748B" stroke-width="2"/>
        </g>
        <g class="anim-slide-r" data-step="2">
          <text x="230" y="256" font-family="'Space Mono',monospace" font-weight="700" font-size="20" fill="${escXml(accent)}">NEW</text>
          <rect x="230" y="270" width="160" height="40" rx="10" fill="rgba(34,211,238,0.24)" stroke="${escXml(accent)}" stroke-width="2.5"/>
          <text x="415" y="298" font-family="'Space Mono',monospace" font-weight="700" font-size="24" fill="#4ADE80">${l1 || 'FASTER'}</text>
        </g>
        <g class="anim-pulse" data-step="3" transform="translate(566,258) scale(2.1)">
          <path d="M13 2 4 14h6l-1 8 9-12h-6l1-8z" fill="#FBBF24" stroke="#FBBF24" stroke-width="1.5" stroke-linejoin="round"/>
        </g>
      </svg>`;

    default: // code_build
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 480" width="680" height="480">
        ${badge(132, 235, 2.8, logo, brandColor)}
        <g class="anim-draw" data-step="1">
          <path d="M204 235 L292 235" stroke="${escXml(accent)}" stroke-width="5" stroke-dasharray="10 8" stroke-linecap="round"/>
        </g>
        <g class="anim-pop" data-step="2">
          <rect x="296" y="150" width="150" height="170" rx="22" fill="#0F172A" stroke="${escXml(accent)}" stroke-width="3"/>
          <text x="371" y="226" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="38" fill="${escXml(accent)}">&lt;/&gt;</text>
          <text x="371" y="274" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="18" fill="#CBD5E1">${l0 || 'BUILD'}</text>
        </g>
        <g class="anim-draw" data-step="2">
          <path d="M454 235 L524 235" stroke="#4ADE80" stroke-width="5" stroke-linecap="round"/>
        </g>
        ${badge(572, 235, 2.5, secondaryLogo || resolveLocalLogo('rocket'), secColor)}
      </svg>`;
  }
}

function inferMetaphorKind(text = '') {
  const t = String(text || '').toLowerCase();
  if (/\b(token|tokens|cut|cuts|cutting|trim|shrink|reduce|cheaper|cost|price|bill|half)\b/.test(t)) return 'cut_tokens';
  if (/\b(cach(?:e|es|ed|ing)|store|memory|index|context|prefix)\b/.test(t)) return 'cache_hit';
  if (/\b(fix|fixes|bug|security|soundness|cve|patch|safe|block|guard|protect|vulnerability)\b/.test(t)) return 'shield_fix';
  if (/\b(fast|faster|speed|latency|ms|benchmark|boost|x faster|quick|instant)\b/.test(t)) return 'speed_boost';
  return 'code_build';
}

function extractPrimaryMetric(text = '') {
  const pctWord = String(text || '').match(/\b(\d+(?:\.\d+)?)\s*percent\b/i);
  if (pctWord) return `${pctWord[1]}%`;
  const timesWord = String(text || '').match(/\b(\d+(?:\.\d+)?)\s*times\s+(?:faster|smaller|cheaper)\b/i);
  if (timesWord) return `${timesWord[1]}x`;
  const m = String(text || '').match(/(\$?\d+(?:\.\d+)?\s*(?:%|x|ms|s|k|m|gb|mb|b)?\b)/i);
  return m ? m[1].toUpperCase().slice(0, 12) : '';
}

function cleanShortWords(text = '', maxWords = 5) {
  return String(text || '').replace(/\s+/g, ' ').trim().split(' ').slice(0, maxWords).join(' ');
}

/** Deterministic per-phrase visual plan when LLM visuals fail or need partial completion. */
export function fallbackSceneForPhrase(phrase, index, total, { script, storyMeta, logo, secondaryLogo, accent = '#22D3EE' }) {
  const text = phrase.text || '';
  const subject = script?.subject || storyMeta?.title?.split(/[:\-—]/)[0]?.trim() || 'DEV NEWS';
  const metric = extractPrimaryMetric(text);

  if (index === 0) {
    return {
      type: 'hero_logo',
      logoQuery: subject,
      badge: storyMeta?.source ? String(storyMeta.source).toUpperCase().slice(0, 18) : 'DEV UPDATE',
      headline: cleanShortWords(script?.cardHeadline || subject, 4).toUpperCase(),
      subline: cleanShortWords(text, 7),
      domain: storyMeta?.url ? (() => { try { return new URL(storyMeta.url).hostname.replace(/^www\./, ''); } catch { return ''; } })() : '',
    };
  }
  if (index === total - 1) {
    if (storyMeta?.url) {
      return {
        type: 'source_card',
        logoQuery: subject,
        source: storyMeta.source || 'Article',
        url: storyMeta.url,
        headline: cleanShortWords(storyMeta.title || script?.thumbHeadline || subject, 9),
        highlight: cleanShortWords(text, 9),
      };
    }
    return {
      type: 'hero_logo',
      logoQuery: subject,
      badge: 'YOUR TAKE?',
      headline: cleanShortWords(subject, 3).toUpperCase(),
      subline: cleanShortWords(text, 8),
    };
  }

  // Rotate cleanly across metaphor_svg, diff_card, stat_chart, code_terminal, flow_diagram
  const kind = inferMetaphorKind(text);
  const slot = index % 5;
  if (slot === 1) {
    return {
      type: 'metaphor_svg',
      logoQuery: subject,
      label: cleanShortWords(text, 5),
      svg: buildFallbackMetaphorSvg(kind, { logo, secondaryLogo, accent, labels: [subject.slice(0, 10), metric || 'BETTER'] }),
    };
  }
  if (slot === 2) {
    const parts = String(text).split(/\b(?:instead of|rather than|replacing|vs\.?)\b/i).map((x) => x.trim()).filter(Boolean);
    const oldLine = parts.length > 1 ? cleanShortWords(parts[1], 5) : 'Legacy uncached flow';
    const newLine = parts.length > 1 ? cleanShortWords(parts[0], 5) : cleanShortWords(text, 5);
    return {
      type: 'diff_card',
      title: `${subject.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 18) || 'update'}.diff`,
      removed: [oldLine],
      added: [metric ? `${subject}: ${metric} (${newLine})` : `${subject}: ${newLine}`],
    };
  }
  if (slot === 3 && metric) {
    return {
      type: 'stat_chart',
      logoQuery: subject,
      headline: metric,
      label: cleanShortWords(text, 6),
      bars: [
        { label: 'Before', value: 100, tone: 'muted' },
        { label: 'After', value: 38, tone: 'accent' },
      ],
    };
  }
  if (slot === 4) {
    const cmdSlug = subject.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 16) || 'tool';
    return {
      type: 'code_terminal',
      tab: 'terminal',
      lines: [
        `$ ${cmdSlug} --apply`,
        `✓ ${cleanShortWords(text, 5)}`,
      ],
    };
  }
  return {
    type: 'flow_diagram',
    nodes: [
      { label: 'Input', icon: 'terminal' },
      { label: subject.slice(0, 12), icon: subject },
      { label: metric || 'Result', icon: secondaryLogo?.id || 'zap' },
    ],
    caption: cleanShortWords(text, 6),
  };
}

export function buildVisualDirectorPrompt({ script, phrases, storyMeta, logo, secondaryLogo }) {
  const host = storyMeta?.url ? (() => { try { return new URL(storyMeta.url).hostname.replace(/^www\./, ''); } catch { return ''; } })() : '';
  return `You are a motion-graphics visual director for a vertical developer-news YouTube Short (channel: Diffday, dark IDE aesthetic, cyan #22D3EE + green #4ADE80 + amber #FBBF24 + rose #F43F5E).

TOPIC: ${script?.thumbHeadline || script?.subject || storyMeta?.title || 'Developer News'}
SUBJECT TAG: ${script?.subject || ''}
PRIMARY BRAND LOGO AVAILABLE: "${logo?.title || script?.subject || 'tech'}"${secondaryLogo ? ` | SECONDARY LOGO: "${secondaryLogo.title}"` : ''}
${storyMeta?.summary ? `STORY FACTS: ${storyMeta.summary.slice(0, 500)}` : ''}
${host ? `SOURCE HOST: ${host}` : ''}

PHRASES IN SPOKEN ORDER (${phrases.length} total — return EXACTLY ${phrases.length} scene objects, one per phrase):
${phrases.map((p, i) => `${i + 1}. (${p.duration}s) "${p.text}"`).join('\n')}

SCENE TYPES YOU CAN CHOOSE FROM (vary types so no two consecutive phrases use the exact same type):
1. "hero_logo": Opening or punchy brand reveal.
   {"type":"hero_logo","logoQuery":"Claude","badge":"NEW RELEASE","headline":"3-4 WORD TITLE","subline":"short 5-7 word point"}
2. "metaphor_svg": Custom topic-specific animated SVG drawing (680x480) WITH the real brand logo placed at {{LOGO}}!
   Use this for concrete visual metaphors (e.g., Claude logo + scissors slicing token blocks for "cutting tokens", prompt hitting cache wall, shield blocking a bug, speed bars racing).
   SVG RULES:
   - viewBox="0 0 680 480", dark transparent background (NO big opaque full-canvas background rect).
   - Place the real brand logo by writing literally {{LOGO}} inside a positioned <g transform="translate(x,y)"> (do NOT attempt to hand-draw company logos!).
   - Use ONLY <rect>,<circle>,<ellipse>,<path>,<line>,<polygon>,<text>,<g> with clean crisp colors (#22D3EE,#4ADE80,#FBBF24,#F43F5E,#A78BFA,#F8FAFC,#94A3B8) and fonts ('Space Mono',monospace / 'Inter',sans-serif).
   - Add class="anim-pop" / "anim-slide-l" / "anim-slide-r" / "anim-draw" / "anim-cut" / "anim-pulse" and data-step="1"|"2"|"3" on groups so they animate sequentially as the phrase is spoken!
   {"type":"metaphor_svg","logoQuery":"Claude","label":"short 3-5 word caption","svg":"<svg viewBox=\\"0 0 680 480\\">...</svg>"}
3. "diff_card": Red/green git diff showing old way vs new way (great for Diffday!).
   {"type":"diff_card","title":"config.diff","removed":["short old line <=36 chars"],"added":["short new line <=36 chars"]}
4. "stat_chart": Numbers, percentages, pricing, or speed comparisons.
   {"type":"stat_chart","logoQuery":"...","headline":"50% LESS","label":"short context <=6 words","bars":[{"label":"Before","value":100,"tone":"muted"},{"label":"After","value":50,"tone":"accent"}]}
5. "code_terminal": Short CLI or code snippet (2-4 lines, <=34 chars each).
   {"type":"code_terminal","tab":"terminal","lines":["$ command --flag","✓ crisp output"]}
6. "flow_diagram": 2-3 connected architecture/workflow nodes.
   {"type":"flow_diagram","nodes":[{"label":"Prompt","icon":"terminal"},{"label":"Cache","icon":"database"},{"label":"Claude","icon":"claude"}],"caption":"short 4-6 word label"}
7. "source_card": News source / GitHub / blog card (great for closing or announcing).
   {"type":"source_card","logoQuery":"...","source":"${storyMeta?.source || host || 'Dev News'}","headline":"short headline","highlight":"key takeaway <=8 words"}

STRICT RULES:
- Phrase 1 MUST be "hero_logo" or "metaphor_svg" so frame 0 instantly shows the real product logo + topic!
- Include AT LEAST 1 "metaphor_svg" custom drawing and AT LEAST 1 "diff_card" or "code_terminal" / "stat_chart" / "flow_diagram".
- Every label/code line MUST be short and faithful to the STORY FACTS (never invent fake benchmarks/prices/versions).
- Return ONLY valid JSON: {"scenes":[...]}`;
}

function normalizeScene(raw, phrase, idx, total, ctx) {
  if (!raw || typeof raw !== 'object' || !SCENE_TYPES.has(raw.type)) {
    return fallbackSceneForPhrase(phrase, idx, total, ctx);
  }
  const t = raw.type;
  const logoQuery = String(raw.logoQuery || ctx.script?.subject || ctx.logo?.title || '').trim();
  if (t === 'hero_logo') {
    const headline = cleanShortWords(raw.headline || ctx.script?.subject || 'DEV NEWS', 5).toUpperCase();
    return {
      type: 'hero_logo',
      logoQuery,
      badge: cleanShortWords(raw.badge || 'DEV UPDATE', 3).toUpperCase(),
      headline,
      subline: cleanShortWords(raw.subline || phrase.text, 8),
      domain: ctx.storyMeta?.url ? (() => { try { return new URL(ctx.storyMeta.url).hostname.replace(/^www\./, ''); } catch { return ''; } })() : '',
    };
  }
  if (t === 'metaphor_svg') {
    const sceneLogo = logoQuery ? resolveLocalLogo(logoQuery) : ctx.logo;
    const svg = sanitizeSceneSvg(raw.svg, sceneLogo || ctx.logo, { accent: ctx.accent });
    if (!svg) return fallbackSceneForPhrase(phrase, idx, total, ctx);
    return {
      type: 'metaphor_svg',
      logoQuery,
      label: cleanShortWords(raw.label || phrase.text, 6),
      svg,
    };
  }
  if (t === 'diff_card') {
    const removed = (Array.isArray(raw.removed) ? raw.removed : []).map((x) => String(x || '').trim().slice(0, 40)).filter(Boolean).slice(0, 2);
    const added = (Array.isArray(raw.added) ? raw.added : []).map((x) => String(x || '').trim().slice(0, 40)).filter(Boolean).slice(0, 2);
    if (!removed.length && !added.length) return fallbackSceneForPhrase(phrase, idx, total, ctx);
    return {
      type: 'diff_card',
      title: String(raw.title || 'changes.diff').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 26) || 'changes.diff',
      removed: removed.length ? removed : ['Before: slow manual step'],
      added: added.length ? added : [cleanShortWords(phrase.text, 6)],
    };
  }
  if (t === 'stat_chart') {
    const bars = (Array.isArray(raw.bars) ? raw.bars : [])
      .map((b, k) => ({
        label: String(b?.label || `Item ${k + 1}`).slice(0, 14),
        value: Math.max(8, Math.min(100, Number(b?.value) || (k === 0 ? 100 : 45))),
        tone: b?.tone === 'accent' || b?.tone === 'green' || b?.tone === 'rose' ? b.tone : (k > 0 ? 'accent' : 'muted'),
      }))
      .slice(0, 3);
    const headline = String(raw.headline || extractPrimaryMetric(phrase.text) || 'KEY SHIFT').slice(0, 18).toUpperCase();
    return {
      type: 'stat_chart',
      logoQuery,
      headline,
      label: cleanShortWords(raw.label || phrase.text, 7),
      bars: bars.length >= 2 ? bars : [{ label: 'Before', value: 100, tone: 'muted' }, { label: 'After', value: 40, tone: 'accent' }],
    };
  }
  if (t === 'code_terminal') {
    const lines = (Array.isArray(raw.lines) ? raw.lines : []).map((l) => String(l || '').trim().slice(0, 40)).filter(Boolean).slice(0, 4);
    if (!lines.length) return fallbackSceneForPhrase(phrase, idx, total, ctx);
    return {
      type: 'code_terminal',
      tab: String(raw.tab || 'terminal').slice(0, 18),
      lines,
    };
  }
  if (t === 'flow_diagram') {
    const nodes = (Array.isArray(raw.nodes) ? raw.nodes : [])
      .map((n) => ({ label: String(n?.label || 'Step').slice(0, 14), icon: String(n?.icon || n?.label || 'code').slice(0, 24) }))
      .slice(0, 3);
    if (nodes.length < 2) return fallbackSceneForPhrase(phrase, idx, total, ctx);
    return {
      type: 'flow_diagram',
      nodes,
      caption: cleanShortWords(raw.caption || phrase.text, 7),
    };
  }
  return {
    type: 'source_card',
    logoQuery,
    source: String(raw.source || ctx.storyMeta?.source || 'Dev News').slice(0, 22),
    url: ctx.storyMeta?.url || '',
    headline: cleanShortWords(raw.headline || ctx.storyMeta?.title || ctx.script?.thumbHeadline || 'Update', 9),
    highlight: cleanShortWords(raw.highlight || phrase.text, 9),
  };
}

/**
 * Plan the complete per-phrase visual storyboard for a Diffday Short.
 * Returns { logo, secondaryLogo, phrases: [...], scenes: [...], source: 'gemini:...'|'fallback' }.
 */
export async function planDiffdayVisuals({
  script,
  sections,
  voices = [],
  durs = [],
  storyMeta = {},
  accent = '#22D3EE',
  geminiJsonImpl = geminiJson,
  resolveLogoImpl = resolveTopicLogo,
} = {}) {
  const phrases = planVisualPhrases(sections, voices, durs);
  const logos = resolveStoryLogos({
    subject: script?.subject,
    title: storyMeta?.title || script?.thumbHeadline,
    tags: script?.storyTags || storyMeta?.tags || [],
    summary: storyMeta?.summary || script?.hook,
  });
  const primaryLogo = await resolveLogoImpl({
    subject: script?.subject,
    title: storyMeta?.title || script?.thumbHeadline,
    tags: script?.storyTags || storyMeta?.tags || [],
    summary: storyMeta?.summary || script?.hook,
    url: storyMeta?.url || script?.sourceUrl || '',
  }).catch(() => logos[0]);
  const secondaryLogo = logos.find((l) => l.id !== primaryLogo?.id) || null;
  const ctx = { script, storyMeta, logo: primaryLogo, secondaryLogo, accent };

  let rawScenes = null;
  let source = 'fallback';
  if (typeof geminiJsonImpl === 'function') {
    const prompt = buildVisualDirectorPrompt({ script, phrases, storyMeta, logo: primaryLogo, secondaryLogo });
    try {
      const res = await geminiJsonImpl(prompt, {
        models: DEFAULT_URDU_MODELS,
        temperature: 0.45,
        accept: (p) => Array.isArray(p?.scenes) && p.scenes.length >= Math.min(phrases.length, 3),
      });
      if (res?.ok && Array.isArray(res.parsed?.scenes)) {
        rawScenes = res.parsed.scenes;
        source = `gemini:${res.model}`;
      }
    } catch { /* fallback below */ }
  }

  const scenes = phrases.map((phrase, idx) => {
    const cand = rawScenes?.[idx] || null;
    const norm = normalizeScene(cand, phrase, idx, phrases.length, ctx);
    const sceneLogo = norm.logoQuery ? resolveLocalLogo(norm.logoQuery) : primaryLogo;
    return {
      ...norm,
      phraseId: phrase.id,
      sectionIndex: phrase.sectionIndex,
      startInSec: phrase.startInSec,
      duration: phrase.duration,
      words: phrase.words,
      text: phrase.text,
      logo: sceneLogo?.source === 'monogram' && primaryLogo?.source !== 'monogram' ? primaryLogo : sceneLogo,
    };
  });

  return { logo: primaryLogo, secondaryLogo, phrases, scenes, source };
}
