import { test } from 'node:test';
import assert from 'node:assert/strict';

// The footage module reads the stock-site key when it loads, so it must be set first.
process.env.PIXABAY_API_KEY ||= 'test-key';
const { getTopicClip, isMoodCleanHit, isSceneryHit } = await import('../youtube-clips.mjs');

// Fake only the stock site's search endpoint. Any other network call fails
// the test. Every fixture is built so that no clip qualifies: the search gives
// up before any download is attempted.
async function withPixabay(hits, fn) {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (!String(url).includes('pixabay.com/api/videos')) throw new Error('unexpected network call: ' + String(url).slice(0, 60));
    return { ok: true, json: async () => ({ hits }) };
  };
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = realFetch;
  }
}
const hit = (id, tags) => ({ id, duration: 30, downloads: 1000, tags, videos: { large: { url: 'https://example.invalid/' + id + '.mp4', width: 3840 } } });
const page = { id: 'everstoke', ytBrand: { niche: 'stoic discipline', brollQueries: ['dark ocean storm waves'] } };

// Leading words of the tags the eleven scenery searches returned on 2026-11-29,
// the day the extra Shorts shots were added. All of them passed the Shorts mood
// filter, so without the scenery filter they were one download away from the screen.
const OFF_MOOD = [
  'beach, ocean, sea, summer, holiday, beautiful wallpaper, wave, nature, beautiful, calm, peaceful, island, tourism, sunset',
  'beach, tenerife, ocean, waves, sun, summer, pebbles, holiday, romantic, panoramic, scenic, happy, sunshine, mountains',
  'seoul, people, night, city, illuminated, urban, market, tourism, crowd, street, evening, live wallpaper',
  'lake, fireworks, night view, city, lake biwa, summer events, colorful, japan',
  'sunset, seagulls, birds, gulls, silhouette, sky, sun, wildlife, seabirds, couple, nature',
  'istanbul, turkey, sea, wave, sky, clouds, beautiful wallpaper, dramatic, background, gezi, trip, transport, ship, ferry',
  'that, source, park, fountain, ornament, nature, forest, tree, beautiful, slow, background, pool, wet, drop, bounce, wave',
  'house, stone, street, motorbike, old, person, architecture, building, travel, home, tourism, summer, turkey, city',
];

test('strictTone (regression): a search that only returns junk clips yields nothing instead of a junk clip', async () => {
  const out = await withPixabay([hit(1, 'food, cooking, kitchen'), hit(2, 'mushroom, chopping'), hit(3, 'stickman, animation, cartoon')], async (calls) => {
    const clip = await getTopicClip(page, { headline: 'x', insight_body: 'y' }, 15, [], { preferBrandQuery: true, strictTone: true });
    assert.ok(calls.length >= 1, 'the stock site was searched');
    assert.ok(calls.every((u) => u.includes('pixabay.com')), 'no AI query model is asked when preferBrandQuery is set');
    return clip;
  });
  assert.equal(out, null, 'the caller keeps its previous shot');
});

test('strictTone: every scenery phrase and fallback is tried before giving up', async () => {
  await withPixabay([hit(1, 'food, cooking')], async (calls) => {
    assert.equal(await getTopicClip(page, { headline: 'x', insight_body: 'y' }, 15, [], { preferBrandQuery: true, strictTone: true }), null);
    // one channel phrase + the five generic fallbacks, none repeated
    assert.equal(calls.length, 6);
    assert.equal(new Set(calls).size, 6);
  });
});

test('strictTone: the holiday, market, fireworks and travel clips the scenery searches really return are rejected', async () => {
  const hits = OFF_MOOD.map((tags, i) => hit(i + 1, tags));
  const out = await withPixabay(hits, async () => getTopicClip(page, { headline: 'x', insight_body: 'y' }, 15, [], { preferBrandQuery: true, strictTone: true }));
  assert.equal(out, null, 'none of them may become a shot');
});

test('isSceneryHit: moody scenery passes, and the loose words on moody clips do not reject them', () => {
  const moody = [
    'street, traffic, cars, city, night, view, car, skyscrapers',
    'blizzard, snow, winter forest, snow blizzard, cold, nature, pine trees, fir trees, winter',
    'mountain, sky, fog, hills, aerial, forest, gloomy, woods, scenic, landscape, nature, clouds',
    'nature, waves, ocean, sea, rock, live wallpaper, earth day',
    'sunrise, fog, sea of fog, fall, landscape, dusk, silhouette, mood, clouds, sun',
    'men, window, dark, thoughts, person, shadow',
    'century 17th, antique book, bible, book, candle, compass, dark, dark mode, light, vintage',
    'ocean, sunset, dark clouds, waves, romantic, peaceful, spiritual, meditation',
    'fire, sparks, forest, night, dark, heat, glare, flame, camp, mountain, trip, holiday, spark, wood',
  ];
  for (const tags of moody) assert.equal(isSceneryHit({ tags }), true, tags);
  for (const tags of OFF_MOOD) assert.equal(isSceneryHit({ tags }), false, tags);
  assert.equal(isSceneryHit({ tags: 'mushrooms, food, slicing, kitchen' }), false, 'the junk list still applies');
  assert.equal(isSceneryHit({ tags: '' }), true, 'an untagged clip is not judged off-tone');
});

test('the opening clip keeps the old filter: holiday footage is still allowed there, junk is not', () => {
  for (const tags of OFF_MOOD) assert.equal(isMoodCleanHit({ tags }), true, tags);
  assert.equal(isMoodCleanHit({ tags: 'mushrooms, food, slicing, kitchen' }), false);
});
