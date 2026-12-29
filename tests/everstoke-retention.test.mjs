// 12-16 Everstoke retention improvements: first 1-2s hook punch, tighter
// script & audio pacing, and seamless loop endings — isolated to Everstoke.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

import { resolveBrand } from '../lib/brand-resolve.mjs';
import { resolveBinary } from '../lib/ffmpeg.mjs';
import { momentScriptProblems, buildMomentStoryPrompt } from '../lib/moment-script.mjs';
import { buildSpeechKeepPlan, planSectionTightening } from '../lib/tight-pacing.mjs';
import { igSection, buildKeepAudioFilter } from '../lib/ig-short.mjs';
import {
  buildShortSections,
  buildSectionCardSvg,
  buildShortSegmentFilter,
  buildShortConcatFilter,
  perLineDuration,
} from '../youtube-engine.mjs';

test('retention kit fields are scoped strictly to Everstoke; Ankahi and Diffday stay untouched', () => {
  const ever = resolveBrand('everstoke');
  assert.equal(ever.tightPacing, true);
  assert.equal(ever.ttsSpeed, 1.0);
  assert.equal(ever.ttsEngine, 'gemini');
  assert.equal(ever.voice, 'Charon');
  assert.equal(ever.ttsFallbackVoice, 'en-US-AndrewMultilingualNeural');
  assert.equal(ever.ttsVerify, true);
  assert.equal(ever.endHold, 0.35);
  assert.equal(ever.musicDucking, true);
  assert.equal(ever.musicVolume, 0.14);
  assert.equal(ever.zoomHook, true);
  assert.equal(ever.cleanCards, true);
  assert.equal(ever.hookCard, true);
  assert.equal(ever.hideHookCaptions, true);
  assert.equal(ever.lightScrim, true);
  assert.equal(ever.accentHookCard, true);
  assert.equal(ever.thumbLabel, false);
  assert.equal(ever.musicFadeOut, 0.05);
  assert.equal(ever.script.beatsMin, 6);
  assert.equal(ever.script.beatsMax, 8);
  assert.equal(ever.script.wordsMin, 70);
  assert.equal(ever.script.wordsMax, 110);
  assert.equal(ever.script.targetSeconds, 32);
  assert.equal(ever.script.minSeconds, 22);

  for (const slug of ['ankahi-tareekh', 'diffday']) {
    const other = resolveBrand(slug);
    for (const key of ['tightPacing', 'ttsSpeed', 'zoomHook', 'cleanCards', 'hookCard', 'hideHookCaptions', 'lightScrim', 'accentHookCard', 'thumbLabel', 'musicFadeOut']) {
      assert.equal(other[key], undefined, `${slug}.${key} must remain unset`);
    }
  }
});

test('Everstoke moment validator enforces 6-8 beats / 70-110 words sweet spot and blocks flat/detached hooks', () => {
  const shot = (line, visual, queries) => ({ line, visual, queries });
  const strongScript = {
    figure: 'Miyamoto Musashi',
    moment: 'Miyamoto Musashi entering a mountain cave in 1643 to write The Book of Five Rings.',
    facts: [
      'Miyamoto Musashi retired to Reigando cave in 1643',
      'He wrote The Book of Five Rings there before his death in 1645',
    ],
    thumb_headline: 'Why Did Musashi Disappear Into A Cave?',
    card: '60 DUELS. ONE CAVE.',
    subject: 'Miyamoto Musashi',
    hook: shot('He won sixty duels, then vanished inside a stone cave.', 'samurai warrior holding a katana sword', ['samurai katana', 'warrior sword']),
    beats: [
      shot('In 1643, Miyamoto Musashi walked away from fame and comfort completely.', 'man walking alone on mountain rock path', ['mountain path', 'lone warrior']),
      shot('He had already survived combat that killed most men before thirty.', 'katana blade resting in dim light', ['katana blade', 'samurai sword']),
      shot('Instead of chasing applause, he moved into cold quiet mountain rock.', 'dark rocky cave entrance', ['stone cave', 'dark cave']),
      shot('With brush and ink, he condensed every painful lesson he knew.', 'hand writing with calligraphy brush and ink', ['calligraphy brush', 'ink writing']),
      shot('He wrote The Book of Five Rings beside bare stone walls.', 'open vintage book by candlelight', ['candle old book', 'ancient manuscript']),
      shot('Most people only stop running when exhaustion forces them to sit still.', 'man sitting quietly in candlelight', ['candle desk', 'man thinking']),
    ],
    closing: shot('Your sharpest work starts the hour you leave the noise behind.', 'man working quietly by candle light', ['candle desk', 'quiet study']),
  };

  const ever = resolveBrand('everstoke');
  assert.deepEqual(momentScriptProblems(strongScript, ever.script), []);
  // 4-beat under-length script is rejected so Everstoke stays in the 30-35s sweet spot
  assert.match(momentScriptProblems({ ...strongScript, beats: strongScript.beats.slice(0, 4) }, ever.script).join(), /4 beats/);
  // Flat biography summary and detached AI metaphors are blocked
  assert.match(momentScriptProblems({ ...strongScript, hook: shot('Leonidas chose to stay and fight at Thermopylae.', 'spartan helmet', ['spartan helmet']) }, ever.script).join(), /flat biography/);
  assert.match(momentScriptProblems({ ...strongScript, hook: shot('Cato refused to accept mercy from Julius Caesar.', 'roman statue', ['roman statue']) }, ever.script).join(), /flat biography/);
  assert.match(momentScriptProblems({ ...strongScript, hook: shot('Your life feels like a bus heading for a cliff.', 'old book', ['old book']) }, ever.script).join(), /cliche/);
  assert.match(momentScriptProblems({ ...strongScript, hook: shot('Your obsession with comfort is a fake friend.', 'marble statue', ['marble statue']) }, ever.script).join(), /cliche/);

  const prompt = buildMomentStoryPrompt({
    label: 'EVERSTOKE',
    niche: ever.niche,
    pillars: ever.niches.join(', '),
    themeLine: 'Topic: solitude',
    SC: ever.script,
  });
  assert.match(prompt, /very first words/);
  assert.match(prompt, /loop smoothly back into the hook/);
  assert.match(prompt, /70-110 words/);
  assert.match(prompt, /bare weather textures/);
});

test('buildShortSections: hookCard restores punchy frame-0 card while cleanCards still removes REMEMBER THIS exit cue for Everstoke only', () => {
  const story = {
    format: 'story',
    storyKind: 'moment',
    subject: 'MARCUS AURELIUS',
    thumbHeadline: 'What Did Marcus Write?',
    cardHeadline: 'WRITTEN DURING A PLAGUE',
    hook: "You weren't meant to read his diary.",
    points: [{ line: 'He wrote alone at night.' }],
    closing: 'Write one honest line tonight.',
  };

  const everSections = buildShortSections(story, resolveBrand('everstoke'));
  assert.equal(everSections[0].big, 'WRITTEN DURING A PLAGUE', 'hookCard keeps a punchy 2-4 word frame-0 visual hook');
  assert.equal(everSections[0].hideCaptions, true, 'frame 0 hides duplicate karaoke captions on Everstoke');
  assert.equal(everSections[0].accentLastLine, true, 'hook card highlights final line in brand accent');
  assert.equal(everSections[0].kicker, 'MARCUS AURELIUS');
  assert.equal(everSections[1].hideCaptions, undefined, 'body beats keep karaoke captions');
  assert.equal(everSections[2].kicker, 'MARCUS AURELIUS', 'closing drops REMEMBER THIS ending banner');

  // cleanCards without hookCard still clears big if explicitly configured that way
  const cleanOnly = buildShortSections(story, { ...resolveBrand('everstoke'), hookCard: false });
  assert.equal(cleanOnly[0].big, '');
  assert.equal(cleanOnly[0].hideCaptions, undefined);
  assert.equal(igSection(cleanOnly[0], 0).captions, true);

  const svgClean = buildSectionCardSvg('#FF6B1A', everSections[0], '@everstoke-a5h', 'motivation');
  assert.doesNotMatch(svgClean, /@everstoke-a5h/);
  assert.doesNotMatch(svgClean, /DAILY MOTIVATION/);
  assert.match(svgClean, /fill="#FF6B1A"/, 'accentLastLine paints last hook line in accent');
  assert.match(svgClean, /stroke-width="11"/, 'hook card uses heavier stroke for bright scrim legibility');

  const diffSections = buildShortSections({ ...story, storyKind: undefined }, resolveBrand('diffday'));
  assert.equal(diffSections[0].big, 'WRITTEN DURING A PLAGUE');
  assert.equal(diffSections[2].kicker, 'YOUR TAKE?');

  const diffSvg = buildSectionCardSvg('#22D3EE', diffSections[0], '@diffday-a5h', 'dev news');
  assert.doesNotMatch(diffSvg, /@diffday-a5h/);
  assert.doesNotMatch(diffSvg, /DAILY DEV NEWS/);

  // When hookCard shows cardHeadline on frame 0, IG uses the card without duplicating captions
  const igHook = igSection(everSections[0], 0);
  assert.equal(igHook.captions, false);
  assert.equal(igHook.card.big, 'WRITTEN DURING A PLAGUE');
});

test('buildShortSegmentFilter and buildShortConcatFilter keep defaults untouched while supporting zoomHook and 50ms musicFadeOut', () => {
  const hookZoom = buildShortSegmentFilter({ index: 0, dur: 2.5, assFile: 'cap-0.ass', cut: true, zoomHook: true });
  assert.match(hookZoom, /scale=1620:2880,zoompan=/);
  assert.doesNotMatch(hookZoom, /fade=/);

  const beatNoZoom = buildShortSegmentFilter({ index: 1, dur: 2.5, assFile: 'cap-1.ass', cut: true, zoomHook: true });
  assert.doesNotMatch(beatNoZoom, /zoompan=/);

  const loopConcat = buildShortConcatFilter({ segmentCount: 3, total: 18.5, musicFadeOut: 0.05 });
  assert.match(loopConcat, /atrim=0:18\.5,afade=t=out:st=18\.45:d=0\.05\[am\]/);

  const defaultConcat = buildShortConcatFilter({ segmentCount: 3, total: 18.5 });
  assert.match(defaultConcat, /afade=t=out:st=17\.3:d=1\.2\[am\]/);
});

test('tight-pacing planner trims dead air for both real-timestamp (Edge/OpenAI) and Kokoro audio', () => {
  const edgePlan = planSectionTightening(
    {
      engine: 'edge',
      file: 'edge.mp3',
      duration: 3.4,
      words: [
        { w: 'He', s: 0.3, d: 0.2 },
        { w: 'won.', s: 0.52, d: 0.28 },
        { w: 'Then', s: 1.5, d: 0.25 },
        { w: 'vanished.', s: 1.78, d: 0.45 },
      ],
    },
    'He won. Then vanished.',
  );
  assert.equal(edgePlan.trimmed, true);
  assert.equal(edgePlan.keep.length, 2, 'splits across the 0.70s mid-sentence gap');
  assert.ok(edgePlan.keep[0][0] >= 0.25 && edgePlan.keep[0][0] <= 0.28, 'trims leading silence to 0.03s');
  assert.ok(edgePlan.duration < 2.1, `compressed total ${edgePlan.duration}s`);
  assert.ok(edgePlan.words[0].s <= 0.04, 'first caption starts immediately');

  // Kokoro: raw 3.0s WAV with 0.25s lead, 0.60s mid silence, 0.50s tail silence
  const kokoroPlan = planSectionTightening(
    { engine: 'kokoro', file: 'k.wav', duration: 3.0, words: [{ w: 'wrong', s: 0, d: 3 }] },
    'He ruled Rome. Alone at night.',
    [{ start: 0, end: 0.25 }, { start: 1.1, end: 1.7 }, { start: 2.5, end: 3.0 }],
  );
  assert.equal(kokoroPlan.trimmed, true);
  assert.equal(kokoroPlan.keep.length, 2);
  assert.ok(Math.abs(kokoroPlan.duration - 2.0) < 0.05, `expected ~2.0s kept, got ${kokoroPlan.duration}`);
  assert.equal(kokoroPlan.words.length, 6);
  assert.ok(kokoroPlan.words[0].s <= 0.05, 'captions re-timed onto speech start, not raw 0s');
  for (const w of kokoroPlan.words) {
    assert.ok(Number.isFinite(w.s) && Number.isFinite(w.d) && w.d > 0);
  }
  assert.equal(perLineDuration({ duration: kokoroPlan.duration }, { tail: 0.1, min: 1.2 }), 2);
});

test('ffmpeg renders tight keep-audio + zoomHook segment cleanly without errors', {
  skip: (() => {
    const FF = resolveBinary('ffmpeg');
    return spawnSync(FF, ['-version']).error ? 'needs ffmpeg' : false;
  })(),
}, () => {
  const FF = resolveBinary('ffmpeg');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'everstoke-ret-'));
  try {
    const rawClip = path.join(tmp, 'clip.mp4');
    const rawWav = path.join(tmp, 'voice.wav');
    const tightWav = path.join(tmp, 'tight.wav');
    const scrim = path.join(tmp, 'scrim.png');
    const card = path.join(tmp, 'card.png');
    const segOut = path.join(tmp, 'seg.mp4');

    execFileSync(FF, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x334455:s=1280x720:d=4:r=30', '-c:v', 'libx264', rawClip]);
    // 0.3s silence + 1.0s tone + 0.5s silence = 1.8s raw WAV
    execFileSync(FF, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=0.3',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.0:sample_rate=24000',
      '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=0.5',
      '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]',
      '-map', '[a]', '-c:a', 'pcm_s16le', rawWav,
    ]);
    execFileSync(FF, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black@0.0:s=1080x1920:d=1,format=rgba', '-frames:v', '1', scrim]);
    fs.copyFileSync(scrim, card);

    const plan = buildSpeechKeepPlan([{ start: 0, end: 0.3 }, { start: 1.3, end: 1.8 }], 1.8);
    assert.ok(plan.duration < 1.3);
    execFileSync(FF, ['-y', '-v', 'error', '-i', rawWav, '-filter_complex', buildKeepAudioFilter(plan.keep), '-map', '[out]', '-c:a', 'pcm_s16le', '-ar', '44100', tightWav]);

    const vf = buildShortSegmentFilter({ index: 0, dur: plan.duration, cut: true, zoomHook: true })
      .replace('[ov]fps=fps=30:round=near,setsar=1,format=yuv420p[v];anullsrc=r=44100:cl=stereo,atrim=0:' + plan.duration + '[a]',
        `[ov]fps=fps=30:round=near,setsar=1,format=yuv420p[v];[2:a]apad,atrim=0:${plan.duration},asetpts=PTS-STARTPTS[a]`);
    execFileSync(FF, [
      '-y', '-v', 'error', '-stream_loop', '-1', '-i', rawClip, '-i', scrim, '-i', tightWav, '-i', card,
      '-filter_complex', vf, '-map', '[v]', '-map', '[a]', '-t', String(plan.duration),
      '-r', '30', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', segOut,
    ]);
    assert.ok(fs.statSync(segOut).size > 2000);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
