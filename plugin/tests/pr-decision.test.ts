import test from 'node:test';
import assert from 'node:assert/strict';
import { gate2, findingFeedback, type Evidence } from '../src/pr-decision.ts';
import { fixTag } from '../src/reviewledger.ts';
import { findingKey as keyOf } from '../src/reviewledger.ts';

const good: Evidence = {
  matrix: [{ ac: 'AC-1', result: 'PASS' }, { ac: 'AC-2', result: 'PASS' }],
  sensorsOk: true, scopeErrors: [], judge: 'pass',
  reviews: { 'code-review': 'No findings.', 'security-review': 'No findings.' },
};
const bug = '[{"file":"src/a.ts","line":3,"repro":"call a(null)","summary":"crash"}]';
const adv = '[{"file":"src/a.ts","summary":"style nit"}]';

test('gate2: all evidence green approves with no reasons', () => {
  const r = gate2(good); assert.equal(r.decision, 'approve'); assert.deepEqual(r.reasons, []);
});
test('gate2: advisory findings (no file+line+repro) never block (AC-60)', () => {
  const r = gate2({ ...good, reviews: { ...good.reviews, 'code-review': adv } });
  assert.equal(r.decision, 'approve'); assert.equal(r.advisory.length, 1);
});
test('gate2: a reproducibly-cited finding blocks and is returned for the fix task', () => {
  const r = gate2({ ...good, reviews: { ...good.reviews, 'security-review': 'text\n' + bug } });
  assert.equal(r.decision, 'reject'); assert.equal(r.blocking.length, 1); assert.equal(r.blocking[0].file, 'src/a.ts');
});
test('gate2: any non-PASS matrix row rejects; an empty matrix rejects', () => {
  assert.equal(gate2({ ...good, matrix: [{ ac: 'AC-1', result: 'PASS' }, { ac: 'AC-2', result: 'NO TEST' }] }).decision, 'reject');
  assert.equal(gate2({ ...good, matrix: [] }).decision, 'reject');
});
test('gate2: red sensors, scope drift, judge fail or inconclusive each reject', () => {
  assert.equal(gate2({ ...good, sensorsOk: false }).decision, 'reject');
  assert.equal(gate2({ ...good, scopeErrors: ['x'] }).decision, 'reject');
  assert.equal(gate2({ ...good, judge: 'fail' }).decision, 'reject');
  assert.equal(gate2({ ...good, judge: 'inconclusive' }).decision, 'reject');
  assert.equal(gate2({ ...good, judge: 'missing' }).decision, 'reject');
});
test('gate2: a missing review rejects', () => {
  const r = gate2({ ...good, reviews: { 'code-review': 'No findings.' } });
  assert.equal(r.decision, 'reject'); assert.match(r.reasons.join(' '), /security-review/);
});
test('gate2: reasons list every failure, not just the first', () => {
  const r = gate2({ ...good, sensorsOk: false, judge: 'fail' }); assert.equal(r.reasons.length, 2);
});

const important = '[{"file":"scripts/smoke.py","line":22,"summary":"smoke overwrites the real report","failure_scenario":"a deploy after the 07:00 run replaces the page with fixtures","severity":"important"}]';
test('gate2: an important finding with file and line blocks even without a repro, so a fix round runs', () => {
  const r = gate2({ ...good, reviews: { ...good.reviews, 'code-review': important } });
  assert.equal(r.decision, 'reject'); assert.equal(r.blocking.length, 1); assert.match(r.reasons.join(' '), /scripts\/smoke\.py:22/);
});
test('gate2: a security finding rated HIGH or critical blocks without a repro', () => {
  for (const sev of ['HIGH', 'critical']) {
    const r = gate2({ ...good, reviews: { ...good.reviews, 'security-review': '[{"file":"src/s.py","line":9,"summary":"x","severity":"' + sev + '"}]' } });
    assert.equal(r.decision, 'reject', sev);
  }
});
test('gate2: nits, pre-existing findings and an important finding with no location stay advisory', () => {
  const t = '[{"file":"a.py","line":1,"summary":"n","severity":"nit"},{"file":"b.py","line":2,"summary":"p","severity":"pre_existing"},{"summary":"vague","severity":"important"}]';
  const r = gate2({ ...good, reviews: { ...good.reviews, 'code-review': t } });
  assert.equal(r.decision, 'approve'); assert.equal(r.advisory.length, 3);
});
test('gate2: an important finding a passed fix task addressed no longer blocks', () => {
  const first = gate2({ ...good, reviews: { ...good.reviews, 'code-review': important } });
  const again = gate2({ ...good, reviews: { ...good.reviews, 'code-review': important }, addressed: first.blocking.map((f) => keyOf(f)) });
  assert.equal(again.decision, 'approve');
});
test('findingFeedback: the fix task gets the repro, or else the failure scenario, never "repro: undefined"', () => {
  const f0 = { file: 'a.py', line: 3, summary: 'crash', repro: 'call a(None)' };
  assert.equal(findingFeedback(f0), '- [' + fixTag(f0) + '] a.py:3 crash (repro: call a(None))');
  const s = findingFeedback(JSON.parse(important)[0]);
  assert.match(s, /scripts\/smoke\.py:22 smoke overwrites the real report \(scenario: a deploy after/); assert.doesNotMatch(s, /undefined/);
});

test('gate2 rejects reviews that report an unavailable diff or malformed findings', () => {
  for (const review of ['Review could not complete because the diff was unavailable.', '[null]', '[{}]']) {
    const result = gate2({ ...good, reviews: { ...good.reviews, 'code-review': review } });
    assert.equal(result.decision, 'reject', review);
    assert.match(result.reasons.join(' '), /code-review/);
  }
});
