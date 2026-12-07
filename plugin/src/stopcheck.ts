// Reuses: autofix.ts (changedFiles, autofixTargets, runAutofix), sensors.ts runFast/format, contract.ts scopeViolations, lib/events.ts ledger, the Claude Code Stop hook protocol. Glue: the generator cannot stop while cheap checks fail.
// Claude Code Stop protocol: JSON {"decision":"block","reason"} on stdout makes the session address the findings instead of stopping.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { autofixTargets, changedFiles, runAutofix } from './autofix.ts';
import { format, runFast, type Res } from './sensors.ts';
import { scopeViolations } from './contract.ts';
import { append, auditFile } from './lib/events.ts';

/** What runTask hands the generator session in DAYLIGHT_STOP_CONTRACT. */
export interface StopContract { task: { id: string; paths: string[] }; base: string; editable: string[]; attempt: number; sensors: any; guard: { protected_paths?: string[]; property_globs?: string[] }; blocks: number }
/** Sensors too slow or too partial to run on every stop: the loop runs them after the session. */
export const SLOW = ['tests', 'coverage', 'properties', 'docs'];
export const stopCounter = (root: string, task: string, attempt: number) => join(root, '.daylight/stop', task + '-' + attempt);

export function stopCheck(cwd: string, c: StopContract): { ok: boolean; reason: string } {
  const guard = { protected_paths: c.guard?.protected_paths ?? [], property_globs: c.guard?.property_globs ?? [] };
  const cfg = { sensors: { ...c.sensors, required: (c.sensors.required ?? []).filter((n: string) => !SLOW.includes(n)) }, guard };
  if (cfg.sensors.autofix?.length) {
    try {
      const targets = autofixTargets(changedFiles(cwd, c.base), { editable: c.editable, protectedGlobs: guard.protected_paths, propertyGlobs: guard.property_globs, attempt: c.attempt });
      runAutofix(cwd, targets, cfg.sensors.autofix, cfg, { phase: 'stop', task: c.task.id, attempt: c.attempt });
    } catch (e) { console.error('daylight stopcheck autofix error: ' + (e as Error).message); } // the checks still run on the unfixed files
  }
  const { results } = runFast(cwd, cfg); // no cacheRoot: never cached
  const scope = scopeViolations(changedFiles(cwd, c.base), c.task, guard.protected_paths, c.editable);
  const all: Res[] = [...results, { name: 'scope', ok: !scope.length, messages: scope }];
  const ok = all.every((r) => r.ok);
  return { ok, reason: ok ? '' : 'Daylight checks failed — fix these before stopping:\n' + format(all.filter((r) => !r.ok), Number(c.sensors.output_line_cap) || 20) };
}

if (process.argv[1]?.endsWith('stopcheck.ts')) {
  try {
    const raw = process.env.DAYLIGHT_STOP_CONTRACT;
    if (process.env.DAYLIGHT_ROLE === 'generator' && raw) {
      const p = JSON.parse(readFileSync(0, 'utf8') || '{}'), cwd = p.cwd ?? process.cwd();
      const c = JSON.parse(raw) as StopContract;
      const root = process.env.DAYLIGHT_AUDIT_ROOT || cwd, t0 = Date.now();
      const { ok, reason } = stopCheck(cwd, c);
      const counter = stopCounter(root, c.task.id, c.attempt);
      const used = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) || 0 : 0;
      const blocked = !ok && used < (Number(c.blocks) || 0);
      if (blocked) { mkdirSync(join(root, '.daylight/stop'), { recursive: true }); writeFileSync(counter, String(used + 1)); }
      append(auditFile(cwd), { kind: 'x_stop_check', phase: 'stop', task: c.task.id, attempt: c.attempt, ok, blocked, seconds: (Date.now() - t0) / 1000 });
      if (blocked) console.log(JSON.stringify({ decision: 'block', reason }));
    }
  } catch (e) { console.error('daylight stopcheck error: ' + (e as Error).message); }
}
