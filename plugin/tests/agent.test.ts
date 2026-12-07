import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, chmodSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cli, tmp, put, events, PLUGIN, MIN_YAML } from './helpers.ts';
import { fixture, STUB } from './pipelinelib.ts';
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
  const stub = put(tmp(), 'claude', '#!/bin/bash\nif [[ "$*" == *daylight:evaluator* ]]; then\n' + evaluator + '\nelse\n' + generator + '\nfi\n'); chmodSync(stub, 0o755);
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

function stubbed(body: string) { const s = put(tmp(), 'claude', '#!/bin/bash\n' + body + '\n'); chmodSync(s, 0o755); return s; }

test('the Gate 1 approver is given the rubric file: it has no Skill tool to load it', () => {
  const d = tmp(), argv = join(tmp(), 'argv');
  const stub = stubbed('echo "$@" > ' + argv + '\necho \'{"result":"{\\"decision\\":\\"approve\\",\\"scores\\":{},\\"feedback\\":\\"\\"}"}\'');
  cli(['gate', 'agent', 'design', '--dir', d], { cwd: d, env: { DAYLIGHT_CLAUDE: stub, DAYLIGHT_RUN: 'r1' } });
  assert.ok(readFileSync(argv, 'utf8').includes(join(PLUGIN, 'skills/design-rubric/SKILL.md')));
});
test('a rubric with no file stops the approver before any model call', () => {
  const d = tmp(), called = join(tmp(), 'called');
  put(d, 'daylight.yaml', MIN_YAML.replace('approver: human }', 'approver: agent, rubric: nope }'));
  const r = cli(['gate', 'agent', 'design', '--dir', d], { cwd: d, env: { DAYLIGHT_CLAUDE: stubbed('touch ' + called), DAYLIGHT_RUN: 'r1' } });
  assert.notEqual(r.code, 0); assert.match(r.err, /rubric not found/); assert.ok(!existsSync(called));
});
test('the design skill asks for nothing an isolated session cannot load', () => {
  assert.doesNotMatch(readFileSync(join(PLUGIN, 'skills/design/SKILL.md'), 'utf8'), /Use the Superpowers|\bReuses Superpowers/);
});

/** The shared pipeline stub, with every call matching STUB_OVER (a prompt or argv substring) hitting its budget. */
function overFixture(patchYaml?: (y: string) => string) {
  const f = fixture(false, patchYaml);
  const first = "if (prompt.startsWith('Review the changes in'))";
  assert.ok(STUB.includes(first));
  writeFileSync(join(f.aux, 'claude-stub.cjs'), STUB.replace(first, () => "if (process.env.STUB_OVER && a.join(' ').includes(process.env.STUB_OVER)) { log('over'); process.stdout.write(JSON.stringify({ is_error: true, subtype: 'error_max_budget_usd', errors: ['Reached maximum budget'], total_cost_usd: 8 })); process.exit(1); }\nelse " + first));
  return f;
}
for (const [role, marker, stage, calls] of [
  ['design', 'daylight design skill', 'design', { gate1: 0, plan: 0 }],
  ['gate approver', 'design-rubric', 'gate1', { design: 1, plan: 0 }],
  ['plan', 'Write .daylight/plan.json', 'plan', { generator: 0 }],
  ['judge', 'daylight:judge', 'judge', { generator: 2, gate2: 0 }],
] as const) {
  test('a ' + role + ' call over budget stops the run, reports it and is not made again', () => {
    const f = overFixture(), r = f.run([], 'e1', { STUB_OVER: marker });
    assert.equal(r.res.stage, stage, JSON.stringify(r.res) + r.err);
    assert.match(r.res.msg, /budget exceeded/);
    assert.equal(f.count('over'), 1);
    for (const [k, n] of Object.entries(calls)) assert.equal(f.count(k), n, k);
  });
}
test('a Gate 2 approver call over budget stops the run without recording a rejection', () => {
  const f = overFixture((y) => y + 'tiers:\n  rules:\n    - { paths: ["src/**"], tier: high }\n');
  const r = f.run([], 'e1', { STUB_OVER: 'pr-rubric' });
  assert.equal(r.res.stage, 'gate2', JSON.stringify(r.res) + r.err);
  assert.match(r.res.msg, /budget exceeded/);
  assert.equal(f.count('over'), 1);
  assert.ok(!events(f.d, 'e1').some((e) => e.kind === 'gate' && e.gate === 'pr' && e.decision === 'reject'));
});
test('a wiki summary over budget fails the update after one call', () => {
  const d = tmp(), log = join(tmp(), 'log');
  put(d, 'src/a/x.ts', 'export const x = 1;\n'); put(d, 'src/b/y.ts', 'export const y = 1;\n');
  const r = cli(['wiki', 'update', '--summarize'], { cwd: d, env: { DAYLIGHT_CLAUDE: stubbed('echo call >> ' + log + '\n' + OVER), DAYLIGHT_RUN: 'r1' } });
  assert.notEqual(r.code, 0); assert.match(r.err, /budget exceeded/);
  assert.equal(readFileSync(log, 'utf8'), 'call\n');
});
test('a dream call over budget is reported as a budget failure', () => {
  const d = tmp(); put(d, '.daylight/lessons/l1.json', '{"id":"e1"}');
  const r = cli(['dream', 'run', '--repo', d], { cwd: d, env: { DAYLIGHT_CLAUDE: stubbed(OVER), DAYLIGHT_RUN: 'r1' } });
  assert.notEqual(r.code, 0); assert.match(r.err, /budget exceeded/);
});
