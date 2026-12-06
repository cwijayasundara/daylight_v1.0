import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmp, put, MIN_YAML } from './helpers.ts';
import { runInner } from '../src/loop.ts';
import { resolveConfig } from '../src/config.ts';
import { lintPlan } from '../src/planlint.ts';
import { plannerPrompt } from '../src/pipeline.ts';

const sh = (d: string, c: string) => spawnSync('bash', ['-c', c], { cwd: d, encoding: 'utf8' });
const T = (id: string, o: object = {}) => ({ id, title: id, acs: [] as string[], paths: ['src/' + id + '/'], deps: [] as string[], size: 'small' as const, tdd: false, ...o });

function repo(maxParallel?: number) {
  const d = tmp(), log = join(tmp(), 'times.log');
  put(d, 'daylight.yaml', MIN_YAML + 'retries:\n  task: 1\n' + (maxParallel ? 'inner:\n  max_parallel: ' + maxParallel + '\n' : ''));
  put(d, 'README.md', 'x');
  sh(d, 'git init -q -b main && git add -A && git -c user.name=t -c user.email=t@t commit -qm init');
  // generator: write into the task's own dir, sleep, commit; log start/end in ms
  const stub = put(tmp(), 'stub', '#!/bin/bash\nif [[ "$*" == *daylight:evaluator* ]]; then echo \'{"result":"{\\"verdict\\":\\"pass\\",\\"criteria\\":[],\\"feedback\\":\\"\\"}"}\'; exit 0; fi\nid=$(echo "$*" | grep -o "Task t[0-9]*" | head -1 | cut -d" " -f2)\necho "start $id $(node -e "console.log(Date.now())")" >> ' + log + '\nmkdir -p src/$id && echo x > src/$id/f.txt && git add -A && git -c user.name=g -c user.email=g@g commit -qm $id\nsleep 0.4\necho "end $id $(node -e "console.log(Date.now())")" >> ' + log + '\necho \'{"result":"done"}\'\n');
  chmodSync(stub, 0o755);
  return { d, stub, log };
}
async function run(d: string, stub: string, tasks: any[]) {
  const old = process.env.DAYLIGHT_CLAUDE; process.env.DAYLIGHT_CLAUDE = stub; process.env.DAYLIGHT_RUN = 'r1';
  try { return await runInner(d, tasks, resolveConfig(d), { integrate: true }); } finally { if (old === undefined) delete process.env.DAYLIGHT_CLAUDE; else process.env.DAYLIGHT_CLAUDE = old; }
}
const maxOverlap = (log: string) => {
  const ev = readFileSync(log, 'utf8').trim().split('\n').map((l) => l.split(' ')).map(([k, , t]) => ({ k, t: Number(t) })).sort((a, b) => a.t - b.t || (a.k === 'end' ? -1 : 1));
  let n = 0, m = 0; for (const e of ev) { n += e.k === 'start' ? 1 : -1; m = Math.max(m, n); } return m;
};

test('runInner never runs more than max_parallel tasks at once', async () => {
  const { d, stub, log } = repo(2);
  const s = await run(d, stub, [T('t1'), T('t2'), T('t3')]);
  assert.deepEqual(s, { t1: 'passed', t2: 'passed', t3: 'passed' });
  assert.equal(maxOverlap(log), 2);
});

test('max_parallel 1 runs tasks one at a time', async () => {
  const { d, stub, log } = repo(1);
  await run(d, stub, [T('t1'), T('t2')]);
  assert.equal(maxOverlap(log), 1);
});

test('two parallel tasks that finish together are both integrated', async () => {
  const { d, stub } = repo(2);
  await run(d, stub, [T('t1'), T('t2')]);
  for (const b of ['daylight/t1', 'daylight/t2']) assert.equal(sh(d, 'git merge-base --is-ancestor ' + b + ' HEAD').status, 0, b);
});

test('plan lint rejects two concurrent manifests tasks', () => {
  const errs = lintPlan([T('t1', { manifests: true }), T('t2', { manifests: true })] as any, { protectedGlobs: [], spec: '', requiredSensors: [] });
  assert.ok(errs.some((e) => /manifests/.test(e)), errs.join('\n'));
  assert.ok(!lintPlan([T('t1', { manifests: true }), T('t2', { manifests: true, deps: ['t1'] })] as any, { protectedGlobs: [], spec: '', requiredSensors: [] }).some((e) => /manifests/.test(e)));
});

test('the planner prompt allows a dependency graph', () => {
  const p = plannerPrompt('/x/spec.md', '/x/cli.ts', '');
  assert.doesNotMatch(p, /Never run two behaviour tasks in parallel/);
  assert.match(p, /disjoint/); assert.match(p, /"manifests": true/);
});
