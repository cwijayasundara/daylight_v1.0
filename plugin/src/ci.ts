// Reuses: gh (pr view for check results, run view for failed logs) and the yaml parser. Glue: reduce GitHub Actions and external checks on one head SHA to one state.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { git } from './worktree.ts';

export interface Check { name: string; url: string }
type Rollup = 'green' | 'red' | 'pending' | 'none';
const PASSED = ['SUCCESS', 'NEUTRAL', 'SKIPPED'], TRIGGERS = ['push', 'pull_request', 'pull_request_target'];
const LOG_LINES = 150, LOG_CHARS = 8000, MAX_READ_FAILURES = 3;
const WORKFLOWS = '.github/workflows', YAML_FILE = /\.ya?ml$/;

export const gh = (cwd: string, args: string[]) => spawnSync(process.env.DAYLIGHT_GH || 'gh', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const isStatus = (c: any) => c.__typename === 'StatusContext';
const unfinished = (c: any) => (isStatus(c) ? ['PENDING', 'EXPECTED'].includes(c.state) : c.status !== 'COMPLETED');
const passed = (c: any) => (isStatus(c) ? c.state === 'SUCCESS' : PASSED.includes(c.conclusion));
const toCheck = (c: any): Check => ({ name: c.name ?? c.context ?? '?', url: c.detailsUrl ?? c.targetUrl ?? '' });

export function summarize(rollup: any[]): { state: Rollup; failed: Check[] } {
  const failed = rollup.filter((c) => !unfinished(c) && !passed(c)).map(toCheck);
  const state = !rollup.length ? 'none' : rollup.some(unfinished) ? 'pending' : failed.length ? 'red' : 'green';
  return { state, failed };
}

export function readChecks(cwd: string, branch: string, head: string): { state: Rollup | 'error'; failed: Check[]; detail: string } {
  const r = gh(cwd, ['pr', 'view', branch, '--json', 'headRefOid,statusCheckRollup']);
  const error = (why: string) => ({ state: 'error' as const, failed: [], detail: 'could not read the checks: ' + why });
  if (r.status !== 0) return error((r.stderr || r.error?.message || 'gh exited ' + r.status).trim());
  let pr: any;
  try { pr = JSON.parse(r.stdout); } catch { return error('gh did not print JSON'); }
  if (pr?.headRefOid !== head) return { state: 'pending', failed: [], detail: 'the PR head is ' + String(pr?.headRefOid).slice(0, 7) + ', not ' + head.slice(0, 7) + ' yet' };
  const s = summarize(pr.statusCheckRollup ?? []);
  return { ...s, detail: s.failed.length ? 'failed: ' + s.failed.map((c) => c.name).join(', ') : 'checks are ' + s.state };
}

/** A workflow that cannot be parsed counts: it cannot prove the repository has no CI. */
function runsOnPr(text: () => string): boolean {
  try {
    const on = parse(text())?.on;
    const events = typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on ?? {});
    return events.some((e) => TRIGGERS.includes(e));
  } catch { return true; }
}

function inWorkingTree(cwd: string): boolean {
  const dir = join(cwd, WORKFLOWS);
  return existsSync(dir) && readdirSync(dir).filter((n) => YAML_FILE.test(n)).some((n) => runsOnPr(() => readFileSync(join(dir, n), 'utf8')));
}

function inCommit(cwd: string, ref: string): boolean {
  const ls = git(cwd, ['ls-tree', '-z', '--name-only', ref, '--', WORKFLOWS + '/']);
  if (ls.status !== 0) return true; // same rule: an unreadable commit proves nothing
  return ls.stdout.split('\0').filter((p) => YAML_FILE.test(p)).some((p) => runsOnPr(() => git(cwd, ['show', ref + ':./' + p]).stdout));
}

/** True when the working tree, or the commit `ref`, has a workflow that runs on a push or a pull request. */
export function hasPrWorkflow(cwd: string, ref?: string): boolean {
  return inWorkingTree(cwd) || (ref !== undefined && inCommit(cwd, ref));
}

export async function waitForChecks(cwd: string, branch: string, head: string, cfg: any): Promise<{ state: 'green' | 'red' | 'skipped' | 'missing' | 'timeout' | 'error'; failed: Check[]; detail: string }> {
  const { timeout_s, appear_s, poll_s } = cfg.ci, start = Date.now();
  for (let failures = 0; ;) {
    const r = readChecks(cwd, branch, head), waited = (Date.now() - start) / 1000;
    failures = r.state === 'error' ? failures + 1 : 0;
    if (r.state === 'green' || r.state === 'red' || (r.state === 'error' && failures >= MAX_READ_FAILURES)) return { ...r, state: r.state };
    if (r.state === 'none' && waited >= appear_s) {
      return hasPrWorkflow(cwd, head)
        ? { state: 'missing', failed: [], detail: 'a workflow runs on pushes or pull requests, but no checks appeared within ' + appear_s + 's' }
        : { state: 'skipped', failed: [], detail: 'no checks and no workflow that runs on pushes or pull requests' };
    }
    if (r.state !== 'error' && waited >= timeout_s) return { state: 'timeout', failed: r.failed, detail: 'checks not finished after ' + timeout_s + 's: ' + r.detail };
    await new Promise((done) => setTimeout(done, poll_s * 1000));
  }
}

/** The tail of each failed Actions run; checks from elsewhere have no log to fetch, so name and URL only. */
export function failureLog(cwd: string, failed: Check[]): string {
  const seen = new Set<string>();
  return failed.map((c) => {
    const title = '### ' + c.name + ' ' + c.url, id = c.url.match(/\/actions\/runs\/(\d+)\//)?.[1];
    if (!id || seen.has(id)) return title;
    seen.add(id);
    const r = gh(cwd, ['run', 'view', id, '--log-failed']);
    if (r.status !== 0) return title;
    return title + '\n' + r.stdout.trimEnd().split('\n').slice(-LOG_LINES).join('\n').slice(-LOG_CHARS);
  }).join('\n');
}
