// Per-phrase developer motion visual planner for Diffday (brollMode: 'motion').
// Splits spoken sections along Whisper word boundaries into ~2.5-4.5s phrases,
// resolves real brand/tech logos, asks Gemini for a varied visual storyboard
// strictly grounded in the spoken words of each phrase, validates every SVG,
// and falls back deterministically so every visual matches the voiceover.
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
  'plan_card',
  'source_card',
]);

const escXml = (s) => String(s || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

/** Trim text on whole-word boundaries so words are never chopped in half. */
export function trimToWords(text = '', maxChars = 24) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  const cut = clean.slice(0, maxChars + 1);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 4 ? cut.slice(0, lastSpace) : clean.slice(0, maxChars)).trim();
}

function cleanShortWords(text = '', maxWords = 5, maxChars = 42) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').slice(0, maxWords).join(' ');
  return trimToWords(words, maxChars);
}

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
 * real vector brand logo into `{{LOGO}}` (anchored top-left inside safe bounds
 * so it is never clipped) or a corner badge if omitted.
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

  // Clamp any translate(x,y) wrapper immediately holding {{LOGO}} so the 84x84 logo cannot clip off viewBox edges
  s = s.replace(
    /transform="translate\(\s*(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)\s*\)"([^>]*>)\s*\{\{\s*LOGO\s*\}\}/gi,
    (_, rawX, rawY, tail) => {
      const nx = Number(rawX);
      const ny = Number(rawY);
      const cx = Math.max(24, Math.min(560, Number.isFinite(nx) ? nx : 48));
      const cy = Math.max(24, Math.min(360, Number.isFinite(ny) ? ny : 180));
      return `transform="translate(${cx},${cy})"${tail}{{LOGO}}`;
    },
  );

  const safeInner = logo?.inner || '';
  const logoGroup = `<g class="injected-brand-logo">${safeInner}</g>`;
  if (/\{\{\s*LOGO\s*\}\}/i.test(s)) {
    // 24x24 icon scaled 3.5x = 84x84 box starting cleanly at (0,0) — never negative coords
    s = s.replace(/\{\{\s*LOGO\s*\}\}/gi, `<g transform="translate(0,0) scale(3.5)">${logoGroup}</g>`);
  } else if (safeInner) {
    const badge = `<g class="anim-pop" data-step="1" transform="translate(36, 26)">
      <rect x="0" y="0" width="76" height="76" rx="18" fill="rgba(15,23,42,0.92)" stroke="${escXml(logo?.color || accent)}" stroke-width="2.5"/>
      <g transform="translate(14,14) scale(2)">${logoGroup}</g>
    </g>`;
    s = s.replace(/<\/svg>$/i, `${badge}</svg>`);
  }
  return s;
}

/**
 * Hand-crafted animated SVG metaphors (680x480) with real brand logo injected
 * and every shape clearly labelled so viewers understand every object.
 */
export function buildFallbackMetaphorSvg(kind, { logo, secondaryLogo = null, accent = '#22D3EE', labels = [] } = {}) {
  const brandColor = logo?.color || accent;
  const secColor = secondaryLogo?.color || '#4ADE80';
  const l0 = escXml(trimToWords(labels[0] || 'INPUT', 12));
  const l1 = escXml(trimToWords(labels[1] || 'OUTPUT', 12));
  const badge = (x, y, scale, item, glow, caption = '') => `
    <g transform="translate(${x},${y})">
      <g class="anim-pop" data-step="1">
        <rect x="-58" y="-58" width="116" height="116" rx="28" fill="#0F172A" stroke="${escXml(glow)}" stroke-width="3"/>
        <g transform="translate(${-12 * scale},${-12 * scale}) scale(${scale})">${item?.inner || ''}</g>
        ${caption ? `<text x="0" y="92" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="18" fill="#E2E8F0">${escXml(caption)}</text>` : ''}
      </g>
    </g>`;

  switch (kind) {
    case 'cut_tokens':
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 480" width="680" height="480">
        ${badge(128, 225, 2.8, logo, brandColor, logo?.title?.toUpperCase().slice(0, 10) || 'AI')}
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
        ${badge(126, 220, 2.8, logo, brandColor, logo?.title?.toUpperCase().slice(0, 10) || 'AI')}
        <g class="anim-draw" data-step="1">
          <path d="M196 220 L312 220" stroke="${escXml(accent)}" stroke-width="5" stroke-dasharray="10 8" stroke-linecap="round"/>
        </g>
        <g class="anim-pop" data-step="2">
          <rect x="322" y="120" width="150" height="200" rx="22" fill="#0F172A" stroke="#4ADE80" stroke-width="3"/>
          <ellipse cx="397" cy="160" rx="44" ry="16" fill="rgba(74,222,128,0.2)" stroke="#4ADE80" stroke-width="2.5"/>
          <path d="M353 160v70c0 9 20 16 44 16s44-7 44-16v-70" fill="none" stroke="#4ADE80" stroke-width="2.5"/>
          <text x="397" y="290" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="20" fill="#4ADE80">CACHED</text>
        </g>
        <g class="anim-slide-r" data-step="3">
          <path d="M482 220 L546 220" stroke="#4ADE80" stroke-width="5" stroke-linecap="round"/>
          <rect x="546" y="183" width="110" height="74" rx="16" fill="rgba(74,222,128,0.18)" stroke="#4ADE80" stroke-width="2.5"/>
          <text x="601" y="227" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="20" fill="#F8FAFC">${l1 || 'FAST'}</text>
        </g>
      </svg>`;

    case 'shield_fix':
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 480" width="680" height="480">
        ${badge(140, 225, 2.8, logo, brandColor, logo?.title?.toUpperCase().slice(0, 10) || 'APP')}
        <g class="anim-pop" data-step="2">
          <path d="M348 112 L252 152 V234 C252 300 293 356 348 376 C403 356 444 300 444 234 V152 Z" fill="rgba(74,222,128,0.14)" stroke="#4ADE80" stroke-width="4"/>
          <path d="M312 242 L338 268 L392 208" fill="none" stroke="#4ADE80" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>
        </g>
        <g class="anim-slide-r" data-step="3">
          <rect x="484" y="172" width="160" height="106" rx="18" fill="rgba(244,63,94,0.14)" stroke="#F43F5E" stroke-width="2.5"/>
          <line x1="518" y1="200" x2="610" y2="250" stroke="#F43F5E" stroke-width="5" stroke-linecap="round"/>
          <line x1="610" y1="200" x2="518" y2="250" stroke="#F43F5E" stroke-width="5" stroke-linecap="round"/>
          <text x="564" y="314" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="18" fill="#FDA4AF">${l0 || 'FIXED'}</text>
        </g>
      </svg>`;

    case 'speed_boost':
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 480" width="680" height="480">
        ${badge(132, 225, 2.8, logo, brandColor, logo?.title?.toUpperCase().slice(0, 10) || 'TOOL')}
        <g class="anim-slide-l" data-step="1">
          <text x="230" y="148" font-family="'Space Mono',monospace" font-weight="700" font-size="22" fill="#94A3B8">BEFORE</text>
          <rect x="230" y="164" width="380" height="38" rx="10" fill="rgba(148,163,184,0.22)" stroke="#64748B" stroke-width="2"/>
        </g>
        <g class="anim-slide-r" data-step="2">
          <text x="230" y="254" font-family="'Space Mono',monospace" font-weight="700" font-size="22" fill="${escXml(accent)}">NOW</text>
          <rect x="230" y="270" width="160" height="42" rx="10" fill="rgba(34,211,238,0.24)" stroke="${escXml(accent)}" stroke-width="2.5"/>
          <text x="415" y="299" font-family="'Space Mono',monospace" font-weight="700" font-size="24" fill="#4ADE80">${l1 || 'FASTER'}</text>
        </g>
        <g transform="translate(566,260) scale(2.1)">
          <g class="anim-pulse" data-step="3" style="transform-origin:12px 12px;">
            <path d="M13 2 4 14h6l-1 8 9-12h-6l1-8z" fill="#FBBF24" stroke="#FBBF24" stroke-width="1.5" stroke-linejoin="round"/>
          </g>
        </g>
      </svg>`;

    default: // feature_flow
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 480" width="680" height="480">
        ${badge(132, 215, 2.8, logo, brandColor, logo?.title?.toUpperCase().slice(0, 10) || 'SOURCE')}
        <g class="anim-draw" data-step="1">
          <path d="M204 215 L292 215" stroke="${escXml(accent)}" stroke-width="5" stroke-dasharray="10 8" stroke-linecap="round"/>
        </g>
        <g class="anim-pop" data-step="2">
          <rect x="296" y="135" width="150" height="160" rx="22" fill="#0F172A" stroke="${escXml(accent)}" stroke-width="3"/>
          <g transform="translate(343,172) scale(2.3)">${resolveLocalLogo(l0 || 'board')?.inner || ''}</g>
          <text x="371" y="270" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="18" fill="#E2E8F0">${l0 || 'FEATURE'}</text>
        </g>
        <g class="anim-draw" data-step="2">
          <path d="M454 215 L524 215" stroke="#4ADE80" stroke-width="5" stroke-linecap="round"/>
        </g>
        ${badge(572, 215, 2.5, secondaryLogo || resolveLocalLogo(l1 || 'check'), secColor, l1 || 'READY')}
      </svg>`;
  }
}

function inferMetaphorKind(text = '') {
  const t = String(text || '').toLowerCase();
  if (/\b(token|tokens|cut|cuts|cutting|trim|shrink|reduce|cheaper|cost|price|bill|half)\b/.test(t)) return 'cut_tokens';
  if (/\b(cach(?:e|es|ed|ing)|store|memory|index|context|prefix)\b/.test(t)) return 'cache_hit';
  if (/\b(fix|fixes|bug|security|soundness|cve|patch|safe|block|guard|protect|vulnerability)\b/.test(t)) return 'shield_fix';
  if (/\b(fast|faster|speed|latency|ms|benchmark|boost|x faster|quick|instant)\b/.test(t)) return 'speed_boost';
  return 'feature_flow';
}

function extractPrimaryMetric(text = '') {
  const cleaned = String(text || '').replace(/\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}\b/gi, '');
  const pctWord = cleaned.match(/\b(\d+(?:\.\d+)?)\s*percent\b/i);
  if (pctWord) return `${pctWord[1]}%`;
  const timesWord = cleaned.match(/\b(\d+(?:\.\d+)?)\s*times\s+(?:faster|smaller|cheaper)\b/i);
  if (timesWord) return `${timesWord[1]}x`;
  const m = cleaned.match(/(\$?\d+(?:\.\d+)?\s*(?:%|x|ms|s|k|m|gb|mb|b)?\b)/i);
  return m ? m[1].toUpperCase().slice(0, 12) : '';
}

function extractMeaningfulKeywords(text = '') {
  const stop = new Set('the and for with that this your from into when what how why its every after before because them they then than will been have has are was were not but all can our out one two also more most each both make just only some such these those there their would could about which while now here over onto still back even'.split(' '));
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !stop.has(w));
}

/** Deterministic per-phrase visual plan strictly grounded in the spoken phrase. */
export function fallbackSceneForPhrase(phrase, index, total, { script, storyMeta, logo, secondaryLogo, accent = '#22D3EE' }) {
  const text = phrase.text || '';
  const subject = script?.subject || storyMeta?.title?.split(/[:\-—]/)[0]?.trim() || 'DEV NEWS';
  const metric = extractPrimaryMetric(text);
  const kws = extractMeaningfulKeywords(text);

  if (index === 0) {
    return {
      type: 'hero_logo',
      logoQuery: subject,
      badge: storyMeta?.source ? trimToWords(String(storyMeta.source).toUpperCase(), 20) : 'DEV UPDATE',
      headline: cleanShortWords(script?.cardHeadline || subject, 4, 28).toUpperCase(),
      domain: storyMeta?.url ? (() => { try { return new URL(storyMeta.url).hostname.replace(/^www\./, ''); } catch { return ''; } })() : '',
    };
  }
  if (index === total - 1) {
    return {
      type: 'source_card',
      logoQuery: subject,
      source: trimToWords(storyMeta?.source || 'Dev News', 24),
      url: storyMeta?.url || '',
      headline: cleanShortWords(storyMeta?.title || script?.thumbHeadline || subject, 8, 54),
      highlight: cleanShortWords(text, 10, 62),
    };
  }

  // Pick scene type ONLY from what is genuinely present in THIS spoken phrase
  const contrast = String(text).split(/\b(?:instead of|rather than|replacing|vs\.?)\b/i).map((x) => x.trim()).filter(Boolean);
  if (contrast.length > 1) {
    return {
      type: 'diff_card',
      title: `${subject.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 18) || 'update'}.diff`,
      removed: [cleanShortWords(contrast[1], 6, 38)],
      added: [cleanShortWords(contrast[0], 6, 38)],
    };
  }

  if (metric) {
    return {
      type: 'stat_chart',
      logoQuery: subject,
      headline: trimToWords(metric, 22),
      label: cleanShortWords(text, 7, 48),
      bars: [
        { label: 'Before', value: 100, tone: 'muted' },
        { label: 'After', value: 38, tone: 'accent' },
      ],
    };
  }

  if (/\b(plan|plans|team|enterprise|free|pro|default|january|beta|available|rollout)\b/i.test(text)) {
    const items = [];
    if (/\bteam\b/i.test(text)) items.push({ icon: 'users', label: 'Team Plans', status: /\bdefault\b/i.test(text) ? 'ON BY DEFAULT' : 'INCLUDED', tone: 'green' });
    if (/\benterprise\b/i.test(text)) {
      const dateM = text.match(/\b((?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2})\b/i);
      items.push({ icon: 'calendar', label: 'Enterprise', status: dateM ? dateM[1].toUpperCase() : 'ROLLOUT', tone: 'accent' });
    }
    if (!items.length) {
      items.push({ icon: kws[0] || subject, label: cleanShortWords(text, 3, 20), status: /\bavailable|live|ga\b/i.test(text) ? 'LIVE NOW' : 'UPDATED', tone: 'green' });
    }
    return {
      type: 'plan_card',
      title: trimToWords(subject.toUpperCase(), 20),
      items: items.slice(0, 3),
      caption: cleanShortWords(text, 8, 52),
    };
  }

  if (/\b(cli|command|terminal|npm|pip|cargo|docker|git|curl|config|json|api|flag)\b/i.test(text)) {
    return {
      type: 'code_terminal',
      tab: 'details',
      lines: [cleanShortWords(text, 6, 38), cleanShortWords(text.split(' ').slice(6).join(' ') || subject, 6, 38)].filter(Boolean),
    };
  }

  const kind = inferMetaphorKind(text);
  if (kind !== 'feature_flow') {
    return {
      type: 'metaphor_svg',
      logoQuery: subject,
      label: cleanShortWords(text, 6, 46),
      svg: buildFallbackMetaphorSvg(kind, { logo, secondaryLogo, accent, labels: [kws[0]?.toUpperCase() || 'INPUT', metric || kws[1]?.toUpperCase() || 'DONE'] }),
    };
  }

  const n0 = kws[0] || 'team';
  const n1 = kws.find((w, idx) => idx > 0 && w !== n0) || subject;
  const n2 = kws.find((w, idx) => idx > 1 && w !== n0 && w !== n1) || 'ready';
  return {
    type: 'flow_diagram',
    nodes: [
      { label: n0.slice(0, 12), icon: n0 },
      { label: n1.slice(0, 12), icon: n1 },
      { label: n2.slice(0, 12), icon: n2 },
    ],
    caption: cleanShortWords(text, 7, 48),
  };
}

export function buildVisualDirectorPrompt({ script, phrases, storyMeta, logo, secondaryLogo }) {
  const host = storyMeta?.url ? (() => { try { return new URL(storyMeta.url).hostname.replace(/^www\./, ''); } catch { return ''; } })() : '';
  return `You are a motion-graphics visual director for Diffday, a crisp vertical developer-news YouTube Short (dark IDE look, cyan #22D3EE + green #4ADE80 + amber #FBBF24 + rose #F43F5E).

TOPIC: ${script?.thumbHeadline || script?.subject || storyMeta?.title || 'Developer News'}
SUBJECT TAG: ${script?.subject || ''}
PRIMARY BRAND LOGO: "${logo?.title || script?.subject || 'tech'}"${secondaryLogo ? ` | SECONDARY LOGO: "${secondaryLogo.title}"` : ''}
${storyMeta?.summary ? `STORY FACTS: ${storyMeta.summary.slice(0, 500)}` : ''}
${host ? `SOURCE HOST: ${host}` : ''}

SPOKEN PHRASES IN EXACT ORDER (${phrases.length} total — return EXACTLY ${phrases.length} scene objects, one per phrase):
${phrases.map((p, i) => `${i + 1}. (${p.duration}s) "${p.text}"`).join('\n')}

CRITICAL GROUNDING RULES (MUST OBEY):
- EVERYTHING shown on screen for phrase N MUST match WHAT IS SPOKEN in phrase N. Every icon, label, card line, or number must have clear meaning explained by the spoken audio.
- NEVER invent unmentioned details, buzzwords, fake CLI flags, fake YAML/config snippets, or extra bullet points that the voiceover does NOT say!
- NEVER abbreviate or cut off words (always write complete short words).

CHOOSE FROM THESE SCENE TYPES (never repeat the same type back-to-back):
1. "hero_logo": Opening hook reveal (keep concise — no full-sentence subline since captions speak the hook).
   {"type":"hero_logo","logoQuery":"${logo?.title || script?.subject || 'tech'}","badge":"2-3 WORD STATUS","headline":"2-4 COMPLETE WORDS"}
2. "metaphor_svg": Bespoke animated SVG diagram (680x480) illustrating the exact spoken phrase with the real brand logo placed via {{LOGO}}!
   SVG RULES:
   - viewBox="0 0 680 480", transparent background (NO opaque full-canvas background rect).
   - {{LOGO}} draws an 84x84 brand logo whose TOP-LEFT corner is at (0,0). Place it safely inside bounds using <g transform="translate(X, Y)"> where X is 40..540 and Y is 40..340 (e.g. translate(60, 180)).
   - Draw AT LEAST 5 clear shapes (<rect>,<circle>,<path>,<line>,<polygon>) AND include short readable <text> labels under every icon/object so viewers understand what every shape is! No mystery unlabelled icons.
   - Add class="anim-pop"|"anim-slide-l"|"anim-slide-r"|"anim-cut"|"anim-pulse" and data-step="1"|"2"|"3" ONLY on wrapper <g> tags that do NOT carry a transform attribute (put transform on an outer <g>!).
   {"type":"metaphor_svg","logoQuery":"...","label":"short 4-6 word caption from phrase","svg":"<svg viewBox=\\"0 0 680 480\\">...</svg>"}
3. "plan_card": Best for product availability, user tiers, rollout dates, or key feature bullets spoken in the phrase.
   {"type":"plan_card","title":"SHORT HEADING","items":[{"icon":"team|calendar|board|slides|check|claude","label":"spoken item <=18 chars","status":"SPOKEN VALUE <=16 chars","tone":"green|accent|amber"}],"caption":"short 4-6 word summary"}
4. "diff_card": Use ONLY when the spoken phrase contrasts an old vs new way ("instead of...", "before vs now").
   {"type":"diff_card","title":"diff.txt","removed":["spoken old way <=34 chars"],"added":["spoken new way <=34 chars"]}
5. "stat_chart": Use ONLY when the phrase states concrete numbers/percentages/prices/multipliers.
   {"type":"stat_chart","logoQuery":"...","headline":"<=3 COMPLETE WORDS","label":"spoken metric context","bars":[{"label":"Before","value":100,"tone":"muted"},{"label":"After","value":30,"tone":"accent"}]}
6. "code_terminal": Use ONLY when the phrase talks about CLI commands, API parameters, flags, or code.
   {"type":"code_terminal","tab":"terminal","lines":["$ exact spoken command or API call","✓ exact spoken result"]}
7. "flow_diagram": 2-3 clearly labelled connected workflow steps using matching icons (team, whiteboard, slides, docs, calendar, database, shield, claude, github, docker, rust, etc.).
   {"type":"flow_diagram","nodes":[{"label":"SPOKEN STEP 1","icon":"team"},{"label":"SPOKEN STEP 2","icon":"board"},{"label":"SPOKEN STEP 3","icon":"slides"}],"caption":"short 4-6 word label from phrase"}
8. "source_card": Clean editorial source card (great for closing).
   {"type":"source_card","logoQuery":"...","source":"${storyMeta?.source || host || 'Dev News'}","headline":"complete short headline","highlight":"closing takeaway <=9 words"}

Return ONLY valid JSON: {"scenes":[...]}`;
}

function normalizeScene(raw, phrase, idx, total, ctx) {
  if (!raw || typeof raw !== 'object' || !SCENE_TYPES.has(raw.type)) {
    return fallbackSceneForPhrase(phrase, idx, total, ctx);
  }
  const t = raw.type;
  const logoQuery = String(raw.logoQuery || ctx.script?.subject || ctx.logo?.title || '').trim();
  if (t === 'hero_logo') {
    const headline = cleanShortWords(raw.headline || ctx.script?.subject || 'DEV NEWS', 4, 28).toUpperCase();
    return {
      type: 'hero_logo',
      logoQuery,
      badge: cleanShortWords(raw.badge || 'DEV UPDATE', 3, 20).toUpperCase(),
      headline,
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
      label: cleanShortWords(raw.label || phrase.text, 6, 46),
      svg,
    };
  }
  if (t === 'plan_card') {
    const items = (Array.isArray(raw.items) ? raw.items : [])
      .map((it) => ({
        icon: String(it?.icon || 'check').slice(0, 24),
        label: trimToWords(String(it?.label || ''), 20),
        status: trimToWords(String(it?.status || ''), 18).toUpperCase(),
        tone: ['green', 'amber', 'rose', 'accent'].includes(it?.tone) ? it.tone : 'accent',
      }))
      .filter((it) => it.label && it.status)
      .slice(0, 3);
    if (!items.length) return fallbackSceneForPhrase(phrase, idx, total, ctx);
    return {
      type: 'plan_card',
      title: trimToWords(String(raw.title || ctx.script?.subject || 'UPDATE').toUpperCase(), 22),
      items,
      caption: cleanShortWords(raw.caption || phrase.text, 8, 50),
    };
  }
  if (t === 'diff_card') {
    const removed = (Array.isArray(raw.removed) ? raw.removed : []).map((x) => trimToWords(x, 38)).filter(Boolean).slice(0, 2);
    const added = (Array.isArray(raw.added) ? raw.added : []).map((x) => trimToWords(x, 38)).filter(Boolean).slice(0, 2);
    if (!removed.length && !added.length) return fallbackSceneForPhrase(phrase, idx, total, ctx);
    return {
      type: 'diff_card',
      title: String(raw.title || 'diff.txt').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 24) || 'diff.txt',
      removed: removed.length ? removed : ['Before'],
      added: added.length ? added : [cleanShortWords(phrase.text, 6, 38)],
    };
  }
  if (t === 'stat_chart') {
    const bars = (Array.isArray(raw.bars) ? raw.bars : [])
      .map((b, k) => ({
        label: trimToWords(String(b?.label || `Item ${k + 1}`), 16),
        value: Math.max(8, Math.min(100, Number(b?.value) || (k === 0 ? 100 : 45))),
        tone: b?.tone === 'accent' || b?.tone === 'green' || b?.tone === 'rose' ? b.tone : (k > 0 ? 'accent' : 'muted'),
      }))
      .slice(0, 3);
    const headline = trimToWords(cleanShortWords(raw.headline || extractPrimaryMetric(phrase.text) || 'KEY SHIFT', 3, 24), 24).toUpperCase();
    return {
      type: 'stat_chart',
      logoQuery,
      headline,
      label: cleanShortWords(raw.label || phrase.text, 7, 48),
      bars: bars.length >= 2 ? bars : [{ label: 'Before', value: 100, tone: 'muted' }, { label: 'After', value: 40, tone: 'accent' }],
    };
  }
  if (t === 'code_terminal') {
    const lines = (Array.isArray(raw.lines) ? raw.lines : []).map((l) => trimToWords(l, 38)).filter(Boolean).slice(0, 4);
    if (!lines.length) return fallbackSceneForPhrase(phrase, idx, total, ctx);
    return {
      type: 'code_terminal',
      tab: trimToWords(raw.tab || 'terminal', 18),
      lines,
    };
  }
  if (t === 'flow_diagram') {
    const nodes = (Array.isArray(raw.nodes) ? raw.nodes : [])
      .map((n) => ({ label: trimToWords(n?.label || 'Step', 14), icon: String(n?.icon || n?.label || 'code').slice(0, 24) }))
      .slice(0, 3);
    if (nodes.length < 2) return fallbackSceneForPhrase(phrase, idx, total, ctx);
    return {
      type: 'flow_diagram',
      nodes,
      caption: cleanShortWords(raw.caption || phrase.text, 7, 48),
    };
  }
  return {
    type: 'source_card',
    logoQuery,
    source: trimToWords(raw.source || ctx.storyMeta?.source || 'Dev News', 24),
    url: ctx.storyMeta?.url || '',
    headline: cleanShortWords(raw.headline || ctx.storyMeta?.title || ctx.script?.thumbHeadline || 'Update', 8, 54),
    highlight: cleanShortWords(raw.highlight || phrase.text, 10, 62),
  };
}

/**
 * Plan the complete per-phrase visual storyboard for a Diffday Short.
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
        temperature: 0.35,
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
