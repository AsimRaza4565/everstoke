import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readHealSnapshot, newlyUploadedIds, verifyHealedUploads } from '../lib/sweeper-heal.mjs';

test('verifyHealedUploads returns 0 when yt-daily skipped the slot or left prior state unchanged', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-heal-'));
  const stateFile = path.join(dir, 'everstoke.json');
  fs.writeFileSync(stateFile, JSON.stringify({ lastVideos: [{ videoId: 'old-id' }] }));
  const before = readHealSnapshot(stateFile);

  // Case 1: yt-daily failed before writing state (stale lastVideos still has old-id)
  const unchanged = await verifyHealedUploads({ before, stateFile });
  assert.deepEqual(unchanged, { claimed: 0, verified: 0, ids: [] });

  // Case 2: yt-daily skipped slot (e.g. fact-check rejection) and saved lastVideos: []
  fs.writeFileSync(stateFile, JSON.stringify({ lastVideos: [] }));
  const skipped = await verifyHealedUploads({ before, stateFile });
  assert.deepEqual(skipped, { claimed: 0, verified: 0, ids: [] });
});

test('verifyHealedUploads counts only newly uploaded videoIds confirmed on YouTube', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-heal-'));
  const stateFile = path.join(dir, 'everstoke.json');
  fs.writeFileSync(stateFile, JSON.stringify({ lastVideos: [{ videoId: 'yesterday-id' }] }));
  const before = readHealSnapshot(stateFile);

  fs.writeFileSync(stateFile, JSON.stringify({
    lastVideos: [{ videoId: 'new-live-id' }, { videoId: null, gateRejected: true }, { videoId: 'ghost-id' }],
  }));

  const fakeYt = {
    videos: {
      list: async ({ id }) => {
        assert.equal(id, 'new-live-id,ghost-id');
        return { data: { items: [{ id: 'new-live-id' }] } };
      },
    },
  };
  const res = await verifyHealedUploads({ yt: fakeYt, before, stateFile });
  assert.deepEqual(res, { claimed: 2, verified: 1, ids: ['new-live-id'] });
  assert.deepEqual(newlyUploadedIds(before, { exists: false, lastVideos: [] }), []);
});
