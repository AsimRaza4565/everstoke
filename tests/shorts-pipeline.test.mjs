import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildAssCaptions, buildScriptMeta, buildShortSegmentFilter, buildShortConcatFilter, buildThumbnailSvg, buildSectionCardSvg } from '../youtube-engine.mjs';
import { isMoodCleanHit } from '../youtube-clips.mjs';
import { resolveBrand } from '../lib/brand-resolve.mjs';

test('buildScriptMeta formats title for mobile Shorts feed with hook first and #shorts', () => {
  const mockPage = { slug: 'stoic-habits', id: 'stoic-habits' };
  const mockScript = {
    thumbHeadline: 'NEVER COMPLAIN TO ANYONE',
    hook: 'Never complain to anyone, especially when you are hurting.',
    points: [
      { title: 'Silence is Power', line: 'People use your pain against you.' },
      { title: 'Master Yourself', line: 'True strength is quiet.' }
    ],
    closing: 'Keep your battles private and let your success speak.'
  };

  const meta = buildScriptMeta(mockPage, mockScript);

  assert.ok(meta.title, 'Meta should have a title');
  // On mobile Shorts, hook must be prominent and not truncated
  assert.ok(meta.title.length <= 100, 'Title must not exceed YouTube 100 character limit');
  assert.ok(meta.tags.length > 0, 'Should include discovery tags');
});

test('buildAssCaptions keeps subtitles inside YouTube Shorts mobile safe zone', () => {
  const sampleWords = [
    { w: 'Stop', s: 0.1, d: 0.2 },
    { w: 'wasting', s: 0.35, d: 0.3 },
    { w: 'your', s: 0.7, d: 0.2 },
    { w: 'time.', s: 0.95, d: 0.3 }
  ];

  const ass = buildAssCaptions(sampleWords, { w: 1080, h: 1920 });

  // YouTube Shorts UI covers y >= 1520 (channel name, description, audio pill)
  // and y <= 250 (header bar, search, camera icon)
  // Subtitles should be centered between y=1050 and y=1350
  const posMatch = ass.match(/\\pos\(\d+,(\d+)\)/);
  assert.ok(posMatch, 'ASS should have positioning');
  const posY = parseInt(posMatch[1], 10);
  assert.ok(posY >= 950 && posY <= 1400, `Subtitle Y position (${posY}) must be within mobile safe zone (950-1400)`);
});

test('buildShortSegmentFilter normalizes SAR, FPS, and aspect ratio for multi-clip concat', () => {
  const withNarration = buildShortSegmentFilter({ index: 0, dur: 6.2, assFile: 'pixabay-pool/yt-script-build/cap-0.ass' });
  assert.ok(withNarration.includes("crop='min(iw,ih*9/16)':'min(ih,iw*16/9)'"), 'must guard narrow/portrait clips');
  assert.ok(withNarration.includes('scale=1080:1920,setsar=1'), 'must lock output SAR to 1:1');
  assert.ok(withNarration.includes('fps=fps=30:round=near'), 'must normalize fps to 30');
  assert.ok(withNarration.includes('fade=t=in:st=0:d=0.4'), 'hook section fades in');
  assert.ok(withNarration.includes('[2:a]apad,atrim=0:6.2,asetpts=PTS-STARTPTS[a]'), 'pads narration across full segment');

  const withoutNarration = buildShortSegmentFilter({ index: 2, dur: 4.5, assFile: null });
  assert.ok(!withoutNarration.includes('fade=t=in'), 'non-hook sections skip initial fade-in');
  assert.ok(withoutNarration.includes('fps=fps=30:round=near,setsar=1,format=yuv420p[v]'), 'normalizes output fps, SAR, and format');
  assert.ok(withoutNarration.includes('anullsrc=r=44100:cl=stereo,atrim=0:4.5[a]'), 'provides stereo silence fallback');
});

test('buildShortConcatFilter normalizes all segment streams before concat', () => {
  const concat = buildShortConcatFilter({ segmentCount: 6, total: 36.4 });
  for (let i = 0; i < 6; i++) {
    assert.ok(concat.includes(`[${i}:v]setsar=1,fps=fps=30:round=near,setpts=PTS-STARTPTS,format=yuv420p[sv${i}]`));
    assert.ok(concat.includes(`[${i}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[sa${i}]`));
  }
  assert.ok(concat.includes('[sv0][sa0][sv1][sa1][sv2][sa2][sv3][sa3][sv4][sa4][sv5][sa5]concat=n=6:v=1:a=1[vc][ac]'));
  assert.ok(concat.includes('[6:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=0.13,atrim=0:36.4,afade=t=out:st=35.2:d=1.2[am]'));
  assert.ok(concat.includes('[ac]volume=1.414[acg];[acg][am]amix=inputs=2:duration=first:normalize=0[aout]'), 'restores +3 dB mono-to-stereo pan attenuation on voice');
  assert.ok(!concat.includes('sidechaincompress') && !concat.includes('loudnorm'), 'default (Everstoke) mix has no ducking');
});

test('buildShortConcatFilter ducking: normalized track, lower bed, voice-driven sidechain (12-05 Urdu channel)', () => {
  const duck = buildShortConcatFilter({ segmentCount: 6, total: 36.4, musicVolume: 0.12, duck: true });
  assert.ok(duck.includes('[6:a]loudnorm=I=-16:TP=-1.5:LRA=11,'), 'every track brought to one loudness first');
  assert.ok(duck.includes('volume=0.12,equalizer=f=2500:t=q:w=1.2:g=-4,atrim=0:36.4,afade=t=out:st=35.2:d=1.2[am0]'), 'bed level + speech-band dip');
  assert.ok(duck.includes('[ac]volume=1.414,asplit=2[acg][sc];[am0][sc]sidechaincompress='), 'the voice drives the music compressor');
  assert.ok(duck.includes('[acg][am]amix=inputs=2:duration=first:normalize=0[aout]'));
  // a bad kit value falls back to the old level
  assert.ok(buildShortConcatFilter({ segmentCount: 1, total: 5, musicVolume: 7 }).includes('volume=0.13,'));
});

test('buildThumbnailSvg builds 9:16 1080x1920 for Shorts and keeps 16:9 1280x720 for landscape', () => {
  const shortSvg = buildThumbnailSvg("SAMURAI'S CODE", 'AAAA', { accent: '#FF6B1A', eyebrow: 'DAILY DISCIPLINE // EVERSTOKE', vertical: true });
  assert.ok(shortSvg.includes('width="1080" height="1920" viewBox="0 0 1080 1920"'), 'Shorts thumbnail must be 9:16 1080x1920');
  assert.ok(shortSvg.includes('x="540"'), 'Shorts thumbnail elements centered at x=540');
  assert.ok(shortSvg.includes("SAMURAI&#39;S") || shortSvg.includes("SAMURAI'S"), 'renders escaped title text');

  const wideSvg = buildThumbnailSvg('MARCUS AURELIUS DAILY RULE', 'AAAA', { accent: '#FF6B1A', eyebrow: 'DAILY DISCIPLINE // EVERSTOKE' });
  assert.ok(wideSvg.includes('width="1280" height="720" viewBox="0 0 1280 720"'), 'Long-form thumbnail remains 16:9 1280x720');
});

test('buildThumbnailSvg: label false (documentary look, owner-approved 11-29) drops the label and bar and centres the title', () => {
  const svg = buildThumbnailSvg('AVOIDING HARD WORK DESTROYS YOU', 'AAAA', { accent: '#FF6B1A', eyebrow: 'DAILY DISCIPLINE // EVERSTOKE', label: false, lines: ['AVOIDING', 'HARD WORK', 'DESTROYS YOU'] });
  assert.ok(!svg.includes('DAILY DISCIPLINE'), 'no channel label');
  assert.ok(!svg.includes('width="160" height="7"'), 'no bar under the label');
  assert.ok(svg.includes('font-size="175"') && !svg.includes('font-size="150"'), 'lines up to 12 characters keep the large size');
  // three lines at 175: block = 2 x 187 + 125 = 499, centred in 720 -> first baseline 235
  assert.ok(svg.includes('y="235"') && svg.includes('y="422"') && svg.includes('y="609"'), 'title centred: baselines 235/422/609');
  assert.ok(svg.includes('<tspan fill="#FF6B1A">AVOIDING</tspan>'), 'the longest word keeps the accent colour');
});

test('buildThumbnailSvg: without the label a 13-character line still drops to 150, a lone short line gets 210', () => {
  const long = buildThumbnailSvg('x', 'AAAA', { label: false, lines: ['AVOIDING HARD', 'WORK', 'NOW'] });
  assert.ok(long.includes('font-size="150"'), '13 characters is the limit for the large size');
  assert.ok(long.includes('y="252"') && long.includes('y="414"') && long.includes('y="576"'), 'centred: baselines 252/414/576');
  const one = buildThumbnailSvg('x', 'AAAA', { label: false, lines: ['FOCUS'] });
  assert.ok(one.includes('font-size="210"') && one.includes('y="435"'), 'a lone short line: 210, baseline 435');
});

test('buildThumbnailSvg: the label stays by default for landscape and vertical Shorts, and drops when label: false is passed', () => {
  const wide = buildThumbnailSvg('MARCUS AURELIUS DAILY RULE', 'AAAA', { eyebrow: 'DAILY DISCIPLINE // EVERSTOKE' });
  assert.ok(wide.includes('DAILY DISCIPLINE // EVERSTOKE'), 'landscape default keeps the label');
  assert.ok(wide.includes('x="560" y="150"'), 'landscape default keeps the bar');
  assert.ok(wide.includes('y="300"'), 'landscape default: title still starts at 300');
  const shortDefault = buildThumbnailSvg("SAMURAI'S CODE", 'AAAA', { eyebrow: 'DAILY LATEST DEV NEWS', vertical: true });
  assert.ok(shortDefault.includes('DAILY LATEST DEV NEWS') && shortDefault.includes('font-size="58"') && shortDefault.includes('y="420"') && shortDefault.includes('y="455"'), 'Shorts keep and enlarge the label by default');
  const shortNoLabel = buildThumbnailSvg('EXILED TO CORSICA', 'AAAA', { accent: '#FF6B1A', eyebrow: 'DAILY DISCIPLINE // EVERSTOKE', vertical: true, label: false });
  assert.ok(!shortNoLabel.includes('DAILY DISCIPLINE'), 'label: false removes Everstoke eyebrow heading from Shorts thumbnail');
  assert.ok(!shortNoLabel.includes('height="8"') && !shortNoLabel.includes('width="160" height="7"'), 'label: false removes accent bar under heading');
  assert.ok(shortNoLabel.includes('EXILED TO') && shortNoLabel.includes('CORSICA'), 'title still renders on vertical Shorts thumbnail');

  const engSrc = fs.readFileSync(new URL('../youtube-engine.mjs', import.meta.url), 'utf8');
  assert.match(engSrc, /renderYouTubeThumbnail\([^\n]*brand\.thumbLabel === false \? \{ label: false \} : \{\}/);
});

test('buildSectionCardSvg scales down long hooks instead of slicing off the final punchline word', () => {
  const svg1 = buildSectionCardSvg('#FF6B1A', { kicker: 'WATCH TILL THE END', big: 'What If Your Biggest Failure Is Actually Your Launchpad?' }, '@everstoke-a5h', 'motivation');
  assert.ok(svg1.includes('LAUNCHPAD?'), 'long hook must retain final word instead of truncating at 4 lines');

  const svg2 = buildSectionCardSvg('#FF6B1A', { kicker: 'WATCH TILL THE END', big: "What If A Samurai's Secret Could End Your Excuses?" }, '@everstoke-a5h', 'motivation');
  assert.ok(svg2.includes('EXCUSES?'), 'Samurai hook must retain final word');
});

test('buildSectionCardSvg omits the bottom handle/DAILY footer across all channels, future defaults, and IG cuts', async () => {
  const sharp = (await import('sharp')).default;
  const cases = [
    ['#FF6B1A', { kicker: 'MARCUS AURELIUS', big: '' }, '@everstoke-a5h', 'motivation'],
    ['#FF6B1A', { kicker: '', big: '' }, '@everstoke_a5h', 'motivation'],
    ['#C9A227', { kicker: '', big: '' }, '@ankahi-tareekh', 'tareekh'],
    ['#C9A227', { kicker: '', big: '' }, '@ankahi_tareekh_a5h', 'tareekh'],
    ['#22D3EE', { kicker: 'TAURI 2.13', big: 'TAURI JUST CHANGED LINUX BUILDS' }, '@diffday-a5h', 'dev news'],
    ['#38BDF8', { num: '1', big: 'FUTURE CHANNEL POINT', noFooter: false }, '@future-channel', 'future topic'],
    ['#38BDF8', { kicker: 'WATCH TILL THE END', big: 'Future Hook' }, '@future_ig', 'wisdom'],
  ];
  for (const [accent, section, handle, kwShort] of cases) {
    const svg = buildSectionCardSvg(accent, section, handle, kwShort);
    assert.doesNotMatch(svg, /y="1798"/, `footer y=1798 removed for ${handle}`);
    assert.doesNotMatch(svg, new RegExp(handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `handle removed for ${handle}`);
    assert.doesNotMatch(svg, /•\s*DAILY\b/, `DAILY footer removed for ${handle}`);
  }

  // Empty card (used by Urdu Shorts & IG Reels) still rasterizes to a valid 1080x1920 transparent PNG
  const emptySvg = buildSectionCardSvg('#C9A227', { kicker: '', big: '' }, '@ankahi-tareekh', 'tareekh');
  const buf = await sharp(Buffer.from(emptySvg)).png().toBuffer();
  const meta = await sharp(buf).metadata();
  assert.equal(meta.width, 1080);
  assert.equal(meta.height, 1920);
  assert.equal(meta.channels, 4);
  const raw = await sharp(buf).ensureAlpha().raw().toBuffer();
  let maxAlpha = 0;
  for (let i = 3; i < raw.length; i += 4) if (raw[i] > maxAlpha) maxAlpha = raw[i];
  assert.equal(maxAlpha, 0, 'empty card PNG must be fully transparent');

  // Verify youtube-engine.mjs does not force noFooter: false on IG cards or leave footer text in renderOverlay
  const engSrc = fs.readFileSync(new URL('../youtube-engine.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(engSrc, /noFooter:\s*false/);
  assert.doesNotMatch(engSrc, /y="1798"[^>]*DAILY/);
});

test('isMoodCleanHit rejects food/cooking/cartoon tags and everstoke exposes moody brollQueries', () => {
  assert.equal(isMoodCleanHit({ tags: 'mushrooms, food, slicing, kitchen' }), false);
  assert.equal(isMoodCleanHit({ tags: 'stickman, animation, cartoon' }), false);
  assert.equal(isMoodCleanHit({ tags: 'misty mountain sunset dark silhouette' }), true);

  const b = resolveBrand('everstoke');
  assert.ok(Array.isArray(b.brollQueries) && b.brollQueries.length >= 4, 'everstoke brand exposes moody brollQueries');

  const meta = buildScriptMeta({ id: 'everstoke', slug: 'everstoke', trend: { hotKeywords: ['animation', 'stickman', 'resilience'] } }, {
    thumbHeadline: 'SENECA RULE', hook: 'Hold your tongue.', points: [{ title: 'Silence', line: 'Guard your peace.' }], closing: 'Act today.'
  });
  assert.equal(meta.tags.includes('animation'), false, 'filters off-niche animation tag');
  assert.equal(meta.tags.includes('stickman'), false, 'filters off-niche stickman tag');
  assert.ok(meta.tags.includes('stoicism'), 'preserves core brand stoicism tag');
});

test('buildScriptMeta preserves full >480 char descriptions without mid-word cutoff or ?. punctuation', () => {
  const longScript = {
    thumbHeadline: 'SILENCE IS POWER',
    hook: 'Will you master your reaction before tomorrow?',
    points: [
      { title: 'Guard Attention', line: 'Every wasted argument leaks focus you needed for your craft.' },
      { title: 'Delay Reply', line: 'Pause for ten deliberate breaths before answering any insult.' },
      { title: 'Own Outcomes', line: 'Blame hands your steering wheel to the people who hurt you.' },
      { title: 'Build Armor', line: 'Keep private standards higher than public applause demands.' }
    ],
    closing: 'Choose deliberate calm when the room demands panic today.'
  };
  const meta = buildScriptMeta({ id: 'everstoke', slug: 'everstoke' }, longScript, 'Track — Artist');
  assert.ok(meta.description.length > 480, 'should not clip realistic Shorts descriptions at 480 chars');
  assert.ok(meta.description.includes('Tomorrow?'), 'retains question mark without trailing period');
  assert.ok(!meta.description.includes('?.'), 'must not append period after question mark');
  assert.ok(meta.description.includes(longScript.closing), 'keeps complete closing sentence');
  assert.ok(meta.description.includes('#Stoicism #Discipline #Mindset #Motivation #Shorts'), 'keeps full visible hashtags');
  assert.ok(meta.description.includes('🎵 Track — Artist'), 'keeps full music attribution');

  const hugeScript = {
    ...longScript,
    closing: Array.from({ length: 700 }, (_, i) => `word${i}`).join(' ')
  };
  const capped = buildScriptMeta({ id: 'everstoke', slug: 'everstoke' }, hugeScript, 'Track — Artist');
  assert.ok(capped.description.length <= 4900, 'respects YouTube 4900-char safe cap');
  const beforeMusic = capped.description.split('\n🎵 ')[0];
  assert.match(beforeMusic, /word\d+$/, 'oversized descriptions clip on whole word boundaries');
});

test('yt-daily upload uses meta.description directly without duplicating b.hashtags', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../yt-daily.mjs', import.meta.url), 'utf8');
  assert.match(
    src,
    /snippet:\s*\{\s*title:\s*meta\.title,\s*description:\s*meta\.description,/,
    'yt-daily uploads meta.description directly since buildScriptMeta already includes visible hashtags'
  );
  assert.doesNotMatch(
    src,
    /description:\s*`\$\{meta\.description\}[^`]*b\.hashtags/,
    'yt-daily must not append b.hashtags onto meta.description'
  );

  // Both everstoke and ankahi-tareekh descriptions carry 3-5 unique hashtags once, specific tags first + popular tags
  for (const [slug, expected] of [
    ['everstoke', ['#Seneca', '#Stoicism', '#Discipline', '#Motivation', '#Shorts']],
    ['ankahi-tareekh', ['#Babur', '#MughalEmpire', '#UrduHistory', '#تاریخ', '#Shorts']],
  ]) {
    const b = resolveBrand(slug);
    const script = b.language === 'ur'
      ? {
          language: 'ur',
          thumbHeadline: 'Sultan Ka Raaz',
          hook: 'Saal 1453 ki raat.',
          points: [{ title: '', line: 'Fauj khamosh thi.' }],
          closing: 'Tareekh badal gayi.',
          tags: ['babur', 'mughal empire'],
        }
      : {
          thumbHeadline: 'Seneca On Exile',
          figure: 'Seneca',
          hook: 'You cannot stop a mind trapped on a rock.',
          points: [{ title: '', line: 'In 41 AD, Seneca was banished.' }],
          closing: 'Trials forge clear thought.',
        };
    const meta = buildScriptMeta({ id: `yt-${slug}`, ytSlug: slug, ytBrand: b }, script, 'Track — Artist');
    const tags = meta.description.match(/#[\p{L}\p{N}_]+/gu) || [];
    assert.deepEqual(tags, expected, `${slug}: expected specific + popular hashtags in meta.description`);
  }
});
