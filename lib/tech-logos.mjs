// Tech brand & concept SVG logo resolver for Diffday motion graphics.
// Resolves real brand marks offline from `simple-icons` (3,400+ brands),
// supplements missing major dev/AI logos (OpenAI, VS Code, AWS) + crisp
// concept icons, adjusts dark brand hexes for dark-mode contrast, and falls
// back to a cached domain icon or clean monogram badge.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as simpleIcons from 'simple-icons';

export const LOGO_CACHE_DIR = 'pixabay-pool/logo-cache';
const CACHE_TTL_MS = 7 * 24 * 3600 * 1000;

// Curated SVGs (24x24 viewBox) for brands absent from simple-icons + dev concept icons
export const CURATED_ICONS = {
  openai: {
    title: 'OpenAI',
    hex: '10A37F',
    path: 'M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9A5.98 5.98 0 0 0 13.26 24a6.06 6.06 0 0 0 5.77-4.21 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.07zM13.26 22.43a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.79.79 0 0 0 .4-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.06v5.58a4.5 4.5 0 0 1-4.5 4.5zM3.6 18.3a4.47 4.47 0 0 1-.54-3.01l.14.09 4.78 2.75a.79.79 0 0 0 .79 0l5.84-3.37v2.33a.07.07 0 0 1-.03.06L9.74 19.95a4.5 4.5 0 0 1-6.14-1.65zM2.34 7.89A4.48 4.48 0 0 1 4.69 5.9v5.68a.79.79 0 0 0 .39.68l5.81 3.35-2.02 1.17a.07.07 0 0 1-.07 0L3.99 14a4.5 4.5 0 0 1-1.65-6.11zm16.6 3.86-5.84-3.37 2.02-1.16a.07.07 0 0 1 .07 0l4.83 2.79a4.5 4.5 0 0 1-.69 8.11v-5.68a.79.79 0 0 0-.39-.69zm2.01-3.02-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.68zM8.31 12.86l-2.02-1.16a.08.08 0 0 1-.04-.06V6.06a4.5 4.5 0 0 1 7.38-3.45l-.14.08-4.78 2.76a.79.79 0 0 0-.4.68v6.73zm1.1-2.37 2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5v-3z',
  },
  vscode: {
    title: 'VS Code',
    hex: '007ACC',
    path: 'M17.5 1.5 22 3.7v16.6l-4.5 2.2-10-9.1L3.3 16.6 1.5 15.4l3.7-3.4-3.7-3.4 1.8-1.2 4.2 3.2 10-9.1zm0 5.3L11.2 12l6.3 5.2V6.8z',
  },
  aws: {
    title: 'AWS',
    hex: 'FF9900',
    path: 'M6.8 11.4c0 .5.1.9.2 1.2l.4.8c.1.1.1.2.1.3 0 .1-.1.2-.2.3l-.7.5c-.1.1-.2.1-.3.1s-.2-.1-.3-.2l-.5-.6c-.1-.2-.2-.5-.4-.8-.9 1.1-2 1.6-3.4 1.6-.9 0-1.7-.3-2.2-.8-.6-.5-.9-1.2-.9-2.1 0-.9.3-1.7 1-2.2.7-.6 1.6-.8 2.8-.8.4 0 .8 0 1.2.1.4.1.8.1 1.3.2v-.8c0-.8-.2-1.4-.5-1.7-.3-.3-.9-.5-1.7-.5-.4 0-.8.1-1.2.2-.4.1-.8.2-1.2.4l-.4.2h-.2c-.1 0-.2-.1-.2-.3v-.6c0-.2 0-.3.1-.4.1-.1.2-.2.4-.3.4-.2.9-.4 1.4-.5s1.1-.2 1.7-.2c1.3 0 2.2.3 2.8.9.6.6.9 1.5.9 2.7v3.6zm-4.4 1.6c.4 0 .8-.1 1.2-.2.4-.2.8-.5 1.1-.9.2-.2.3-.5.4-.7.1-.3.1-.6.1-1v-.5c-.3-.1-.7-.1-1-.2h-1c-.7 0-1.3.1-1.6.4-.4.3-.6.7-.6 1.2 0 .5.1.9.4 1.1.2.5.6.8 1 .8zm9.6 1.2c-.2 0-.3 0-.4-.1s-.2-.2-.2-.4L9.2 6.4c-.1-.2-.1-.4-.1-.5 0-.2.1-.3.3-.3h1c.2 0 .4 0 .5.1s.2.2.2.4l1.6 6.3 1.5-6.3c.1-.2.1-.3.2-.4s.3-.1.5-.1h.8c.2 0 .3 0 .4.1.1.1.2.2.2.4l1.5 6.4 1.6-6.4c.1-.2.1-.3.2-.4.1-.1.3-.1.5-.1h1c.2 0 .3.1.3.3v.2l-.1.3-2.3 7.3c-.1.2-.1.3-.2.4s-.2.1-.4.1h-.9c-.2 0-.3 0-.4-.1-.1-.1-.2-.2-.2-.4l-1.5-6.2-1.5 6.1c-.1.2-.1.3-.2.4s-.2.1-.4.1H12zm10.4.3c-.6 0-1.2-.1-1.8-.2-.6-.1-1-.3-1.3-.5-.2-.1-.3-.2-.3-.3-.1-.1-.1-.2-.1-.4v-.6c0-.2.1-.3.2-.3h.2l.3.1c.4.2.8.3 1.2.4.4.1.9.2 1.3.2.7 0 1.2-.1 1.6-.4.4-.2.6-.6.6-1 0-.3-.1-.5-.3-.7s-.5-.4-1-.5l-1.5-.5c-.7-.2-1.3-.6-1.6-1-.3-.4-.5-.9-.5-1.5 0-.4.1-.8.3-1.2.2-.3.4-.6.8-.9.3-.2.7-.4 1.1-.5.4-.1.9-.2 1.4-.2h.8c.3 0 .5.1.8.1.2.1.5.1.7.2.2.1.3.1.5.2.2.1.3.2.4.3.1.1.1.2.1.4v.5c0 .2-.1.3-.2.3-.1 0-.2 0-.4-.1-.6-.3-1.2-.4-1.9-.4-.6 0-1.1.1-1.5.3-.3.2-.5.5-.5 1 0 .3.1.6.3.7.2.2.6.4 1.1.5l1.4.4c.7.2 1.3.6 1.6 1 .3.4.5.9.5 1.4 0 .4-.1.9-.3 1.2-.2.4-.5.7-.8.9-.3.3-.7.4-1.2.6-.4.2-.9.2-1.4.2zM21.5 18.2c-2.8 2.1-6.9 3.2-10.4 3.2-4.9 0-9.4-1.8-12.7-4.8-.3-.2 0-.6.3-.4 3.6 2.1 8.1 3.4 12.7 3.4 3.1 0 6.5-.6 9.6-2 .5-.2.9.3.5.6zm1.2-1.3c-.4-.5-2.4-.2-3.3-.1-.3 0-.3-.2-.1-.4 1.6-1.1 4.2-.8 4.5-.4.3.4-.1 3-1.6 4.2-.2.2-.4.1-.3-.2.3-.9 1.1-2.6.8-3.1z',
  },
  // Stroke-based concept icons normalized as clean 24x24 paths/markup
  terminal: { title: 'Terminal', hex: '22D3EE', stroke: true, inner: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M7 9l4 3-4 3M13 15h4"/>' },
  code: { title: 'Code', hex: '22D3EE', stroke: true, inner: '<path d="M8 6l-5 6 5 6M16 6l5 6-5 6M13.5 4.5l-3 15"/>' },
  cpu: { title: 'Chip', hex: 'A78BFA', stroke: true, inner: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="0.8"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>' },
  database: { title: 'Database', hex: '4ADE80', stroke: true, inner: '<ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>' },
  shield: { title: 'Security', hex: '4ADE80', stroke: true, inner: '<path d="M12 2.5 4.5 5.8v5.5c0 5 3.2 9.2 7.5 10.4 4.3-1.2 7.5-5.4 7.5-10.4V5.8L12 2.5z"/><path d="M9 12l2 2 4-4"/>' },
  rocket: { title: 'Launch', hex: 'FBBF24', stroke: true, inner: '<path d="M14.5 3.5c3 0 6 3 6 6-3 3-6.5 6.5-10 7.5l-3.5-3.5c1-3.5 4.5-7 7.5-10z"/><path d="M7 13.5 4 14l2.5 2.5M10.5 17 10 20l2.5-2.5"/><circle cx="14.5" cy="9.5" r="1.4"/>' },
  cloud: { title: 'Cloud', hex: '38BDF8', stroke: true, inner: '<path d="M6.5 19h11a4.5 4.5 0 0 0 .9-8.9A6 6 0 0 0 6.8 8.3 4 4 0 0 0 6.5 19z"/>' },
  git: { title: 'Git', hex: 'F97316', stroke: true, inner: '<circle cx="6" cy="6" r="2.3"/><circle cx="6" cy="18" r="2.3"/><circle cx="18" cy="11" r="2.3"/><path d="M6 8.3v7.4M8.3 6h5.2a4.5 4.5 0 0 1 4.5 4.5v-1.8"/>' },
  zap: { title: 'Fast', hex: 'FBBF24', stroke: true, inner: '<path d="M13 2 4 14h6l-1 8 9-12h-6l1-8z"/>' },
  bug: { title: 'Bug', hex: 'F43F5E', stroke: true, inner: '<rect x="7" y="7" width="10" height="12" rx="5"/><path d="M9 7V5a3 3 0 0 1 6 0v2M4 11h3M17 11h3M3.5 15.5l3.5-1M20.5 15.5l-3.5-1M4.5 7l2.5 1.8M19.5 7l-2.5 1.8M12 10v9"/>' },
  layers: { title: 'Stack', hex: 'A78BFA', stroke: true, inner: '<path d="M12 3 3 8l9 5 9-5-9-5z"/><path d="M3 12.5l9 5 9-5M3 17l9 5 9-5"/>' },
  sparkles: { title: 'AI', hex: '22D3EE', stroke: true, inner: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z"/>' },
  scissors: { title: 'Cut', hex: 'F43F5E', stroke: true, inner: '<circle cx="6.5" cy="7.5" r="2.8"/><circle cx="6.5" cy="16.5" r="2.8"/><path d="M8.8 9.2 20 17.5M8.8 14.8 20 6.5"/>' },
  server: { title: 'Server', hex: '38BDF8', stroke: true, inner: '<rect x="4" y="4" width="16" height="7" rx="2"/><rect x="4" y="13" width="16" height="7" rx="2"/><path d="M8 7.5h.01M8 16.5h.01"/>' },
  globe: { title: 'Web', hex: '22D3EE', stroke: true, inner: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a13 13 0 0 1 0 18M12 3a13 13 0 0 0 0 18"/>' },
  lock: { title: 'Auth', hex: 'FBBF24', stroke: true, inner: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>' },
  users: { title: 'Team', hex: '38BDF8', stroke: true, inner: '<circle cx="9" cy="8" r="3.2"/><circle cx="16.5" cy="9.5" r="2.5"/><path d="M3 19.5c0-3 2.7-5 6-5s6 2 6 5M14.5 19.5c.4-2.2 2.1-3.8 4.5-3.8 1.4 0 2.5.5 3 1.4"/>' },
  board: { title: 'Board', hex: '22D3EE', stroke: true, inner: '<rect x="3" y="4" width="18" height="13" rx="2.5"/><path d="M7 9h5M7 13h9M8 20l4-3 4 3"/>' },
  slides: { title: 'Deck', hex: 'A78BFA', stroke: true, inner: '<rect x="3" y="4" width="18" height="12" rx="2.5"/><path d="M12 16v4M8 20h8M7 9h4M7 12h9"/>' },
  calendar: { title: 'Date', hex: 'FBBF24', stroke: true, inner: '<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M3 10h18M8 3v4M16 3v4M8 14h3v3H8z"/>' },
  document: { title: 'Docs', hex: '38BDF8', stroke: true, inner: '<path d="M6 3h8l5 5v13a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 21V4.5A1.5 1.5 0 0 1 6.5 3z"/><path d="M14 3v5h5M8.5 13h7M8.5 17h5"/>' },
  check: { title: 'Ready', hex: '4ADE80', stroke: true, inner: '<circle cx="12" cy="12" r="9"/><path d="M8.5 12.5 11 15l4.8-5.5"/>' },
};

// Common developer shorthand -> canonical slug (simple-icons slug or CURATED_ICONS key)
export const ICON_ALIASES = {
  'claude': 'claude',
  'claudeai': 'claude',
  'claudecode': 'claudecode',
  'claudesonnet': 'claude',
  'claudeopus': 'claude',
  'claudeHaiku': 'claude',
  'anthropic': 'anthropic',
  'openai': 'openai',
  'chatgpt': 'openai',
  'gpt': 'openai',
  'gpt4': 'openai',
  'gpt5': 'openai',
  'codex': 'openai',
  'gemini': 'googlegemini',
  'googlegemini': 'googlegemini',
  'copilot': 'githubcopilot',
  'githubcopilot': 'githubcopilot',
  'github': 'github',
  'gh': 'github',
  'cursor': 'cursor',
  'windsurf': 'windsurf',
  'vscode': 'vscode',
  'visualstudiocode': 'vscode',
  'nextjs': 'nextdotjs',
  'next': 'nextdotjs',
  'nodejs': 'nodedotjs',
  'node': 'nodedotjs',
  'reactjs': 'react',
  'react': 'react',
  'typescript': 'typescript',
  'ts': 'typescript',
  'javascript': 'javascript',
  'js': 'javascript',
  'python': 'python',
  'py': 'python',
  'rust': 'rust',
  'cargo': 'rust',
  'go': 'go',
  'golang': 'go',
  'docker': 'docker',
  'kubernetes': 'kubernetes',
  'k8s': 'kubernetes',
  'postgres': 'postgresql',
  'postgresql': 'postgresql',
  'sqlite': 'sqlite',
  'redis': 'redis',
  'supabase': 'supabase',
  'firebase': 'firebase',
  'cloudflare': 'cloudflare',
  'vercel': 'vercel',
  'netlify': 'netlify',
  'aws': 'aws',
  'amazonwebservices': 'aws',
  'googlecloud': 'googlecloud',
  'gcp': 'googlecloud',
  'azure': 'microsoftazure',
  'tauri': 'tauri',
  'electron': 'electron',
  'vite': 'vite',
  'vitest': 'vitest',
  'webpack': 'webpack',
  'bun': 'bun',
  'deno': 'deno',
  'npm': 'npm',
  'pnpm': 'pnpm',
  'linux': 'linux',
  'arch': 'archlinux',
  'archlinux': 'archlinux',
  'ubuntu': 'ubuntu',
  'debian': 'debian',
  'apple': 'apple',
  'macos': 'apple',
  'ios': 'apple',
  'android': 'android',
  'ollama': 'ollama',
  'huggingface': 'huggingface',
  'langchain': 'langchain',
  'mcp': 'modelcontextprotocol',
  'modelcontextprotocol': 'modelcontextprotocol',
  'svelte': 'svelte',
  'vue': 'vuedotjs',
  'vuejs': 'vuedotjs',
  'angular': 'angular',
  'tailwind': 'tailwindcss',
  'tailwindcss': 'tailwindcss',
  'graphql': 'graphql',
  'prisma': 'prisma',
  'drizzle': 'drizzle',
  'stripe': 'stripe',
  'zig': 'zig',
  'cpp': 'cplusplus',
  'c++': 'cplusplus',
  'java': 'openjdk',
  'kotlin': 'kotlin',
  'swift': 'swift',
  'php': 'php',
  'laravel': 'laravel',
  'django': 'django',
  'fastapi': 'fastapi',
  'flask': 'flask',
  'pytorch': 'pytorch',
  'tensorflow': 'tensorflow',
  'nvidia': 'nvidia',
  'cuda': 'nvidia',
  'amd': 'amd',
  'intel': 'intel',
  'llm': 'sparkles',
  'ai': 'sparkles',
  'agent': 'sparkles',
  'tokens': 'zap',
  'token': 'zap',
  'cache': 'database',
  'caching': 'database',
  'security': 'shield',
  'auth': 'lock',
  'vulnerability': 'bug',
  'cve': 'bug',
  'cli': 'terminal',
  'terminal': 'terminal',
  'shell': 'terminal',
  'bash': 'gnubash',
  'git': 'git',
  'api': 'globe',
  'web': 'globe',
  'browser': 'globe',
  'benchmark': 'zap',
  'performance': 'zap',
  'speed': 'zap',
  'cut': 'scissors',
  'cost': 'scissors',
  'architecture': 'layers',
  'framework': 'layers',
  'release': 'rocket',
  'update': 'rocket',
  'team': 'users',
  'teams': 'users',
  'collab': 'users',
  'collaboration': 'users',
  'enterprise': 'users',
  'org': 'users',
  'organization': 'users',
  'organizations': 'users',
  'users': 'users',
  'user': 'users',
  'whiteboard': 'board',
  'whiteboards': 'board',
  'board': 'board',
  'boards': 'board',
  'canvas': 'board',
  'notes': 'board',
  'brainstorm': 'board',
  'brainstorms': 'board',
  'deck': 'slides',
  'decks': 'slides',
  'slide': 'slides',
  'slides': 'slides',
  'presentation': 'slides',
  'calendar': 'calendar',
  'january': 'calendar',
  'date': 'calendar',
  'schedule': 'calendar',
  'rollout': 'calendar',
  'doc': 'document',
  'docs': 'document',
  'document': 'document',
  'changelog': 'document',
  'readme': 'document',
  'blog': 'document',
  'article': 'document',
  'check': 'check',
  'ready': 'check',
  'default': 'check',
  'enabled': 'check',
  'available': 'check',
  'beta': 'check',
  'ga': 'check',
};

let SI_INDEX = null;
function getSiIndex() {
  if (SI_INDEX) return SI_INDEX;
  const bySlug = new Map();
  const byNormTitle = new Map();
  for (const [exportKey, icon] of Object.entries(simpleIcons)) {
    if (!exportKey.startsWith('si') || !icon || typeof icon !== 'object' || !icon.path) continue;
    bySlug.set(String(icon.slug).toLowerCase(), icon);
    byNormTitle.set(normKey(icon.title), icon);
  }
  SI_INDEX = { bySlug, byNormTitle };
  return SI_INDEX;
}

export function normKey(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9+]+/g, '').trim();
}

/** Relative luminance of a 6-digit hex color (0..1). */
export function hexLuminance(hex) {
  const m = String(hex || '').replace('#', '').match(/^([0-9a-f]{6})$/i);
  if (!m) return 0.5;
  const n = parseInt(m[1], 16);
  const chan = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * chan[0] + 0.7152 * chan[1] + 0.0722 * chan[2];
}

/** Ensure brand icon tint stays readable on #0B1020 dark IDE background. */
export function readableBrandColor(hex, fallback = '#22D3EE') {
  const clean = String(hex || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return fallback;
  return hexLuminance(clean) < 0.16 ? '#F8FAFC' : `#${clean.toUpperCase()}`;
}

function fromCurated(key) {
  const c = CURATED_ICONS[key];
  if (!c) return null;
  const color = readableBrandColor(c.hex);
  const inner = c.stroke
    ? `<g fill="none" stroke="${color}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">${c.inner}</g>`
    : `<path fill="${color}" d="${c.path}"/>`;
  return {
    id: key,
    title: c.title,
    color,
    rawHex: `#${c.hex}`,
    source: 'curated',
    inner,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${inner}</svg>`,
  };
}

function fromSimpleIcon(icon) {
  if (!icon?.path) return null;
  const color = readableBrandColor(icon.hex);
  const inner = `<path fill="${color}" d="${icon.path}"/>`;
  return {
    id: icon.slug,
    title: icon.title,
    color,
    rawHex: `#${icon.hex}`,
    source: 'simple-icons',
    inner,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${inner}</svg>`,
  };
}

/** Build a clean geometric monogram fallback for unknown brands/products. */
export function monogramLogo(label, accent = '#22D3EE') {
  const words = String(label || 'DEV').trim().split(/[\s._/-]+/).filter(Boolean);
  const initials = words.length >= 2
    ? (words[0][0] + words[1][0]).toUpperCase()
    : String(words[0] || 'DX').slice(0, 2).toUpperCase();
  const inner = `<rect x="2" y="2" width="20" height="20" rx="5" fill="rgba(34,211,238,0.14)" stroke="${accent}" stroke-width="1.8"/><text x="12" y="15.5" text-anchor="middle" font-family="'Space Mono',monospace" font-weight="700" font-size="9.5" fill="#F8FAFC">${initials.replace(/[<>&]/g, '')}</text>`;
  return {
    id: `monogram-${initials.toLowerCase()}`,
    title: String(label || 'Dev').trim() || 'Dev',
    color: accent,
    rawHex: accent,
    source: 'monogram',
    inner,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${inner}</svg>`,
  };
}

/**
 * Resolve a brand/product/concept logo synchronously from simple-icons + curated icons.
 * Accepts a product name ("Claude AI"), slug ("claudecode"), or multi-word text.
 */
export function resolveLocalLogo(query, { fallbackLabel = '' } = {}) {
  const raw = String(query || '').trim();
  const { bySlug, byNormTitle } = getSiIndex();
  const tryKey = (cand) => {
    const k = normKey(cand);
    if (!k) return null;
    const aliased = ICON_ALIASES[k] || ICON_ALIASES[k.replace(/ai$/, '')] || k;
    if (CURATED_ICONS[aliased]) return fromCurated(aliased);
    if (bySlug.has(aliased)) return fromSimpleIcon(bySlug.get(aliased));
    if (byNormTitle.has(aliased)) return fromSimpleIcon(byNormTitle.get(aliased));
    if (CURATED_ICONS[k]) return fromCurated(k);
    if (bySlug.has(k)) return fromSimpleIcon(bySlug.get(k));
    if (byNormTitle.has(k)) return fromSimpleIcon(byNormTitle.get(k));
    return null;
  };

  // 1. Exact phrase / stripped version suffix ("Tauri 2.13" -> "Tauri")
  const direct = tryKey(raw) || tryKey(raw.replace(/\bv?\d+(?:\.\d+)*\b/gi, '').trim());
  if (direct) return direct;

  // 2. Scan multi-word sliding pairs & single words for brand matches first, then concept matches
  const words = raw.split(/[\s/:|,()[\]-]+/).filter(Boolean);
  for (let i = 0; i < words.length - 1; i++) {
    const pair = tryKey(`${words[i]} ${words[i + 1]}`);
    if (pair && pair.source !== 'curated') return pair;
    if (pair) return pair;
  }
  const conceptFallbacks = [];
  for (const w of words) {
    if (w.length < 2) continue;
    const hit = tryKey(w);
    if (!hit) continue;
    // Prefer real brand marks (simple-icons / openai / vscode / aws) over generic concept icons
    if (hit.source === 'simple-icons' || ['openai', 'vscode', 'aws'].includes(hit.id)) return hit;
    conceptFallbacks.push(hit);
  }
  if (conceptFallbacks.length) return conceptFallbacks[0];

  return fallbackLabel ? monogramLogo(fallbackLabel) : fromCurated('code');
}

/** Pick 1-3 distinct tech/brand logos from story subject + title + tags + summary. */
export function resolveStoryLogos({ subject = '', title = '', tags = [], summary = '' } = {}) {
  const seen = new Set();
  const out = [];
  const push = (logo) => {
    if (!logo || seen.has(logo.id)) return;
    seen.add(logo.id);
    out.push(logo);
  };
  // Subject & title carry the strongest brand signal
  const primary = resolveLocalLogo(subject, { fallbackLabel: '' });
  if (primary && primary.source !== 'monogram') push(primary);
  const titleLogo = resolveLocalLogo(title, { fallbackLabel: '' });
  if (titleLogo && titleLogo.source !== 'monogram') push(titleLogo);
  for (const t of tags || []) {
    const hit = resolveLocalLogo(t, { fallbackLabel: '' });
    if (hit && hit.id !== 'code') push(hit);
    if (out.length >= 3) break;
  }
  if (out.length === 0) {
    const sumHit = resolveLocalLogo(summary, { fallbackLabel: '' });
    if (sumHit) push(sumHit);
  }
  if (out.length === 0) push(monogramLogo(subject || title || 'DEV'));
  return out;
}

/** Best-effort cached favicon lookup when no simple-icons / curated brand matched. */
export async function fetchDomainFavicon(url, { cacheDir = LOGO_CACHE_DIR, fetchImpl = fetch } = {}) {
  let host = '';
  try { host = new URL(String(url || '')).hostname.replace(/^www\./, ''); } catch { return null; }
  if (!host || host === 'example.com' || host.endsWith('.invalid')) return null;

  const key = crypto.createHash('sha1').update(host).digest('hex').slice(0, 12);
  const file = path.join(cacheDir, `${host.replace(/[^a-z0-9.-]/gi, '_')}-${key}.json`);
  try {
    if (Date.now() - fs.statSync(file).mtimeMs < CACHE_TTL_MS) {
      const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
      return cached?.dataUri ? cached : null;
    }
  } catch { /* miss */ }

  const candidates = [
    `https://icons.duckduckgo.com/ip3/${encodeURIComponent(host)}.ico`,
    `https://${host}/apple-touch-icon.png`,
  ];
  for (const iconUrl of candidates) {
    try {
      const res = await fetchImpl(iconUrl, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) continue;
      const ct = String(res.headers?.get?.('content-type') || '').toLowerCase();
      if (ct && !/image|icon|svg|png|octet-stream/.test(ct)) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 200 || buf.length > 250 * 1024) continue;
      const mime = ct.includes('svg') ? 'image/svg+xml' : ct.includes('png') ? 'image/png' : 'image/x-icon';
      const dataUri = `data:${mime};base64,${buf.toString('base64')}`;
      const out = { host, dataUri };
      try { fs.mkdirSync(cacheDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(out)); } catch { }
      return out;
    } catch { /* next */ }
  }
  return null;
}

/** Resolve primary logo for a topic, using domain favicon only when local resolution fell back to monogram/generic. */
export async function resolveTopicLogo(story = {}, opts = {}) {
  const logos = resolveStoryLogos(story);
  const primary = logos[0];
  if (primary && primary.source !== 'monogram' && primary.id !== 'code') return primary;
  const fav = story.url ? await fetchDomainFavicon(story.url, opts) : null;
  if (fav?.dataUri) {
    return {
      id: `favicon-${fav.host}`,
      title: fav.host,
      color: '#22D3EE',
      rawHex: '#22D3EE',
      source: 'favicon',
      dataUri: fav.dataUri,
      inner: `<image href="${fav.dataUri}" x="2" y="2" width="20" height="20" preserveAspectRatio="xMidYMid meet"/>`,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><image href="${fav.dataUri}" x="2" y="2" width="20" height="20"/></svg>`,
    };
  }
  return primary;
}
