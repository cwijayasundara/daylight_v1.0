// Reuses: Claude Code's own settings mechanism (we only detect and instruct; the plugin never sets the variable) and gh auth status for token scopes.
import { append, auditFile } from './lib/events.ts';
import { gh } from './ci.ts';

const VAR = ['CLAUDE_CODE', 'EXPERIMENTAL', 'CODE_MODE'].join('_');
export type Mode = 'on' | 'off' | 'unknown';
export function detect(v: string | undefined): Mode {
  if (v === undefined || v === '' || v === '0' || v === 'false') return 'off';
  return v === '1' || v === 'true' ? 'on' : 'unknown';
}
export const instruction = () =>
  'Code Mode is a user-level setting (project settings ignore it). Add {"env": {"' + VAR + '": "1"}} to ~/.claude/settings.json and restart Claude Code.';

/** Whether the active gh token may push workflow files; null when gh cannot say. */
function workflowScope(cwd: string): boolean | null {
  const r = gh(cwd, ['auth', 'status', '--active']);
  const scopes = r.status === 0 ? (r.stdout + r.stderr).match(/Token scopes:(.*)/)?.[1] : undefined;
  return scopes === undefined ? null : /\bworkflow\b/.test(scopes);
}
export const scopeInstruction = 'GitHub token has no workflow scope, which pushing .github/workflows files needs. Run: gh auth refresh -s workflow';

export function doctor(cwd: string, env = process.env) {
  const codeMode = detect(env[VAR]);
  const result: { codeMode: Mode; node: string; workflowScope: boolean | null; instruction?: string } = { codeMode, node: process.version, workflowScope: workflowScope(cwd) };
  if (codeMode !== 'on') result.instruction = instruction();
  append(auditFile(cwd), { kind: 'doctor', phase: 'setup', actor: 'daylight', summary: result });
  return result;
}
