import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmp, events } from './helpers.ts';
import { fixture, sh, PRD } from './pipelinelib.ts';
import { requestHuman } from '../src/notify.ts';
import { append, auditFile } from '../src/lib/events.ts';

const humanPr = (y: string) => y.replace('pr: { approver: agent, human_after_agent: false }', 'pr: { approver: agent, human_required: true }');
const humanDesign = (y: string) => y.replace('design: { approver: agent }', 'design: { approver: agent, human_required: true }');

test('requestHuman writes the gate request with the exact command', () => {
  const d = tmp(); process.env.DAYLIGHT_RUN = 'r1';
  const p = requestHuman(d, {}, { gate: 'pr', subject: 'PR for run r1 needs you', evidence: ['.daylight/pr-body.md', '.daylight/trace.json'], command: 'daylight approve pr' });
  const s = readFileSync(p, 'utf8');
  for (const x of ['PR for run r1 needs you', '.daylight/pr-body.md', '.daylight/trace.json', 'daylight approve pr']) assert.ok(s.includes(x), x);
  assert.ok(events(d).some((e) => e.kind === 'x_gate_request' && e.gate === 'pr'));
});

test('a failing notify command never fails the run', () => {
  const d = tmp(); process.env.DAYLIGHT_RUN = 'r1'; const old = process.env.DAYLIGHT_NOTIFY; delete process.env.DAYLIGHT_NOTIFY;
  try {
    const p = requestHuman(d, { notify: { command: 'exit 3' } }, { gate: 'design', subject: 's', evidence: [], command: 'c' });
    assert.ok(existsSync(p));
    assert.equal(events(d).find((e) => e.kind === 'x_notify')?.ok, false);
  } finally { process.env.DAYLIGHT_NOTIFY = old ?? 'off'; }
});

test('a human-required PR stops with a gate request; approve pr merges, deploys, reflects, and is idempotent', () => {
  const f = fixture(false, humanPr);
  const r = f.run(); assert.equal(r.res.stage, 'gate2', JSON.stringify(r.res) + r.err);
  assert.match(readFileSync(join(f.d, '.daylight/gate-request.md'), 'utf8'), /approve pr/);
  const a = f.dl(['approve', 'pr']); assert.equal(a.code, 0, a.out + a.err);
  assert.deepEqual(JSON.parse(a.out).steps.map((s: string) => s.split(':')[0]), ['decide', 'satisfied', 'merge', 'deploy', 'reflect']);
  assert.match(sh(f.d, 'git log --oneline main').stdout, /Merge daylight\/run-e1/);
  const b = f.dl(['approve', 'pr']); assert.equal(b.code, 0, b.out + b.err);
  assert.match(b.out, /merge: already/); assert.match(b.out, /deploy: already/);
  assert.equal(sh(f.d, 'git log --oneline main | grep -c "Merge daylight/run-e1"').stdout.trim(), '1');
});

test('approve pr from the run branch with main moved on lands on main', () => {
  const f = fixture(false, humanPr);
  assert.equal(f.run().res.stage, 'gate2');
  sh(f.d, 'git checkout -q main && echo z > z.txt && git add z.txt && git -c user.name=t -c user.email=t@t commit -qm moved && git checkout -q daylight/run-e1');
  const head = sh(f.d, 'git rev-parse daylight/run-e1').stdout.trim();
  const a = f.dl(['approve', 'pr']); assert.equal(a.code, 0, a.out + a.err);
  assert.equal(sh(f.d, 'git merge-base --is-ancestor ' + head + ' main').status, 0);
});

test('approve design records feedback and it reaches every plan task on resume', () => {
  const f = fixture(false, humanDesign);
  assert.equal(f.run(['--stop-after', 'plan']).res.stage, 'gate1');
  const a = f.dl(['approve', 'design', '--feedback', 'Keep the lateness model simple', '--no-resume']); assert.equal(a.code, 0, a.out + a.err);
  const b = f.run(['--resume', '--stop-after', 'plan']); assert.equal(b.res.stage, 'plan', JSON.stringify(b.res) + b.err);
  const tasks = JSON.parse(readFileSync(join(f.d, '.daylight/plan.json'), 'utf8')).tasks;
  assert.equal(tasks.length, 2);
  for (const t of tasks) assert.match(t.feedback, /Keep the lateness model simple/);
  const c = f.run(['--resume', '--stop-after', 'plan']); assert.equal(c.res.stage, 'plan');
  for (const t of JSON.parse(readFileSync(join(f.d, '.daylight/plan.json'), 'utf8')).tasks) assert.equal(t.feedback.split('Keep the lateness').length, 2, 'applied once');
});

test('reject pr feeds a fix round on resume', () => {
  const f = fixture(false, humanPr);
  assert.equal(f.run().res.stage, 'gate2');
  const rj = f.dl(['reject', 'pr', '--feedback', 'rename v to value', '--no-resume']); assert.equal(rj.code, 0, rj.out + rj.err);
  f.run(['--resume']);
  const ev = events(f.d, 'e1');
  const start = ev.find((e) => e.kind === 'x_task_start' && e.task === 'fix1');
  assert.ok(start, 'a fix task ran');
  assert.ok(ev.some((e) => e.kind === 'x_human_fix' && /rename v to value/.test(String(e.feedback))));
});

test('x_human_wait measures from gate request to decision', () => {
  const f = fixture(false, humanDesign);
  assert.equal(f.run(['--stop-after', 'plan']).res.stage, 'gate1');
  append(auditFile(f.d, 'e1'), { kind: 'x_gate_request', gate: 'design', subject: 's', ts: new Date(Date.now() - 120000).toISOString() }, 'e1');
  assert.equal(f.dl(['approve', 'design', '--no-resume']).code, 0);
  const w = events(f.d, 'e1').filter((e) => e.kind === 'x_human_wait').at(-1);
  assert.ok(w && w.seconds >= 120, JSON.stringify(w));
});

test('reject needs feedback', () => {
  const f = fixture(false, humanDesign);
  f.run(['--stop-after', 'plan']);
  assert.notEqual(f.dl(['reject', 'design']).code, 0);
});
