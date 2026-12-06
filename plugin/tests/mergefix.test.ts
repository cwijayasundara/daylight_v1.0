import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmp, put, cli, MIN_YAML } from './helpers.ts';
import { mergePr, buildBody } from '../src/pr.ts';
import { resolveConfig } from '../src/config.ts';
import { cmdTimeoutS } from '../src/sensors.ts';
import { triage } from '../src/triage.ts';
import { isFastPath } from '../src/plan.ts';

const sh = (d: string, c: string) => spawnSync('bash', ['-c', c], { cwd: d, encoding: 'utf8' });
const G = 'git -c user.name=t -c user.email=t@t';
function moved() {
  const d = tmp();
  put(d, 'daylight.yaml', MIN_YAML + 'wiki:\n  enabled: false\n'); put(d, '.gitignore', '.daylight/\n'); put(d, 'a.txt', 'a');
  sh(d, 'git init -q -b main && git add -A && ' + G + ' commit -qm A && git checkout -qb daylight/run-x');
  put(d, 'b.txt', 'b'); sh(d, 'git add -A && ' + G + ' commit -qm B');
  const head = sh(d, 'git rev-parse HEAD').stdout.trim();
  sh(d, 'git checkout -q main'); put(d, 'c.txt', 'c'); sh(d, 'git add -A && ' + G + ' commit -qm C && git checkout -q daylight/run-x');
  assert.equal(cli(['gate', 'decide', 'pr', '--decision', 'approve', '--source', 'human', '--head', head], { cwd: d, env: { DAYLIGHT_RUN: 'x' } }).code, 0);
  return { d, head };
}

test('bug 8: mergePr --local from the run branch lands on base', async () => {
  const { d, head } = moved();
  const r: any = await mergePr(d, resolveConfig(d), { branch: 'daylight/run-x', tier: 'high', local: true, base: 'main' });
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.merged, head);
  assert.equal(sh(d, 'git merge-base --is-ancestor ' + head + ' main').status, 0, 'head is on main');
});

test('bug 8: mergePr --local refuses when tracked files have uncommitted changes', async () => {
  const { d, head } = moved();
  put(d, 'b.txt', 'dirty');
  const r: any = await mergePr(d, resolveConfig(d), { branch: 'daylight/run-x', tier: 'high', local: true, base: 'main' });
  assert.match(String(r.error), /uncommitted/);
  assert.notEqual(sh(d, 'git merge-base --is-ancestor ' + head + ' main').status, 0);
});

test('bug 5: cmdTimeoutS reads config, the env var overrides, default 600', () => {
  const old = process.env.DAYLIGHT_CMD_TIMEOUT_S; delete process.env.DAYLIGHT_CMD_TIMEOUT_S;
  try {
    assert.equal(cmdTimeoutS(), 600);
    assert.equal(cmdTimeoutS({ sensors: { cmd_timeout_s: 42 } }), 42);
    process.env.DAYLIGHT_CMD_TIMEOUT_S = '7';
    assert.equal(cmdTimeoutS({ sensors: { cmd_timeout_s: 42 } }), 7);
  } finally { if (old === undefined) delete process.env.DAYLIGHT_CMD_TIMEOUT_S; else process.env.DAYLIGHT_CMD_TIMEOUT_S = old; }
});

test('bug 1: buildBody lists changed dependency manifests', () => {
  const d = tmp(); put(d, 'pyproject.toml', 'a'); put(d, '.gitignore', '.daylight/\n');
  sh(d, 'git init -q -b main && git add -A && ' + G + ' commit -qm A && git checkout -qb daylight/run-x');
  put(d, 'pyproject.toml', 'b'); put(d, 'src/x.py', 'x'); sh(d, 'git add -A && ' + G + ' commit -qm B');
  put(d, '.daylight/run-state.json', JSON.stringify({ run: 'x', base: 'main' }));
  const { body } = buildBody(d);
  assert.match(body, /## Dependency manifests changed\n[^#]*pyproject\.toml/);
  assert.doesNotMatch(body.split('## Dependency manifests changed')[1] ?? '', /src\/x\.py/);
});

test('bug 9: a PRD with more than 12 requirement ids and 2 paths is not small', () => {
  const d = tmp();
  const body = '# Replay\n\nTouches src/a.py and src/b.py.\n' + Array.from({ length: 6 }, (_, i) => '- **FR-' + (i + 1) + '** x\n').join('') + Array.from({ length: 7 }, (_, i) => '- NFR-' + (i + 1) + ' y\n').join('');
  const t = triage({ id: 'wi-1', title: 'Replay', body, paths: ['src/a.py', 'src/b.py'], source: 'prd', evidence: [] } as any, resolveConfig(d), d);
  assert.notEqual(t.size, 'small');
  assert.equal(isFastPath(t, {}), false);
});

test('bug 9: a small PRD with few requirement ids stays small', () => {
  const d = tmp();
  const t = triage({ id: 'wi-2', title: 'Tiny', body: '# Tiny\n- **AC-1** x\n', paths: ['src/a.py'], source: 'prd', evidence: [] } as any, resolveConfig(d), d);
  assert.equal(t.size, 'small');
});
