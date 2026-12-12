// Reuses: every Daylight module (this is only the sequencing, G16), claude -p for authoring/approvals, git, docker via deploy.ts.
import { spawnSync, spawn } from 'node:child_process';
import { addressedKeys, markAddressed, closedFindings, archiveReviews } from './reviewledger.ts';
import { parseFindings, classify as classifyFindings } from './review.ts';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, copyFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { deepMerge, resolveConfig } from './config.ts';
import { fileWorkItem, isIssueUrl, normalize, type WorkItem } from './workitem.ts';
import { triage } from './triage.ts';
import { extractJson } from './lib/json.ts';
import { gate2, findingFeedback, type Evidence } from './pr-decision.ts';
import { preflight } from './preflight.ts';
import { prdCheck } from './design.ts';
import { ingest } from './ingest.ts';
import { request, agentDecide, decide, verifyGate, humanApprovedHead, humanDesignApproved } from './gate.ts';
import { load, resetGates } from './state.ts';
import { requestHuman } from './notify.ts';
import { loadPlan, isFastPath, fastPlan } from './plan.ts';
import { runInner, claude, parseResult, usageFields } from './loop.ts';
import { agentArgs, overBudget, BUDGET_EXIT } from './agent.ts';
import { runFast } from './sensors.ts';
import { markDocsTask, DOC_FILES } from './docs.ts';
import { classify } from './tiers.ts';
import { git } from './worktree.ts';
import { waitForChecks, failureLog } from './ci.ts';
import { append, auditFile, runId } from './lib/events.ts';
import { load as loadEvents, touchpoints } from './metrics.ts';
import { render as renderReport } from './report.ts';
import { isTestCommand } from './lib/testcmd.ts';
import { withFileLock } from './lib/lock.ts';
const bashCommand = (input: unknown): string => { if (input && typeof input === 'object') return String((input as any).command ?? ''); try { return String(JSON.parse(String(input)).command ?? input); } catch { const m = /"command"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(String(input ?? '')); return m ? m[1] : String(input ?? ''); } };

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), '..'), CLI = join(PLUGIN, 'src/cli.ts');
export interface Result { ok: boolean; stage: string; msg: string; report?: string }

/** The design author's instructions; exported so the read scope is testable. */
export const designPrompt = (o: { skill: string; prd: string; dir: string; brown: boolean; feedback: string }, cli = 'daylight') =>
  'Follow the daylight design skill (' + o.skill + '). PRD: ' + o.prd + '. Write intent.md, spec.md and architecture.md in ' + o.dir + '.' +
        (o.brown ? ' This is a BROWNFIELD repo: keep its conventions.' : '') +
  ' Read the PRD, docs/wiki/overview.md, .daylight/ingest/conventions.md (when present) and only the modules the PRD names; do not survey the repository broadly.' +
        ' Spec ACs must be a bullet "- **AC-n** [mode] <observable condition>" each, where mode says how it is proven: [test] = an automated test that asserts the behaviour; [run] = proven by building and starting the container (Docker image, compose, health endpoint, smoke script, the server starting on its port); [sensor:<name>] = proven by a sensor (complexity, lint, typecheck, coverage, the existing tests still passing; <name> must be one of sensors.required). Each AC concerns exactly ONE artefact and ONE mode: split an AC that mixes a Dockerfile clause with server behaviour. Cover behaviour, health endpoint (or one-shot run for jobs), Docker deployment and smoke script. architecture.md describes modules and their responsibilities and decisions; it is guidance, not a binding list of files. Architecture needs a System Architecture section (Mermaid diagram), an External Interfaces section when external APIs/schedules exist (with deterministic mock/dry-run smoke behaviour), an ADR (Status/Context/Decision/Consequences), and a table with one row "| NFR-n | mechanism |" per PRD NFR (number the PRD NFRs in order). Then run: node ' + cli + ' design lint --prd ' + o.prd + ' and fix every error until it prints ok.' + (o.feedback ? '\nAddress this reviewer feedback: ' + o.feedback : '');

/** The planner's instructions; exported so the plan shape rules are testable. */
export const plannerPrompt = (specPath: string, cli: string, err: string) =>
  'Read ' + specPath + ' and (if present) .daylight/ingest/conventions.md. Write .daylight/plan.json: {"tasks":[{"id":"t1","title":"..","acs":["AC-1"],"paths":["src/","tests/"],"deps":[],"size":"small|medium|large","risky":false}]}. Rules: every AC in spec.md appears in some task. Shape: ONE behaviour task holding every [test] and [sensor] AC (directory-level paths such as "src/"), unless the spec has more than about 8 [test] ACs; then at most four focused behaviour tasks (~4-6 ACs each so every task finishes well under 5 minutes) that form a dependency graph: a task depends on another only when it needs the code of that task. Tasks with no dependency between them run in parallel, so their non-test paths must be disjoint (name files or subdirectories, not a shared "src/"). Mark a task "manifests": true if it must change dependency manifests or lockfiles (pyproject.toml, uv.lock, package.json ...); two tasks that can run at the same time must never both be marked. Then exactly ONE delivery task, last, holding every [run] AC (paths Dockerfile, docker-compose.yml, .dockerignore, scripts/, package.json), depending on all the other tasks; it is verified by building and running the container, so give it no [test] ACs. At most four behaviour tasks plus one delivery task. A task may edit the files of the tasks it depends on and its own tests, always. Do NOT create a task that only adds tests for behaviour another task implements; every behaviour task writes its own failing-first tests. Do not set "tdd". Then run node ' + cli + ' plan check --spec ' + specPath + ' --plan .daylight/plan.json' + (err ? '\nFix: ' + err : '');

type RunOpts = { base: string; baseExplicit?: boolean; agents: boolean; resume?: boolean; stopAfter?: string; designFrom?: string; planFrom?: string };
/** A live pid in .daylight/run.lock, or null. */
export function liveRunLock(cwd: string): number | null {
  const p = join(cwd, '.daylight/run.lock');
  let pid: number;
  try { pid = Number(readFileSync(p, 'utf8').trim()); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  try { process.kill(pid, 0); return pid; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH' ? null : pid; }
}
/** One pipeline per checkout: two would run git checkout and merge in the same working tree. */
export async function runPipeline(cwd: string, arg: string, cfg: any, o: RunOpts): Promise<Result> {
  const lock = join(cwd, '.daylight/run.lock');
  mkdirSync(dirname(lock), { recursive: true });
  const holder = withFileLock(lock, () => {
    const pid = liveRunLock(cwd);
    if (pid) return pid;
    writeFileSync(lock, String(process.pid));
    return null;
  });
  if (holder) return { ok: false, stage: 'start', msg: 'a run is in progress in this checkout (pid ' + holder + ', .daylight/run.lock)' };
  try { return await runPipelineLocked(cwd, arg, cfg, o); } finally { try { if (readFileSync(lock, 'utf8').trim() === String(process.pid)) unlinkSync(lock); } catch { /* gone */ } }
}
async function runPipelineLocked(cwd: string, arg: string, cfg: any, o: RunOpts): Promise<Result> {
  const f = auditFile(cwd), run = runId(), branch = 'daylight/run-' + run;
  if (git(cwd, ['check-ref-format', 'refs/heads/' + branch]).status !== 0) return { ok: false, stage: 'start', msg: 'DAYLIGHT_RUN must form a valid Git branch name' };
  // ADR-020: coarse checkpoints (design, plan, inner) in .daylight/run-state.json so a retry resumes instead of restarting from design
  const rsFile = join(cwd, '.daylight/run-state.json');
  const oldRs = existsSync(rsFile) ? JSON.parse(readFileSync(rsFile, 'utf8')) : null;
  if (o.resume && oldRs?.run !== run) return { ok: false, stage: 'start', msg: 'no run "' + run + '" to resume' + (oldRs?.run ? ' (the recorded run is "' + oldRs.run + '"; run with DAYLIGHT_RUN=' + oldRs.run + ')' : '') + '; gate state left untouched' };
  if (o.resume && o.baseExplicit && o.base !== oldRs.base) return { ok: false, stage: 'start', msg: 'resume uses the recorded base ' + oldRs.base + '; start a new run to change it' };
  if (o.resume) o = { ...o, base: oldRs.base };
  const baseRef = 'refs/heads/' + o.base;
  const base = git(cwd, ['rev-parse', '--verify', baseRef + '^{commit}']);
  if (base.status !== 0) return { ok: false, stage: 'start', msg: 'could not resolve base branch ' + o.base };
  const branchExists = git(cwd, ['show-ref', '--verify', '--quiet', 'refs/heads/' + branch]).status === 0;
  if (branchExists && !o.resume) return { ok: false, stage: 'start', msg: 'branch ' + branch + ' already exists for this run id; use --resume to continue it, or set a new DAYLIGHT_RUN' };
  if (!o.resume && base.stdout.trim() !== git(cwd, ['rev-parse', 'HEAD']).stdout.trim() && git(cwd, ['status', '--porcelain', '--untracked-files=no']).stdout.trim()) {
    return { ok: false, stage: 'start', msg: 'the current checkout has uncommitted tracked changes; commit or stash them before running against ' + o.base };
  }
  const baseSha = (o.resume && (oldRs.baseSha || (branchExists && git(cwd, ['merge-base', baseRef, branch]).stdout.trim()))) || base.stdout.trim();
  if (o.resume && ((branchExists && git(cwd, ['merge-base', '--is-ancestor', baseSha, branch]).status !== 0) || (!branchExists && Object.keys(oldRs.phases ?? {}).length))) {
    return { ok: false, stage: 'start', msg: 'the run branch is missing or no longer descends from its recorded base ' + baseSha };
  }
  const issue = isIssueUrl(arg);
  const prd = join('.daylight', 'inputs', run + '.md');
  let wi: WorkItem, content: string;
  try {
    if (issue) {
      const origin = git(cwd, ['remote', 'get-url', 'origin']).stdout.trim().match(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i)?.[1];
      if (origin && origin.toLowerCase() !== arg.split('/').slice(3, 5).join('/').toLowerCase()) throw new Error('the issue must belong to the target repository (' + origin + ')');
      wi = o.resume && oldRs.prd === arg && oldRs.issue ? oldRs.issue : normalize(arg, cwd);
      content = '# ' + wi.title + '\n\nSource: ' + arg + '\n\n' + wi.body + '\n';
      if (prdCheck(content).length) content += '\n## Non-functional requirements\n- Preserve existing behavior outside the requested change.\n';
    } else {
      content = readFileSync(resolve(cwd, arg), 'utf8');
      wi = fileWorkItem(arg, content);
    }
  } catch (e) { return { ok: false, stage: 'triage', msg: (e as Error).message }; }
  const fingerprint = (ref: string) => createHash('sha256').update(content + '\n' + ref).digest('hex');
  const input = fingerprint(baseSha);
  let rs: any = { run, base: o.base, baseSha, input, prd: arg, ...(issue ? { issue: wi } : {}), phases: {}, tasks: {} };
  if (o.resume) {
    if (oldRs.input === input || (!oldRs.baseSha && oldRs.input === fingerprint(o.base))) {
      rs = { ...oldRs, ...rs, prd: oldRs.prd ?? arg, phases: oldRs.phases, tasks: oldRs.tasks };
    } else {
      append(f, { kind: 'x_resume_invalid', phase: 'resume', reason: 'input changed; checkpoints discarded' });
      const archived = archiveReviews(cwd);
      if (archived) append(f, { kind: 'x_reviews_archived', phase: 'resume', to: archived });
    }
    const redObservations = loadEvents(f).filter((e) => e.kind === 'x_ci' && e.state === 'red' && typeof e.head === 'string');
    rs.ciRedHeads = [...new Set([...(oldRs.ciRedHeads ?? []), ...redObservations.map((e) => e.head)])];
    rs.ciRepairTasks = oldRs.ciRepairTasks;
    rs.fixCount = oldRs.fixCount;
  }
  const save = () => { const tmp = rsFile + '.' + process.pid + '.tmp'; writeFileSync(tmp, JSON.stringify(rs, null, 2)); renameSync(tmp, rsFile); };
  const mark = (n: string) => { rs.phases[n] = true; save(); };
  const stopIf = (n: string): Result | null => (o.stopAfter === n ? { ok: true, stage: n, msg: 'stopped after ' + n } : null);
  save();
  mkdirSync(dirname(resolve(cwd, prd)), { recursive: true });
  writeFileSync(resolve(cwd, prd), content);
  const cmd = (args: string[]) => spawnSync('node', [CLI, ...args], { cwd, encoding: 'utf8' });
  const cmdAsync = (args: string[]) => new Promise<{ status: number; stdout: string; stderr: string }>((res) => { const c = spawn('node', [CLI, ...args], { cwd }); let stdout = '', stderr = ''; c.stdout.on('data', (d) => (stdout += d)); c.stderr.on('data', (d) => (stderr += d)); c.on('close', (code) => res({ status: code ?? 1, stdout, stderr })); });
  const ph = async <T>(name: string, fn: () => Promise<T> | T): Promise<T> => { append(f, { kind: 'phase', name, phase: name, status: 'start' }); const r = await fn(); append(f, { kind: 'phase', name, phase: name, status: 'end' }); return r; };
  const writeReport = (): string | undefined => {
    if (!existsSync(f)) return undefined;
    const out = join(cwd, '.daylight/reports', run + '.html');
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, renderReport(f, run, cwd));
    return out;
  };
  const stop = (stage: string, msg: string): Result => { append(f, { kind: 'x_stop_run', phase: stage, msg }); return { ok: false, stage, msg, report: writeReport() }; };
  /** A stop that waits on a person: write the gate request with the one command to run, and notify. */
  const stopHuman = (stage: string, msg: string, gate: 'design' | 'pr' | 'escalation', evidence: string[]): Result => {
    const env = 'DAYLIGHT_RUN=' + run + ' node ' + CLI;
    const how = gate === 'design' ? env + ' approve design [--feedback "..."]\n' + env + ' reject design --feedback "..."   (either one resumes the run)'
      : gate === 'pr' ? env + ' approve pr   (merges, deploys, reflects)\n' + env + ' reject pr --feedback "..."   (resumes into a fix round)'
      : 'fix the cause, then: ' + env + ' run ' + arg + ' --resume';
    requestHuman(cwd, cfg, { gate, head: gate === 'pr' ? git(cwd, ['rev-parse', branch]).stdout.trim() : undefined, subject: 'daylight run ' + run + ' needs you at ' + stage + ': ' + msg.split('\n')[0].slice(0, 120), evidence, command: how });
    return stop(stage, msg);
  };
  const ask = async (role: 'design' | 'plan' | 'approver', phase: string, model: string, effort: string, prompt: string) => {
    const r = await claude(agentArgs(role, prompt, cfg, { model, effort }), cwd, { DAYLIGHT_AUDIT_ROOT: cwd, DAYLIGHT_RUN: run });
    const p = parseResult(r.stdout); append(f, { kind: 'x_usage', phase, model, ...usageFields(p.usage, p.cost) }); return { text: p.text, over: overBudget(r) };
  };
  /** A call that spent its budget stops the run for a person: the same call would spend it again. */
  const stopBudget = (stage: string, role: string, over: string) => stopHuman(stage, role + ' call stopped: ' + over, 'escalation', ['.daylight/audit/' + run + '.jsonl']);
  if (o.agents) { cfg.gates.design.approver = 'agent'; cfg.gates.pr.approver = 'agent'; }
  const prdErr = prdCheck(content); if (prdErr.length) return stop('triage', prdErr.join('; '));
  const t = await ph('triage', () => triage(wi, cfg, cwd)); if (t.route === 'human') return stop('triage', 'routed to a human: ' + t.rationale);

  const fast = isFastPath(t, cfg); if (fast) append(f, { kind: 'x_fast_path', phase: 'triage', size: t.size, tier: t.tier });
  const checkout = git(cwd, branchExists ? ['checkout', '-q', branch] : ['checkout', '-q', '-b', branch, baseSha]);
  if (checkout.status !== 0) return stop('start', 'could not check out the run branch: ' + checkout.stderr.trim());
  if (!o.resume) { // bug 6: gate counters, approvals and review state belong to one run (reset only once the run is known to be new)
    resetGates(cwd);
    const a = archiveReviews(cwd); if (a) append(f, { kind: 'x_reviews_archived', phase: 'start', to: a });
  }
  const ing = await ph('ingest', () => ingest(cwd, cfg, { auto: true }));
  append(f, { kind: 'x_ingest', phase: 'ingest', out: ing.out });
  const proposed = join(cwd, '.daylight/ingest/daylight.proposed.yaml');
  if (!rs.phases.design && existsSync(proposed) && existsSync(join(cwd, 'daylight.yaml'))) { // accepted once, before design: a mid-run config commit would move a human-approved head and change what tasks were graded against
    // AC-33: proposals are not applied until accepted. With agent approvers the operator profile accepts the sensor section; existing operator keys win.
    const merged = deepMerge(parse(readFileSync(proposed, 'utf8')), parse(readFileSync(join(cwd, 'daylight.yaml'), 'utf8')));
    writeFileSync(join(cwd, 'daylight.yaml'), stringify(merged));
    git(cwd, ['add', 'daylight.yaml']); git(cwd, ['commit', '-q', '-m', 'daylight: accept ingest-proposed sensor config\n\nDaylight-Run: ' + run]);
    Object.assign(cfg, resolveConfig(cwd));
    append(f, { kind: 'x_config_accept', phase: 'ingest', via: 'agent-profile', sensors: merged.sensors });
  }

  if (!rs.phases.design) { // ADR-023: environment checks before any model is paid for
    const brown = existsSync(join(cwd, '.daylight/ingest/conventions.md'));
    const pf = await ph('preflight', () => preflight(cwd, cfg, { base: o.base, title: wi.title, runSensors: (d) => (brown ? (() => { const r = runFast(d, cfg); return { ok: r.ok, messages: r.results.flatMap((x) => x.messages).join(' | ') }; })() : { ok: true, messages: '' }) }));
    append(f, { kind: 'x_preflight', phase: 'preflight', ok: !pf.length, errors: pf });
    if (pf.length) return stop('preflight', pf.join('\n'));
  }
  const dir = join(cwd, cfg.design_dir);
  const designDone = !!rs.phases.design && existsSync(join(dir, 'spec.md')) && verifyGate(cwd, 'design', dir) === null;
  if (o.designFrom || o.planFrom) append(f, { kind: 'x_frozen', phase: 'design', design: o.designFrom ?? null, plan: o.planFrom ?? null });
  const design: any = designDone ? load(cwd).gates.design : o.designFrom ? await ph('design', async () => { // frozen design: replay the checks on saved artefacts, no model call
    mkdirSync(dir, { recursive: true });
    for (const n of ['intent.md', 'spec.md', 'architecture.md']) copyFileSync(join(o.designFrom!, n), join(dir, n));
    const l = cmd(['design', 'lint', '--dir', dir, '--prd', prd]); if (l.status !== 0) return stop('design', 'frozen design fails lint:\n' + l.stderr);
    request(cwd, 'design'); decide(cwd, 'design', { decision: 'approve', source: 'agent', feedback: '', scores: {}, dir, cap: cfg.retries.design, model: 'frozen' });
    return load(cwd).gates.design;
  }) : await ph('design', async () => {
    const prior = load(cwd).gates.design, lastHuman = (prior.decisions ?? []).at(-1);
    let feedback = prior.status === 'rejected' && lastHuman?.source === 'human' ? 'A human reviewer rejected the previous design: ' + (prior.feedback ?? '') : '';
    for (let rev = 0; rev < cfg.retries.design; rev++) {
      const brown = existsSync(join(cwd, '.daylight/ingest/conventions.md'));
      const a = await ask('design', 'design', cfg.models.design, cfg.effort.design,
        designPrompt({ skill: join(PLUGIN, 'skills/design/SKILL.md'), prd, dir, brown, feedback }, CLI));
      if (a.over) return stopBudget('design', 'design', a.over);
      const l = cmd(['design', 'lint', '--dir', dir, '--prd', prd]);
      if (l.status !== 0) { feedback = l.stderr; continue; }
      request(cwd, 'design');
      if (fast) decide(cwd, 'design', { decision: 'approve', source: 'agent', feedback: '', scores: {}, dir, cap: cfg.retries.design, model: 'deterministic' }); // ADR-024: lint already passed; no Opus approver for small low-tier work
      else { const err = agentDecide(cwd, 'design', dir, cfg); if (err) return stop('gate1', err); }
      const g = load(cwd).gates.design;
      if (g.status === 'approved') return g;
      if (g.status === 'escalated') return stopHuman('gate1', 'design escalated to a human after ' + g.rejections + ' rejections', 'design', ['intent.md', 'spec.md', 'architecture.md'].map((n) => join(cfg.design_dir, n)));
      feedback = g.feedback ?? '';
    }
    return stop('gate1', 'design not approved within the retry cap');
  });
  if ('ok' in design && design.ok === false) return design as Result;
  if (!designDone) { git(cwd, ['add', '-A', cfg.design_dir, 'docs/wiki']); git(cwd, ['commit', '-q', '-m', 'daylight: approved design artefacts\n\nDaylight-Run: ' + run]); }
  mark('design');
  if (cfg.gates.design.human_required && !humanDesignApproved(cwd, dir)) return stopHuman('gate1', 'a human decision is required for the design gate (gates.design.human_required)', 'design', ['intent.md', 'spec.md', 'architecture.md'].map((n) => join(cfg.design_dir, n)));
  { const s = stopIf('design'); if (s) return s; }

  const planDone = !!rs.phases.plan && existsSync(join(cwd, '.daylight/plan.json'));
  if (!planDone && o.planFrom) { mkdirSync(join(cwd, '.daylight'), { recursive: true }); copyFileSync(o.planFrom, join(cwd, '.daylight/plan.json')); }
  else if (!planDone && fast) { mkdirSync(join(cwd, '.daylight'), { recursive: true }); writeFileSync(join(cwd, '.daylight/plan.json'), JSON.stringify(fastPlan(readFileSync(join(dir, 'spec.md'), 'utf8'), wi.title), null, 2)); }
  else if (!planDone) {
    const stopped = await ph('plan', async (): Promise<Result | undefined> => {
      let err = '';
      for (let i = 0; i < 3; i++) {
        const a = await ask('plan', 'plan', cfg.models.triage, cfg.effort.generator_default,
          plannerPrompt(join(dir, 'spec.md'), CLI, err));
        if (a.over) return stopBudget('plan', 'plan', a.over);
        const c = cmd(['plan', 'check', '--spec', join(dir, 'spec.md'), '--plan', join(cwd, '.daylight/plan.json')]);
        if (c.status === 0) { const l = cmd(['plan', 'lint', '--spec', join(dir, 'spec.md'), '--plan', join(cwd, '.daylight/plan.json')]); if (l.status === 0) return; append(f, { kind: 'x_plan_lint', phase: 'plan', errors: l.stderr.slice(0, 400) }); err = l.stderr; } else err = c.stderr;
      }
      return undefined;
    });
    if (stopped) return stopped;
  }
  if (!existsSync(join(cwd, '.daylight/plan.json'))) return stop('plan', 'no plan produced');
  if (!planDone && !fast) { const fin = [cmd(['plan', 'check', '--spec', join(dir, 'spec.md'), '--plan', join(cwd, '.daylight/plan.json')]), cmd(['plan', 'lint', '--spec', join(dir, 'spec.md'), '--plan', join(cwd, '.daylight/plan.json')])].find((c) => c.status !== 0); if (fin) return stop('plan', 'the plan still fails its checks after 3 attempts:\n' + fin.stderr); }
  if (rs.gate1Feedback && !rs.gate1Applied) { // the human's Gate 1 notes reach every task, once
    const pf = join(cwd, '.daylight/plan.json'), plan = JSON.parse(readFileSync(pf, 'utf8'));
    for (const t of plan.tasks) t.feedback = (t.feedback ? t.feedback + '\n\n' : '') + 'Design reviewer notes (apply where they concern this task):\n' + rs.gate1Feedback;
    writeFileSync(pf, JSON.stringify(plan, null, 2)); rs.gate1Applied = true; save();
  }
  mark('plan'); { const s = stopIf('plan'); if (s) return s; }
  const docs = cfg.docs?.required !== false; // every app ships README.md, ARCHITECTURE.md and .env_template; the last task writes them
  const tasks = docs ? markDocsTask(join(cwd, '.daylight/plan.json')) : loadPlan(join(cwd, '.daylight/plan.json'));
  const sense = async (wt: string, withDocs: boolean) => { const r = runFast(wt, cfg, undefined, { docs: withDocs, cacheRoot: cwd }); return { ok: r.ok, messages: r.results.flatMap((x) => x.messages).join('\n') }; };

  const status = rs.phases.inner ? Object.fromEntries(tasks.map((t) => [t.id, 'passed'])) : await ph('inner', () => runInner(cwd, tasks, cfg, { spec: join(dir, 'spec.md'), integrate: true, resume: o.resume, done: Object.keys(rs.tasks).filter((id) => rs.tasks[id] === 'passed'), onTask: (id: string, s: string) => { rs.tasks[id] = s; save(); }, sensors: (wt, t) => sense(wt, docs && !!t.docs) }));
  if (Object.values(status).some((s) => s !== 'passed')) return stopHuman('inner', 'tasks not passed: ' + JSON.stringify(status), 'escalation', ['.daylight/audit/' + run + '.jsonl']);
  mark('inner'); { const s = stopIf('inner'); if (s) return s; }

  const remote = git(cwd, ['remote']).stdout.trim() !== '';
  const planFile = join(cwd, '.daylight/plan.json');
  /** Runs both reviews concurrently. The returned message is set when either failed: the run then stops, because a missing review is not a clean one. */
  const runReviews = async (extra: string[] = []): Promise<string | undefined> => {
    const rr = await ph('review', () => Promise.all(['code-review', 'security-review'].map((k) => cmdAsync(['review', 'capture', '--kind', k, '--target', branch, ...extra]))));
    const bad = rr.filter((r) => r.status !== 0);
    return bad.length ? bad.map((r) => r.stderr.trim()).join('; ') : undefined;
  };
  const currentHead = () => git(cwd, ['rev-parse', 'HEAD']).stdout.trim();
  const ensureReviews = async (candidate: string): Promise<string | undefined> => {
    if (rs.reviewedHead !== candidate && rs.fullReviewHead !== candidate) {
      if (rs.fullReviewHead) {
        const archived = archiveReviews(cwd);
        if (archived) append(f, { kind: 'x_reviews_archived', phase: 'review', to: archived, head: candidate });
      }
      rs.fullReviewHead = candidate;
      delete rs.reviewedHead;
      save();
    }
    const err = await runReviews(['--full-range', baseSha + '..' + rs.fullReviewHead]);
    if (!err) { rs.reviewedHead = candidate; save(); }
    return err;
  };
  const checks = async (candidate: string): Promise<(Result & { final?: boolean }) | null> => {
    const noteFail = (r: Result | null) => { if (r) append(f, { kind: 'x_check', phase: r.stage, stage: r.stage, ok: false, msg: r.msg.slice(0, 400) }); return r; };
    const gate = await ph('sensors', () => { const r = runFast(cwd, cfg, undefined, { docs, cacheRoot: cwd }); return { ok: r.ok, msg: r.results.flatMap((x) => x.messages).join('\n') }; });
    if (!gate.ok) return noteFail({ ok: false, stage: 'sensors', msg: gate.msg });
    const tr = await ph('trace', () => cmd(['trace', '--spec', join(dir, 'spec.md')])); if (tr.status !== 0) return noteFail({ ok: false, stage: 'trace', msg: tr.stdout });
    const sc = cmd(['scope', 'check', '--plan', planFile, '--base', baseSha]); if (sc.status !== 0) return { ok: false, stage: 'scope', msg: sc.stderr };
    // the judge and both reviews read the same finished branch and do not depend on each other: run them concurrently
    const [j, reviewErr] = await Promise.all([
      ph('judge', () => cmdAsync(['judge', '--spec', join(dir, 'spec.md'), '--task', 'run', '--base', baseSha])),
      ensureReviews(candidate),
    ]);
    if (j.status === BUDGET_EXIT) return { ...noteFail({ ok: false, stage: 'judge', msg: 'judge call stopped: ' + j.stderr.trim() })!, final: true }; // no re-judge, no fix task
    if (reviewErr) return { ...noteFail({ ok: false, stage: 'review', msg: reviewErr })!, final: true }; // before the judge verdict: a failed review never becomes a fix task
    if (j.status !== 0) return noteFail({ ok: false, stage: 'judge', msg: j.stdout });
    return null;
  };
  const reviewText = () => ['code-review', 'security-review'].map((k) => { const f = join(cwd, '.daylight/reviews', k + '.txt'); return existsSync(f) ? '## ' + k + '\n' + readFileSync(f, 'utf8').slice(0, 6000) : ''; }).join('\n');
  /** Reviews a passed fix's diff, then closes the findings it was fed. Saved in run state until it succeeds, so a resume runs it again. */
  const reviewFix = async (): Promise<{ stage: string; msg: string } | null> => {
    const { intent, range, fed } = rs.pendingReview;
    const err = await runReviews(['--intent', intent, '--range', range]);
    if (err) return { stage: 'review', msg: err };
    if (fed) {
      const fresh = ['code-review', 'security-review'].flatMap((k) => { const p = join(cwd, '.daylight/reviews', k + '.' + intent + '.txt'); return existsSync(p) ? parseFindings(readFileSync(p, 'utf8')) : []; });
      const newBlocking = classifyFindings(fresh).blocking, closed = closedFindings(cwd, intent, fed, newBlocking);
      markAddressed(cwd, closed, intent);
      append(f, { kind: 'x_findings_addressed', phase: 'fix', task: intent, count: closed.length, fed: fed.length, new_blocking: newBlocking.length });
    }
    const [before, after] = range.split('..');
    if (rs.reviewedHead === before) rs.reviewedHead = after;
    delete rs.pendingReview; save();
    return null;
  };
  /** ADR-019: a fix task is a normal task (generator + evaluator + sensors) with broad paths, kept out of plan.json with a unique id per session.
   *  Both reviews re-read the diff of every passed fix. kind 'findings': fed review findings, it must prove each with a FIX-tagged regression test
   *  that fails first, and a finding is marked addressed only on that evidence (closedFindings). kind 'checks' (sensors, trace, judge, prose feedback) has no red step. */
  const fixTask = async (round: number, feedback: string, kind: 'findings' | 'checks', fed: any[] = [], ciHead?: string): Promise<{ stage: string; msg: string } | null> => {
    const repairs = (rs.ciRepairTasks ??= {});
    let id = ciHead ? repairs[ciHead] : undefined;
    const resumed = !!id;
    if (!id) {
      rs.fixCount = (rs.fixCount ?? 0) + 1;
      id = 'fix' + rs.fixCount;
      if (ciHead) repairs[ciHead] = id;
      save();
    }
    const pre = git(cwd, ['rev-parse', 'HEAD']).stdout.trim();
    const t = { id, title: 'Address ' + (kind === 'findings' ? 'review findings' : 'failed checks') + ' (round ' + round + ')', acs: [] as string[], paths: ['src/', 'tests/', 'scripts/', 'docs/', 'package.json', 'Dockerfile', 'docker-compose.yml', '.dockerignore', ...DOC_FILES], deps: [] as string[], size: 'medium' as const, tdd: kind === 'findings' ? undefined : false, fix: kind === 'findings', feedback };
    const s = await ph('fix', () => runInner(cwd, [t], cfg, { spec: join(dir, 'spec.md'), integrate: true, phase: 'fix', resume: resumed, sensors: (wt) => sense(wt, docs) }));
    if (s[t.id] !== 'passed') return { stage: 'fix', msg: 'fix task not passed' };
    // every passed fix lands code: both reviews read its diff (new blocking findings reach Gate 2 through the per-fix review files)
    const range = pre + '..' + git(cwd, ['rev-parse', 'HEAD']).stdout.trim();
    rs.pendingReview = { intent: t.id, range, ...(kind === 'findings' ? { fed } : {}) }; save();
    return reviewFix();
  };
  const gate2Evidence = (): Evidence => {
    const rd = (p: string) => (existsSync(join(cwd, p)) ? readFileSync(join(cwd, p), 'utf8') : undefined);
    const tr = rd('.daylight/trace.json');
    const judge = [...loadEvents(f)].reverse().find((e) => e.kind === 'verdict' && e.role === 'judge')?.verdict;
    const rdir = join(cwd, '.daylight/reviews'), extra = existsSync(rdir) ? readdirSync(rdir).filter((n) => /^(code|security)-review\.[\w-]+\.txt$/.test(n)) : [];
    const reviews: Record<string, string | undefined> = { 'code-review': rd('.daylight/reviews/code-review.txt'), 'security-review': rd('.daylight/reviews/security-review.txt') };
    for (const n of extra) reviews[n.replace(/\.txt$/, '')] = rd('.daylight/reviews/' + n); // re-reviews of each fix diff
    return { matrix: tr ? JSON.parse(tr).rows : [], sensorsOk: true, scopeErrors: [], judge: judge === 'pass' || judge === 'fail' || judge === 'inconclusive' ? judge : 'missing', reviews, addressed: addressedKeys(cwd) };
  };
  const rounds = Math.min(2, cfg.retries.design);
  let tier: 'low' | 'medium' | 'high' = 'low', head = '', prDone = false;
  const resumedHead = git(cwd, ['rev-parse', 'HEAD']).stdout.trim();
  const humanDone = humanApprovedHead(cwd, resumedHead); // bug 3: a human approval of this exact head is final; do not re-run checks or the agent approver over it
  if (humanDone) { head = resumedHead; tier = classify(git(cwd, ['diff', '--name-only', baseSha + '...HEAD']).stdout.split('\n').filter(Boolean), '', cfg).tier ?? 'low'; append(f, { kind: 'x_human_gate_kept', phase: 'gate2', head, tier }); }
  if (!humanDone && rs.pendingReview) { // a fix re-review failed last time: it runs before anything judges the branch
    const x = await reviewFix();
    if (x) return stopHuman(x.stage, x.msg, 'escalation', ['.daylight/audit/' + run + '.jsonl']);
  }
  const prGate = load(cwd).gates.pr, lastPr = (prGate.decisions ?? []).at(-1);
  if (!humanDone && prGate.status === 'rejected' && lastPr?.source === 'human' && lastPr.head === resumedHead) { // a person rejected this exact head: their words drive one fix round first
    append(f, { kind: 'x_human_fix', phase: 'fix', head: resumedHead, feedback: prGate.feedback ?? '' });
    const x = await fixTask(1, 'A human reviewer rejected the PR:\n' + (prGate.feedback ?? ''), 'checks');
    if (x) return stopHuman(x.stage, x.stage === 'fix' ? 'fix task for the human review not passed' : x.msg, 'escalation', ['.daylight/audit/' + run + '.jsonl']);
  }
  for (let round = 0; !humanDone && round <= rounds; round++) {
    const candidate = currentHead();
    const bad = await checks(candidate);
    if (currentHead() !== candidate) return stopHuman('review', 'the run branch moved during verification; resume to check the new head', 'escalation', ['.daylight/audit/' + run + '.jsonl']);
    if (bad) { if (bad.stage === 'scope' || bad.final || round === rounds) return stopHuman(bad.stage, bad.msg, 'escalation', ['.daylight/audit/' + run + '.jsonl']); const x = await fixTask(round + 1, bad.stage + ' failed:\n' + bad.msg, 'checks'); if (x) return stopHuman(x.stage, x.msg, 'escalation', ['.daylight/audit/' + run + '.jsonl']); continue; }
    const changed = git(cwd, ['diff', '--name-only', baseSha + '...HEAD']).stdout.split('\n').filter(Boolean);
    tier = classify(changed, '', cfg).tier ?? 'low';
    append(f, { kind: 'x_tier', phase: 'pr', tier, changed: changed.length });
    const pr = await ph('pr', () => (prDone ? cmd(['pr', 'update', '--branch', branch, ...(remote ? [] : ['--local'])]) : cmd(['pr', 'create', '--branch', branch, '--base', o.base, '--title', 'Daylight: ' + wi.title, ...(remote ? [] : ['--local', '--no-push'])])));
    if (pr.status !== 0) return stop('pr', pr.stderr);
    prDone = true; append(f, { kind: 'x_pr', phase: 'pr', out: pr.stdout.trim().slice(0, 200) });
    head = candidate;
    if (remote) { // spec 4: CI on the pushed head is evidence for Gate 2; a red result gets a fix task of its own, not a review fix round
      const c = await ph('ci', () => waitForChecks(cwd, branch, head, cfg));
      append(f, { kind: 'x_ci', phase: 'ci', state: c.state, head, detail: c.detail });
      const evidence = ['.daylight/audit/' + run + '.jsonl', '.daylight/pr-body.md'];
      if (c.state === 'red') {
        const redHeads: string[] = (rs.ciRedHeads ??= []);
        if (!redHeads.includes(head)) { redHeads.push(head); save(); }
        if (redHeads.length >= cfg.ci.max_rounds) return stopHuman('ci', 'CI red on ' + head.slice(0, 7) + ' (' + redHeads.length + ' red heads, ci.max_rounds ' + cfg.ci.max_rounds + '): ' + c.detail, 'escalation', evidence);
        const x = await fixTask(round + 1, 'CI failed:\n' + failureLog(cwd, c.failed), 'checks', [], head);
        if (x) return stopHuman(x.stage, x.msg, 'escalation', ['.daylight/audit/' + run + '.jsonl']);
        round--; continue; // a CI fix does not use up a review fix round
      }
      if (c.state !== 'green' && c.state !== 'skipped') return stopHuman('ci', 'CI ' + c.state + ' on ' + head.slice(0, 7) + ': ' + c.detail, 'escalation', evidence);
      if (c.state === 'skipped') { const u = cmd(['pr', 'update', '--branch', branch]); if (u.status !== 0) return stop('pr', u.stderr); } // the body now says there is no CI
    } else append(f, { kind: 'x_ci', phase: 'ci', state: 'skipped', head, detail: 'no remote' }); // spec 4: no remote, nothing to wait for; audited
    let d: any = { decision: 'reject', feedback: 'unparseable approver output' };
    // ADR-022: Gate 2 is deterministic over the evidence; the Opus approver is consulted only for the high tier
    const ev = gate2Evidence();
    const g2 = gate2(ev);
    append(f, { kind: 'x_gate2_eval', phase: 'gate2', decision: g2.decision, reasons: g2.reasons, blocking: g2.blocking.length, advisory: g2.advisory.length, tier });
    if (g2.decision === 'reject') {
      if (!g2.blocking.length) return stop('gate2', 'Gate 2 evidence incomplete: ' + g2.reasons.join('; '));
      d = { decision: 'reject', feedback: g2.blocking.map(findingFeedback).join('\n') };
      decide(cwd, 'pr', { decision: 'reject', source: 'agent', feedback: d.feedback, dir, cap: cfg.retries.design, model: 'deterministic', head });
    } else if (tier !== 'high') {
      decide(cwd, 'pr', { decision: 'approve', source: 'agent', feedback: '', scores: {}, dir, cap: cfg.retries.design, model: 'deterministic', head });
    } else {
      const stopped = await ph('gate2', async (): Promise<Result | undefined> => {
        const a = await ask('approver', 'gate2', cfg.models.approver, 'high', 'Apply the pr-rubric skill (' + join(PLUGIN, 'skills/pr-rubric/SKILL.md') + ') to this PR. Body: .daylight/pr-body.md. Diff stat:\n' + git(cwd, ['diff', '--stat', baseSha + '...HEAD']).stdout + '\nReply ONLY JSON {"decision":"approve|reject","scores":{},"feedback":""}');
        if (a.over) return stopBudget('gate2', 'approver', a.over);
        try { d = extractJson(a.text); } catch { /* keep reject */ }
        decide(cwd, 'pr', { decision: d.decision, source: 'agent', feedback: d.feedback, scores: d.scores, dir, cap: cfg.retries.design, model: cfg.models.approver, head });
        return undefined;
      });
      if (stopped) return stopped;
    }
    const st = load(cwd).gates.pr.status;
    if (st === 'escalated') return stopHuman('gate2', 'Gate 2 escalated to a human after repeated rejections', 'pr', ['.daylight/pr-body.md', '.daylight/trace.json', '.daylight/reviews/']);
    if (st === 'approved') break;
    if (round === rounds) return stopHuman('gate2', 'Gate 2 still rejecting after ' + rounds + ' fix rounds: ' + d.feedback, 'pr', ['.daylight/pr-body.md', '.daylight/trace.json', '.daylight/reviews/']);
    // findings are closed on evidence in reviewFix; a reject without blocking findings (the high-tier approver) still needs a fix, with no findings to close
    const x = await fixTask(round + 1, 'Gate 2 reviewer rejected:\n' + d.feedback + '\n' + reviewText(), g2.blocking.length ? 'findings' : 'checks', g2.blocking);
    if (x) return stopHuman(x.stage, x.msg, 'escalation', ['.daylight/audit/' + run + '.jsonl']);
  }
  const sat = cmd(['gate', 'satisfied', 'pr', '--tier', tier, '--head', head]);
  if (sat.status !== 0) return stopHuman('gate2', 'Gate 2 not satisfied (a human decision is needed): ' + sat.stdout, 'pr', ['.daylight/pr-body.md', '.daylight/trace.json', '.daylight/reviews/']);
  if (git(cwd, ['rev-parse', '--verify', baseRef]).stdout.trim() !== baseSha) return stop('merge', 'base branch ' + o.base + ' moved from ' + baseSha + '; start a new run against the updated base');
  const baseCheckout = git(cwd, ['checkout', '-q', o.base]);
  if (baseCheckout.status !== 0) return stop('merge', 'could not check out the base branch: ' + baseCheckout.stderr.trim());
  const mg = await ph('merge', () => cmd(['pr', 'merge', '--branch', branch, '--tier', tier, '--base', o.base, ...(remote ? [] : ['--local'])]));
  if (mg.status !== 0) return stop('merge', mg.stderr);
  const dep = await ph('deploy', () => cmd(['deploy', '--head', head]));
  append(f, { kind: 'x_deploy_result', phase: 'deploy', ok: dep.status === 0, head, out: (dep.stdout + dep.stderr).slice(-300) });
  await ph('reflect', () => cmd(['reflect', '--run', run]));
  return dep.status === 0 ? { ok: true, stage: 'done', msg: 'deployed; ' + dep.stdout.trim(), report: writeReport() } : stop('deploy', dep.stdout + dep.stderr);
}

/** Per-phase seconds, tokens and the demo evidence summary, computed from the audit log only. */
export function summarize(file: string, extra: object = {}) {
  const evs = loadEvents(file), phases: any[] = [];
  for (const name of [...new Set(evs.filter((e) => e.kind === 'phase').map((e) => e.name))]) {
    let seconds = 0, open = 0;
    for (const x of evs.filter((e) => e.kind === 'phase' && e.name === name)) { if (x.status === 'start') open = Date.parse(x.ts); else if (open) { seconds += (Date.parse(x.ts) - open) / 1000; open = 0; } }
    const tokens: Record<string, { in: number; out: number }> = {};
    for (const u of evs.filter((x) => x.kind === 'x_usage' && x.phase === name)) { const t = (tokens[u.model] ??= { in: 0, out: 0 }); t.in += (u.usage?.input_tokens ?? 0) + (u.usage?.cache_creation_input_tokens ?? 0); t.out += u.usage?.output_tokens ?? 0; }
    phases.push({ phase: name, seconds, tokens, cost_usd: evs.filter((x) => x.kind === 'x_usage' && x.phase === name).reduce((a, x) => a + (x.cost_usd ?? 0), 0) });
  }
  const dep = evs.find((e) => e.kind === 'x_deploy_result'), sm = [...evs].reverse().find((e) => e.kind === 'x_deploy' && e.stage === 'smoke');
  const gates = Object.fromEntries(['design', 'pr'].map((g) => [g, [...evs].reverse().find((e) => e.kind === 'gate' && e.gate === g && e.decision !== 'invalidated')?.source ?? null]));
  const reviewed = (r: string) => evs.some((e) => e.kind === 'x_review' && e.review === r), prEv = [...evs].reverse().find((e) => e.kind === 'x_pr');
  let url: string | null = null; try { url = prEv ? JSON.parse(prEv.out).url ?? null : null; } catch { /* PR output was not JSON */ }
  const run = (extra as { run?: string }).run ?? evs[0]?.run;
  const cmds = evs.filter((e) => e.kind === 'x_cmd'), usage = evs.filter((e) => e.kind === 'x_usage');
  const span = evs.length ? (Date.parse(evs[evs.length - 1].ts) - Date.parse(evs[0].ts)) / 1000 : 0;
  const totals = {
    seconds: span, cost_usd: usage.reduce((a, x) => a + (x.cost_usd ?? 0), 0), unmetered_calls: usage.filter((x) => x.unmetered).length,
    suite_runs: { harness: cmds.filter((x) => !x.cached).length, generator: evs.filter((e) => e.kind === 'tool_pre' && e.tool === 'Bash' && isTestCommand(bashCommand(e.summary?.input))).length, harness_seconds: cmds.reduce((a, x) => a + (x.seconds ?? 0), 0) },
    cache_hits: cmds.filter((x) => x.cached).length,
    human: { touchpoints: touchpoints(file).count, wait_minutes: evs.filter((e) => e.kind === 'x_human_wait').reduce((a, x) => a + (x.seconds ?? 0), 0) / 60 },
  };
  return { phases, totals, touchpoints: touchpoints(file).count, gates, deploy: { ok: !!dep?.ok }, smoke: { ok: !!sm?.ok }, pr: { url, branch: 'daylight/run-' + run, code_review: reviewed('code-review'), security_review: reviewed('security-review') }, ...extra };
}
