// Reuses: node argv parsing only; dispatches to config/doctor/ledger modules.
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.ts';
import { doctor, scopeInstruction } from './doctor.ts';
import { check, table, noCodeModeVar } from './ledger.ts';

const [cmd, ...rest] = process.argv.slice(2);
const flag = (n: string) => rest.includes('--' + n);
const opt = (n: string) => { const i = rest.indexOf('--' + n); return i >= 0 ? rest[i + 1] : undefined; };
const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), '..');
const fail = (m: string) => { console.error(m); process.exit(1); };

if (cmd === 'config') {
  const file = opt('file') ?? join(process.cwd(), 'daylight.yaml');
  if (!existsSync(file)) fail('daylight.yaml not found at ' + file);
  const { errors, config } = loadConfig(file);
  if (errors.length) fail(errors.join('\n'));
  console.log(flag('resolved') ? JSON.stringify(config, null, 2) : 'ok');
} else if (cmd === 'doctor') {
  const r = doctor(process.cwd());
  console.log(flag('json') ? JSON.stringify(r) : 'Code Mode: ' + r.codeMode + (r.instruction ? '\n' + r.instruction : '') + (r.workflowScope === false ? '\n' + scopeInstruction : ''));
} else if (cmd === 'ledger') {
  const root = opt('root') ?? PLUGIN;
  const c = check(root, opt('budget') ? Number(opt('budget')) : undefined);
  console.log(table(c.rows, c.total));
  if (flag('check') && c.errors.length) fail(c.errors.join('\n'));
} else if (cmd === 'audit') {
  const [sub, f] = rest;
  if (sub === 'emit') {
    const { append, auditFile } = await import('./lib/events.ts');
    append(auditFile(process.cwd()), { kind: opt('kind')!, ...JSON.parse(opt('data') ?? '{}') });
  } else if (sub === 'reconstruct') {
    const { reconstruct } = await import('./metrics.ts'); const { auditFile } = await import('./lib/events.ts');
    console.log(JSON.stringify(reconstruct(auditFile(process.cwd(), f))));
  } else {
    const { verify, validateLog } = await import('./lib/events.ts');
    const errs = sub === 'verify' ? verify(f) : sub === 'validate' ? validateLog(f) : ['usage: audit <verify|validate|emit>'];
    if (errs.length) fail(errs.join('\n'));
    console.log('ok');
  }
} else if (cmd === 'workitem') {
  const { normalize } = await import('./workitem.ts');
  console.log(JSON.stringify(normalize(rest[0]), null, 2));
} else if (cmd === 'triage') {
  const { normalize } = await import('./workitem.ts');
  const { triage } = await import('./triage.ts');
  const { resolveConfig } = await import('./config.ts');
  const cfg = resolveConfig(process.cwd(), { config: opt('config'), base: opt('base') });
  console.log(JSON.stringify(triage(normalize(rest[0]), cfg, process.cwd(), (opt('paths') ?? '').split(',').filter(Boolean)), null, 2));
} else if (cmd === 'policy') {
  const { gatePolicy } = await import('./tiers.ts');
  const { resolveConfig } = await import('./config.ts');
  console.log(JSON.stringify(gatePolicy(opt('tier') as any, resolveConfig(process.cwd(), { config: opt('config'), base: opt('base') }), flag('degraded'))));
} else if (cmd === 'trigger' && rest[0] === 'run') {
  const { readdirSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { normalize } = await import('./workitem.ts');
  const { triage } = await import('./triage.ts');
  const { resolveConfig } = await import('./config.ts');
  const inbox = opt('inbox') ?? join(process.cwd(), '.daylight/inbox');
  const cfg = resolveConfig(process.cwd(), { base: opt('base') });
  mkdirSync(join(process.cwd(), '.daylight/work'), { recursive: true });
  for (const f of readdirSync(inbox).filter((n) => n.endsWith('.md'))) {
    const wi = normalize(join(inbox, f));
    const t = triage(wi, cfg, process.cwd());
    writeFileSync(join(process.cwd(), '.daylight/work', wi.id + '.json'), JSON.stringify({ ...wi, triage: t, status: t.route === 'human' ? 'needs_human' : 'triaged' }, null, 2));
  }
  console.log('ok');
} else if (cmd === 'env-clean') {
  const { cleanEnv } = await import('./guard.ts');
  console.log(JSON.stringify(cleanEnv(process.env)));
} else if (cmd === 'prd' && rest[0] === 'check') {
  const { prdCheck } = await import('./design.ts');
  const { readFileSync } = await import('node:fs');
  const e = prdCheck(readFileSync(rest[1], 'utf8')); if (e.length) fail(e.join('\n')); console.log('ok');
} else if (cmd === 'design') {
  const d = await import('./design.ts');
  const { resolveConfig } = await import('./config.ts');
  const { readFileSync } = await import('node:fs');
  const dir = opt('dir') ?? join(process.cwd(), resolveConfig(process.cwd()).design_dir);
  if (rest[0] === 'stamp') { d.stamp(dir, (await import('./state.ts')).load(process.cwd()).gates.design?.revision ?? 0); console.log('ok'); }
  else { const e = d.lint(dir, opt('prd') ? readFileSync(opt('prd')!, 'utf8') : undefined); if (e.length) fail(e.join('\n')); console.log('ok'); }
} else if (cmd === 'gate' || cmd === 'inner-start') {
  const g = await import('./gate.ts');
  const { resolveConfig } = await import('./config.ts');
  const cfg = resolveConfig(process.cwd(), { config: opt('config') });
  const cwd = process.cwd();
  const dir = opt('dir') ?? join(cwd, cfg.design_dir);
  const [sub, name = 'design'] = cmd === 'gate' ? rest : ['verify'];
  let err: string | null = null;
  if (sub === 'verify' && name === 'pr') err = g.verifyPr(cwd, opt('head')!);
  else if (sub === 'satisfied') { const r = g.prSatisfied(cwd, cfg, opt('tier') as any, opt('head')!); console.log(JSON.stringify(r)); if (!r.ok) process.exit(1); }
  else if (cmd === 'inner-start' || sub === 'verify') err = g.verifyGate(cwd, 'design', dir);
  else if (sub === 'request') g.request(cwd, name);
  else if (sub === 'present') console.log(g.present(dir));
  else if (sub === 'context') console.log(g.context(cwd, name));
  else if (sub === 'decide') err = g.decide(cwd, name, { decision: opt('decision')!, source: opt('source') ?? 'human', feedback: opt('feedback'), dir, cap: cfg.retries.design, head: opt('head'), degraded: flag('degraded') });
  else if (sub === 'agent') err = g.agentDecide(cwd, name, dir, cfg);
  if (err) fail(err);
} else if (cmd === 'plan' && rest[0] === 'lint') {
  const { loadPlan } = await import('./plan.ts'); const { lintPlan } = await import('./planlint.ts'); const { resolveConfig } = await import('./config.ts'); const { readFileSync } = await import('node:fs');
  const cfg = resolveConfig(process.cwd(), { base: opt('base') });
  const e = lintPlan(loadPlan(opt('plan')!), { protectedGlobs: cfg.guard.protected_paths, spec: readFileSync(opt('spec')!, 'utf8'), requiredSensors: cfg.sensors.required }); if (e.length) fail(e.join('\n')); console.log('ok');
} else if (cmd === 'plan' && rest[0] === 'check') {
  const { checkPlan, loadPlan } = await import('./plan.ts');
  const { readFileSync } = await import('node:fs');
  const e = checkPlan(readFileSync(opt('spec')!, 'utf8'), loadPlan(opt('plan')!)); if (e.length) fail(e.join('\n')); console.log('ok');
} else if (cmd === 'worktree' && rest[0] === 'add') {
  const { addWorktree } = await import('./worktree.ts'); console.log(JSON.stringify(addWorktree(process.cwd(), rest[1])));
} else if (cmd === 'tdd' && rest[0] === 'check') {
  const { tddCheck } = await import('./tdd.ts');
  const e = tddCheck(process.cwd(), opt('base') ?? 'main', opt('branch')!, opt('task')); if (e.length) fail(e.join('\n')); console.log('ok');
} else if (cmd === 'red') {
  const { recordRed } = await import('./tdd.ts'); if (!opt('task') || !opt('cmd')) fail('daylight red needs --task <id> and --cmd "<test command>"'); const e = recordRed(process.cwd(), opt('task')!, opt('cmd')!, opt('waive')); if (e) fail(e); console.log('ok');
} else if (cmd === 'verdict' && rest[0] === 'normalize') {
  const { normalize } = await import('./verdict.ts'); const { readFileSync } = await import('node:fs');
  try { const { withMatrix } = await import('./verdict.ts'); const v = normalize(JSON.parse(readFileSync(rest[1], 'utf8'))); console.log(JSON.stringify(opt('matrix') ? withMatrix(v, JSON.parse(readFileSync(opt('matrix')!, 'utf8'))) : v)); } catch (e) { fail((e as Error).message); }
} else if (cmd === 'inner' && rest[0] === 'run') {
  const { runInner } = await import('./loop.ts'); const { loadPlan } = await import('./plan.ts'); const { resolveConfig } = await import('./config.ts');
  const cfg = resolveConfig(process.cwd(), { config: opt('config'), base: opt('base') });
  const { runFast } = await import('./sensors.ts');
  console.log(JSON.stringify(await runInner(process.cwd(), loadPlan(opt('plan')!), cfg, { spec: opt('spec'), sensors: async (wt) => { const r = runFast(wt, cfg); return { ok: r.ok, messages: r.results.flatMap((x) => x.messages).join('\n') }; } })));
} else if (cmd === 'sensors') {
  const S = await import('./sensors.ts'); const { resolveConfig } = await import('./config.ts');
  const cwd = process.cwd(), cfg = resolveConfig(cwd, { config: opt('config'), base: opt('base') });
  if (rest[0] === 'wait') process.exit(await S.waitSlow(cwd, opt('name')!, Number(opt('max') ?? 540)));
  else if (rest[0] === '_exec') S.execSlow(cwd, opt('name')!, cfg);
  else if (flag('slow')) { S.startSlow(cwd, opt('name')!); console.log('started ' + opt('name') + ' in the background'); }
  else { const r = S.runFast(cwd, cfg, opt('only')?.split(','), { docs: flag('docs') }); if (!r.ok) fail(S.format(r.results, cfg.sensors.output_line_cap)); console.log('ok'); }
} else if (cmd === 'propcheck') {
  const { propcheck } = await import('./propcheck.ts'); const { resolveConfig } = await import('./config.ts');
  const cfg = resolveConfig(process.cwd(), { config: opt('config'), base: opt('base') });
  const r = propcheck(process.cwd(), cfg, { src: opt('src'), suite: opt('suite'), min: opt('min') ? Number(opt('min')) : undefined, max: opt('max') ? Number(opt('max')) : undefined });
  console.log(r.messages.join('\n'));
  if (!r.ok) process.exit(1);
} else if (cmd === 'trace') {
  const T = await import('./trace.ts'); const { resolveConfig } = await import('./config.ts'); const { readFileSync, writeFileSync, mkdirSync } = await import('node:fs');
  const cfg = resolveConfig(process.cwd(), { config: opt('config') });
  const baseTest = cfg.sensors.commands.tests ?? 'node --test';
  const cmdline = opt('cmd') ?? baseTest + (/node\s+--test/.test(baseTest) && !/test-reporter/.test(baseTest) ? ' --test-reporter=tap' : '');
  const { readEvents, auditFile, append } = await import('./lib/events.ts'); const evs = readEvents(auditFile(process.cwd()));
  const sensors: Record<string, boolean> = {}; for (const e of evs) if (e.kind === 'sensor') sensors[e.name] = !!e.ok; // latest result per sensor
  const { treeKey, loadTestsOutput } = await import('./sensorcache.ts'), tk = opt('cmd') ? null : treeKey(process.cwd(), cfg, '');
  const saved = tk ? loadTestsOutput(process.cwd(), tk) : undefined, savedResults = saved ? T.parseTap(saved) : [];
  if (savedResults.length) append(auditFile(process.cwd()), { kind: 'x_cmd', phase: 'trace', label: 'trace', seconds: 0, cached: true }); // the sensors stage already ran this exact tree
  const rows = T.matrix(readFileSync(opt('spec')!, 'utf8'), savedResults.length ? savedResults : T.runTests(process.cwd(), cmdline), { delivery: evs.some((e) => e.kind === 'x_delivery' && e.ok === true), sensors });
  mkdirSync(join(process.cwd(), '.daylight'), { recursive: true }); writeFileSync(join(process.cwd(), '.daylight/trace.json'), JSON.stringify({ rows }, null, 2));
  console.log(T.render(rows)); if (rows.some((r) => r.result !== 'PASS')) process.exit(1);
} else if (cmd === 'review') {
  const R = await import('./review.ts'); const { readFileSync } = await import('node:fs');
  if (rest[0] === 'capture') { const r = R.capture(process.cwd(), opt('kind') as any, opt('level'), opt('target'), { intent: opt('intent'), force: flag('force'), range: opt('range'), fullRange: opt('full-range') }); if (r.status !== 0) fail(opt('kind') + ' failed: ' + ('error' in r ? r.error : '')); console.log(r.file); }
  else console.log(JSON.stringify(R.classify(JSON.parse(readFileSync(rest[1], 'utf8')))));
} else if (cmd === 'judge') {
  const J = await import('./judge.ts'); const { resolveConfig } = await import('./config.ts');
  const v = await J.judge(process.cwd(), resolveConfig(process.cwd(), { base: opt('base-config') }), { spec: opt('spec')!, task: opt('task'), base: opt('base') });
  console.log(JSON.stringify(v)); if (v.over) { console.error(v.over); process.exit((await import('./agent.ts')).BUDGET_EXIT); } if (v.effective === 'fail') process.exit(1);
} else if (cmd === 'scope' && rest[0] === 'check') {
  const J = await import('./judge.ts'); const e = J.scopeCheck(process.cwd(), opt('plan')!, opt('base') ?? 'main'); if (e.length) fail(e.join('\n')); console.log('ok');
} else if (cmd === 'recovery' && rest[0] === 'record') {
  const { append, auditFile } = await import('./lib/events.ts'); append(auditFile(process.cwd()), { kind: 'x_recovery', phase: 'judge', task: opt('task'), recovered: opt('passed') === 'true' });
} else if (cmd === 'pr') {
  const PR = await import('./pr.ts'); const { resolveConfig } = await import('./config.ts');
  if (rest[0] === 'body') { console.log(PR.buildBody(process.cwd()).body); process.exit(0); }
  if (rest[0] === 'update') { const u: any = PR.updatePr(process.cwd(), { branch: opt('branch')!, local: flag('local') }); if (u.error) fail(u.error); console.log(JSON.stringify(u)); process.exit(0); }
  const r: any = await (rest[0] === 'create' ? PR.createPr(process.cwd(), { branch: opt('branch')!, base: opt('base') ?? 'main', title: opt('title') ?? 'Daylight change', push: !flag('no-push'), local: flag('local') })
    : PR.mergePr(process.cwd(), resolveConfig(process.cwd(), { base: opt('base-config') }), { branch: opt('branch')!, tier: (opt('tier') ?? 'medium') as any, local: flag('local'), base: opt('base') }));
  if (r.error) fail(r.error); console.log(JSON.stringify(r));
} else if (cmd === 'touchpoints') {
  const { touchpoints } = await import('./metrics.ts'); const { auditFile } = await import('./lib/events.ts');
  console.log(JSON.stringify(touchpoints(auditFile(process.cwd()))));
} else if (cmd === 'efficiency') {
  const E = await import('./efficiency.ts'); const { readEvents, auditFile, runId } = await import('./lib/events.ts');
  const run = rest[0] && !rest[0].startsWith('--') ? rest[0] : runId();
  const evs = readEvents(auditFile(process.cwd(), run));
  const { cells, total, unpriced } = E.costCells(evs), findings = E.scan(evs), dom = E.dominant({ cells, total, unpriced });
  if (flag('json')) console.log(JSON.stringify({ run, total_cost: total, unpriced, cells, findings }, null, 2));
  else {
    console.log('cost decomposition (' + run + '): attributed $' + total.toFixed(4) + (dom ? '; dominant: ' + dom.phase + '/' + dom.role + '/' + dom.model + ' $' + dom.cost.toFixed(4) + ' (' + E.share(dom, total) + ')' : '') + (unpriced ? '; unpriced calls: ' + unpriced : '; nothing unpriced'));
    for (const c of cells) console.log('  ' + c.phase.padEnd(9) + (c.role ?? '').padEnd(10) + (c.model ?? '').padEnd(24) + 'calls ' + c.calls + '  in ' + c.inTok + ' (cache r ' + c.cacheRead + ' / w ' + c.cacheWrite + ')  out ' + c.outTok + '  $' + c.cost.toFixed(4) + '  ' + E.share(c, total));
    console.log(findings.length ? 'efficiency findings:' : 'efficiency findings: none');
    for (const f of findings) console.log('  ' + f.pattern + ': ' + f.detail + '\n    fix: ' + f.fix);
  }
  if (flag('strict') && findings.length) process.exit(1);
} else if (cmd === 'report') {
  const { render } = await import('./report.ts'); const { auditFile } = await import('./lib/events.ts'); const { writeFileSync } = await import('node:fs');
  const out = opt('out') ?? join(process.cwd(), '.daylight/report-' + rest[0] + '.html');
  writeFileSync(out, render(auditFile(process.cwd(), rest[0]), rest[0], opt('repo'))); console.log(out);
} else if (cmd === 'wiki') {
  const W = await import('./wiki.ts'); const { resolveConfig } = await import('./config.ts');
  const cwd = process.cwd(), cfg = resolveConfig(cwd);
  if (rest[0] === 'links') { const e = W.links(cwd, cfg); if (e.length) fail(e.join('\n')); console.log('ok'); }
  else if (rest[0] === 'current') { if (!W.current(cwd, cfg, opt('sha')!)) fail('wiki is not current for ' + opt('sha')); console.log('ok'); }
  else console.log(await W.update(cwd, cfg, { sha: opt('sha'), summarize: flag('summarize') }).catch((e: Error) => fail(e.message)));
} else if (cmd === 'ingest') {
  const { ingest } = await import('./ingest.ts'); const { resolveConfig } = await import('./config.ts');
  const r = await ingest(process.cwd(), resolveConfig(process.cwd()), { auto: flag('auto'), accept: flag('accept') });
  if (r.code) fail(r.out); console.log(r.out);
} else if (cmd === 'deploy') {
  const D = await import('./deploy.ts'); const { resolveConfig } = await import('./config.ts');
  const r = await D.deploy(process.cwd(), resolveConfig(process.cwd(), { base: opt('base-config') }), opt('head')!); if (!r.ok) fail(r.msg); console.log(r.msg);
} else if (cmd === 'monitor') {
  const D = await import('./deploy.ts'); const { resolveConfig } = await import('./config.ts');
  const f = D.monitor(process.cwd(), resolveConfig(process.cwd())); console.log(f ? 'regression task created: ' + f : 'healthy');
} else if (cmd === 'reflect') {
  const { reflect } = await import('./reflect.ts'); console.log(reflect(process.cwd(), opt('run') ?? (await import('./lib/events.ts')).runId()).length + ' lessons');
} else if (cmd === 'dream') {
  const D = await import('./dream.ts'); const { resolveConfig } = await import('./config.ts'); const cfg = resolveConfig(process.cwd());
  if (rest[0] === 'schedule') { const line = D.scheduleEntry(process.cwd(), cfg, opt('repo') ?? process.cwd()); console.log(line); if (flag('crontab')) { const { spawnSync } = await import('node:child_process'); spawnSync('bash', ['-c', '(crontab -l 2>/dev/null; echo ' + JSON.stringify(line) + ') | crontab -']); } }
  else { const r = await D.dreamRun(process.cwd(), cfg, { repo: opt('repo')!, targetDir: opt('target-dir') ?? 'plugin', base: opt('base') ?? 'main' }); if (r.failed) fail(r.msg); console.log(r.msg); }
} else if (cmd === 'replay') {
  const { replay } = await import('./replay.ts'); console.log(replay(opt('cases')!, Number(opt('n') ?? 3), opt('configs')!.split(',')));
} else if (cmd === 'definition' && rest[0] === 'diff') {
  const { definitionDiff } = await import('./definition.ts'); console.log(definitionDiff(process.cwd(), rest[1], rest[2]));
} else if (cmd === 'benchmark' && rest[0] === 'compare') {
  const B = await import('./benchmark.ts'); console.log(B.compare(B.fromTranscript(opt('on')!, opt('start')!, opt('end')!), B.fromP(opt('off')!)));
} else if (cmd === 'mode') {
  const { setMode, readMode, modeOn } = await import('./mode.ts');
  const cwd = process.cwd();
  if (rest[0] === 'on' || rest[0] === 'off') console.log(JSON.stringify(setMode(cwd, rest[0] === 'on', opt('sensors')?.split(',')), null, 2));
  else console.log(JSON.stringify({ enabled: modeOn(cwd), ...(readMode(cwd) ?? {}) }, null, 2));
} else if (cmd === 'init') {
  const { initRepo } = await import('./init.ts'); const { resolveConfig } = await import('./config.ts');
  const cfg = resolveConfig(process.cwd(), { config: opt('config') });
  console.log(JSON.stringify(await initRepo(process.cwd(), cfg, { stack: opt('stack'), gates: opt('gates'), github: flag('github') }), null, 2));
} else if (cmd === 'run') {
  if (flag('resume') && !process.env.DAYLIGHT_RUN) { // resume the recorded run rather than starting an adhoc one over it
    const { existsSync: ex, readFileSync: rf } = await import('node:fs'); const p = join(process.cwd(), '.daylight/run-state.json');
    if (ex(p)) { try { const id = JSON.parse(rf(p, 'utf8')).run; if (id) process.env.DAYLIGHT_RUN = id; } catch { /* unreadable: fall through */ } }
  }
  const { runPipeline, summarize } = await import('./pipeline.ts'); const { resolveConfig } = await import('./config.ts'); const { auditFile, runId } = await import('./lib/events.ts'); const { writeFileSync } = await import('node:fs');
  const { git } = await import('./worktree.ts'); const branch = git(process.cwd(), ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  if (!rest[0] || rest[0].startsWith('--')) fail('usage: daylight run <prd.md|GitHub issue URL> [--resume]');
  const fallback = branch.startsWith('daylight/run-') ? git(process.cwd(), ['symbolic-ref', 'refs/remotes/origin/HEAD']).stdout.trim().replace('origin/', '') || 'main' : branch;
  const base = opt('base') ?? fallback, runRef = 'daylight/run-' + runId();
  const configRef = flag('resume') && git(process.cwd(), ['show-ref', '--verify', '--quiet', 'refs/heads/' + runRef]).status === 0 ? runRef : base;
  const cfg = resolveConfig(process.cwd(), { config: opt('config'), base: configRef === branch ? undefined : configRef });
  const r = await runPipeline(process.cwd(), rest[0], cfg, { base, baseExplicit: opt('base') !== undefined, agents: flag('agents'), resume: flag('resume'), stopAfter: opt('stop-after'), designFrom: opt('design-from'), planFrom: opt('plan-from') });
  const out = opt('summary-out'); if (out) { const { readdirSync, existsSync } = await import('node:fs'); writeFileSync(out, JSON.stringify(summarize(auditFile(process.cwd(), runId()), { run: runId(), command: 'daylight run ' + rest[0] + (flag('agents') ? ' --agents' : ''), prd: rest[0], design: existsSync('docs/design') ? readdirSync('docs/design').filter((n) => !n.startsWith('.')) : [], result: r }), null, 2)); }
  console.log(JSON.stringify(r)); process.exit(r.ok ? 0 : 1);
} else if (cmd === 'approve' || cmd === 'reject') {
  const A = await import('./approve.ts'); const { resolveConfig } = await import('./config.ts');
  const gate = rest[0] as 'design' | 'pr';
  if (gate !== 'design' && gate !== 'pr') fail('usage: daylight ' + cmd + ' <design|pr> [--feedback "..."]' + (cmd === 'approve' ? ' [--no-resume]' : ''));
  const cfg = resolveConfig(process.cwd(), { config: opt('config') });
  const r: any = cmd === 'approve' ? await A.approve(process.cwd(), cfg, gate, { feedback: opt('feedback'), resume: !flag('no-resume'), force: flag('force') }) : await A.reject(process.cwd(), cfg, gate, { feedback: opt('feedback') ?? '', resume: !flag('no-resume'), force: flag('force') });
  console.log(JSON.stringify(r)); if (!r.ok) process.exit(1);
} else if (cmd === 'selfcheck' && rest[0] === 'no-codemode-var') {
  const hits = noCodeModeVar(PLUGIN);
  if (hits.length) fail('Code Mode variable referenced in: ' + hits.join(', '));
  console.log('ok');
} else {
  fail('usage: daylight <config|doctor|ledger|selfcheck> [options]');
}
