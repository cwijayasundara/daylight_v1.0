// Reuses: the claude CLI's own isolation and spend flags (--setting-sources, --strict-mcp-config, --tools, --max-budget-usd). Glue: one argument list per role and one reading of a failed result.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), '..');
export type Role = 'generator' | 'evaluator' | 'judge' | 'design' | 'plan' | 'approver' | 'gate' | 'review' | 'wiki' | 'dream';
const READ = 'Read,Grep,Glob';
export const ROLE_TOOLS: Record<Role, string> = {
  generator: 'Read,Write,Edit,Bash,Grep,Glob',
  design: 'Read,Write,Edit,Glob,Grep,Bash,WebFetch,WebSearch',
  plan: 'Read,Write,Edit,Glob,Grep,Bash',
  evaluator: READ, judge: READ, approver: READ, dream: READ,
  gate: 'Read', wiki: 'Read',
  review: 'Read,Grep,Glob,Bash,Agent,Skill', // /code-review uses subagents and skills
};

/** Arguments for one headless claude call: isolated from user settings and MCP servers, limited to the role's tools and budget. */
export function agentArgs(role: Role, prompt: string, cfg: any, o: { model?: string; effort?: string; agent?: string } = {}): string[] {
  const opt = (flag: string, v?: string) => (v ? [flag, v] : []);
  return ['-p', prompt, ...opt('--agent', o.agent), ...opt('--model', o.model), ...opt('--effort', o.effort),
    ...(cfg.agents.inherit_user_settings ? [] : ['--setting-sources', 'project,local', '--strict-mcp-config']),
    '--plugin-dir', PLUGIN, '--output-format', 'json', '--tools', ROLE_TOOLS[role], '--allowedTools', ROLE_TOOLS[role],
    '--max-budget-usd', String(cfg.agents.max_budget_usd[role])];
}

export const BUDGET_EXIT = 2; // `daylight judge` exits with this so the pipeline can tell a spent budget from a veto
/** The detail when the call hit its budget, else undefined. */
export const overBudget = (r: { code: number; stdout: string }): string | undefined => { const f = agentFailure(r); return f?.kind === 'budget' ? f.detail : undefined; };

/** Why a call failed, or null. 'budget' means the call hit --max-budget-usd: another identical call would hit it again. */
export function agentFailure(r: { code: number; stdout: string }): { kind: 'budget' | 'error'; detail: string } | null {
  let j: any;
  try { j = JSON.parse(r.stdout); } catch { /* no JSON result: the exit code decides */ }
  if (r.code === 0 && !j?.is_error) return null;
  const detail = String(j?.errors?.join('; ') || j?.subtype || 'claude exited ' + r.code);
  return j?.subtype === 'error_max_budget_usd' ? { kind: 'budget', detail: 'budget exceeded: ' + detail } : { kind: 'error', detail };
}
