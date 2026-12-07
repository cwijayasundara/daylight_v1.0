// Review state belongs to one run: a second run in the same checkout must not reuse the first run's reviews or closed findings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { events } from './helpers.ts';
import { fixture, sh } from './pipelinelib.ts';

const show = (r: any) => JSON.stringify(r.res) + '\n' + r.err.slice(-2000);

test('a second run in the same checkout reviews its own fixes and closes its own findings', () => {
  const f = fixture();
  const init = sh(f.d, 'git rev-parse main').stdout.trim();
  assert.equal(f.run([], 'e1', { STUB_FINDING: '1' }).res.stage, 'done');
  sh(f.d, 'git checkout -q main && git reset -q --hard ' + init);
  const fixes = f.count('generator:fix1'), fixreviews = f.count('fixreview');
  const r2 = f.run([], 'e2', { STUB_FINDING: '1' });
  assert.equal(r2.res.stage, 'done', show(r2));
  const ev = events(f.d, 'e2');
  assert.ok(f.count('generator:fix1') > fixes, 'run 2 fixes its own finding (the first run closed it in an older ledger)');
  assert.equal(f.count('fixreview') - fixreviews, 2, 'both reviews re-read run 2\'s fix diff');
  assert.ok(!ev.some((e) => e.kind === 'x_review_skipped' && /^fix/.test(String(e.intent))), 'no fix re-review is skipped as reviewed by run 1');
  assert.ok(ev.some((e) => e.kind === 'x_findings_addressed' && e.count === 1));
  assert.ok(existsSync(join(f.d, '.daylight/archive')) && readdirSync(join(f.d, '.daylight/archive')).some((n) => n.startsWith('reviews-')), 'the old reviews are archived');
});

test('a real resume keeps the review state; an invalidated resume archives it', () => {
  const f = fixture(); const r = f.run([], 'e1', { STUB_REVIEW_FAIL: 'fix', STUB_FINDING: '1' });
  assert.equal(r.res.stage, 'review', show(r));
  const reviews = f.count('review');
  const again = f.run(['--resume'], 'e1', { STUB_FINDING: '1' });
  assert.equal(again.res.stage, 'done', show(again));
  assert.equal(f.count('review'), reviews, 'the full reviews are not run again on resume');
  assert.ok(!existsSync(join(f.d, '.daylight/archive')), 'nothing archived on a real resume');

  const g = fixture(); assert.equal(g.run([], 'e1', { STUB_REVIEW_FAIL: 'full' }).res.stage, 'review');
  writeFileSync(join(g.d, '.daylight/reviews/ledger.json'), JSON.stringify({ reviews: {}, addressed: ['x'] }));
  writeFileSync(join(g.d, 'prd.md'), sh(g.d, 'cat prd.md').stdout + '\nchanged\n');
  g.run(['--resume'], 'e1');
  assert.ok(events(g.d, 'e1').some((e) => e.kind === 'x_resume_invalid'));
  assert.ok(readdirSync(join(g.d, '.daylight/archive')).some((n) => n.startsWith('reviews-')), 'an invalidated resume archives the reviews');
});
