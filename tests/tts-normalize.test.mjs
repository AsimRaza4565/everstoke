import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

test('narrate.py clean_tts fixes Unicode hyphens and ALL-CAPS headings without breaking acronyms', () => {
  const py = [
    'import json, sys',
    "sys.path.insert(0, 'youtube-flow')",
    'from narrate import clean_tts',
    'print(json.dumps([clean_tts(x) for x in json.loads(sys.argv[1])]))',
  ].join('\n');

  const out = execFileSync('python', ['-c', py, JSON.stringify([
    '2. THE 48\u2011HOUR REBOOT. Stop all input.',
    "1. WARRIOR'S REVERSE MOTIVATION.",
    '2. USE AI AND IQ AT 5 AM.',
  ])], { encoding: 'utf8' });

  assert.deepEqual(JSON.parse(out), [
    '2. The 48-hour reboot. Stop all input.',
    "1. Warrior's reverse motivation.",
    '2. Use AI and IQ at 5 AM.',
  ]);
});
