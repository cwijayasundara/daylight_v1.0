// The pipeline waits for CI on the PR head before Gate 2 and fixes a red result (spec 4).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { events } from './helpers.ts';
import { remoteFixture, sh } from './pipelinelib.ts';

const ci = (d: string) => events(d, 'e1').filter((e) => e.kind === 'x_ci');
const states = (d: string) => ci(d).map((e) => e.state);
const rev = (d: string, ref: string) => sh(d, 'git rev-parse ' + ref).stdout.trim();
const show = (r: any) => JSON.stringify(r.res) + '\n' + r.err.slice(-2000);

test('green checks: CI is read before Gate 2 and the PR merges', () => {
  const f = remoteFixture(['green']); const r = f.run();
  assert.equal(r.res.stage, 'done', show(r));
  const ev = events(f.d, 'e1'), green = ev.findIndex((e) => e.kind === 'x_ci' && e.state === 'green'), g2 = ev.findIndex((e) => e.kind === 'x_gate2_eval');
  assert.ok(green >= 0 && green < g2, 'x_ci green precedes x_gate2_eval');
  assert.deepEqual(states(f.d), ['green']);
  assert.equal(ci(f.d)[0].head, rev(f.bare, 'daylight/run-e1'));
  assert.match(sh(f.bare, 'git log --format=%s main').stdout, /squash daylight\/run-e1/);
});

test('red then fixed: one CI fix task, re-reviewed, then green merges', () => {
  const f = remoteFixture(['red', 'green']); const r = f.run();
  assert.equal(r.res.stage, 'done', show(r));
  assert.deepEqual(states(f.d), ['red', 'green']);
  assert.ok(f.count('generator:fix1') > 0); assert.equal(f.count('generator:fix2'), 0, 'one fix task');
  assert.equal(f.count('fixreview'), 2, 'both reviews re-read the fix diff');
  assert.match(f.ghLog(), /run view 7 --log-failed/, 'the failed log feeds the fix');
});

test('red at the cap: the run stops at ci for a person and nothing merges', () => {
  const f = remoteFixture(['red', 'red']); const init = rev(f.d, 'main'); const r = f.run();
  assert.equal(r.res.stage, 'ci', show(r));
  assert.deepEqual(states(f.d), ['red', 'red']);
  assert.match(readFileSync(join(f.d, '.daylight/gate-request.md'), 'utf8'), /Gate: escalation/);
  assert.equal(rev(f.d, 'main'), init); assert.equal(rev(f.bare, 'main'), init);
});

test('resume after a manual fix: the pushed hand commit goes green and merges', () => {
  const f = remoteFixture(['red', 'red', 'green']);
  assert.equal(f.run().res.stage, 'ci');
  const fixes = f.count('generator:fix');
  sh(f.d, 'echo "export const z = 1;" >> src/a/t1.ts && git add -A && git -c user.name=h -c user.email=h@h commit -qm "fix: by hand" && git push -q origin daylight/run-e1');
  const hand = rev(f.d, 'HEAD');
  const r = f.run(['--resume']);
  assert.equal(r.res.stage, 'done', show(r));
  assert.deepEqual(states(f.d), ['red', 'red', 'green']);
  assert.equal(ci(f.d)[2].head, hand);
  assert.equal(f.count('generator:fix'), fixes, 'no fix task on resume');
});

test('no checks: the run goes on and the PR body says so', () => {
  const f = remoteFixture(['none']); const r = f.run();
  assert.equal(r.res.stage, 'done', show(r));
  assert.deepEqual(states(f.d), ['skipped']);
  assert.match(f.body(), /CI: no checks configured for this repository/);
});

test('a CI fix does not use up a review fix round', () => {
  const f = remoteFixture(['red', 'green']); const r = f.run([], 'e1', { STUB_FINDING: '1' });
  assert.equal(r.res.stage, 'done', show(r));
  assert.deepEqual(states(f.d), ['red', 'green', 'green']);
  assert.ok(f.count('generator:fix2') > 0, 'the review findings got their own fix');
  // two CI fixes and a review fix take four passes: more than the review rounds allow, unless CI fixes are not counted
  const g = remoteFixture(['red', 'red', 'green'], (y) => y.replace('ci: {', 'ci: { max_rounds: 3,')); const r2 = g.run([], 'e1', { STUB_FINDING: '1' });
  assert.equal(r2.res.stage, 'done', show(r2));
  assert.deepEqual(states(g.d), ['red', 'red', 'green', 'green']);
});
