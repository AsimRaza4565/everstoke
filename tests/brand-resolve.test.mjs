import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveBrand, registryToKit } from '../lib/brand-resolve.mjs';

test('resolveBrand resolves the owner channels with required keys', async () => {
  const primarySlugs = ['everstoke', 'ankahi-tareekh', 'diffday'];

  for (const slug of primarySlugs) {
    const brand = await resolveBrand(slug);
    assert.ok(brand, `Brand should resolve for slug: ${slug}`);
    assert.equal(brand.slug, slug, `Brand slug should match: ${slug}`);
    assert.ok(brand.label, `Brand should have a label for: ${slug}`);
    assert.ok(brand.accent, `Brand should have an accent color for: ${slug}`);
    assert.ok(brand.voice, `Brand should have a voice for: ${slug}`);
    assert.ok(Array.isArray(brand.slots), `Brand should have slots array for: ${slug}`);
  }
});

test('registryToKit produces a valid engine-compatible brand kit', () => {
  const mockRegistryEntry = {
    slug: 'stoic-path',
    label: 'STOIC PATH',
    niche: 'Stoic philosophy',
    accent: '#38BDF8',
    voice: 'am_michael',
    slots: ['18:30'],
    kit: {
      theme: 'Stoicism',
      tags: ['stoicism', 'philosophy'],
      keyword: 'stoic philosophy'
    }
  };

  const kit = registryToKit(mockRegistryEntry);
  assert.equal(kit.slug, 'stoic-path');
  assert.equal(kit.label, 'STOIC PATH');
  assert.equal(kit.accent, '#38BDF8');
  assert.equal(kit.theme, 'Stoicism');
  assert.deepEqual(kit.slots, ['18:30']);
  assert.equal(kit.fromRegistry, true);
});

test('resolveBrand returns null for unknown slug (no silent substitution — issue #72)', async () => {
  const fallback = await resolveBrand('non-existent-channel-12345');
  assert.equal(fallback, undefined, 'unknown slugs must NOT silently resolve to a real channel');
});

test('#101 registry kit authority wins the legacy merge (everstoke)', async () => {
  // DEPENDENCY: reads the live mirror yt-mcp/studio-channels.json (resolveBrand
  // has no fixture seam). Everstoke has both a legacy kit and a registry row;
  // the registry kit's explicit authority must win the merge. (The original
  // #101 case used a previous-owner channel, removed 12-05; the skeleton
  // fall-through half is covered by the pure-fixture test below.)
  const es = await resolveBrand('everstoke');
  assert.equal(es.authority, 'Discipline & Stoicism', `registry authority must win, got "${es.authority}"`);
});

test('#101 registryToKit fabricates authority only from a real niche/theme', () => {
  const skeleton = registryToKit({ slug: 'skeleton', label: 'SKELETON' });
  assert.equal(skeleton.authority, undefined, 'no niche/theme -> no fabricated authority (merge falls through to legacy)');
  const withNiche = registryToKit({ slug: 'niched', label: 'NICHED', niche: 'Value investing' });
  assert.equal(withNiche.authority, 'Value investing Wisdom', 'real niche still fabricates the authority as before');
});
