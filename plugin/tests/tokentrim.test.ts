import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, readdirSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmp, put, MIN_YAML } from './helpers.ts';
import { runInner } from '../src/loop.ts';
import { resolveConfig } from '../src/config.ts';
import { designPrompt } from '../src/pipeline.ts';

const sh = (d: string, c: string) => spawnSync('bash', ['-c', c], { cwd: d, encoding: 'utf8' });

test('a generator retry prompt carries the diff stat and a git diff pointer, not the diff; the evaluator still gets the diff', async () => {
  const d = tmp(), calls = join(tmp(), 'calls'); mkdirSync(calls);
  put(d, 'daylight.yaml', MIN_YAML + 'retries:\n  task: 3\n'); put(d, 'README.md', 'x');
  sh(d, 'git init -q -b main && git add -A && git -c user.name=t -c user.email=t@t commit -qm init');
  const stub = put(tmp(), 'stub', '#!/bin/bash\nf=' + calls + '/$(date +%s%N)-$$; printf "%s\\n" "$@" > $f\nif [[ "$*" == *daylight:evaluator* ]]; then echo \'{"result":"{\\"verdict\\":\\"pass\\",\\"criteria\\":[],\\"feedback\\":\\"\\"}"}\'; exit 0; fi\nmkdir -p src; { echo UNIQUE-LINE-7f3a; for i in $(seq 1 600); do echo "line $i of a long generated file with padding text"; done; } >> src/big.txt; git add -A; git -c user.name=g -c user.email=g@g commit -qm gen\necho \'{"result":"done"}\'\n');
  chmodSync(stub, 0o755);
  let n = 0;
  const old = process.env.DAYLIGHT_CLAUDE; process.env.DAYLIGHT_CLAUDE = stub; process.env.DAYLIGHT_RUN = 'r1';
  try {
    const t = { id: 't1', title: 't', acs: ['AC-1'], paths: ['src/'], deps: [], size: 'medium' as const, tdd: false };
    const s = await runInner(d, [t], resolveConfig(d), { sensors: async () => (++n === 1 ? { ok: false, messages: 'boom: fix the thing' } : { ok: true, messages: '' }) });
    assert.equal(s.t1, 'passed');
  } finally { if (old === undefined) delete process.env.DAYLIGHT_CLAUDE; else process.env.DAYLIGHT_CLAUDE = old; }
  const all = readdirSync(calls).sort().map((x) => readFileSync(join(calls, x), 'utf8'));
  const gens = all.filter((c) => c.includes('daylight:generator')), evals = all.filter((c) => c.includes('daylight:evaluator'));
  assert.equal(gens.length, 2);
  const retry = gens[1];
  assert.ok(retry.length < 12000, 'retry prompt is ' + retry.length + ' chars');
  assert.match(retry, /git diff /); assert.match(retry, /src\/big\.txt \|/); assert.match(retry, /boom: fix the thing/);
  assert.doesNotMatch(retry, /UNIQUE-LINE-7f3a/);
  assert.ok(evals.some((e) => e.includes('UNIQUE-LINE-7f3a')), 'the evaluator still reads the diff');
});

test('the design prompt names the files to read and asks not to survey the repo', () => {
  const p = designPrompt({ skill: '/p/skills/design/SKILL.md', prd: 'docs/prd/01d.md', dir: 'docs/design', brown: true, feedback: 'tighten AC-3' });
  assert.match(p, /docs\/wiki\/overview\.md/); assert.match(p, /do not survey/i); assert.match(p, /docs\/prd\/01d\.md/); assert.match(p, /tighten AC-3/);
});
