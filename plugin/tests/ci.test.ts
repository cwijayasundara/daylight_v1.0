import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmp, put, cli, MIN_YAML } from './helpers.ts';
import { summarize, readChecks, waitForChecks, hasPrWorkflow, failureLog, pollSeconds } from '../src/ci.ts';
import { mergePr } from '../src/pr.ts';
import { resolveConfig, validate } from '../src/config.ts';

const URL7 = 'https://github.com/o/r/actions/runs/7/job/1';
const run = (name: string, conclusion: string | null) => ({ __typename: 'CheckRun', name, status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion, detailsUrl: URL7 });
const sh = (d: string, c: string) => spawnSync('bash', ['-c', c], { cwd: d, encoding: 'utf8' });

/** A bash gh: logs its arguments; `pr view` prints state.json or checks.json, `run view` prints run.log. */
async function withGh<T>(fn: (g: { dir: string; set: (file: string, content: string) => void; checks: (head: string, rollup: any[]) => void; args: () => string; env: Record<string, string> }) => T | Promise<T>): Promise<T> {
  const dir = tmp(), log = join(dir, 'args.log');
  const gh = put(dir, 'gh', '#!/bin/bash\necho "$@" >> ' + log + '\nn=$(cat ' + dir + '/fail 2>/dev/null || echo 0); if [ "$n" -gt 0 ]; then echo $((n-1)) > ' + dir + '/fail; echo boom >&2; exit 1; fi\ncase "$1 $2" in\n"pr view") if [[ "$*" == *state,url* ]]; then f=state.json; else f=checks.json; fi; cat ' + dir + '/$f || exit 1;;\n"run view") cat ' + dir + '/run.log || exit 1;;\n"run list") cat ' + dir + '/runs.json 2>/dev/null || echo "[]";;\n*) echo https://github.com/o/r/pull/9;;\nesac\n');
  chmodSync(gh, 0o755);
  const old = process.env.DAYLIGHT_GH; process.env.DAYLIGHT_GH = gh;
  const set = (file: string, content: string) => { put(dir, file, content); };
  try {
    return await fn({ dir, set, checks: (head, rollup) => set('checks.json', JSON.stringify({ headRefOid: head, statusCheckRollup: rollup })), args: () => (existsSync(log) ? readFileSync(log, 'utf8') : ''), env: { DAYLIGHT_GH: gh } });
  } finally { if (old === undefined) delete process.env.DAYLIGHT_GH; else process.env.DAYLIGHT_GH = old; }
}
const ci = (o: object = {}) => ({ ci: { max_rounds: 2, timeout_s: 60, appear_s: 0, poll_s: 0, ...o } });
const G = 'git -c user.name=t -c user.email=t@t';
const repo = () => { const d = tmp(); put(d, 'a.txt', 'a'); sh(d, 'git init -q -b main && git add -A && ' + G + ' commit -qm A'); return { d, head: sh(d, 'git rev-parse HEAD').stdout.trim() }; };
const workflow = (on: string) => { const d = tmp(); put(d, '.github/workflows/ci.yml', on + '\njobs: {}\n'); return d; };

test('summarize', () => {
  assert.equal(summarize([]).state, 'none');
  assert.equal(summarize([run('a', 'SUCCESS'), run('b', 'SKIPPED')]).state, 'green');
  assert.equal(summarize([run('a', 'NEUTRAL')]).state, 'green');
  assert.equal(summarize([run('a', 'FAILURE'), run('b', null)]).state, 'pending');
  for (const bad of ['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED']) assert.equal(summarize([run('a', bad)]).state, 'red', bad);
  assert.equal(summarize([{ __typename: 'StatusContext', context: 'circle', state: 'ERROR', targetUrl: 'u' }]).state, 'red');
  assert.equal(summarize([{ __typename: 'StatusContext', context: 'circle', state: 'SUCCESS', targetUrl: 'u' }]).state, 'green');
  assert.equal(summarize([{ __typename: 'StatusContext', context: 'circle', state: 'PENDING', targetUrl: 'u' }]).state, 'pending');
  assert.deepEqual(summarize([run('a', 'FAILURE'), { __typename: 'StatusContext', context: 'circle', state: 'FAILURE', targetUrl: 'u' }]).failed, [{ name: 'a', url: URL7 }, { name: 'circle', url: 'u' }]);
});

test('readChecks: checks for another head are pending, and an unreadable PR is an error', () => withGh((g) => {
  g.checks('other', [run('a', 'SUCCESS')]);
  assert.equal(readChecks(g.dir, 'b', 'head1').state, 'pending');
  assert.equal(readChecks(g.dir, 'b', 'other').state, 'green');
  assert.match(g.args(), /pr view b --json headRefOid,statusCheckRollup/);
  g.set('checks.json', 'not json');
  assert.equal(readChecks(g.dir, 'b', 'other').state, 'error');
}));

test('hasPrWorkflow: only workflows triggered by a push or a pull request count', () => {
  assert.equal(hasPrWorkflow(tmp()), false);
  for (const on of ['on: push', 'on: [pull_request]', 'on:\n  pull_request_target:\n    types: [opened]']) assert.equal(hasPrWorkflow(workflow(on)), true, on);
  assert.equal(hasPrWorkflow(workflow('on: workflow_dispatch')), false);
  assert.equal(hasPrWorkflow(workflow('on: [unclosed')), true, 'an unreadable workflow cannot prove there is no CI');
});

test('readChecks: a green rollup is green only when every workflow run for the head has completed successfully', () => withGh((g) => {
  g.checks('h', [run('a', 'SUCCESS')]);
  g.set('runs.json', JSON.stringify([{ status: 'completed', conclusion: 'success' }, { status: 'in_progress', conclusion: '' }]));
  assert.equal(readChecks(g.dir, 'b', 'h').state, 'pending', 'a workflow still registering its jobs');
  assert.match(g.args(), /run list --commit h --json status,conclusion/);
  g.set('runs.json', JSON.stringify([{ status: 'completed', conclusion: 'success' }, { status: 'completed', conclusion: 'failure', name: 'ci', url: 'https://github.com/o/r/actions/runs/8' }]));
  const red = readChecks(g.dir, 'b', 'h');
  assert.equal(red.state, 'red'); assert.deepEqual(red.failed, [{ name: 'ci', url: 'https://github.com/o/r/actions/runs/8' }]);
  g.set('runs.json', JSON.stringify([{ status: 'completed', conclusion: 'success' }, { status: 'completed', conclusion: 'skipped' }]));
  assert.equal(readChecks(g.dir, 'b', 'h').state, 'green');
  g.set('runs.json', 'not json');
  assert.equal(readChecks(g.dir, 'b', 'h').state, 'error');
  g.checks('h', [run('a', 'FAILURE')]);
  const before = g.args();
  assert.equal(readChecks(g.dir, 'b', 'h').state, 'red');
  assert.doesNotMatch(g.args().slice(before.length), /run list/, 'runs are read only to confirm a green rollup');
}));

test('readChecks: a failed run list is an error', () => withGh((g) => {
  g.checks('h', [run('a', 'SUCCESS')]);
  put(g.dir, 'gh2', '#!/bin/bash\nif [ "$1 $2" = "run list" ]; then echo nope >&2; exit 1; fi\nexec ' + process.env.DAYLIGHT_GH + ' "$@"\n'); chmodSync(join(g.dir, 'gh2'), 0o755);
  const old = process.env.DAYLIGHT_GH; process.env.DAYLIGHT_GH = join(g.dir, 'gh2');
  try { const r = readChecks(g.dir, 'b', 'h'); assert.equal(r.state, 'error'); assert.match(r.detail, /nope/); } finally { process.env.DAYLIGHT_GH = old; }
}));

test('waitForChecks: green must be seen on two consecutive polls', () => withGh(async (g) => {
  g.checks('h', [run('a', 'SUCCESS')]);
  assert.equal((await waitForChecks(g.dir, 'b', 'h', ci())).state, 'green');
  assert.equal(g.args().split('\n').filter((l) => l.startsWith('pr view')).length, 2);
}));

test('pollSeconds: a real run never busy-polls; a stubbed gh may', () => {
  const old = process.env.DAYLIGHT_GH;
  try {
    delete process.env.DAYLIGHT_GH;
    assert.equal(pollSeconds({ ci: { poll_s: 0 } }), 1);
    assert.equal(pollSeconds({ ci: { poll_s: 15 } }), 15);
    process.env.DAYLIGHT_GH = '/x/gh';
    assert.equal(pollSeconds({ ci: { poll_s: 0 } }), 0);
  } finally { if (old === undefined) delete process.env.DAYLIGHT_GH; else process.env.DAYLIGHT_GH = old; }
});

test('hasPrWorkflow: a push trigger that cannot fire for the run branch does not count; paths filters do', () => {
  const no = ['on:\n  push:\n    branches: [main]', 'on:\n  push:\n    branches-ignore: ["daylight/**"]', 'on:\n  push:\n    tags: ["v*"]', 'on:\n  push:\n    branches: ["**", "!daylight/**"]', 'on:\n  push:\n    branches: ["daylight/*"]\n    tags-ignore: ["x"]\n  workflow_dispatch:'];
  // the last one: daylight/* matches daylight/run-x (no slash after the prefix), so it counts
  for (const on of no.slice(0, 4)) assert.equal(hasPrWorkflow(workflow(on)), false, on);
  const yes = ['on:\n  push:\n    branches: ["daylight/**"]', 'on:\n  push:\n    paths: ["src/**"]', 'on:\n  push:\n    branches: [main]\n  pull_request:', 'on:\n  push:\n    branches-ignore: [main]', 'on:\n  push:\n    branches: ["daylight/run-*"]', no[4]];
  for (const on of yes) assert.equal(hasPrWorkflow(workflow(on)), true, on);
  assert.equal(hasPrWorkflow(workflow('on:\n  push:\n    branches: [release]'), undefined, 'release'), true, 'the branch given is the one matched');
});

test('hasPrWorkflow with a commit: a workflow in the commit or in the working tree counts', () => {
  const { d, head } = repo();
  assert.equal(hasPrWorkflow(d, head), false);
  put(d, '.github/workflows/ci.yml', 'on: push\n');
  assert.equal(hasPrWorkflow(d, head), true, 'working tree only');
  sh(d, 'git add -A && ' + G + ' commit -qm ci');
  const withCi = sh(d, 'git rev-parse HEAD').stdout.trim();
  sh(d, 'git checkout -q ' + head);
  assert.equal(hasPrWorkflow(d), false);
  assert.equal(hasPrWorkflow(d, withCi), true, 'commit only');
  assert.equal(hasPrWorkflow(d, 'f'.repeat(40)), true, 'an unreadable commit cannot prove there is no CI');
});

test('waitForChecks: no checks is skipped without a workflow and missing with one, also one only in the head commit', () => withGh(async (g) => {
  const { d, head } = repo();
  g.checks(head, []);
  assert.equal((await waitForChecks(d, 'b', head, ci())).state, 'skipped');
  put(d, '.github/workflows/ci.yml', 'on: pull_request\n');
  assert.equal((await waitForChecks(d, 'b', head, ci())).state, 'missing');
  sh(d, 'git add -A && ' + G + ' commit -qm ci');
  const withCi = sh(d, 'git rev-parse HEAD').stdout.trim();
  sh(d, 'git checkout -q ' + head);
  g.checks(withCi, []);
  assert.equal((await waitForChecks(d, 'b', withCi, ci())).state, 'missing');
}));

test('waitForChecks: a failed read is retried, and three consecutive failures are an error', () => withGh(async (g) => {
  g.checks('h', [run('a', 'SUCCESS')]);
  g.set('fail', '1');
  assert.equal((await waitForChecks(g.dir, 'b', 'h', ci())).state, 'green');
  g.set('fail', '2');
  assert.equal((await waitForChecks(g.dir, 'b', 'h', ci())).state, 'green');
  g.set('fail', '3');
  const before = g.args().split('\n').length;
  assert.equal((await waitForChecks(g.dir, 'b', 'h', ci())).state, 'error');
  assert.equal(g.args().split('\n').length - before, 3);
}));

test('waitForChecks: a check still running at the deadline is a timeout; finished and unreadable results return at once', () => withGh(async (g) => {
  g.checks('h', [run('a', null)]);
  assert.equal((await waitForChecks(g.dir, 'b', 'h', ci({ timeout_s: 0 }))).state, 'timeout');
  g.checks('h', [run('a', 'SUCCESS')]);
  assert.equal((await waitForChecks(g.dir, 'b', 'h', ci())).state, 'green');
  g.checks('h', [run('a', 'FAILURE')]);
  assert.equal((await waitForChecks(g.dir, 'b', 'h', ci())).state, 'red');
  g.set('checks.json', 'not json');
  assert.equal((await waitForChecks(g.dir, 'b', 'h', ci())).state, 'error');
}));

test('failureLog: the trimmed failed log of each Actions run, name and URL for anything else', () => withGh((g) => {
  g.set('run.log', Array.from({ length: 400 }, (_, i) => 'line ' + (i + 1)).join('\n') + '\n');
  const out = failureLog(g.dir, [{ name: 'unit', url: URL7 }, { name: 'circle', url: 'https://circleci.com/x' }]);
  assert.match(out, /unit/); assert.match(out, /line 400/); assert.match(out, /^line 251$/m); assert.doesNotMatch(out, /^line 250$/m);
  assert.match(out, /circle.*https:\/\/circleci\.com\/x/);
  assert.equal(g.args().trim(), 'run view 7 --log-failed');
  g.set('run.log', 'x'.repeat(20000));
  assert.ok(failureLog(g.dir, [{ name: 'unit', url: URL7 }]).length < 8200);
}));

function approved() {
  const d = tmp();
  put(d, 'daylight.yaml', MIN_YAML + 'wiki:\n  enabled: false\n'); put(d, '.gitignore', '.daylight/\n'); put(d, 'a.txt', 'a');
  sh(d, 'git init -q -b main && git add -A && ' + G + ' commit -qm A && git checkout -qb daylight/run-x');
  put(d, 'b.txt', 'b'); sh(d, 'git add -A && ' + G + ' commit -qm B');
  const head = sh(d, 'git rev-parse HEAD').stdout.trim();
  assert.equal(cli(['gate', 'decide', 'pr', '--decision', 'approve', '--source', 'human', '--head', head], { cwd: d, env: { DAYLIGHT_RUN: 'x' } }).code, 0);
  return { d, head };
}
const merge = (d: string) => mergePr(d, resolveConfig(d), { branch: 'daylight/run-x', tier: 'high' }) as Promise<any>;

test('remote mergePr refuses a head whose checks are not green', () => withGh(async (g) => {
  const { d, head } = approved();
  for (const [rollup, state] of [[[run('a', 'FAILURE')], 'red'], [[run('a', null)], 'pending']] as const) {
    g.checks(head, [...rollup]);
    assert.match((await merge(d)).error, new RegExp('^merge refused: checks are ' + state + ' for ' + head.slice(0, 7) + ': '));
  }
  g.checks(head, [run('unit', 'FAILURE')]);
  assert.match((await merge(d)).error, /: failed: unit$/);
  g.set('checks.json', 'not json');
  assert.match((await merge(d)).error, /checks are error .*gh did not print JSON/);
  put(d, '.github/workflows/ci.yml', 'on: pull_request\n'); g.checks(head, []);
  assert.match((await merge(d)).error, /checks are none/);
  assert.doesNotMatch(g.args(), /pr merge/);
}));

test('remote mergePr refuses a green rollup while a workflow run for the head is unfinished', () => withGh(async (g) => {
  const { d, head } = approved();
  g.checks(head, [run('a', 'SUCCESS')]); g.set('runs.json', JSON.stringify([{ status: 'queued', conclusion: '' }]));
  assert.match((await merge(d)).error ?? '', /merge refused: checks are pending/);
  assert.doesNotMatch(g.args(), /pr merge/);
}));

test('remote mergePr merges on green checks, and on no checks when the repo has no CI', () => withGh(async (g) => {
  const { d, head } = approved();
  for (const rollup of [[run('a', 'SUCCESS')], []]) {
    g.checks(head, rollup);
    const r = await merge(d);
    assert.equal(r.error, undefined, r.error);
  }
  assert.equal(g.args().match(/pr merge/g)?.length, 2);
  assert.equal(g.args().split('\n').filter((l) => l.startsWith('pr merge ') && l.includes('--match-head-commit ' + head)).length, 2, 'the merge is pinned to the checked commit');
}));

test('remote mergePr from the base branch refuses when only the PR head has a workflow and no checks ran', () => withGh(async (g) => {
  const { d } = approved();
  put(d, '.github/workflows/ci.yml', 'on: pull_request\n');
  sh(d, 'git add -A && ' + G + ' commit -qm ci');
  const head = sh(d, 'git rev-parse HEAD').stdout.trim();
  assert.equal(cli(['gate', 'decide', 'pr', '--decision', 'approve', '--source', 'human', '--head', head], { cwd: d, env: { DAYLIGHT_RUN: 'x' } }).code, 0);
  sh(d, 'git checkout -q main');
  assert.equal(existsSync(join(d, '.github')), false);
  g.checks(head, []);
  assert.match((await merge(d)).error ?? '', /merge refused: checks are none/);
  assert.doesNotMatch(g.args(), /pr merge/);
}));

test('remote createPr updates a PR that is already open instead of creating a second one', () => withGh((g) => {
  const { d } = approved();
  const env = { DAYLIGHT_RUN: 'x', ...g.env };
  put(d, '.daylight/trace.json', JSON.stringify({ rows: [{ ac: 'AC-1', tests: ['AC-1 one'], result: 'PASS' }] }));
  for (const [kind, data] of [['sensor', { name: 'tests', ok: true }], ['verdict', { role: 'evaluator', verdict: 'pass' }]] as const) cli(['audit', 'emit', '--kind', kind, '--data', JSON.stringify(data)], { cwd: d, env });
  for (const k of ['code-review', 'security-review']) put(d, '.daylight/reviews/' + k + '.txt', 'No findings.');
  const create = () => cli(['pr', 'create', '--branch', 'daylight/run-x', '--base', 'main', '--title', 'T', '--no-push'], { cwd: d, env });
  g.set('state.json', JSON.stringify({ state: 'OPEN', url: 'https://github.com/o/r/pull/3' }));
  const open = create();
  assert.equal(open.code, 0, open.err);
  assert.equal(JSON.parse(open.out).url, 'https://github.com/o/r/pull/3');
  assert.match(g.args(), /pr view daylight\/run-x --json state,url/);
  assert.match(g.args(), /pr edit daylight\/run-x --body-file/);
  assert.doesNotMatch(g.args(), /pr create/);
  g.set('state.json', JSON.stringify({ state: 'MERGED', url: 'https://github.com/o/r/pull/3' }));
  assert.equal(create().code, 0);
  assert.match(g.args(), /pr create/);
}));

test('ci config: defaults and schema bounds', () => {
  assert.deepEqual(resolveConfig(tmp()).ci, { max_rounds: 2, timeout_s: 1800, appear_s: 120, poll_s: 15 });
  const base = { gates: {}, deploy: { target: 'local' } };
  assert.deepEqual(validate({ ...base, ci: { max_rounds: 1, timeout_s: 0, appear_s: 0, poll_s: 0 } }), []);
  for (const bad of [{ max_rounds: 0 }, { timeout_s: -1 }, { appear_s: -1 }, { poll_s: -1 }, { other: 1 }]) assert.notDeepEqual(validate({ ...base, ci: bad }), [], JSON.stringify(bad));
});
