import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmp, put, PLUGIN, events } from './helpers.ts';
import { fixture, sh, PRD } from './pipelinelib.ts';

test('AC-92 stubbed pipeline: PRD to design, plan, parallel tasks, PR, Gate 2, merge, deploy and smoke with 0 human touchpoints', () => {
  const f = fixture(); const r = f.run();
  assert.equal(r.res.ok, true, JSON.stringify(r.res) + r.err);
  assert.equal(r.res.stage, 'done');
  assert.deepEqual([f.count('design'), f.count('gate1'), f.count('plan'), f.count('generator'), f.count('evaluator'), f.count('judge'), f.count('review'), f.count('gate2')], [1, 1, 1, 2, 2, 1, 2, 0]); // ADR-022: low tier Gate 2 is deterministic, no Opus approver call
  assert.match(sh(f.d, 'git log --oneline main').stdout, /Merge daylight\/run-e1/);
  assert.ok(existsSync(join(f.d, 'ready.flag')), 'docker stub ran up and health passed');
  assert.ok(existsSync(join(f.d, 'src/a/t1.ts')) && existsSync(join(f.d, 'src/b/t2.ts')));
  assert.equal(f.count('docs'), 1, 'only the last task gets the run-ready docs instruction');
  for (const doc of ['README.md', 'ARCHITECTURE.md', '.env_template']) assert.ok(existsSync(join(f.d, doc)), doc + ' merged to main');
  assert.ok(events(f.d, 'e1').some((e) => e.kind === 'sensor' && e.name === 'docs' && e.ok === true), 'docs sensor ran and passed');
  const ph = events(f.d, 'e1').filter((e) => e.kind === 'phase'), at = (n: string, s: string) => ph.findIndex((e) => e.name === n && e.status === s);
  assert.ok(at('judge', 'start') < at('review', 'end') && at('review', 'start') < at('judge', 'end'), 'judge and reviews run concurrently');
  const tp = spawnSync('node', [join(PLUGIN, 'src/cli.ts'), 'touchpoints'], { cwd: f.d, env: { ...process.env, DAYLIGHT_RUN: 'e1' }, encoding: 'utf8' });
  assert.equal(JSON.parse(tp.stdout).count, 0);
});
test('ADR-020 resume: a run stopped after plan resumes with no design, gate or plan call', () => {
  const f = fixture();
  const a = f.run(['--stop-after', 'plan']); assert.equal(a.res.ok, true, JSON.stringify(a.res) + a.err); assert.equal(a.res.stage, 'plan');
  assert.deepEqual([f.count('design'), f.count('plan'), f.count('generator')], [1, 1, 0]);
  const b = f.run(['--resume']); assert.equal(b.res.ok, true, JSON.stringify(b.res) + b.err); assert.equal(b.res.stage, 'done');
  assert.deepEqual([f.count('design'), f.count('gate1'), f.count('plan'), f.count('generator')], [1, 1, 1, 2]);
});
test('ADR-020 resume: a run stopped after the inner loop resumes with no generator or evaluator call', () => {
  const f = fixture();
  const a = f.run(['--stop-after', 'inner']); assert.equal(a.res.stage, 'inner', JSON.stringify(a.res) + a.err);
  assert.deepEqual([f.count('generator'), f.count('evaluator')], [2, 2]);
  const b = f.run(['--resume']); assert.equal(b.res.stage, 'done', JSON.stringify(b.res) + b.err);
  assert.deepEqual([f.count('design'), f.count('plan'), f.count('generator'), f.count('evaluator'), f.count('review')], [1, 1, 2, 2, 2]);
});
test('ADR-020 resume: a changed PRD invalidates the checkpoints and design runs again', () => {
  const f = fixture();
  f.run(['--stop-after', 'plan']);
  put(f.d, 'prd.md', PRD + '\n## Notes\nAlso handle edge cases.\n');
  const b = f.run(['--resume']); assert.equal(b.res.stage, 'done', JSON.stringify(b.res) + b.err);
  assert.equal(f.count('design'), 2); assert.equal(f.count('plan'), 2);
});
test('ADR-020 starting a run whose id already has a branch without --resume is refused clearly', () => {
  const f = fixture(); f.run(['--stop-after', 'plan']);
  const b = f.run([]); assert.equal(b.res.ok, false); assert.match(b.res.msg, /--resume/);
});
test('ADR-020 resume after an escalated task re-runs only that task; passed tasks are not repeated', () => {
  const f = fixture();
  const a = f.run([], 'e1', { STUB_BREAK: 't2' });
  assert.equal(a.res.ok, false); assert.equal(a.res.stage, 'inner'); assert.match(a.res.msg, /"t1":"passed"/); assert.match(a.res.msg, /"t2":"escalated"/);
  const before = f.count('generator');
  const b = f.run(['--resume']);
  assert.equal(b.res.ok, true, JSON.stringify(b.res) + b.err); assert.equal(b.res.stage, 'done');
  assert.equal(f.count('generator') - before, 1, 'only t2 ran again');
  assert.equal(f.count('design'), 1); assert.equal(f.count('plan'), 1);
  assert.ok(existsSync(join(f.d, 'src/a/t1.ts')) && existsSync(join(f.d, 'src/b/t2.ts')));
});
test('ADR-023 preflight: docker down stops the run before any model call', () => {
  const f = fixture(); const r = f.run([], 'e1', { DAYLIGHT_DOCKER: 'false' });
  assert.equal(r.res.ok, false); assert.equal(r.res.stage, 'preflight'); assert.match(r.res.msg, /docker/i);
  assert.deepEqual([f.count('design'), f.count('plan'), f.count('generator')], [0, 0, 0]);
});
test('ADR-024 fast path: a small low-tier PRD skips the Opus design gate and the planner and runs one task', () => {
  const f = fixture(true); const r = f.run([], 'e1', { STUB_ONE_AC: '1' });
  assert.equal(r.res.ok, true, JSON.stringify(r.res) + r.err); assert.equal(r.res.stage, 'done');
  assert.deepEqual([f.count('design'), f.count('gate1'), f.count('plan'), f.count('generator'), f.count('evaluator'), f.count('gate2')], [1, 0, 0, 1, 1, 0]);
  assert.ok(events(f.d, 'e1').some((e) => e.kind === 'x_fast_path'));
});
test('frozen run: --design-from and --plan-from skip design, Gate 1 and plan (no model calls), lint still gates, and the inner loop runs', () => {
  const src = fixture(); const a = src.run(['--stop-after', 'plan']); assert.equal(a.res.stage, 'plan', JSON.stringify(a.res) + a.err);
  const designDir = join(src.aux, 'frozen-design'); sh(src.d, 'mkdir -p ' + designDir + ' && cp docs/design/*.md ' + designDir + '/');
  const f = fixture(); const r = f.run(['--design-from', designDir, '--plan-from', join(src.d, '.daylight/plan.json')]);
  assert.equal(r.res.ok, true, JSON.stringify(r.res) + r.err);
  assert.deepEqual([f.count('design'), f.count('gate1'), f.count('plan'), f.count('generator')], [0, 0, 0, 2]);
  assert.ok(events(f.d, 'e1').some((e) => e.kind === 'x_frozen' && e.design && e.plan));
});
test('frozen run: a frozen plan that fails plan lint stops the run instead of running it', () => {
  const src = fixture(); src.run(['--stop-after', 'plan']);
  const designDir = join(src.aux, 'frozen-design'); sh(src.d, 'mkdir -p ' + designDir + ' && cp docs/design/*.md ' + designDir + '/');
  const bad = JSON.parse(readFileSync(join(src.d, '.daylight/plan.json'), 'utf8')); bad.tasks[0].deps = ['nope']; const pf = put(src.aux, 'bad-plan.json', JSON.stringify(bad));
  const f = fixture(); const r = f.run(['--design-from', designDir, '--plan-from', pf]);
  assert.equal(r.res.ok, false); assert.equal(r.res.stage, 'plan'); assert.match(r.res.msg, /unknown task/);
  assert.equal(f.count('generator'), 0);
});
