import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmp, put, cli, events, MIN_YAML } from './helpers.ts';
import { redAtBase } from '../src/tdd.ts';
import { runFast } from '../src/sensors.ts';
import { resolveConfig } from '../src/config.ts';

process.env.DAYLIGHT_RUN = 'r1';
const sh = (d: string, c: string) => spawnSync('bash', ['-c', c], { cwd: d, encoding: 'utf8' });
const G = 'git -c user.name=t -c user.email=t@t';
function branchRepo() { const d = tmp(); put(d, 'README.md', 'x'); sh(d, 'git init -q -b main && git add -A && ' + G + ' commit -qm init && git checkout -qb daylight/t1'); return d; }
function sensorRepo(testsCmd: string) {
  const d = tmp();
  put(d, 'daylight.yaml', MIN_YAML.replace(/sensors:[\s\S]*?(?=\n\S|$)/, '') + '\nsensors:\n  required: [tests]\n  commands:\n    tests: ' + JSON.stringify(testsCmd) + '\n');
  put(d, '.gitignore', '.daylight/\ncount.txt\n'); put(d, 'src/a.ts', 'export const a = 1;\n');
  sh(d, 'git init -q -b main && git add -A && ' + G + ' commit -qm init');
  return d;
}
const runs = (d: string) => (existsSync(join(d, 'count.txt')) ? readFileSync(join(d, 'count.txt'), 'utf8').length : 0);
const COUNT = 'printf x >> count.txt; ';

test('redAtBase runs only the changed test files with filesCmd', () => {
  const d = branchRepo(), out = join(tmp(), 'ran.txt');
  put(d, 'tests/a test.ts', '// AC-1'); sh(d, 'git add -A && ' + G + ' commit -qm t');
  const r = redAtBase(d, 'main', 'daylight/t1', 'true', { filesCmd: 'printf "%s\\n" {files} > ' + JSON.stringify(out) + '; false' });
  assert.equal(r.kind, 'red', r.msg);
  assert.equal(readFileSync(out, 'utf8').trim(), 'tests/a test.ts');
});

test('coverage-only failure is not red with filesCmd', () => {
  const d = branchRepo(); put(d, 'tests/a.test.ts', '// AC-1'); sh(d, 'git add -A && ' + G + ' commit -qm t');
  assert.equal(redAtBase(d, 'main', 'daylight/t1', 'false', { filesCmd: 'true' }).kind, 'already');
});

test('redAtBase accepts a custom tag', () => {
  const d = branchRepo(); put(d, 'tests/a.test.ts', '// FIX-1a2b3c4d'); sh(d, 'git add -A && ' + G + ' commit -qm t');
  assert.equal(redAtBase(d, 'main', 'daylight/t1', 'false').ok, false);
  assert.equal(redAtBase(d, 'main', 'daylight/t1', 'false', { tag: /FIX-[0-9a-f]{8}/ }).kind, 'red');
});

test('runFast cache hit on an identical clean tree', () => {
  const d = sensorRepo(COUNT + 'echo "ok 1 - AC-1 works"; true'), cfg = resolveConfig(d);
  assert.equal(runFast(d, cfg, undefined, { cacheRoot: d }).ok, true);
  assert.equal(runFast(d, cfg, undefined, { cacheRoot: d }).ok, true);
  assert.equal(runs(d), 1);
  assert.ok(events(d).some((e) => e.kind === 'x_cmd' && e.cached === true));
  assert.equal(events(d).filter((e) => e.kind === 'sensor' && e.name === 'tests').length, 2, 'a cache hit still records the sensor result');
});

test('no cache hit with an untracked file', () => {
  const d = sensorRepo(COUNT + 'true'), cfg = resolveConfig(d);
  runFast(d, cfg, undefined, { cacheRoot: d });
  put(d, 'scratch.txt', 'x');
  runFast(d, cfg, undefined, { cacheRoot: d });
  assert.equal(runs(d), 2);
});

test('no cache hit after a failing run', () => {
  const d = sensorRepo(COUNT + 'false'), cfg = resolveConfig(d);
  runFast(d, cfg, undefined, { cacheRoot: d }); runFast(d, cfg, undefined, { cacheRoot: d });
  assert.equal(runs(d), 2);
});

test('no cache without cacheRoot or with only', () => {
  const d = sensorRepo(COUNT + 'true'), cfg = resolveConfig(d);
  runFast(d, cfg); runFast(d, cfg);
  runFast(d, cfg, ['tests'], { cacheRoot: d }); runFast(d, cfg, ['tests'], { cacheRoot: d });
  assert.equal(runs(d), 4);
});

test('trace reuses saved tests output for the same tree', () => {
  // passes only while the ignored flag file exists: a trace that re-ran the command would see FAIL
  const d = sensorRepo('if [ -f .daylight/go ]; then echo "ok 1 - AC-1 works"; else echo "not ok 1 - AC-1 works"; false; fi');
  put(d, 'spec.md', '# S\n- **AC-1** works\n'); sh(d, 'git add -A && ' + G + ' commit -qm spec');
  put(d, '.daylight/go', '1');
  assert.equal(runFast(d, resolveConfig(d), undefined, { cacheRoot: d }).ok, true);
  sh(d, 'rm .daylight/go');
  const r = cli(['trace', '--spec', join(d, 'spec.md')], { cwd: d });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /AC-1 \| AC-1 works \| PASS/);
});

test('trace runs the tests when no saved output matches the tree', () => {
  const d = sensorRepo('echo "ok 1 - AC-1 works"; true');
  put(d, 'spec.md', '# S\n- **AC-1** works\n'); sh(d, 'git add -A && ' + G + ' commit -qm spec');
  const r = cli(['trace', '--spec', join(d, 'spec.md'), '--cmd', 'echo "not ok 1 - AC-1 works"'], { cwd: d });
  assert.equal(r.code, 1);
  assert.match(r.out, /AC-1 \| AC-1 works \| FAIL/);
});
