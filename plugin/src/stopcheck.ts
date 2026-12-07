// Reuses: autofix.ts (changedFiles, autofixTargets, runAutofix), sensors.ts runFast/format, contract.ts scopeViolations, lib/events.ts ledger, the Claude Code Stop hook protocol. Glue: the generator cannot stop while cheap checks fail.
// Claude Code Stop protocol: JSON {"decision":"block","reason"} on stdout makes the session address the findings instead of stopping.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { autofixTargets, changedFiles, runAutofix } from './autofix.ts';
import { format, runFast, type Res } from './sensors.ts';
import { scopeViolations } from './contract.ts';
import { append, auditFile } from './lib/events.ts';
import { git } from './worktree.ts';

/** The worktree the session works in: the session may have cd-ed into a subdirectory, so the payload cwd is only where to ask git. */
export function worktreeRoot(from: string): string {
  const r = git(from, ['rev-parse', '--show-toplevel']);
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : from;
}

/** What runTask hands the generator session in DAYLIGHT_STOP_CONTRACT. */
export interface StopContract { task: { id: string; paths: string[] }; base: string; editable: string[]; attempt: number; sensors: any; guard: { protected_paths?: string[]; property_globs?: string[] }; blocks: number }
/** Sensors too slow or too partial to run on every stop: the loop runs them after the session. */
export const SLOW = ['tests', 'coverage', 'properties', 'docs'];
export const stopCounter = (root: string, task: string, attempt: number) => join(root, '.daylight/stop', task + '-' + attempt);

export function stopCheck(cwd: string, c: StopContract, file = auditFile(cwd)): { ok: boolean; reason: string; failed: string[] } {
  const guard = { protected_paths: c.guard?.protected_paths ?? [], property_globs: c.guard?.property_globs ?? [] };
  const cfg = { sensors: { ...c.sensors, required: (c.sensors.required ?? []).filter((n: string) => !SLOW.includes(n)) }, guard };
  const changed = changedFiles(cwd, c.base); // before any tool runs: files a fixer or sensor writes are not the generator's scope violation
  if (cfg.sensors.autofix?.length) {
    try {
      const targets = autofixTargets(changed, { editable: c.editable, protectedGlobs: guard.protected_paths, propertyGlobs: guard.property_globs, attempt: c.attempt });
      runAutofix(cwd, targets, cfg.sensors.autofix, cfg, { file, phase: 'stop', task: c.task.id, attempt: c.attempt });
    } catch (e) { console.error('daylight stopcheck autofix error: ' + (e as Error).message); } // the checks still run on the unfixed files
  }
  const { results } = runFast(cwd, cfg, undefined, { audit: false }); // no cacheRoot: never cached; no sensor/x_cmd events: unfinished work is not a gate result
  const scope = scopeViolations(changed, c.task, guard.protected_paths, c.editable);
  const all: Res[] = [...results, { name: 'scope', ok: !scope.length, messages: scope }];
  const ok = all.every((r) => r.ok), failed = all.filter((r) => !r.ok).map((r) => r.name);
  return { ok, failed, reason: ok ? '' : 'Daylight checks failed — fix these before stopping:\n' + format(all.filter((r) => !r.ok), Number(c.sensors.output_line_cap) || 20) };
}

if (process.argv[1]?.endsWith('stopcheck.ts')) {
  try {
    const raw = process.env.DAYLIGHT_STOP_CONTRACT;
    if (process.env.DAYLIGHT_ROLE === 'generator' && raw) {
      const p = JSON.parse(readFileSync(0, 'utf8') || '{}'), cwd = worktreeRoot(p.cwd ?? process.cwd());
      const c = JSON.parse(raw) as StopContract, limit = Number(c.blocks) || 0;
      if (limit > 0) { // inner.stop_blocks 0 disables the hook: no autofix, no sensors, no audit
        const root = process.env.DAYLIGHT_AUDIT_ROOT || cwd, file = auditFile(cwd), t0 = Date.now();
        let res: { ok: boolean | null; reason: string; failed: string[] } = { ok: null, reason: '', failed: [] }, blocked = false, error: string | undefined;
        try {
          res = stopCheck(cwd, c, file);
          const counter = stopCounter(root, c.task.id, c.attempt);
          const used = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) || 0 : 0;
          blocked = res.ok === false && used < limit;
          if (blocked) { mkdirSync(join(root, '.daylight/stop'), { recursive: true }); writeFileSync(counter, String(used + 1)); }
        } catch (e) { error = (e as Error).message; console.error('daylight stopcheck error: ' + error); }
        finally { append(file, { kind: 'x_stop_check', phase: 'stop', task: c.task.id, attempt: c.attempt, ok: res.ok, blocked, failed: res.failed, seconds: (Date.now() - t0) / 1000, ...(error ? { error } : {}) }); }
        if (blocked) console.log(JSON.stringify({ decision: 'block', reason: res.reason }));
      }
    }
  } catch (e) { console.error('daylight stopcheck error: ' + (e as Error).message); }
}
