import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { cli, tmp, put, events, MIN_YAML } from './helpers.ts';
import { autofixTargets, changedFiles, runAutofix } from '../src/autofix.ts';
import { resolveConfig } from '../src/config.ts';
import { readEvents } from '../src/lib/events.ts';

const sh = (d: string, c: string) => spawnSync('bash', ['-c', c], { cwd: d, encoding: 'utf8' });
const commit = (d: string, m = 'init') => sh(d, 'git add -A && git -c user.name=t -c user.email=t@t commit -qm ' + m);
const repo = (files: Record<string, string>) => {
  const d = tmp(); sh(d, 'git init -q -b main');
  for (const [f, c] of Object.entries(files)) put(d, f, c);
  commit(d); return d;
};
const read = (d: string, f: string) => readFileSync(join(d, f), 'utf8');
const tool = (body: string) => { const s = put(tmp(), 'tool.sh', '#!/bin/bash\n' + body + '\n'); chmodSync(s, 0o755); return s; };

test('autofix: changedFiles lists committed, staged, unstaged and untracked files, never deleted ones', () => {
  const d = repo({ 'a.py': '1', 'b.py': '1', 'gone.py': '1', 'same.py': '1' });
  const base = sh(d, 'git rev-parse HEAD').stdout.trim();
  put(d, 'committed.py', '1'); commit(d, 'more');
  put(d, 'a.py', '2'); sh(d, 'git add a.py'); put(d, 'b.py', '2'); put(d, "new file's.py", '1'); rmSync(join(d, 'gone.py'));
  assert.deepEqual(changedFiles(d, base).sort(), ['a.py', 'b.py', 'committed.py', "new file's.py"]);
});

test('autofix: targets drop protected and out-of-scope files, keep tests, and drop property files from attempt 2', () => {
  const changed = ['src/a.ts', 'src/tsconfig.json', 'other/b.ts', 'tests/a.test.ts', 'tests/properties/p.test.ts'];
  const o = { editable: ['src/'], protectedGlobs: ['**/tsconfig*.json'], propertyGlobs: ['tests/properties/**'] };
  assert.deepEqual(autofixTargets(changed, { ...o, attempt: 1 }), ['src/a.ts', 'tests/a.test.ts', 'tests/properties/p.test.ts']);
  assert.deepEqual(autofixTargets(changed, { ...o, attempt: 2 }), ['src/a.ts', 'tests/a.test.ts']);
});

test('autofix: a tool that writes outside its targets is reverted to the pre-autofix bytes', () => {
  const d = repo({ 'src/a.py': 'a\n', 'other.txt': 'committed\n', 'doomed.txt': 'keep\n', 'forced.log': 'tracked\n', '.gitignore': '' });
  put(d, '.gitignore', '*.log\n'); put(d, 'other.txt', 'uncommitted work\n'); put(d, 'untracked.txt', 'mine\n');
  const s = tool('echo fixed > "$1"; echo clobber > other.txt; echo clobber > untracked.txt; echo clobber > forced.log; rm doomed.txt; echo x > stray.txt');
  const file = join(tmp(), 'audit.jsonl');
  const r = runAutofix(d, ['src/a.py'], [{ glob: '**/*.py', cmd: s + ' {files}' }], {}, { file });
  assert.deepEqual(r.changed, ['src/a.py']);
  assert.deepEqual(r.reverted.sort(), ['doomed.txt', 'forced.log', 'other.txt', 'stray.txt', 'untracked.txt']);
  assert.deepEqual(r.failed, []);
  assert.equal(read(d, 'src/a.py'), 'fixed\n');
  assert.equal(read(d, 'other.txt'), 'uncommitted work\n'); assert.equal(read(d, 'untracked.txt'), 'mine\n');
  assert.equal(read(d, 'forced.log'), 'tracked\n'); assert.equal(read(d, 'doomed.txt'), 'keep\n');
  assert.equal(existsSync(join(d, 'stray.txt')), false);
  assert.equal(sh(d, 'git diff --cached --name-only').stdout, '', 'the real index is untouched');
  const ev = readEvents(file).filter((e) => e.kind === 'x_autofix');
  assert.equal(ev.length, 1); assert.deepEqual(ev[0].changed, ['src/a.py']);
});

test('autofix: a failing command is reported, not thrown, and an entry with no matching file is skipped', () => {
  const d = repo({ 'a.py': '1' });
  const mark = join(tmp(), 'ran');
  const r = runAutofix(d, ['a.py'], [{ glob: '**/*.py', cmd: 'exit 1 # {files}' }, { glob: '**/*.rs', cmd: 'touch ' + mark + ' {files}' }], {});
  assert.deepEqual(r.failed, ['exit 1 # {files}']);
  assert.equal(existsSync(mark), false);
});

test('autofix: a file name with a space and an apostrophe reaches the command as one argument; symlinks are never passed', () => {
  const name = "it's a file.py", d = repo({ [name]: '1' }), out = join(tmp(), 'args');
  const outside = put(tmp(), 'outside.py', 'safe'); symlinkSync(outside, join(d, 'link.py'));
  runAutofix(d, [name, 'link.py'], [{ glob: '**/*.py', cmd: tool('printf "%s\\n" "$#" "$@" > ' + out) + ' {files}' }], {});
  assert.equal(readFileSync(out, 'utf8'), '1\n' + name + '\n');
});

test('autofix: no entries changes nothing and writes no audit event', () => {
  const d = repo({ 'a.py': '1' }), file = join(tmp(), 'audit.jsonl');
  assert.deepEqual(runAutofix(d, ['a.py'], [], {}, { file }), { changed: [], reverted: [], failed: [] });
  assert.equal(existsSync(file), false); assert.equal(existsSync(join(d, '.daylight')), false);
  assert.equal(sh(d, 'git status --porcelain').stdout, '');
});

test('autofix: config defaults to no entries and an entry needs both glob and cmd', () => {
  const d = tmp(); put(d, 'daylight.yaml', MIN_YAML);
  assert.deepEqual(resolveConfig(d).sensors.autofix, []);
  put(d, 'daylight.yaml', MIN_YAML + 'sensors:\n  autofix: [{ glob: "**/*.py" }]\n');
  assert.throws(() => resolveConfig(d), /cmd/);
});

test('autofix: runTask applies it before the sensors, so a fixable lint marker passes on attempt 1', () => {
  const fix = tool('for f in "$@"; do sed -i.bak "s/TODO_FORMAT//" "$f" && rm "$f.bak"; done');
  const d = repo({ 'README.md': 'x', 'daylight.yaml': MIN_YAML + 'retries:\n  task: 1\nsensors:\n  required: [tests, lint]\n  commands:\n    tests: "test -f src/impl.ts"\n    lint: "! grep -r TODO_FORMAT src"\n  autofix:\n    - { glob: "src/**", cmd: "' + fix + ' {files}" }\n' });
  put(d, 'plan.json', JSON.stringify({ tasks: [{ id: 't1', title: 't', acs: ['AC-1'], paths: ['src/'], deps: [] }] }));
  put(d, 'spec.md', '- **AC-1** returns 1.\n');
  const claude = tool('if [[ "$*" == *daylight:evaluator* ]]; then echo \'{"result":"{\\"verdict\\":\\"pass\\",\\"criteria\\":[]}"}\'; else mkdir -p src tests; echo "x TODO_FORMAT" > src/impl.ts; echo "// AC-1 returns 1" > tests/a.test.ts; echo \'{"result":"done"}\'; fi');
  const r = cli(['inner', 'run', '--plan', join(d, 'plan.json'), '--spec', join(d, 'spec.md')], { cwd: d, env: { DAYLIGHT_CLAUDE: claude, DAYLIGHT_RUN: 'r1', DAYLIGHT_AUDIT_ROOT: undefined } });
  assert.equal(JSON.parse(r.out).t1, 'passed', r.err + r.out);
  const ev = events(d);
  assert.equal(ev.find((e) => e.kind === 'x_task_end').attempts, 1);
  const a = ev.find((e) => e.kind === 'x_autofix'); assert.equal(a.task, 't1'); assert.equal(a.attempt, 1); assert.deepEqual(a.changed, ['src/impl.ts']);
  assert.equal(sh(d, 'git show daylight/t1:src/impl.ts').stdout, 'x \n', 'the fixed file is what gets committed');
});

test('autofix: a crash inside autofix escalates the task as a harness failure instead of crashing the run', () => {
  const fix = tool('chmod 000 "$@"'); // git cannot read the file back, so the post-fix snapshot fails and runAutofix throws
  const d = repo({ 'README.md': 'x', 'daylight.yaml': MIN_YAML + 'retries:\n  task: 2\nsensors:\n  required: [tests]\n  commands:\n    tests: "true"\n  autofix:\n    - { glob: "src/**", cmd: "' + fix + ' {files}" }\n' });
  put(d, 'plan.json', JSON.stringify({ tasks: [{ id: 't1', title: 't', acs: ['AC-1'], paths: ['src/'], deps: [] }] }));
  put(d, 'spec.md', '- **AC-1** returns 1.\n');
  const claude = tool('mkdir -p src tests; echo "x" > src/impl.ts; echo "// AC-1 returns 1" > tests/a.test.ts; echo \'{"result":"done"}\'');
  try {
    const r = cli(['inner', 'run', '--plan', join(d, 'plan.json'), '--spec', join(d, 'spec.md')], { cwd: d, env: { DAYLIGHT_CLAUDE: claude, DAYLIGHT_RUN: 'r1', DAYLIGHT_AUDIT_ROOT: undefined } });
    assert.equal(JSON.parse(r.out).t1, 'escalated', r.err + r.out);
    const ev = events(d), esc = ev.find((e) => e.kind === 'x_escalation');
    assert.equal(esc.failure_class, 'harness'); assert.match(esc.detail, /autofix/);
    assert.equal(ev.filter((e) => e.kind === 'x_dispatch' && e.role === 'generator').length, 1, 'not retried: another attempt would crash the same way');
    assert.match(sh(d, 'git log --format=%s daylight/t1').stdout, /t1 attempt 1/, 'the generator\'s work is committed');
  } finally { sh(d, 'chmod -R u+rw .'); }
});

const proposed = (files: Record<string, string>) => {
  const d = repo(files); const r = cli(['ingest'], { cwd: d, env: { DAYLIGHT_RUN: 'r1' } });
  assert.equal(r.code, 0, r.err + r.out);
  return parse(read(d, '.daylight/ingest/daylight.proposed.yaml')).sensors.autofix;
};
const PY = { 'src/app.py': 'x = 1\n' };

test('autofix: ingest proposes ruff fix then format only when ruff is configured', () => {
  const both = (pre: string) => ['check --fix', 'format'].map((c) => ({ glob: '**/*.py', cmd: pre + 'ruff ' + c + ' {files}' }));
  assert.deepEqual(proposed({ ...PY, 'pyproject.toml': '[tool.ruff]\n', 'uv.lock': '' }), both('uv run '));
  assert.deepEqual(proposed({ ...PY, 'ruff.toml': '' }), both(''));
  assert.equal(proposed({ ...PY, 'pyproject.toml': '[project]\nname = "x"\n' }), undefined);
});

test('autofix: ingest proposes eslint and prettier per extension, only for configured tools', () => {
  const per = (cmd: string) => ['ts', 'tsx', 'js', 'jsx'].map((x) => ({ glob: '**/*.' + x, cmd: 'npx ' + cmd + ' {files}' }));
  const ts = { 'src/a.ts': 'export {};\n', 'src/b.ts': 'export {};\n', 'package.json': '{}' }; // two .ts files keep TypeScript primary over the .js config
  assert.deepEqual(proposed({ ...ts, 'eslint.config.js': '', '.prettierrc': '{}' }), [...per('eslint --fix'), ...per('prettier --write')]);
  assert.deepEqual(proposed({ ...ts, 'package.json': '{"devDependencies":{"prettier":"^3"}}' }), per('prettier --write'));
  assert.equal(proposed(ts), undefined);
});

test('autofix: ingest proposes rustfmt with the Cargo.toml edition, else 2021', () => {
  const rs = (toml: string) => proposed({ 'src/lib.rs': '', 'Cargo.toml': toml });
  const e = (y: string) => [{ glob: '**/*.rs', cmd: 'rustfmt --edition ' + y + ' {files}' }];
  assert.deepEqual(rs('[package]\nedition = "2024"\n'), e('2024'));
  assert.deepEqual(rs('[package]\nname = "x"\n'), e('2021'));
});
