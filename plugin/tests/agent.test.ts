import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cli, tmp, put, events, PLUGIN, MIN_YAML } from './helpers.ts';
import { resolveConfig } from '../src/config.ts';
import { agentArgs, agentFailure, ROLE_TOOLS, type Role } from '../src/agent.ts';

const cfg = resolveConfig(tmp());
test('every role is isolated and budgeted', () => {
  for (const role of Object.keys(ROLE_TOOLS) as Role[]) {
    const a = agentArgs(role, 'P', cfg);
    assert.deepEqual(a.slice(0, 2), ['-p', 'P']);
    assert.equal(a[a.indexOf('--setting-sources') + 1], 'project,local');
    for (const flag of ['--strict-mcp-config', '--plugin-dir', '--tools', '--allowedTools', '--max-budget-usd']) assert.ok(a.includes(flag), role + ' ' + flag);
    assert.equal(a[a.indexOf('--tools') + 1], ROLE_TOOLS[role]);
    assert.equal(a[a.indexOf('--allowedTools') + 1], ROLE_TOOLS[role]);
    assert.equal(a[a.indexOf('--output-format') + 1], 'json');
  }
});
test('roles carry the specified tools and default budgets', () => {
  const read = 'Read,Grep,Glob';
  assert.deepEqual(ROLE_TOOLS, {
    generator: 'Read,Write,Edit,Bash,Grep,Glob', design: 'Read,Write,Edit,Glob,Grep,Bash,WebFetch,WebSearch', plan: 'Read,Write,Edit,Glob,Grep,Bash',
    evaluator: read, judge: read, approver: read, dream: read, gate: 'Read', wiki: 'Read', review: 'Read,Grep,Glob,Bash,Agent,Skill',
  });
  assert.equal(cfg.agents.inherit_user_settings, false);
  assert.deepEqual(cfg.agents.max_budget_usd, { generator: 5, evaluator: 3, judge: 3, design: 8, plan: 2, approver: 3, gate: 3, review: 6, wiki: 1, dream: 5 });
});
test('model, effort and agent are passed only when given', () => {
  const bare = agentArgs('review', 'P', cfg);
  for (const flag of ['--model', '--effort', '--agent']) assert.ok(!bare.includes(flag), flag);
  const a = agentArgs('generator', 'P', cfg, { model: 'm', effort: 'low', agent: 'daylight:generator' });
  assert.match(a.join(' '), /--agent daylight:generator --model m --effort low/);
});
test('daylight.yaml can override one budget and the escape hatch', () => {
  const d = tmp(); put(d, 'daylight.yaml', MIN_YAML + 'agents:\n  inherit_user_settings: true\n  max_budget_usd: { review: 9 }\n');
  const c = resolveConfig(d);
  assert.equal(c.agents.inherit_user_settings, true);
  assert.equal(c.agents.max_budget_usd.review, 9);
  assert.equal(c.agents.max_budget_usd.generator, 5);
});
test('inherit_user_settings drops only the isolation flags', () => {
  const a = agentArgs('judge', 'P', { ...cfg, agents: { ...cfg.agents, inherit_user_settings: true } });
  assert.ok(!a.includes('--setting-sources') && !a.includes('--strict-mcp-config') && a.includes('--tools'));
});
test('agentFailure', () => {
  assert.equal(agentFailure({ code: 0, stdout: '{"result":"ok"}' }), null);
  assert.equal(agentFailure({ code: 1, stdout: '' })?.kind, 'error');
  assert.equal(agentFailure({ code: 0, stdout: '{"is_error":true,"subtype":"error_during_execution"}' })?.kind, 'error');
  assert.equal(agentFailure({ code: 1, stdout: '{"is_error":true,"subtype":"error_max_budget_usd"}' })?.kind, 'budget');
});
test('no module builds its own claude arguments', () => {
  for (const f of readdirSync(join(PLUGIN, 'src')).filter((n) => n.endsWith('.ts') && n !== 'agent.ts'))
    assert.doesNotMatch(readFileSync(join(PLUGIN, 'src', f), 'utf8'), /\[\s*'-p'/, f);
});

const OVER = `echo '{"is_error":true,"subtype":"error_max_budget_usd","errors":["Reached maximum budget ($5)"],"total_cost_usd":5}'; exit 1`;
const WORK = `mkdir -p src; echo x > src/gen.txt; echo '{"result":"done"}'`;
function runStubbed(generator: string, evaluator: string) {
  const d = tmp();
  put(d, 'daylight.yaml', MIN_YAML + 'retries:\n  task: 2\n');
  spawnSync('bash', ['-c', 'git init -q -b main && git add -A && git -c user.name=t -c user.email=t@t commit -qm init'], { cwd: d });
  put(d, 'plan.json', JSON.stringify({ tasks: [{ id: 't1', title: 't', acs: ['AC-1'], paths: ['src/'], deps: [], tdd: false }] }));
  const stub = put(d, '../stub-' + Math.random().toString(36).slice(2), '#!/bin/bash\nif [[ "$*" == *daylight:evaluator* ]]; then\n' + evaluator + '\nelse\n' + generator + '\nfi\n'); chmodSync(stub, 0o755);
  cli(['inner', 'run', '--plan', join(d, 'plan.json')], { cwd: d, env: { DAYLIGHT_CLAUDE: stub, DAYLIGHT_RUN: 'r1' } });
  const ev = events(d);
  return { ev, dispatched: ev.filter((e) => e.kind === 'x_dispatch').map((e) => e.role), esc: ev.find((e) => e.kind === 'x_escalation') };
}
test('a generator over budget escalates as a harness failure with no retry', () => {
  const r = runStubbed('mkdir -p src; echo x > src/gen.txt; ' + OVER, WORK); // partial work must not reach the evaluator
  assert.deepEqual(r.dispatched, ['generator']);
  assert.equal(r.esc?.failure_class, 'harness');
  assert.match(r.esc.detail, /budget/);
});
test('an evaluator over budget escalates without a fallback model, a re-ask or a retry', () => {
  const r = runStubbed(WORK, OVER);
  assert.deepEqual(r.dispatched, ['generator', 'evaluator']);
  assert.ok(!r.ev.some((e) => e.kind === 'degraded_evaluator' || e.kind === 'x_evaluator_reask'));
  assert.equal(r.esc?.failure_class, 'harness');
});
