// A failed review must stop the run; it is never "no findings" (spec 1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmp, put, cli, events } from './helpers.ts';
import { fixture } from './pipelinelib.ts';
import { readLedger } from '../src/reviewledger.ts';
import { reviewProblem, reviewPrompt } from '../src/review.ts';

test('a failed review capture exits 1, keeps the raw output aside and drops the stale artefact', () => {
  const outputs = {
    budget: JSON.stringify({ is_error: true, subtype: 'error_max_budget_usd', result: 'partial', total_cost_usd: 6 }),
    empty: JSON.stringify({ result: '' }),
  };
  for (const [name, raw] of Object.entries(outputs)) {
    const d = tmp(), file = put(d, '.daylight/reviews/code-review.txt', 'No findings.');
    const stub = put(d, 'claude.sh', "#!/bin/sh\ncat <<'EOF'\n" + raw + '\nEOF\n'); chmodSync(stub, 0o755);
    const r = cli(['review', 'capture', '--kind', 'code-review'], { cwd: d, env: { DAYLIGHT_CLAUDE: stub, DAYLIGHT_RUN: 'r1' } });
    assert.equal(r.code, 1, name);
    assert.match(r.err, name === 'budget' ? /budget exceeded/ : /empty result/);
    assert.ok(!existsSync(file), name + ': stale artefact removed');
    assert.equal(readFileSync(file + '.failed', 'utf8').trim(), raw);
    assert.deepEqual(readLedger(d).reviews, {});
    assert.ok(events(d).some((e) => e.kind === 'x_review_failed' && e.review === 'code-review'));
    assert.ok(!events(d).some((e) => e.kind === 'x_review'), name + ': not counted as a review');
    assert.ok(events(d).some((e) => e.kind === 'x_usage'), name + ': spend is still metered');
  }
});

test('a failed review stops the run before Gate 2', () => {
  const f = fixture(); const r = f.run([], 'e1', { STUB_REVIEW_FAIL: 'full' });
  assert.equal(r.res.stage, 'review', JSON.stringify(r.res));
  assert.ok(!existsSync(join(f.d, '.daylight/reviews/code-review.txt')));
  assert.ok(events(f.d, 'e1').some((e) => e.kind === 'x_review_failed'));
  assert.ok(!events(f.d, 'e1').some((e) => e.kind === 'x_gate2_eval'));
  assert.equal(f.count('generator:fix1'), 0, 'a failed review is not a fix task');
  assert.equal(f.run(['--resume']).res.stage, 'done');
});

test('a failed fix re-review is run again on resume', () => {
  const f = fixture(); const r = f.run([], 'e1', { STUB_FINDING: '1', STUB_REVIEW_FAIL: 'fix' });
  assert.equal(r.res.stage, 'review', JSON.stringify(r.res));
  const before = f.count('fixreview');
  const again = f.run(['--resume'], 'e1', { STUB_FINDING: '1' });
  assert.ok(f.count('fixreview') >= before + 2, again.err);
  assert.equal(again.res.stage, 'done', JSON.stringify(again.res));
  assert.ok(events(f.d, 'e1').some((e) => e.kind === 'x_findings_addressed' && e.count === 1), 'the fed finding is closed after the re-review');
});

const captureWith = (raw: string, args: string[]) => {
  const d = tmp(), stub = put(d, 'claude.sh', "#!/bin/sh\ncat <<'EOF'\n" + JSON.stringify({ result: raw }) + '\nEOF\n'); chmodSync(stub, 0o755);
  return { d, r: cli(['review', 'capture', ...args], { cwd: d, env: { DAYLIGHT_CLAUDE: stub, DAYLIGHT_RUN: 'r1' } }) };
};

test('a fix re-review with no JSON array in its reply is a failed review', () => {
  for (const [raw, ok] of [['No findings.', false], ['Looks fine to me', false], ['[]', true], ['Done:\n```json\n[]\n```', true], ['[{"file":"a.ts","line":1,"summary":"x"}]', true]] as const) {
    const { d, r } = captureWith(raw, ['--kind', 'code-review', '--intent', 'fix1', '--range', 'a..b']);
    assert.equal(r.code, ok ? 0 : 1, raw);
    assert.equal(events(d).some((e) => e.kind === 'x_review_failed'), !ok, raw);
    if (!ok) assert.match(r.err, /no JSON array/);
  }
});

test('an unknown slash command or skill is a failed review', () => {
  for (const raw of ['Unknown skill: code-review', 'Unknown slash command: security-review', 'Unknown command: /code-review']) {
    const { d, r } = captureWith(raw, ['--kind', 'code-review']);
    assert.equal(r.code, 1, raw); assert.match(r.err, /unknown/i);
    assert.ok(events(d).some((e) => e.kind === 'x_review_failed'), raw);
  }
  assert.equal(captureWith('No findings.', ['--kind', 'code-review']).r.code, 0, 'prose is a valid slash-command review');
});

test('a review that says the diff was unavailable fails capture', () => {
  const { r, d } = captureWith('Review could not complete because the diff was unavailable.', ['--kind', 'code-review']);
  assert.equal(r.code, 1);
  assert.ok(!existsSync(join(d, '.daylight/reviews/code-review.txt')));
});

test('reviewProblem: the JSON-array prompts (fix range, security fallback) need an array; the slash commands need a known command', () => {
  const fallback = reviewPrompt('security-review', 'medium', '', '', false);
  assert.match(fallback, /JSON array/);
  assert.equal(reviewPrompt('security-review', 'medium', '', '', true), '/security-review');
  assert.match(reviewProblem('No vulnerabilities found.', fallback) ?? '', /no JSON array/);
  assert.equal(reviewProblem('Result: [] ', fallback), undefined);
  assert.equal(reviewProblem('No findings.', '/security-review'), undefined);
  assert.match(reviewProblem('Unknown skill: security-review', '/security-review') ?? '', /unknown/i);
});
