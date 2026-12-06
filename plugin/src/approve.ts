// Reuses: gate.decide/prSatisfied, pr.mergePr, deploy.deploy, reflect.reflect. Glue: one human command per gate that records the decision and finishes what the run was waiting for.
import { existsSync, readFileSync, writeFileSync, openSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { decide, prSatisfied } from './gate.ts';
import { mergePr } from './pr.ts';
import { git } from './worktree.ts';
import { classify } from './tiers.ts';
import { append, auditFile, readEvents } from './lib/events.ts';
import { liveRunLock } from './pipeline.ts';

const CLI = join(dirname(fileURLToPath(import.meta.url)), 'cli.ts');
const rsFile = (cwd: string) => join(cwd, '.daylight/run-state.json');
const runState = (cwd: string): any => (existsSync(rsFile(cwd)) ? JSON.parse(readFileSync(rsFile(cwd), 'utf8')) : {});
/** The audit belongs to the run being decided, whatever DAYLIGHT_RUN the shell has. */
function bindRun(cwd: string): any { const rs = runState(cwd); if (!rs.run) throw new Error('no run to decide: .daylight/run-state.json is missing'); process.env.DAYLIGHT_RUN = rs.run; return rs; }
/** The run must be waiting at this gate: the latest gate request names it (and, for pr, the head it was raised for is still the head). --force overrides and is audited. */
function waitingAt(cwd: string, gate: 'design' | 'pr', head: string | undefined, force?: boolean): string | null {
  const req = readEvents(auditFile(cwd)).filter((e) => e.kind === 'x_gate_request').at(-1);
  let why: string | null = null;
  if (!req || req.gate !== gate) why = 'the run is not waiting at ' + (gate === 'pr' ? 'Gate 2' : 'Gate 1') + ' (latest request: ' + (req ? req.gate + ', ' + String(req.subject ?? '').slice(0, 120) : 'none') + ')';
  else if (gate === 'pr' && req.head && head && req.head !== head) why = 'the run branch moved since the Gate 2 request (' + String(req.head).slice(0, 7) + ' -> ' + head.slice(0, 7) + '); resume the run so Gate 2 checks the new head';
  if (why && force) { append(auditFile(cwd), { kind: 'x_approve_forced', phase: gate, gate, reason: why }); return null; }
  return why ? why + ' (use --force to override)' : null;
}
function waited(cwd: string, gate: string) {
  const req = readEvents(auditFile(cwd)).filter((e) => e.kind === 'x_gate_request' && (e.gate === gate || e.gate === 'escalation')).at(-1);
  if (req) append(auditFile(cwd), { kind: 'x_human_wait', phase: gate, gate, seconds: Math.round((Date.now() - Date.parse(req.ts)) / 1000) });
}

/** Resumes the run in the background; output goes to .daylight/run-<id>.log. */
function resumeRun(cwd: string, rs: any): string {
  mkdirSync(join(cwd, '.daylight'), { recursive: true });
  const log = openSync(join(cwd, '.daylight/run-' + rs.run + '.log'), 'a');
  spawn('node', [CLI, 'run', rs.prd, '--resume', '--agents'], { cwd, detached: true, stdio: ['ignore', log, log], env: { ...process.env, DAYLIGHT_RUN: rs.run } }).unref();
  return 'resume: started (log .daylight/run-' + rs.run + '.log)';
}
export async function approve(cwd: string, cfg: any, gate: 'design' | 'pr', o: { feedback?: string; resume?: boolean; force?: boolean } = {}): Promise<{ ok: boolean; steps: string[]; error?: string }> {
  const rs = bindRun(cwd), steps: string[] = [], dir = join(cwd, cfg.design_dir);
  const holder = liveRunLock(cwd);
  if (holder) return { ok: false, steps, error: 'a run is in progress in this checkout (pid ' + holder + '); wait for it to stop' };
  const prHead = gate === 'pr' ? git(cwd, ['rev-parse', 'daylight/run-' + rs.run]).stdout.trim() : undefined;
  const notWaiting = waitingAt(cwd, gate, prHead, o.force);
  if (notWaiting) return { ok: false, steps, error: notWaiting };
  waited(cwd, gate);
  if (gate === 'design') {
    const err = decide(cwd, 'design', { decision: 'approve', source: 'human', feedback: o.feedback, dir, cap: cfg.retries.design });
    if (err) return { ok: false, steps, error: err };
    steps.push('decide: design approved');
    if (o.feedback) { rs.gate1Feedback = o.feedback; rs.gate1Applied = false; writeFileSync(rsFile(cwd), JSON.stringify(rs, null, 2)); steps.push('feedback: stored for every plan task'); }
    if (o.resume !== false && rs.prd) steps.push(resumeRun(cwd, rs));
    return { ok: true, steps };
  }
  const branch = 'daylight/run-' + rs.run, base = rs.base ?? 'main';
  const head = git(cwd, ['rev-parse', branch]).stdout.trim();
  if (!head) return { ok: false, steps, error: 'run branch ' + branch + ' not found' };
  const err = decide(cwd, 'pr', { decision: 'approve', source: 'human', feedback: o.feedback, dir, cap: cfg.retries.design, head });
  if (err) return { ok: false, steps, error: err };
  steps.push('decide: approved ' + head.slice(0, 7));
  const tier = classify(git(cwd, ['diff', '--name-only', base + '...' + head]).stdout.split('\n').filter(Boolean), '', cfg).tier ?? 'low';
  const sat = prSatisfied(cwd, cfg, tier, head);
  if (!sat.ok) return { ok: false, steps, error: 'Gate 2 not satisfied: ' + sat.missing.join('; ') };
  steps.push('satisfied: ' + tier + ' tier');
  if (git(cwd, ['merge-base', '--is-ancestor', head, base]).status === 0) steps.push('merge: already on ' + base);
  else {
    const remote = git(cwd, ['remote']).stdout.trim() !== '';
    const m: any = await mergePr(cwd, cfg, { branch, tier, local: !remote, base });
    if (m.error) return { ok: false, steps, error: m.error };
    steps.push('merge: ' + head.slice(0, 7) + ' into ' + base);
  }
  if (git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim() !== base) git(cwd, ['checkout', '-q', base]);
  if (readEvents(auditFile(cwd)).some((e) => e.kind === 'x_deploy_result' && e.ok === true && e.head === head)) steps.push('deploy: already deployed ' + head.slice(0, 7));
  else {
    const { deploy } = await import('./deploy.ts');
    const d = await deploy(cwd, cfg, head);
    append(auditFile(cwd), { kind: 'x_deploy_result', phase: 'deploy', ok: d.ok, head, out: d.msg.slice(-300) });
    if (!d.ok) return { ok: false, steps, error: 'deploy failed: ' + d.msg };
    steps.push('deploy: ' + d.msg.slice(0, 120));
  }
  const { reflect } = await import('./reflect.ts');
  steps.push('reflect: ' + reflect(cwd, rs.run).length + ' lessons');
  return { ok: true, steps };
}

export async function reject(cwd: string, cfg: any, gate: 'design' | 'pr', o: { feedback: string; resume?: boolean; force?: boolean }): Promise<{ ok: boolean; error?: string; steps?: string[] }> {
  if (!o.feedback?.trim()) return { ok: false, error: 'reject needs --feedback saying what to change' };
  const rs = bindRun(cwd), dir = join(cwd, cfg.design_dir);
  const holder = liveRunLock(cwd);
  if (holder) return { ok: false, error: 'a run is in progress in this checkout (pid ' + holder + '); wait for it to stop' };
  const notWaiting = waitingAt(cwd, gate, gate === 'pr' ? git(cwd, ['rev-parse', 'daylight/run-' + rs.run]).stdout.trim() : undefined, o.force);
  if (notWaiting) return { ok: false, error: notWaiting };
  waited(cwd, gate);
  const head = gate === 'pr' ? git(cwd, ['rev-parse', 'daylight/run-' + rs.run]).stdout.trim() : undefined;
  const err = decide(cwd, gate, { decision: 'reject', source: 'human', feedback: o.feedback, dir, cap: Number.MAX_SAFE_INTEGER, head });
  if (err) return { ok: false, error: err };
  return { ok: true, steps: ['decide: ' + gate + ' rejected', ...(o.resume !== false && rs.prd ? [resumeRun(cwd, rs)] : [])] };
}
