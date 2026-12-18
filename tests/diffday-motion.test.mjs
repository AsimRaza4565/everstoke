// Tests for Diffday topic-specific motion graphics, tech logo resolution,
// per-phrase visual planning, SVG safety, and deterministic rendering.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveBinary } from '../lib/ffmpeg.mjs';

const NO_FF = spawnSync(resolveBinary('ffmpeg'), ['-version']).error
  ? 'needs ffmpeg (not installed on this machine)'
  : false;

import { resolveBrand } from '../lib/brand-resolve.mjs';
import {
  resolveLocalLogo, resolveStoryLogos, resolveTopicLogo,
  readableBrandColor, monogramLogo,
} from '../lib/tech-logos.mjs';
import {
  planVisualPhrases, sanitizeSceneSvg, buildFallbackMetaphorSvg,
  planDiffdayVisuals, trimToWords, SCENE_TYPES,
} from '../lib/dev-visuals.mjs';
import {
  buildSectionMotionHtml, renderFallbackMotionClip, renderMotionThumbBackdrop,
  buildTechSfxTrack,
} from '../lib/dev-motion-render.mjs';
import { shortsFootageMode, buildShortSegmentFilter } from '../youtube-engine.mjs';
import { buildIgSegmentFilter } from '../lib/ig-short.mjs';

test('diffday routes to motion footage mode while other channels keep theirs', () => {
  assert.equal(shortsFootageMode(resolveBrand('diffday')), 'motion');
  assert.equal(shortsFootageMode(resolveBrand('everstoke')), 'per-line');
  assert.equal(shortsFootageMode(resolveBrand('ankahi-tareekh')), 'history');
  assert.equal(shortsFootageMode({ ...resolveBrand('ankahi-tareekh'), brollMode: 'motion' }), 'library');
});

test('tech-logos resolves real brand SVGs offline and fixes dark-on-dark contrast', async () => {
  const claude = resolveLocalLogo('Claude AI');
  assert.equal(claude.id, 'claude');
  assert.equal(claude.source, 'simple-icons');
  assert.equal(claude.color, '#D97757');

  const openai = resolveLocalLogo('OpenAI Codex');
  assert.equal(openai.id, 'openai');
  assert.equal(openai.source, 'curated');

  // Dark brand logos (#000000 / #181717) lighten to readable #F8FAFC on dark stage
  const rust = resolveLocalLogo('Rust 1.92');
  assert.equal(rust.id, 'rust');
  assert.equal(rust.color, '#F8FAFC');
  assert.equal(readableBrandColor('#000000'), '#F8FAFC');
  assert.equal(readableBrandColor('#22D3EE'), '#22D3EE');

  // Product/workflow concept terms map to dedicated icons instead of generic code </>
  assert.equal(resolveLocalLogo('Team').id, 'users');
  assert.equal(resolveLocalLogo('Whiteboard').id, 'board');
  assert.equal(resolveLocalLogo('Decks').id, 'slides');
  assert.equal(resolveLocalLogo('January').id, 'calendar');

  const logos = resolveStoryLogos({ subject: 'TAURI 2.13', title: 'Tauri updates GTK', tags: ['rust', 'linux'] });
  assert.ok(logos.some((l) => l.id === 'tauri'));
  assert.ok(logos.some((l) => l.id === 'rust'));

  const mono = monogramLogo('Acme Tool');
  assert.match(mono.svg, /AT/);

  // Favicon fallback only when no known brand/concept matched
  const fav = await resolveTopicLogo(
    { subject: 'Zedxyzz', title: 'Zedxyzz launches', url: 'https://zedxyzz.dev/blog' },
    {
      cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'logo-cache-')),
      fetchImpl: async () => ({
        ok: true,
        headers: { get: () => 'image/png' },
        arrayBuffer: async () => Buffer.alloc(350, 7).buffer,
      }),
    },
  );
  assert.match(fav.id, /^favicon-zedxyzz\.dev$/);
});

test('planVisualPhrases splits long spoken beats on Whisper word boundaries', () => {
  const sections = [
    { text: 'Claude just cut prompt token costs in half.' },
    { text: 'Repeated system prompts now hit a warm prefix cache automatically instead of re-reading every token on each API request.' },
    { text: 'Will this change how you build agents?' },
  ];
  const voices = [
    { words: [{ w: 'Claude', s: 0.1, d: 0.4 }, { w: 'half.', s: 2.2, d: 0.5 }] },
    {
      words: [
        'Repeated', 'system', 'prompts', 'now', 'hit', 'a', 'warm', 'prefix', 'cache', 'automatically',
        'instead', 'of', 're-reading', 'every', 'token', 'on', 'each', 'API', 'request.',
      ].map((w, idx) => ({ w, s: idx * 0.4, d: 0.35 })),
    },
    { words: [{ w: 'Will', s: 0.1, d: 0.3 }] },
  ];
  const phrases = planVisualPhrases(sections, voices, [3.0, 8.0, 2.8]);
  assert.equal(phrases.length, 4, 'long middle beat split into 2 phrase visuals');
  assert.equal(phrases[1].sectionIndex, 1);
  assert.equal(phrases[2].sectionIndex, 1);
  assert.ok(phrases[2].startInSec >= 2 && phrases[2].startInSec <= 6);
  assert.match(phrases[1].text, /Repeated/);
  assert.match(phrases[2].text, /request/);
});

test('sanitizeSceneSvg strips unsafe tags, clamps {{LOGO}} coords inside bounds, and injects real brand logo', () => {
  const claude = resolveLocalLogo('Claude');
  assert.equal(sanitizeSceneSvg('<svg><script>alert(1)</script><rect width="10" height="10"/><circle cx="5" cy="5" r="2"/><path d="M0 0h5"/><line x1="0" y1="0" x2="5" y2="5"/></svg>', claude), null);
  assert.equal(sanitizeSceneSvg('<svg><foreignObject/><rect/><circle/><line/><path/></svg>', claude), null);

  const safe = sanitizeSceneSvg(
    '<svg viewBox="0 0 680 480"><g transform="translate(0, 0)">{{LOGO}}</g><rect x="260" y="160" width="90" height="50"/><line x1="360" y1="100" x2="360" y2="320"/><circle cx="360" cy="100" r="8"/><rect x="400" y="160" width="90" height="50"/></svg>',
    claude,
  );
  assert.ok(safe);
  assert.ok(safe.includes('injected-brand-logo'));
  assert.ok(!safe.includes('{{LOGO}}'));
  assert.ok(!safe.includes('translate(-42,-42)'), 'never uses negative translate offset that clips logo');
  assert.ok(safe.includes('translate(24,24)'), 'clamps 0,0 into safe padding');
  assert.ok(safe.includes('#D97757'));

  // Missing {{LOGO}} auto-adds corner badge
  const autoBadge = sanitizeSceneSvg('<svg><rect x="1" y="1" width="10" height="10"/><circle cx="5" cy="5" r="4"/><line x1="0" y1="0" x2="5" y2="5"/><path d="M0 0h5"/></svg>', claude);
  assert.ok(autoBadge && autoBadge.includes('injected-brand-logo'));

  // Whole-word trimming never cuts mid-word like "GENERAL AVAILABILI"
  assert.equal(trimToWords('GENERAL AVAILABILITY', 18), 'GENERAL');
  assert.equal(trimToWords('GENERAL AVAILABILITY', 22), 'GENERAL AVAILABILITY');
});

test('planDiffdayVisuals supports LLM storyboard + custom SVG AND clean deterministic fallback', async () => {
  const script = {
    subject: 'CLAUDE AI',
    thumbHeadline: 'CLAUDE CUTS TOKEN COSTS',
    hook: 'Claude just cut prompt token costs by 90%.',
    points: [
      { line: 'Prompt caching reuses your system instructions across requests instead of billing them again.' },
      { line: 'Developers report up to 85% lower latency on long agent loops.' },
      { line: 'You enable it with one cache control header in your API call.' },
    ],
    closing: 'Will you switch your workflow to prompt caching?',
  };
  const sections = [
    { text: script.hook },
    ...script.points.map((p) => ({ text: p.line })),
    { text: script.closing },
  ];
  const durs = [3.2, 5.2, 4.0, 4.1, 3.0];
  const voices = sections.map((s, idx) => ({
    words: s.text.split(' ').map((w, k) => ({ w, s: k * (durs[idx] / s.text.split(' ').length), d: 0.3 })),
  }));

  // 1. Mocked Gemini storyboard with custom SVG metaphor
  const llmPlan = await planDiffdayVisuals({
    script,
    sections,
    voices,
    durs,
    storyMeta: { title: 'Anthropic Prompt Caching', url: 'https://anthropic.com/news/prompt-caching', source: 'Anthropic' },
    geminiJsonImpl: async () => ({
      ok: true,
      model: 'gemini-3-flash-preview',
      parsed: {
        scenes: [
          { type: 'hero_logo', logoQuery: 'Claude', badge: '90% CHEAPER', headline: 'CLAUDE CACHE' },
          { type: 'metaphor_svg', logoQuery: 'Claude', label: 'Cutting repeated prompt tokens', svg: '<svg viewBox="0 0 680 480"><g transform="translate(120,240)">{{LOGO}}</g><rect x="240" y="160" width="90" height="50"/><rect x="400" y="160" width="90" height="50"/><line x1="350" y1="90" x2="350" y2="340"/><circle cx="350" cy="90" r="8"/></svg>' },
          { type: 'diff_card', title: 'cache.diff', removed: ['- Re-bill 100k tokens'], added: ['+ Cache prefix at 10% cost'] },
          { type: 'stat_chart', logoQuery: 'Claude', headline: '85% FASTER', label: 'Long agent loops', bars: [{ label: 'Cold', value: 100, tone: 'muted' }, { label: 'Cached', value: 15, tone: 'green' }] },
          { type: 'code_terminal', tab: 'api.ts', lines: ['$ curl --header cache_control', '✓ 90% cost saved'] },
          { type: 'source_card', logoQuery: 'Claude', source: 'Anthropic', headline: 'Prompt Caching Ships', highlight: 'One header cuts cost' },
        ],
      },
    }),
  });
  assert.equal(llmPlan.source, 'gemini:gemini-3-flash-preview');
  assert.equal(llmPlan.logo.id, 'claude');
  assert.ok(llmPlan.scenes.length >= 5);
  assert.equal(llmPlan.scenes[0].type, 'hero_logo');
  assert.equal(llmPlan.scenes[1].type, 'metaphor_svg');
  assert.ok(llmPlan.scenes[1].svg.includes('injected-brand-logo'));

  // 2. Fallback path when Gemini fails
  const fbPlan = await planDiffdayVisuals({
    script,
    sections,
    voices,
    durs,
    storyMeta: { title: 'Anthropic Prompt Caching', url: 'https://anthropic.com/news/prompt-caching', source: 'Anthropic' },
    geminiJsonImpl: async () => ({ ok: false, errors: ['429'] }),
  });
  assert.equal(fbPlan.source, 'fallback');
  assert.equal(fbPlan.scenes[0].type, 'hero_logo');
  assert.ok(fbPlan.scenes.every((s) => SCENE_TYPES.has(s.type)));
  const svgMetaphor = buildFallbackMetaphorSvg('cut_tokens', { logo: resolveLocalLogo('Claude') });
  assert.ok(svgMetaphor.includes('#D97757'));
  assert.ok(svgMetaphor.includes('TOK'));
});

test('buildSectionMotionHtml uses bundled fonts, zero external CDNs, no progress bar, and SVG transform safety', () => {
  const html = buildSectionMotionHtml({
    sectionIndex: 0,
    totalSections: 5,
    subject: 'CLAUDE AI',
    brandLabel: 'Diffday',
    dur: 3.5,
    phrases: [
      {
        type: 'hero_logo',
        startInSec: 0,
        duration: 2.0,
        headline: 'CLAUDE TOKEN CUT',
        subline: 'Should not render on hero',
        domain: 'claude.com',
        logo: resolveLocalLogo('Claude'),
      },
      {
        type: 'plan_card',
        startInSec: 2.0,
        duration: 1.5,
        title: 'ROLLOUT',
        items: [{ icon: 'team', label: 'Team Plans', status: 'ON BY DEFAULT', tone: 'green' }],
        logo: resolveLocalLogo('Claude'),
      },
    ],
  });
  assert.match(html, /window\.__seek/);
  assert.match(html, /@font-face/);
  assert.match(html, /data-base-tf/);
  assert.doesNotMatch(html, /dd-progress-track/);
  assert.doesNotMatch(html, /https:\/\/fonts\.googleapis\.com/);
  assert.doesNotMatch(html, /cdn\.jsdelivr\.net/);
  assert.match(html, /CLAUDE TOKEN CUT/);
  assert.doesNotMatch(html, /dd-hero-sub|Should not render on hero/);
  assert.match(html, /claude\.com/);
  assert.match(html, /Team Plans/);
});

test('buildShortSegmentFilter and buildIgSegmentFilter support scrim:false without changing defaults', () => {
  const withScrim = buildShortSegmentFilter({ index: 0, dur: 4, assFile: 'cap.ass', cut: true });
  assert.match(withScrim, /overlay=0:0\[base\]/);
  const noScrim = buildShortSegmentFilter({ index: 0, dur: 4, assFile: 'cap.ass', cut: true, scrim: false });
  assert.doesNotMatch(noScrim, /overlay=0:0\[base\]/);
  assert.match(noScrim, /ass=cap\.ass/);

  const igNoScrim = buildIgSegmentFilter({ index: 1, dur: 4, assFile: 'ig.ass', cut: true, scrim: false });
  assert.doesNotMatch(igNoScrim, /overlay=0:0\[base\]/);
});

test('renderFallbackMotionClip, renderMotionThumbBackdrop, and buildTechSfxTrack produce valid outputs', { skip: NO_FF }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-motion-'));
  try {
    const claude = resolveLocalLogo('Claude');
    const mp4 = path.join(tmp, 'clip.mp4');
    await renderFallbackMotionClip({
      subject: 'CLAUDE AI',
      scene: { type: 'metaphor_svg', logo: claude, svg: buildFallbackMetaphorSvg('cut_tokens', { logo: claude }), headline: 'TOKEN CUT' },
      dur: 2.0,
      outFile: mp4,
    });
    assert.ok(fs.existsSync(mp4) && fs.statSync(mp4).size > 5000);

    const thumb = path.join(tmp, 'thumb.jpg');
    await renderMotionThumbBackdrop({ logo: claude, outFile: thumb });
    assert.ok(fs.existsSync(thumb) && fs.statSync(thumb).size > 5000);

    const sfx = path.join(tmp, 'sfx.wav');
    const got = buildTechSfxTrack(
      [
        { sectionIndex: 0, startInSec: 0 },
        { sectionIndex: 1, startInSec: 0 },
        { sectionIndex: 1, startInSec: 2.0 },
        { sectionIndex: 2, startInSec: 0 },
      ],
      [2.0, 4.0, 2.0],
      sfx,
    );
    assert.equal(got, sfx);
    assert.ok(fs.existsSync(sfx) && fs.statSync(sfx).size > 10000);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
