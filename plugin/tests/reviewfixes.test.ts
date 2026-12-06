// Regression tests for the final whole-branch review (Important 1-5).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmp, put, PLUGIN, events } from './helpers.ts';
import { fixture, sh } from './pipelinelib.ts';
import { redAtBase, failingTags } from '../src/tdd.ts';
import { closedFindings, fixTag, markAddressed } from '../src/reviewledger.ts';
import { buildBody } from '../src/pr.ts';
import { append, auditFile, verify, readEvents } from '../src/lib/events.ts';

const G = 'git -c user.name=t -c user.email=t@t';
const f1 = { file: 'src/a.ts', line: 3, summary: 'null deref', severity: 'important' };
const f2 = { file: 'src/b.ts', line: 9, summary: 'leak', severity: 'high' };
const humanPr = (y: string) => y.replace('pr: { approver: agent, human_after_agent: false }', 'pr: { approver: agent, human_required: true }');
const humanDesign = (y: string) => y.replace('design: { approver: agent }', 'design: { approver: agent, human_required: true }');
const stateOf = (d: string) => JSON.parse(readFileSync(join(d, '.daylight/state.json'), 'utf8'));

// Important 1: evidence per finding
test('I1 red-at-base credits only tags of tests that fail at base', () => {
  const d = tmp(); put(d, 'README.md', 'x'); sh(d, 'git init -q -b main && git add -A && ' + G + ' commit -qm i && git checkout -qb fx');
  put(d, 'tests/r.test.ts', "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { existsSync } from 'node:fs';\n// also mentions FIX-cccccccc in a comment\ntest('FIX-aaaaaaaa needs impl', () => assert.ok(existsSync('src/impl.txt')));\ntest('FIX-bbbbbbbb already fine', () => assert.ok(true));\n");
  put(d, 'src/impl.txt', 'x'); sh(d, 'git add -A && ' + G + ' commit -qm t');
  const r = redAtBase(d, 'main', 'fx', 'false', { filesCmd: 'node --test {files}', tag: /FIX[-_][0-9a-f]{8}|AC-\d+/ });
  assert.equal(r.kind, 'red', r.msg);
  assert.deepEqual(r.tags, ['FIX-aaaaaaaa']);
});
test('I1 failingTags reads pytest summary lines and underscore tags', () => {
  assert.deepEqual(failingTags('FAILED tests/t.py::test_FIX_1a2b3c4d_x - assert 0\nPASSED tests/t.py::test_FIX_99999999_y\n', /FIX[-_][0-9a-f]{8}/), ['FIX-1a2b3c4d']);
});
test('I1 closedFindings uses only the passing (last) attempt', () => {
  const d = tmp(); process.env.DAYLIGHT_RUN = 'r1';
  append(auditFile(d), { kind: 'x_red_at_base', task: 'fix1', attempt: 1, outcome: 'red', tags: [fixTag(f2)] });
  append(auditFile(d), { kind: 'x_red_at_base', task: 'fix1', attempt: 2, outcome: 'red', tags: [fixTag(f1)] });
  assert.deepEqual(closedFindings(d, 'fix1', [f1, f2], []).map((f) => f.file), ['src/a.ts']);
});
test('I1 a waived closure is labelled waived in the PR body, not red', () => {
  const d = tmp(); process.env.DAYLIGHT_RUN = 'r1'; put(d, '.gitignore', '.daylight/\n'); put(d, 'a', 'a');
  sh(d, 'git init -q -b main && git add -A && ' + G + ' commit -qm i');
  append(auditFile(d), { kind: 'x_tdd_waiver', task: 'fix1', declared: true, reason: fixTag(f1) + ' is log wording' });
  const closed = closedFindings(d, 'fix1', [f1], []);
  assert.match(String(closed[0].closedHow), /^waived/);
  put(d, '.daylight/reviews/code-review.txt', JSON.stringify([f1])); put(d, '.daylight/reviews/security-review.txt', '[]');
  markAddressed(d, closed, 'fix1');
  const { body } = buildBody(d);
  assert.match(body, /### Addressed \(1\)\n.*waived/); assert.doesNotMatch(body, /red before the fix/);
});

// Important 2: resume never wipes a decision
test('I2 gate request commands carry the run id', () => {
  const f = fixture(false, humanPr); assert.equal(f.run().res.stage, 'gate2');
  assert.match(readFileSync(join(f.d, '.daylight/gate-request.md'), 'utf8'), /DAYLIGHT_RUN=e1 /);
});
test('I2 --resume without DAYLIGHT_RUN continues the recorded run', () => {
  const f = fixture(false, humanDesign);
  assert.equal(f.run(['--stop-after', 'plan']).res.stage, 'gate1');
  assert.equal(f.dl(['reject', 'design', '--feedback', 'shorter spec', '--no-resume']).code, 0);
  const r = f.run(['--resume', '--stop-after', 'design'], '');
  assert.equal(r.res.stage, 'gate1', JSON.stringify(r.res) + r.err);
  assert.equal(f.count('design'), 2, 'design redone for the recorded run, not a fresh adhoc run');
  assert.equal(events(f.d, 'e1').filter((e) => e.kind === 'phase' && e.name === 'design' && e.status === 'start').length, 2, 'both design passes are in run e1');
});
test('I2 --resume of an unknown run id refuses and keeps gate state', () => {
  const f = fixture(); f.run(['--stop-after', 'design']);
  const r = f.run(['--resume'], 'other');
  assert.equal(r.res.ok, false); assert.match(r.res.msg, /no run "other" to resume/);
  assert.equal(stateOf(f.d).gates.design.status, 'approved');
});
test('I2 a mistaken run without --resume refuses without wiping gates', () => {
  const f = fixture(); f.run(['--stop-after', 'design']);
  const r = f.run([], 'e1'); assert.equal(r.res.ok, false);
  assert.equal(stateOf(f.d).gates.design.status, 'approved');
});

// Important 3: every passed fix is re-reviewed
test('I3 a checks-kind fix (human PR reject) is re-reviewed on its diff', () => {
  const f = fixture(false, humanPr); assert.equal(f.run().res.stage, 'gate2');
  assert.equal(f.dl(['reject', 'pr', '--feedback', 'rename v to value', '--no-resume']).code, 0);
  f.run(['--resume']);
  assert.equal(f.count('fixreview'), 2);
});

// Important 4: approve only what is waiting
test('I4 approve pr refuses when the run stopped somewhere other than Gate 2', () => {
  const f = fixture(false, humanPr);
  const r = f.run([], 'e1', { STUB_BREAK: 't2' }); assert.equal(r.res.stage, 'inner');
  const a = f.dl(['approve', 'pr']); assert.notEqual(a.code, 0); assert.match(a.out + a.err, /not waiting at Gate 2/);
  assert.equal(sh(f.d, 'git log --oneline main | grep -c Merge || true').stdout.trim(), '0');
});
test('I4 approve pr refuses when the run branch moved after the stop', () => {
  const f = fixture(false, humanPr); assert.equal(f.run().res.stage, 'gate2');
  sh(f.d, 'git checkout -q daylight/run-e1 && echo y > y.txt && git add y.txt && ' + G + ' commit -qm late');
  const a = f.dl(['approve', 'pr']); assert.notEqual(a.code, 0); assert.match(a.out + a.err, /moved/);
});
test('I4 a live run lock blocks approve design and a second run', () => {
  const f = fixture(false, humanDesign); assert.equal(f.run(['--stop-after', 'plan']).res.stage, 'gate1');
  mkdirSync(join(f.d, '.daylight'), { recursive: true }); writeFileSync(join(f.d, '.daylight/run.lock'), String(process.pid));
  const a = f.dl(['approve', 'design']); assert.notEqual(a.code, 0); assert.match(a.out + a.err, /in progress/);
  const r = f.run(['--resume', '--stop-after', 'plan']); assert.equal(r.res.ok, false); assert.match(r.res.msg, /in progress/);
  writeFileSync(join(f.d, '.daylight/run.lock'), '999999'); // dead pid: stale
  assert.equal(f.run(['--resume', '--stop-after', 'design']).res.stage, 'gate1');
});

// Important 5: the audit chain survives parallel writers
test('I5 concurrent audit appends from separate processes keep the hash chain', async () => {
  const d = tmp(), file = join(d, '.daylight/audit/r1.jsonl');
  const script = "import { append } from " + JSON.stringify(join(PLUGIN, 'src/lib/events.ts')) + "; for (let i = 0; i < 40; i++) append(process.argv[1], { kind: 'x_t', i }, 'r1');";
  await Promise.all(Array.from({ length: 6 }, () => new Promise((res) => spawn('node', ['--input-type=module', '-e', script, file], { stdio: 'ignore' }).on('close', res))));
  const evs = readEvents(file);
  assert.equal(evs.length, 240);
  assert.equal(new Set(evs.map((e) => e.id)).size, 240, 'unique ids');
  assert.deepEqual(verify(file), []);
});
