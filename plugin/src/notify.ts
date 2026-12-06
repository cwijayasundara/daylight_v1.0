// Reuses: osascript (macOS notifications) or a configured shell command. Glue: one gate-request file plus a best-effort ping when the run needs a human.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { append, auditFile } from './lib/events.ts';

const q = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
/** Writes .daylight/gate-request.md (what is waiting, the evidence, the one command to run) and sends a notification. A notification failure never fails the run. */
export function requestHuman(cwd: string, cfg: any, o: { gate: 'design' | 'pr' | 'escalation'; subject: string; evidence: string[]; command: string; head?: string }): string {
  const file = join(cwd, '.daylight/gate-request.md');
  mkdirSync(join(cwd, '.daylight'), { recursive: true });
  writeFileSync(file, '# ' + o.subject + '\n\nGate: ' + o.gate + '\n\n## Evidence\n' + (o.evidence.map((e) => '- ' + e).join('\n') || '- (none)') + '\n\n## To decide\n\n```\n' + o.command + '\n```\n');
  append(auditFile(cwd), { kind: 'x_gate_request', phase: o.gate, gate: o.gate, subject: o.subject, file, ...(o.head ? { head: o.head } : {}) });
  if (process.env.DAYLIGHT_NOTIFY === 'off') return file;
  const custom = String(cfg?.notify?.command ?? '').trim();
  const cmd = custom || (process.platform === 'darwin' ? 'osascript -e ' + q('display notification ' + JSON.stringify(o.subject) + ' with title "daylight"') : '');
  if (!cmd) return file;
  try {
    const r = spawnSync('bash', ['-c', cmd], { cwd, encoding: 'utf8', timeout: 10000, env: { ...process.env, DAYLIGHT_SUBJECT: o.subject, DAYLIGHT_GATE_REQUEST: file } });
    append(auditFile(cwd), { kind: 'x_notify', phase: o.gate, ok: r.status === 0, exit: r.status, error: r.error ? String(r.error.message) : undefined });
  } catch (e) { append(auditFile(cwd), { kind: 'x_notify', phase: o.gate, ok: false, error: String((e as Error).message) }); }
  return file;
}
