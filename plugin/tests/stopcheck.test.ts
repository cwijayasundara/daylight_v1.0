import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cli, tmp, put, events, PLUGIN, MIN_YAML } from './helpers.ts';
import { readEvents } from '../src/lib/events.ts';

const sh = (d: string, c: string) => spawnSync('bash', ['-c', c], { cwd: d, encoding: 'utf8' });
const commit = (d: string, m = 'init') => sh(d, 'git add -A && git -c user.name=t -c user.email=t@t commit -qm ' + m);
const repo = (files: Record<string, string>) => {
  const d = tmp(); sh(d, 'git init -q -b main');
  for (const [f, c] of Object.entries(files)) put(d, f, c);
  commit(d); return d;
};
const tool = (body: string) => { const s = put(tmp(), 'tool.sh', '#!/bin/bash\n' + body + '\n'); chmodSync(s, 0o755); return s; };

const sensors = (o: Record<string, unknown> = {}) => ({ required: ['lint'], commands: { lint: '! grep -r BADLINT src' }, output_line_cap: 20, complexity_max: 100, duplication_max: 1.1, layers: [], advisories: [], autofix: [], ...o });
const contract = (d: string, o: Record<string, unknown> = {}) => ({
  task: { id: 't1', paths: ['src/'] }, base: sh(d, 'git rev-parse HEAD').stdout.trim(), editable: ['src/'], attempt: 1,
  sensors: sensors(), guard: { protected_paths: [], property_globs: [] }, blocks: 2, ...o,
});
function stop(d: string, env: Record<string, string | undefined>, payloadCwd = d) {
  const e = { ...process.env, DAYLIGHT_RUN: 'r1', ...env } as Record<string, string>;
  for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
  const r = spawnSync('node', [join(PLUGIN, 'src/stopcheck.ts')], { cwd: d, input: JSON.stringify({ cwd: payloadCwd, hook_event_name: 'Stop' }), encoding: 'utf8', env: e });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}
const setup = () => { const d = repo({ 'src/a.ts': 'ok\n' }); return { d, root: tmp() }; };
const gen = (d: string, root: string, c: object | string) => ({ DAYLIGHT_ROLE: 'generator', DAYLIGHT_AUDIT_ROOT: root, DAYLIGHT_STOP_CONTRACT: typeof c === 'string' ? c : JSON.stringify(c) });

test('stopcheck: without the generator role or without a contract it does nothing', () => {
  const { d, root } = setup(); put(d, 'src/a.ts', 'BADLINT\n');
  const noRole = stop(d, { ...gen(d, root, contract(d)), DAYLIGHT_ROLE: undefined });
  assert.equal(noRole.code, 0); assert.equal(noRole.out, '');
  const noContract = stop(d, { ...gen(d, root, contract(d)), DAYLIGHT_STOP_CONTRACT: undefined });
  assert.equal(noContract.code, 0); assert.equal(noContract.out, '');
});

test('stopcheck: a failing lint blocks with its output until the block limit, then allows the stop', () => {
  const { d, root } = setup(); put(d, 'src/a.ts', 'BADLINT here\n');
  const env = gen(d, root, contract(d));
  for (let i = 0; i < 2; i++) {
    const r = stop(d, env);
    assert.equal(r.code, 0, r.err);
    const j = JSON.parse(r.out);
    assert.equal(j.decision, 'block'); assert.match(j.reason, /BADLINT here/);
  }
  const third = stop(d, env);
  assert.equal(third.code, 0); assert.equal(third.out, '');
  assert.ok(existsSync(join(root, '.daylight/stop/t1-1')));
  const ev = readEvents(join(root, '.daylight/audit/r1.jsonl')).filter((e) => e.kind === 'x_stop_check');
  assert.deepEqual(ev.map((e) => [e.task, e.attempt, e.ok, e.blocked]), [['t1', 1, false, true], ['t1', 1, false, true], ['t1', 1, false, false]]);
  assert.equal(typeof ev[0].seconds, 'number');
  const all = readEvents(join(root, '.daylight/audit/r1.jsonl'));
  assert.equal(all.filter((e) => e.kind === 'sensor' || e.kind === 'x_cmd').length, 0, 'in-session checks are not gate sensor results');
  assert.match(ev[0].failed.join(' '), /lint/);
});

test('stopcheck: tests, coverage, properties and docs are never run inside the session', () => {
  const { d, root } = setup(); const mark = join(tmp(), 'ran');
  const c = contract(d, { sensors: sensors({ required: ['tests', 'coverage', 'properties', 'docs', 'lint'], commands: { tests: 'touch ' + mark, properties: 'touch ' + mark, lint: 'true' } }) });
  const r = stop(d, gen(d, root, c));
  assert.equal(r.code, 0, r.err); assert.equal(r.out, '');
  assert.equal(existsSync(mark), false);
});

test('stopcheck: a file outside the editable paths blocks and is named', () => {
  const { d, root } = setup(); put(d, 'other/x.ts', 'x\n');
  const r = stop(d, gen(d, root, contract(d)));
  const j = JSON.parse(r.out);
  assert.equal(j.decision, 'block'); assert.match(j.reason, /other\/x\.ts/);
});

test('stopcheck: the reason holds at most output_line_cap message lines', () => {
  const { d, root } = setup(); for (let i = 0; i < 5; i++) put(d, 'other/x' + i + '.ts', 'x\n');
  const r = stop(d, gen(d, root, contract(d, { sensors: sensors({ output_line_cap: 2 }) })));
  const reason: string = JSON.parse(r.out).reason;
  assert.equal(reason.split('\n').filter((l) => /other\/x\d\.ts/.test(l)).length, 2);
});

test('stopcheck: an unreadable contract is ignored and exits 0', () => {
  const { d, root } = setup(); put(d, 'src/a.ts', 'BADLINT\n');
  const r = stop(d, gen(d, root, 'not json'));
  assert.equal(r.code, 0); assert.equal(r.out, '');
});

test('stopcheck: blocks 0 disables the hook: no autofix, no sensors, no audit', () => {
  const { d, root } = setup(); put(d, 'src/a.ts', 'BADLINT\n'); const mark = join(tmp(), 'ran');
  const fix = tool('touch ' + mark);
  const r = stop(d, gen(d, root, contract(d, { blocks: 0, sensors: sensors({ commands: { lint: 'touch ' + mark + '; false' }, autofix: [{ glob: 'src/**', cmd: fix + ' {files}' }] }) })));
  assert.equal(r.code, 0); assert.equal(r.out, '');
  assert.equal(existsSync(mark), false); assert.equal(existsSync(join(root, '.daylight')), false);
});

test('stopcheck: autofix runs before the checks, so a fixable lint marker does not block', () => {
  const { d, root } = setup(); put(d, 'src/a.ts', 'BADLINT\n');
  const fix = tool('for f in "$@"; do sed -i.bak "s/BADLINT//" "$f" && rm "$f.bak"; done');
  const r = stop(d, gen(d, root, contract(d, { sensors: sensors({ autofix: [{ glob: 'src/**', cmd: fix + ' {files}' }] }) })));
  assert.equal(r.code, 0, r.err); assert.equal(r.out, '');
  assert.equal(readFileSync(join(d, 'src/a.ts'), 'utf8'), '\n');
  const a = readEvents(join(root, '.daylight/audit/r1.jsonl')).filter((e) => e.kind === 'x_autofix');
  assert.deepEqual(a.map((e) => [e.phase, e.task, e.attempt]), [['stop', 't1', 1]]);
});

test('stopcheck: files a sensor writes are not the generator\'s scope violation', () => {
  const { d, root } = setup();
  const c = contract(d, { sensors: sensors({ commands: { lint: 'touch lint-report.log' } }) });
  const r = stop(d, gen(d, root, c));
  assert.equal(r.code, 0, r.err); assert.equal(r.out, '', 'the report the lint sensor wrote is not blocked as out of scope');
  sh(d, 'rm lint-report.log'); put(d, 'other/x.ts', 'x\n');
  const j = JSON.parse(stop(d, gen(d, root, c)).out);
  assert.match(j.reason, /other\/x\.ts/); assert.doesNotMatch(j.reason, /lint-report\.log/);
});

test('stopcheck: the worktree root comes from git, not from the payload cwd', () => {
  const { d, root } = setup(); put(d, 'src/a.ts', 'BADLINT\n');
  const r = stop(d, gen(d, root, contract(d)), join(d, 'src'));
  assert.equal(r.code, 0, r.err);
  assert.match(JSON.parse(r.out || '{}').reason ?? '', /BADLINT/, 'the session had cd-ed into src/');
});

test('stopcheck: registered as a Stop hook', () => {
  const hooks = JSON.parse(readFileSync(join(PLUGIN, 'hooks/hooks.json'), 'utf8'));
  const h = hooks.hooks.Stop.flatMap((g: any) => g.hooks).find((x: any) => /src\/stopcheck\.ts/.test(x.command));
  assert.ok(h); assert.ok(h.timeout >= 1200, 'above one sensor command limit (600s default)');
});

test('stopcheck: runTask gives the contract to the generator and not to the evaluator', () => {
  const d = repo({ 'README.md': 'x', 'daylight.yaml': MIN_YAML + 'retries:\n  task: 1\ninner:\n  stop_blocks: 3\nsensors:\n  required: [tests]\n  commands:\n    tests: "test -f src/impl.ts"\n' });
  put(d, 'plan.json', JSON.stringify({ tasks: [{ id: 't1', title: 't', acs: ['AC-1'], paths: ['src/'], deps: [] }] }));
  put(d, 'spec.md', '- **AC-1** returns 1.\n');
  const rec = tmp();
  const claude = tool('if [[ "$*" == *daylight:evaluator* ]]; then printf "%s" "$DAYLIGHT_STOP_CONTRACT" > ' + rec + '/evaluator; echo \'{"result":"{\\"verdict\\":\\"pass\\",\\"criteria\\":[]}"}\'; else printf "%s" "$DAYLIGHT_STOP_CONTRACT" > ' + rec + '/generator; mkdir -p src tests; echo "x" > src/impl.ts; echo "// AC-1 returns 1" > tests/a.test.ts; echo \'{"result":"done"}\'; fi');
  const r = cli(['inner', 'run', '--plan', join(d, 'plan.json'), '--spec', join(d, 'spec.md')], { cwd: d, env: { DAYLIGHT_CLAUDE: claude, DAYLIGHT_RUN: 'r1', DAYLIGHT_AUDIT_ROOT: undefined, DAYLIGHT_STOP_CONTRACT: undefined } });
  assert.match(r.out, /"t1":\s*"passed"/, r.err + r.out);
  const c = JSON.parse(readFileSync(join(rec, 'generator'), 'utf8'));
  assert.deepEqual(c.task, { id: 't1', paths: ['src/'] });
  assert.equal(c.attempt, 1); assert.equal(c.blocks, 3);
  assert.equal(c.base, events(d).find((e) => e.kind === 'x_task_start').base);
  assert.ok(c.editable.includes('src/')); assert.deepEqual(c.sensors.required, ['tests']); assert.ok(Array.isArray(c.guard.protected_paths));
  assert.equal(readFileSync(join(rec, 'evaluator'), 'utf8'), '');
});
