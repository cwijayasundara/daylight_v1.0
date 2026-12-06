import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmp, put, events } from './helpers.ts';
import { fixture, sh } from './pipelinelib.ts';
import { taskMode } from '../src/plan.ts';
import { redAtBase } from '../src/tdd.ts';
import { fixTag, closedFindings, markAddressed, findingKey, addressedKeys } from '../src/reviewledger.ts';
import { gate2, findingFeedback } from '../src/pr-decision.ts';
import { buildBody } from '../src/pr.ts';
import { matrix } from '../src/trace.ts';
import { append, auditFile } from '../src/lib/events.ts';

process.env.DAYLIGHT_RUN = 'r1';
const G = 'git -c user.name=t -c user.email=t@t';
const f1 = { file: 'src/a.ts', line: 3, summary: 'null deref', severity: 'important' };
const f2 = { file: 'src/b.ts', line: 9, summary: 'leak', severity: 'high' };
const PASS = [{ ac: 'AC-1', result: 'PASS' }];

test('a findings fix task runs in tdd mode', () => assert.equal(taskMode({ acs: [], paths: ['src/'], fix: true } as any), 'tdd'));
test('a checks fix task (sensor/trace/judge) stays none', () => assert.equal(taskMode({ acs: [], paths: ['src/'], fix: false } as any), 'none'));

test('fixTag is stable and findingFeedback leads with it', () => {
  assert.match(fixTag(f1), /^FIX-[0-9a-f]{8}$/);
  assert.equal(fixTag(f1), fixTag({ ...f1 }));
  assert.ok(findingFeedback(f1).startsWith('- [' + fixTag(f1) + '] '));
});

test('redAtBase accepts FIX tags for fix tasks', () => {
  const d = tmp(); put(d, 'README.md', 'x'); sh(d, 'git init -q -b main && git add -A && ' + G + ' commit -qm i && git checkout -qb fx');
  put(d, 'tests/r.test.ts', '// ' + fixTag(f1)); sh(d, 'git add -A && ' + G + ' commit -qm t');
  const r = redAtBase(d, 'main', 'fx', 'false', { tag: /FIX[-_][0-9a-f]{8}|AC-\d+/ });
  assert.equal(r.ok, true); assert.equal(r.kind, 'red');
  assert.deepEqual(r.tags, [], 'a tag in a comment, with no failing test named by it, proves nothing');
});

test('closedFindings closes only red-proven or waived findings', () => {
  const d = tmp();
  append(auditFile(d), { kind: 'x_red_at_base', task: 'fix1', outcome: 'red', tags: [fixTag(f1)] });
  append(auditFile(d), { kind: 'x_red_at_base', task: 'fix0', outcome: 'red', tags: [fixTag(f2)] }); // another fix task
  const files = (xs: any[]) => xs.map((x) => x.file);
  assert.deepEqual(files(closedFindings(d, 'fix1', [f1, f2], [])), ['src/a.ts']);
  assert.deepEqual(closedFindings(d, 'fix1', [f1, f2], [{ file: 'x', line: 1 }]), []);
  append(auditFile(d), { kind: 'x_tdd_waiver', task: 'fix1', declared: true, reason: fixTag(f2) + ' is a log message, not testable' });
  assert.deepEqual(files(closedFindings(d, 'fix1', [f1, f2], [])), ['src/a.ts', 'src/b.ts']);
});

test('buildBody shows addressed findings under Addressed, not Blocking', () => {
  const d = tmp(); put(d, '.gitignore', '.daylight/\n'); put(d, 'a', 'a');
  sh(d, 'git init -q -b main && git add -A && ' + G + ' commit -qm i');
  put(d, '.daylight/reviews/code-review.txt', JSON.stringify([f1, f2])); put(d, '.daylight/reviews/security-review.txt', '[]');
  markAddressed(d, [f1], 'fix1');
  assert.deepEqual(addressedKeys(d), [findingKey(f1)]);
  const { body } = buildBody(d);
  const blocking = body.split('### Blocking (1)')[1]?.split('###')[0] ?? '';
  assert.match(blocking, /src\/b\.ts:9/); assert.doesNotMatch(blocking, /src\/a\.ts/);
  assert.match(body, /### Addressed \(1\)\n- src\/a\.ts:3 .*fix1/);
});

test('gate2 sees new blocking findings from a fix re-review', () => {
  const ev = { matrix: PASS, sensorsOk: true, scopeErrors: [], judge: 'pass' as const, reviews: { 'code-review': '[]', 'security-review': '[]', 'code-review.fix1': JSON.stringify([f1]) } };
  const g = gate2(ev); assert.equal(g.decision, 'reject'); assert.equal(g.blocking.length, 1);
  assert.equal(gate2({ ...ev, reviews: { 'code-review': '[]', 'code-review.fix1': '[]' } }).decision, 'reject', 'base security-review is required');
});

test('trace ignores FIX tags', () => {
  const rows = matrix('- **AC-1** x\n', [{ name: 'test_FIX-1a2b3c4d_x', pass: true }]);
  assert.deepEqual(rows.map((r) => [r.ac, r.result]), [['AC-1', 'NO TEST']]);
});

test('fix round re-reviews the fix diff and closes the finding on red evidence', () => {
  const f = fixture(); const r = f.run([], 'e1', { STUB_FINDING: '1' });
  assert.equal(r.res.stage, 'done', JSON.stringify(r.res) + r.err);
  assert.equal(f.count('fixreview'), 2, 'both reviews re-ran on the fix diff');
  const ev = events(f.d, 'e1');
  assert.ok(ev.some((e) => e.kind === 'x_review' && /^[0-9a-f]{40}\.\.[0-9a-f]{40}$/.test(String(e.range))), 'review ran with a pre..head range');
  assert.deepEqual(ev.filter((e) => e.kind === 'x_findings_addressed').map((e) => e.count), [1]);
});

test('a fix without a tagged regression test does not close the finding', () => {
  const f = fixture(); const r = f.run([], 'e1', { STUB_FINDING: '1', STUB_NOTAG: '1' });
  assert.notEqual(r.res.stage, 'done', JSON.stringify(r.res));
  assert.ok(events(f.d, 'e1').filter((e) => e.kind === 'x_findings_addressed').every((e) => e.count === 0));
});
