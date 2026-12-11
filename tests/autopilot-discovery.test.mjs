import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as yaml from 'js-yaml';

function filterChannels(channels, { targetChannel = '', scheduleCron = '' } = {}) {
  const all = (channels || [])
    .filter(c => c.autopilot !== false && c.active !== false && c.tokenSecretSaved !== false)
    .map(c => ({
      slug: c.slug,
      envSlug: c.slug.toUpperCase().replace(/-/g, '_'),
      cron: c.cron || '33 2 * * *'
    }));
  const target = targetChannel.trim();
  const sched = scheduleCron.trim();
  if (target) {
    return all.filter(c => c.slug === target);
  } else if (sched) {
    return all.filter(c => c.cron === sched);
  }
  return all;
}

test('filterChannels: preserves scheduled cron offsets for legacy channels', () => {
  const reg = JSON.parse(fs.readFileSync('yt-mcp/studio-channels.json', 'utf8'));

  // everstoke adoption: everstoke is the active channel; its cron window picks
  // it up the moment tokenSecretSaved flips true (staged rollout switch).
  const flipped = JSON.parse(JSON.stringify(reg));
  flipped.channels.find(c => c.slug === 'everstoke').tokenSecretSaved = true;
  // 12-06: every active channel shares the 01:07 window, everstoke first
  const es = filterChannels(flipped.channels, { scheduleCron: '07 1 * * *' });
  // 12-11: diffday temporarily switched off while owner fixes video issues
  assert.deepEqual(es.map(c => c.slug), ['everstoke', 'ankahi-tareekh']);
  assert.equal(es[0].envSlug, 'EVERSTOKE');
  assert.equal(es[1].envSlug, 'ANKAHI_TAREEKH');

  // when diffday is re-enabled, it runs third in the shared 01:07 window
  const reEnabled = JSON.parse(JSON.stringify(flipped));
  const dd = reEnabled.channels.find(c => c.slug === 'diffday');
  dd.active = true;
  dd.autopilot = true;
  assert.deepEqual(filterChannels(reEnabled.channels, { scheduleCron: '07 1 * * *' }).map(c => c.slug), ['everstoke', 'ankahi-tareekh', 'diffday']);

  // dormant inherited channels never run on schedule regardless of flag state
  assert.equal(filterChannels(reg.channels, { scheduleCron: '13 2 * * *' }).length, 0);
  assert.equal(filterChannels(reg.channels, { scheduleCron: '47 2 * * *' }).length, 0);
});

test('filterChannels: single slug override via workflow_dispatch input', () => {
  const reg = JSON.parse(fs.readFileSync('yt-mcp/studio-channels.json', 'utf8'));
  const flipped = JSON.parse(JSON.stringify(reg));
  flipped.channels.find(c => c.slug === 'everstoke').tokenSecretSaved = true;
  const target = filterChannels(flipped.channels, { targetChannel: 'everstoke' });
  assert.equal(target.length, 1);
  assert.equal(target[0].slug, 'everstoke');
});

test('composite actions exist and parse as valid YAML', () => {
  const renderAction = yaml.load(fs.readFileSync('.github/actions/setup-render/action.yml', 'utf8'));
  assert.equal(renderAction.name, 'Setup Render');
  assert.equal(renderAction.runs.using, 'composite');
  assert.ok(renderAction.runs.steps.length >= 3);

  const ffmpegAction = yaml.load(fs.readFileSync('.github/actions/setup-ffmpeg/action.yml', 'utf8'));
  assert.equal(ffmpegAction.name, 'Setup FFmpeg');
  assert.equal(ffmpegAction.runs.using, 'composite');
  assert.ok(ffmpegAction.runs.steps.length >= 2);
});

test('autopilot: channels never produce at the same time (shared Pixabay key + quota)', () => {
  const wf = yaml.load(fs.readFileSync('.github/workflows/channel-autopilot.yml', 'utf8'));
  // one production run at a time across every trigger
  assert.equal(wf.concurrency.group, 'channel-production');
  assert.equal(wf.concurrency['cancel-in-progress'], false);
  // inside a run, one channel after another
  assert.equal(wf.jobs.produce.strategy['max-parallel'], 1);
  // every active channel sits in a scheduled window, all in the same one
  const reg = JSON.parse(fs.readFileSync('yt-mcp/studio-channels.json', 'utf8'));
  const live = reg.channels.filter(c => c.autopilot !== false && c.active !== false && c.tokenSecretSaved !== false);
  const crons = new Set(live.map(c => c.cron));
  assert.equal(crons.size, 1, 'active channels must share one cron window');
  const sched = (wf.on || wf[true]).schedule.map(s => s.cron);
  assert.ok(sched.includes([...crons][0]));
  // 01:07 UTC is clear of the tiny-whys windows (08:40-11:00, 14:40-17:20 UTC)
  assert.equal([...crons][0], '07 1 * * *');
});
