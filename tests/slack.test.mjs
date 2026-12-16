import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  webhookFor, fmtTime, plainReason, briefReason, plainStep, pickErrorLine, postSlack, slackAlert,
  readDeferred, slugFromTitle, scheduledText, publishedText, missedText, noVideoText, igFailedText, alertText, runSummaryText, runFailedText, channelName,
} from '../lib/slack.mjs';
import { sendAlert } from '../lib/ntfy-alert.mjs';

const fakeFetch = (calls, status = 200) => async (url, opts) => { calls.push({ url, body: JSON.parse(opts.body) }); return { ok: status < 300, status }; };

test('webhookFor: per-channel webhook wins, shared one otherwise, blank when unset', () => {
  const env = { SLACK_WEBHOOK_URL: 'https://hooks/shared', SLACK_WEBHOOK_URL_ANKAHI_TAREEKH: 'https://hooks/ankahi' };
  assert.equal(webhookFor('ankahi-tareekh', env), 'https://hooks/ankahi');
  assert.equal(webhookFor('everstoke', env), 'https://hooks/shared');
  assert.equal(webhookFor(null, env), 'https://hooks/shared');
  assert.equal(webhookFor('everstoke', {}), '');
});

test('fmtTime shows UTC first and the PKT time Studio shows (next day after 19:00 UTC)', () => {
  assert.equal(fmtTime('2026-12-10T22:35:00Z'), 'Thu 10 Dec, 22:35 UTC (3:35 AM Fri PKT)');
  assert.equal(fmtTime('2026-12-10T15:00:00Z'), 'Thu 10 Dec, 15:00 UTC (8:00 PM PKT)');
  assert.equal(fmtTime('2026-12-10T07:00:00Z'), 'Thu 10 Dec, 07:00 UTC (12:00 PM PKT)');
  assert.equal(fmtTime('nonsense'), 'an unknown time');
});

test('plainReason turns raw errors into a brief reason, AI limits before YouTube limits', () => {
  assert.equal(plainReason('invalid_grant: Token has been expired or revoked.'), 'YouTube login expired, reconnect the channel');
  assert.equal(plainReason('[GoogleGenerativeAI Error]: 429 RESOURCE_EXHAUSTED'), 'AI daily limit reached (Gemini/Groq)');
  assert.equal(plainReason('you have exceeded your quota. quotaExceeded'), 'YouTube daily quota used up (resets 1 PM PKT)');
  assert.equal(plainReason('Shorts skipped — daily upload budget reached (9000/10000 units)'), 'YouTube daily quota used up (resets 1 PM PKT)');
  assert.equal(plainReason('uploadLimitExceeded'), 'YouTube upload limit reached for this channel');
  assert.equal(plainReason('every topic attempt was rejected as a duplicate title'), 'every topic idea was a duplicate');
  assert.equal(plainReason('2 claimed upload(s) MISSING from YouTube: a, b'), 'upload not found on YouTube');
  assert.equal(plainReason('getaddrinfo ENOTFOUND x'), 'network hiccup (usually fixes itself)');
  assert.equal(plainReason('something nobody has seen before'), null);
  assert.equal(plainReason(''), null);
});

test('briefReason falls back to the raw text, cut short', () => {
  assert.equal(briefReason('invalid_grant'), 'YouTube login expired, reconnect the channel');
  assert.equal(briefReason('  weird\n raw   text '), 'weird raw text');
  assert.ok(briefReason('z'.repeat(300)).length <= 100);
});

test('plainStep explains the failed workflow step, quoting unknown steps', () => {
  assert.equal(plainStep("🔑 Resolve this channel's token"), 'YouTube token secret missing');
  assert.equal(plainStep('📦 Install Node Dependencies'), 'installing packages failed (re-run it)');
  assert.equal(plainStep('🚀 Channel Pipeline — Shorts (+ weekly episode on docDay)'), 'the script crashed (see the run log)');
  assert.equal(plainStep('Do the thing'), 'step "Do the thing" failed');
  assert.equal(plainStep(null), null);
});

test('pickErrorLine takes the last error-looking line of the output, without colour codes', () => {
  const out = 'step 1 ok\n\x1b[31m  ✗ slot 1 failed: invalid_grant\x1b[0m\nwriting state\ndone\n';
  assert.equal(pickErrorLine(out), '✗ slot 1 failed: invalid_grant');
  assert.equal(pickErrorLine('only calm lines\nthe end'), 'the end');
  assert.equal(pickErrorLine(''), '');
  assert.ok(pickErrorLine('error ' + 'x'.repeat(400)).length <= 200);
});

test('postSlack posts JSON to the webhook, is a logged no-op without one, and never throws', async () => {
  const calls = [];
  const lines = [];
  const ok = await postSlack('hello', { env: { SLACK_WEBHOOK_URL: 'https://hooks/x' }, fetchImpl: fakeFetch(calls), log: (m) => lines.push(m) });
  assert.deepEqual(ok, { ok: true, skipped: false });
  assert.equal(calls[0].url, 'https://hooks/x');
  assert.equal(calls[0].body.text, 'hello');

  const skipped = await postSlack('hello', { env: {}, fetchImpl: fakeFetch(calls), log: (m) => lines.push(m) });
  assert.deepEqual(skipped, { ok: false, skipped: true });
  assert.equal(calls.length, 1, 'no request without a webhook');

  const bad = await postSlack('hello', { env: { SLACK_WEBHOOK_URL: 'https://hooks/x' }, fetchImpl: fakeFetch(calls, 404), log: (m) => lines.push(m) });
  assert.deepEqual(bad, { ok: false, skipped: false });
  const thrown = await postSlack('hello', { env: { SLACK_WEBHOOK_URL: 'https://hooks/x' }, fetchImpl: async () => { throw new Error('down'); }, log: (m) => lines.push(m) });
  assert.deepEqual(thrown, { ok: false, skipped: false });
  assert.ok(lines.some((l) => /not set/.test(l)) && lines.some((l) => /HTTP 404/.test(l)) && lines.some((l) => /down/.test(l)));
});

test('slackAlert: deferred inside the pipeline (collected in a file), sent directly otherwise', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'slack-')), 'defer.jsonl');
  const calls = [];
  const r = await slackAlert({ title: '[everstoke] daily upload budget reached', text: 'quota', env: { SLACK_DEFER_FILE: file, SLACK_WEBHOOK_URL: 'https://hooks/x' }, fetchImpl: fakeFetch(calls), log: () => {} });
  assert.equal(r.deferred, true);
  assert.equal(calls.length, 0, 'nothing sent while deferred');
  assert.deepEqual(readDeferred(file), [{ title: '[everstoke] daily upload budget reached', text: 'quota', slug: 'everstoke' }]);

  await slackAlert({ title: '[everstoke] Shorts slots failed', text: 'Error: invalid_grant', env: { SLACK_WEBHOOK_URL: 'https://hooks/x' }, fetchImpl: fakeFetch(calls), log: () => {} });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.text, ':warning: *Everstoke*: YouTube login expired, reconnect the channel');
  assert.deepEqual(readDeferred(path.join(os.tmpdir(), 'does-not-exist.jsonl')), []);
});

test('sendAlert sends a Slack copy and still files the GitHub issue (return value unchanged)', async () => {
  const slack = [];
  const r = await sendAlert({
    text: 'boom', title: '[diffday] Shorts slots failed',
    execImpl: () => '', slackImpl: async (a) => { slack.push(a); }, log: () => {},
  });
  assert.deepEqual(r, { channel: 'github-issue', ok: true });
  assert.equal(slack.length, 1);
  assert.equal(slack[0].title, '[diffday] Shorts slots failed');
  // a Slack failure never breaks the alert
  const r2 = await sendAlert({ text: 'x', execImpl: () => '', slackImpl: async () => { throw new Error('slack down'); }, log: () => {} });
  assert.equal(r2.ok, true);
});

test('messages are one short line: channel, what happened, brief reason (no titles, times, links)', () => {
  assert.equal(scheduledText({ name: 'Everstoke', kind: 'Short', title: 'How Seneca Won', videoId: 'abc', publishAt: '2026-12-10T22:35:00Z' }), ':calendar: *Everstoke*: Short scheduled');
  assert.equal(scheduledText({ name: 'Ankahi Tareekh', kind: 'Documentary' }), ':calendar: *Ankahi Tareekh*: Documentary scheduled');
  assert.equal(publishedText({ name: 'Diffday', title: 't', videoId: 'v' }), ':white_check_mark: *Diffday*: Short published');
  assert.equal(publishedText({ name: 'Diffday', late: true }), ':white_check_mark: *Diffday*: Short published (late)');
  assert.equal(missedText({ name: 'Diffday', status: 'private' }), ":x: *Diffday*: Short not published — YouTube didn't publish it (still private)");
  assert.equal(missedText({ name: 'Diffday', status: 'missing' }), ':x: *Diffday*: Short not published — the video was removed from YouTube');
  assert.equal(noVideoText({ name: 'Diffday' }), ':x: *Diffday*: Short not published — nothing was uploaded for its slot');
  assert.equal(alertText({ name: 'Everstoke', title: '[everstoke] daily upload budget reached', text: 'quota 9000/10000' }), ':warning: *Everstoke*: YouTube daily quota used up (resets 1 PM PKT)');
  assert.equal(alertText({ title: 'Everstoke Sweeper Report', text: 'Sweeper healed: Everstoke +1.' }), ':warning: *Everstoke Sweeper Report*: Sweeper healed: Everstoke +1.');
  for (const t of [scheduledText({ name: 'E' }), publishedText({ name: 'E' }), missedText({ name: 'E' })]) assert.ok(!t.includes('\n') && !t.includes('http'));
});

test('runSummaryText: one line, distinct reasons, what will not go out', () => {
  assert.equal(runSummaryText({
    name: 'Everstoke',
    problems: [{ what: 'Making the Short', detail: '✗ slot 1 failed: invalid_grant' }, { what: 'Shorts slots failed', detail: 'Error: invalid_grant' }],
    noShort: true,
  }), ":x: *Everstoke*: run failed — YouTube login expired, reconnect the channel. Today's Short is not scheduled.");
  assert.equal(runSummaryText({ name: 'E', problems: [{ what: 'Odd', detail: 'weird raw text' }] }), ':x: *E*: run failed — weird raw text');
  assert.equal(runSummaryText({ name: 'E', problems: [], noDoc: true }), ':x: *E*: run failed — see the run log. The documentary was not uploaded.');
  assert.equal(runSummaryText({ name: 'E', problems: [{ what: 'dead API key', detail: 'groq 429 rate' }], warningsOnly: true }), ':warning: *E*: warning — AI daily limit reached (Gemini/Groq)');
});

test('runFailedText: workflow name without emoji/suffix, failed step explained, cancelled says so', () => {
  assert.equal(runFailedText({ workflow: '🏭 Channel Autopilot — all channels', name: 'Ankahi Tareekh', step: '📦 Install Node Dependencies' }),
    ':x: *Ankahi Tareekh*: Channel Autopilot run failed — installing packages failed (re-run it)');
  assert.equal(runFailedText({ workflow: '🛠️ Daily Sweeper — self-healing, re-runs anything missing', status: 'cancelled' }),
    ':x: *Daily Sweeper*: run failed — stopped (time limit or cancelled)');
});

test('slugFromTitle and channelName', () => {
  assert.equal(slugFromTitle('[ankahi-tareekh] daily upload budget reached'), 'ankahi-tareekh');
  assert.equal(slugFromTitle('Everstoke Sweeper Report'), null);
  assert.equal(channelName('everstoke'), 'Everstoke');
  assert.equal(channelName('some-new-channel', '/no/such/file.json'), 'Some New Channel');
});

test('IG Reel Slack notices match YouTube format and map Meta errors cleanly', () => {
  assert.equal(publishedText({ name: 'Ankahi Tareekh', kind: 'IG Reel' }), ':white_check_mark: *Ankahi Tareekh*: IG Reel published');
  assert.equal(publishedText({ name: 'Everstoke', kind: 'IG Reel' }), ':white_check_mark: *Everstoke*: IG Reel published');
  assert.equal(
    igFailedText({ name: 'Ankahi Tareekh', reason: 'IG resumable upload failed (HTTP 400): {"debug_info":{"type":"ProcessingFailedError"}}' }),
    ':x: *Ankahi Tareekh*: IG Reel not published — Instagram upload processing failed (will retry next slot)'
  );
  assert.equal(
    igFailedText({ name: 'Everstoke', reason: 'IG token/account error for everstoke: Error validating access token' }),
    ':x: *Everstoke*: IG Reel not published — Meta/IG token expired or page unlinked'
  );
  assert.equal(
    igFailedText({ name: 'Ankahi Tareekh' }),
    ':x: *Ankahi Tareekh*: IG Reel not published — upload failed (will retry next slot)'
  );
});

test('verify-run 0/1 upload failure produces a brief single-line summary without delivery noise', () => {
  const tail = [
    '[verify] everstoke: run claims 0 upload(s), minimum expected 1',
    '[verify] ALERT: everstoke: run produced only 0/1 expected uploads — check the run log',
    '[slack] alert saved for the end-of-run summary',
    '[alert] GitHub issue: commented on #26',
    '[verify] alert delivered via github-issue',
  ].join('\n');
  const line = pickErrorLine(tail);
  assert.equal(line, '[verify] ALERT: everstoke: run produced only 0/1 expected uploads — check the run log');

  const msg = runSummaryText({
    name: 'Everstoke',
    problems: [
      { what: 'Checking the upload on YouTube', detail: line },
      { what: 'Upload verification FAILED: everstoke', detail: 'everstoke: run produced only 0/1 expected uploads — check the run log' },
    ],
    noShort: true,
  });
  assert.equal(msg, ":x: *Everstoke*: run failed — today's Short is not scheduled");

  assert.equal(
    alertText({ name: 'Everstoke', title: '[everstoke] heal failed', text: "everstoke: heal ran but produced 0/1 Short(s) — today's Short is not scheduled." }),
    ":warning: *Everstoke*: heal failed — today's Short is not scheduled"
  );
});
