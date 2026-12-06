import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { PLUGIN, events } from './helpers.ts';
import { fixture, sh } from './pipelinelib.ts';
import { gatePolicy } from '../src/tiers.ts';

const stateOf = (d: string) => JSON.parse(readFileSync(join(d, '.daylight/state.json'), 'utf8'));
const setPr = (d: string, pr: object) => { const s = stateOf(d); s.gates.pr = { ...s.gates.pr, ...pr }; writeFileSync(join(d, '.daylight/state.json'), JSON.stringify(s)); };
const dl = (d: string, args: string[], run = 'e1') => spawnSync('node', [join(PLUGIN, 'src/cli.ts'), ...args], { cwd: d, encoding: 'utf8', env: { ...process.env, DAYLIGHT_RUN: run, NODE_TEST_CONTEXT: '' } });

test('bug 6: a new run id resets both gates', () => {
  const f = fixture();
  assert.equal(f.run(['--stop-after', 'design']).res.stage, 'design');
  setPr(f.d, { rejections: 2, status: 'rejected' });
  sh(f.d, 'git checkout -q main');
  const r = f.run(['--stop-after', 'design'], 'e2');
  assert.equal(r.res.stage, 'design', JSON.stringify(r.res) + r.err);
  assert.equal(stateOf(f.d).gates.pr.rejections, 0);
  assert.equal(stateOf(f.d).gates.pr.status, 'pending');
});

test('bug 6: resume keeps gate state', () => {
  const f = fixture();
  f.run(['--stop-after', 'design']);
  setPr(f.d, { rejections: 1 });
  const r = f.run(['--resume', '--stop-after', 'plan']);
  assert.equal(r.res.stage, 'plan', JSON.stringify(r.res) + r.err);
  assert.equal(stateOf(f.d).gates.pr.rejections, 1);
});

test('bug 4: design human_required stops after agent approval until a human decides', () => {
  const f = fixture(false, (y) => y.replace('design: { approver: agent }', 'design: { approver: agent, human_required: true }'));
  const a = f.run(['--stop-after', 'plan']);
  assert.equal(a.res.ok, false, JSON.stringify(a.res)); assert.equal(a.res.stage, 'gate1'); assert.match(a.res.msg, /human/);
  assert.equal(f.count('plan'), 0);
  const dec = dl(f.d, ['gate', 'decide', 'design', '--decision', 'approve', '--source', 'human']);
  assert.equal(dec.status, 0, dec.stderr);
  const b = f.run(['--resume', '--stop-after', 'plan']);
  assert.equal(b.res.stage, 'plan', JSON.stringify(b.res) + b.err);
  assert.equal(f.count('design'), 1, 'design is not redone after the human approval');
});

test('bug 3: resume with a human Gate 2 approval for HEAD skips checks and approver and merges', () => {
  const f = fixture();
  assert.equal(f.run(['--stop-after', 'inner']).res.stage, 'inner');
  const head = sh(f.d, 'git rev-parse HEAD').stdout.trim();
  assert.equal(dl(f.d, ['gate', 'decide', 'pr', '--decision', 'approve', '--source', 'human', '--head', head]).status, 0);
  const b = f.run(['--resume']);
  assert.equal(b.res.stage, 'done', JSON.stringify(b.res) + b.err);
  assert.equal(f.count('judge'), 0); assert.equal(f.count('review'), 0); assert.equal(f.count('gate2'), 0);
  const pr = stateOf(f.d).gates.pr;
  assert.equal(pr.decisions.at(-1).source, 'human');
  assert.match(sh(f.d, 'git log --oneline main').stdout, /Merge daylight\/run-e1/);
});

test('bug 7: human_required true requires a human at low tier', () => {
  assert.equal(gatePolicy('low', { gates: { pr: { human_required: true } } }).human_required, true);
});
