import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmp, put, events, MIN_YAML } from './helpers.ts';
import { runInner } from '../src/loop.ts';
import { runCmd } from '../src/sensors.ts';
import { isTestCommand } from '../src/lib/testcmd.ts';
import { summarize } from '../src/pipeline.ts';
import { resolveConfig } from '../src/config.ts';
import { append, auditFile } from '../src/lib/events.ts';

const sh = (d: string, c: string) => spawnSync('bash', ['-c', c], { cwd: d, encoding: 'utf8' });
function repo(genJson: string) {
  const d = tmp();
  put(d, 'daylight.yaml', MIN_YAML + 'retries:\n  task: 1\n');
  put(d, 'README.md', 'x');
  sh(d, 'git init -q -b main && git add -A && git -c user.name=t -c user.email=t@t commit -qm init');
  const stub = put(d, '../stub-' + Math.random().toString(36).slice(2), '#!/bin/bash\nif [[ "$*" == *daylight:evaluator* ]]; then echo \'{"result":"{\\"verdict\\":\\"pass\\",\\"criteria\\":[],\\"feedback\\":\\"\\"}","usage":{"input_tokens":1,"output_tokens":1},"total_cost_usd":0.01}\'; else mkdir -p src; echo x > "src/g-$$.txt"; echo \'' + genJson + '\'; fi\n');
  chmodSync(stub, 0o755);
  return { d, stub };
}
async function inner(d: string, stub: string, phase?: string) {
  const env = { DAYLIGHT_CLAUDE: process.env.DAYLIGHT_CLAUDE, DAYLIGHT_RUN: process.env.DAYLIGHT_RUN };
  process.env.DAYLIGHT_CLAUDE = stub; process.env.DAYLIGHT_RUN = 'r1';
  try {
    const t = { id: 't1', title: 't', acs: ['AC-1'], paths: ['src/'], deps: [], size: 'medium' as const, tdd: false };
    return await runInner(d, [t], resolveConfig(d), phase ? { phase } : {});
  } finally { for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

test('fix-round usage is attributed to phase fix', async () => {
  const { d, stub } = repo('{"result":"done","usage":{"input_tokens":1,"output_tokens":1},"total_cost_usd":0.01}');
  await inner(d, stub, 'fix');
  const us = events(d).filter((e) => e.kind === 'x_usage');
  assert.ok(us.length >= 2);
  assert.ok(us.every((e) => e.phase === 'fix'), JSON.stringify(us.map((e) => e.phase)));
});

test('a CLI result without usage is recorded as unmetered', async () => {
  const { d, stub } = repo('{"result":"done"}');
  await inner(d, stub);
  const gen = events(d).filter((e) => e.kind === 'x_usage' && e.role === 'generator');
  assert.equal(gen.length, 1); assert.equal(gen[0].unmetered, true);
  assert.equal(summarize(join(d, '.daylight/audit/r1.jsonl')).totals.unmetered_calls, 1);
});

test('runCmd emits x_cmd with label and seconds', () => {
  const d = tmp(); const old = process.env.DAYLIGHT_RUN; process.env.DAYLIGHT_RUN = 'r1';
  try { runCmd('tests', 'true', d); } finally { if (old === undefined) delete process.env.DAYLIGHT_RUN; else process.env.DAYLIGHT_RUN = old; }
  const xs = events(d).filter((e) => e.kind === 'x_cmd');
  assert.equal(xs.length, 1); assert.equal(xs[0].label, 'tests'); assert.equal(xs[0].cached, false); assert.equal(typeof xs[0].seconds, 'number');
});

test('isTestCommand recognises test runners only', () => {
  for (const c of ['uv run pytest -q tests/x.py', 'node --test tests/', 'npm test', 'npm run test', 'cargo test', 'go test ./...']) assert.equal(isTestCommand(c), true, c);
  for (const c of ['ls tests', 'git diff', 'cat pytest.ini']) assert.equal(isTestCommand(c), false, c);
});

test('summarize counts generator suite runs from tool_pre Bash events', () => {
  const d = tmp(); const f = auditFile(d, 'r1');
  for (const cmd of ['uv run pytest -q', 'uv run pytest tests/a.py', 'ls']) append(f, { kind: 'tool_pre', tool: 'Bash', summary: { input: JSON.stringify({ command: cmd }) } }, 'r1');
  append(f, { kind: 'tool_pre', tool: 'Bash', summary: { input: '{"command":"pytest -q ' + 'x'.repeat(2100).slice(0, 1980) + '…[+200]' } }, 'r1'); // capped, unparseable JSON
  append(f, { kind: 'x_cmd', label: 'tests', seconds: 2, cached: false }, 'r1');
  append(f, { kind: 'x_cmd', label: 'sensors', seconds: 0, cached: true }, 'r1');
  const t = summarize(f).totals;
  assert.equal(t.suite_runs.generator, 3); assert.equal(t.suite_runs.harness, 1); assert.equal(t.suite_runs.harness_seconds, 2); assert.equal(t.cache_hits, 1);
});
