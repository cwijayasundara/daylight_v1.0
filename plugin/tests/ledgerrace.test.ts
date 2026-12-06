import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { tmp, PLUGIN } from './helpers.ts';
import { readLedger, markAddressed, findingKey } from '../src/reviewledger.ts';

test('concurrent review-ledger writers from separate processes lose nothing', async () => {
  const d = tmp(), f = { file: 'a.ts', line: 1, summary: 's' };
  markAddressed(d, [f], 'fix1');
  const script = "import { recordReview } from " + JSON.stringify(join(PLUGIN, 'src/reviewledger.ts')) + "; for (let i = 0; i < 25; i++) recordReview(process.argv[1], { kind: 'code-review', intent: process.argv[2] + '-' + i, file: '/x' });"; // with -e, argv[1] is the first extra argument
  await Promise.all(Array.from({ length: 6 }, (_, p) => new Promise((res) => spawn('node', ['--input-type=module', '-e', script, d, 'p' + p], { stdio: 'ignore' }).on('close', res))));
  const l = readLedger(d);
  assert.equal(Object.keys(l.reviews).length, 150);
  assert.deepEqual(l.addressed, [findingKey(f)]);
});
