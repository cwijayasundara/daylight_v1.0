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

test('run branches from the requested base and resumes there from a different checkout', () => {
  const f = fixture();
  assert.equal(sh(f.d, 'git branch trunk && git checkout -qb side && git -c user.name=t -c user.email=t@t commit --allow-empty -qm unrelated').status, 0);
  const base = sh(f.d, 'git rev-parse trunk').stdout.trim();
  assert.equal(f.run(['--base', 'trunk', '--stop-after', 'design']).res.stage, 'design');
  assert.equal(sh(f.d, 'git merge-base --is-ancestor side daylight/run-e1').status, 1);
  assert.equal(JSON.parse(readFileSync(join(f.d, '.daylight/run-state.json'), 'utf8')).baseSha, base);
  assert.equal(sh(f.d, 'git checkout -q side').status, 0);
  assert.equal(f.run(['--resume', '--stop-after', 'plan']).res.stage, 'plan');
});

test('unknown base stops before design or branch creation', () => {
  const f = fixture();
  assert.equal(f.run(['--base', 'absent']).res.stage, 'start');
  assert.equal(f.count('design'), 0);
  assert.notEqual(sh(f.d, 'git rev-parse --verify daylight/run-e1').status, 0);
});

test('a GitHub issue run persists the original intake for an offline resume', () => {
  const f = fixture();
  const issue = 'https://github.com/example/repo/issues/42';
  const gh = put(f.aux, 'issue-gh', '#!/bin/sh\nprintf "%s\\n" \'{"title":"Improve module output","body":"Return 1 from each module."}\'\n');
  assert.equal(sh(f.aux, 'chmod +x issue-gh').status, 0);
  const first = f.dl(['run', issue, '--agents', '--stop-after', 'design'], 'issue', { DAYLIGHT_GH: gh });
  assert.equal(first.code, 0, first.out + first.err);
  const snapshot = join(f.d, '.daylight/inputs/issue.md');
  const original = readFileSync(snapshot, 'utf8');
  assert.match(original, /Improve module output/);
  assert.match(original, /github\.com\/example\/repo\/issues\/42/);
  put(f.d, '.daylight/inputs/issue.md', 'modified');
  const resumed = f.dl(['run', issue, '--agents', '--resume', '--stop-after', 'plan'], 'issue', { DAYLIGHT_GH: '/missing-gh' });
  assert.equal(resumed.code, 0, resumed.out + resumed.err);
  assert.equal(readFileSync(snapshot, 'utf8'), original);
});

test('an issue without a description stops at intake before design', () => {
  const f = fixture();
  const gh = put(f.aux, 'issue-gh', '#!/bin/sh\nprintf "%s\\n" \'{"title":"Empty issue","body":""}\'\n');
  assert.equal(sh(f.aux, 'chmod +x issue-gh').status, 0);
  const r = f.dl(['run', 'https://github.com/example/repo/issues/42', '--agents'], 'issue', { DAYLIGHT_GH: gh });
  assert.equal(r.code, 1, r.out + r.err);
  assert.equal(JSON.parse(r.out).stage, 'triage');
  assert.match(r.out, /needs a title and a description/);
  assert.equal(f.count('design'), 0);
});

test('a resumed run keeps its original base and stops automatic merge after the base moves', () => {
  const f = fixture();
  assert.equal(f.run(['--stop-after', 'inner']).res.stage, 'inner');
  const state = () => JSON.parse(readFileSync(join(f.d, '.daylight/run-state.json'), 'utf8'));
  const original = state().baseSha;
  assert.equal(sh(f.d, 'git checkout -q main && git -c user.name=t -c user.email=t@t commit --allow-empty -qm moved').status, 0);
  const r = f.run(['--resume']);
  assert.equal(r.res.stage, 'merge', r.out + r.err);
  assert.match(r.res.msg, /base branch main moved/);
  assert.equal(state().baseSha, original);
  assert.equal(sh(f.d, 'git merge-base --is-ancestor daylight/run-e1 main').status, 1);
});

test('only one pipeline can hold a checkout lock', async () => {
  const f = fixture();
  put(f.d, 'prd.md', PRD + '\nOnly a legal review is requested.\n');
  const { runPipeline } = await import('../src/pipeline.ts');
  const { resolveConfig } = await import('../src/config.ts');
  const run = () => runPipeline(f.d, 'prd.md', resolveConfig(f.d), { base: 'main', agents: true });
  const [first, second] = await Promise.all([run(), run()]);
  assert.equal(first.stage, 'triage');
  assert.match(first.msg, /routed to a human/);
  assert.equal(second.stage, 'start');
  assert.match(second.msg, /run is in progress/);
  assert.equal(existsSync(join(f.d, '.daylight/run.lock')), false);
});

test('a GitHub origin rejects an issue from another repository before fetching it', () => {
  const f = fixture();
  assert.equal(sh(f.d, 'git remote add origin git@github.com:Example/target.git').status, 0);
  const r = f.dl(['run', 'https://github.com/example/other/issues/42', '--agents'], 'issue', { DAYLIGHT_GH: '/missing-gh' });
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.out, /issue must belong to the target repository/);
});
