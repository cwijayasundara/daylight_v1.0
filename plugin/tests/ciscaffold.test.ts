import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { loadConfig, resolveConfig } from '../src/config.ts';
import { scopeViolations } from '../src/contract.ts';
import { protectedHit } from '../src/guard.ts';
import { ciWorkflow, initRepo } from '../src/init.ts';
import { hasPrWorkflow } from '../src/ci.ts';
import { cli, tmp, put, MIN_YAML } from './helpers.ts';

const WF = '.github/workflows/daylight-ci.yml';
function stubGh(body: string) {
  const dir = tmp(), p = put(dir, 'gh', '#!/bin/sh\necho "$@" >> "' + dir + '/args"\n' + body + '\n');
  chmodSync(p, 0o755);
  return { p, args: () => (existsSync(join(dir, 'args')) ? readFileSync(join(dir, 'args'), 'utf8') : '') };
}
async function init(d: string, o: Parameters<typeof initRepo>[2] = {}) {
  const old = process.env.DAYLIGHT_GH; process.env.DAYLIGHT_GH = stubGh('exit 0').p;
  try { return await initRepo(d, resolveConfig(d), o); } finally { if (old === undefined) delete process.env.DAYLIGHT_GH; else process.env.DAYLIGHT_GH = old; }
}
const repo = (origin?: string) => {
  const d = tmp();
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: d });
  if (origin) spawnSync('git', ['remote', 'add', 'origin', origin], { cwd: d });
  return d;
};
const runs = (yml: string): string[] => Object.values<any>(parse(yml).jobs).flatMap((j) => j.steps.flatMap((s: any) => s.run ?? []));
const uses = (yml: string): any[] => Object.values<any>(parse(yml).jobs).flatMap((j) => j.steps.filter((s: any) => s.uses));

test('workflows stay protected when daylight.yaml replaces protected_paths', () => {
  const d = tmp(), file = put(d, 'daylight.yaml', MIN_YAML + 'guard: { protected_paths: [x] }\n');
  for (const cfg of [resolveConfig(d), resolveConfig(d, { config: file }), loadConfig(file).config]) {
    const globs: string[] = cfg.guard.protected_paths;
    assert.ok(globs.includes('x'));
    assert.equal(scopeViolations(['.github/workflows/ci.yml'], { id: 't', paths: ['**'] }, globs).length, 1);
  }
  const write = { tool_name: 'Write', agent_type: 'generator', tool_input: { file_path: join(d, '.github/workflows/ci.yml') } };
  assert.equal(protectedHit(write, d), '.github/workflows/ci.yml');
});
test('workflows are protected with no daylight.yaml, listed once', () => {
  assert.equal(resolveConfig(tmp()).guard.protected_paths.filter((g: string) => g === '.github/workflows/**').length, 1);
});

test('ciWorkflow runs on pull requests, one step per configured command', () => {
  const yml = ciWorkflow('python', { tests: 'uv run pytest -v', lint: 'uv run ruff check .' });
  assert.ok('pull_request' in parse(yml).on);
  assert.deepEqual(runs(yml), ['uv sync', 'uv run pytest -v', 'uv run ruff check .']);
  assert.doesNotMatch(yml, /typecheck/);
  assert.ok(uses(yml).some((s) => s.uses === 'astral-sh/setup-uv@v5'));
});
test('ciWorkflow sets up node 24 and installs with npm ci only when there is a lockfile', () => {
  const yml = ciWorkflow('ts', { tests: 'npm test', typecheck: 'npx tsc --noEmit', test_files: 'node --test {files}' });
  const node = uses(yml).find((s) => s.uses === 'actions/setup-node@v4');
  assert.equal(String(node.with['node-version']), '24');
  const [install, ...checks] = runs(yml);
  assert.deepEqual(checks, ['npm test', 'npx tsc --noEmit']);
  for (const [lock, want] of [[true, 'ci'], [false, 'install']] as const) {
    const d = tmp(); if (lock) put(d, 'package-lock.json', '{}');
    assert.equal(spawnSync('sh', ['-c', 'npm() { echo "$1"; }\n' + install], { cwd: d, encoding: 'utf8' }).stdout.trim(), want);
  }
});
test('ciWorkflow sets up the rust toolchain with clippy and rustfmt', () => {
  const rust = uses(ciWorkflow('rust', { tests: 'cargo test' })).find((s) => s.uses === 'dtolnay/rust-toolchain@stable');
  assert.equal(rust.with.components, 'clippy, rustfmt');
});

test('init --github writes a workflow that runs the configured commands', async () => {
  const d = repo();
  const r = await init(d, { stack: 'python', github: true });
  assert.deepEqual(runs(readFileSync(join(d, WF), 'utf8')), ['uv sync', 'uv run pytest -v']);
  assert.ok(r.created.includes(WF));
  assert.ok(hasPrWorkflow(d));
});
test('init writes a workflow when origin is on github.com', async () => {
  const d = repo('git@github.com:o/r.git');
  await init(d);
  assert.ok(existsSync(join(d, WF)));
});
test('init writes nothing next to an existing workflow', async () => {
  const d = repo();
  put(d, '.github/workflows/release.yaml', 'on: workflow_dispatch\n');
  await init(d, { github: true });
  assert.deepEqual(readdirSync(join(d, '.github/workflows')), ['release.yaml']);
});
test('init writes no workflow without --github or a GitHub origin', async () => {
  for (const d of [repo(), repo('https://gitlab.com/o/r.git')]) {
    await init(d);
    assert.ok(!existsSync(join(d, '.github')));
  }
});
test('init writes no workflow that would check nothing', async () => {
  const d = repo();
  put(d, 'daylight.yaml', MIN_YAML);
  const r = await init(d, { github: true });
  assert.ok(!existsSync(join(d, WF)));
  assert.ok(r.created.some((c) => /ci workflow skipped/.test(c)), r.created.join('; '));
});

/** A repo with the given files, initialised with --github: the skip lines and whether a workflow was written. */
async function scaffold(files: Record<string, string>, o: Parameters<typeof initRepo>[2] = {}) {
  const d = repo();
  for (const [name, text] of Object.entries(files)) put(d, name, text);
  const r = await init(d, { ...o, github: true });
  return { wrote: existsSync(join(d, WF)), skipped: r.created.filter((c) => c.startsWith('ci workflow skipped: ')).join('; ') };
}
const yaml = (tests: string) => MIN_YAML + 'sensors:\n  commands: { tests: "' + tests + '" }\n';
const PY = { 'app.py': 'x = 1\n' };

test('init writes no workflow for python projects that are not managed by uv', async () => {
  for (const [files, why] of [
    [{ ...PY, 'requirements.txt': 'pytest\n' }, /uv run/],
    [{ ...PY, 'poetry.lock': '', 'pyproject.toml': '[project]\nname = "a"\n' }, /uv run/],
    [{ ...PY, 'daylight.yaml': yaml('poetry run pytest') }, /uv run/],
    [{ ...PY, 'daylight.yaml': yaml('uv run pytest'), 'requirements.txt': 'pytest\n' }, /requirements\.txt/],
    [{ ...PY, 'daylight.yaml': yaml('uv run pytest'), 'poetry.lock': '' }, /poetry\.lock/],
  ] as const) {
    const r = await scaffold(files);
    assert.equal(r.wrote, false, JSON.stringify(files));
    assert.match(r.skipped, why);
  }
});
test('init keeps the uv workflow for uv repos, also next to a requirements.txt export', async () => {
  const r = await scaffold({ ...PY, 'uv.lock': '', 'pyproject.toml': '[project]\nname = "a"\n', 'requirements.txt': 'pytest\n' });
  assert.deepEqual(r, { wrote: true, skipped: '' });
});
test('init writes no Node workflow for a stack it does not know', async () => {
  for (const [files, o] of [[{ 'main.go': 'package main\n' }, {}], [{}, { stack: 'go' }]] as const) {
    const r = await scaffold(files, o);
    assert.equal(r.wrote, false, JSON.stringify([files, o]));
    assert.match(r.skipped, /unknown stack go/);
  }
});
test('init treats a JavaScript repo as a Node project', async () => {
  const r = await scaffold({ 'index.js': '', 'daylight.yaml': yaml('npm test') });
  assert.deepEqual(r, { wrote: true, skipped: '' });
});

const SCOPES = (list: string) => 'echo "github.com"; echo "  - Token scopes: ' + list + '"';
function doctor(body: string, json = true) {
  const gh = stubGh(body);
  const r = cli(['doctor', ...(json ? ['--json'] : [])], { cwd: tmp(), env: { DAYLIGHT_GH: gh.p } });
  assert.equal(r.code, 0, r.err);
  return { out: r.out, scope: json ? JSON.parse(r.out).workflowScope : undefined, args: gh.args() };
}
test('doctor reads the workflow scope from the active gh account', () => {
  const missing = doctor(SCOPES("'repo'"));
  assert.equal(missing.scope, false);
  assert.equal(missing.args.trim(), 'auth status --active');
  assert.equal(doctor(SCOPES("'repo', 'workflow'")).scope, true);
  assert.equal(doctor('(' + SCOPES("'repo', 'workflow'") + ') >&2').scope, true); // older gh prints to stderr
});
test('doctor reports an unknown workflow scope when gh fails or lists no scopes', () => {
  assert.equal(doctor('exit 1').scope, null);
  assert.equal(doctor('echo "github.com"').scope, null);
});
test('doctor tells the user how to add a missing workflow scope', () => {
  assert.match(doctor(SCOPES("'repo'"), false).out, /gh auth refresh -s workflow/);
  assert.doesNotMatch(doctor(SCOPES("'repo', 'workflow'"), false).out, /workflow/);
});
