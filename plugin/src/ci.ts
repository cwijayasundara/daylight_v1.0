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

const RUN_PASSED = ['success', 'neutral', 'skipped'];
/** A green rollup can be read while a workflow is still registering its jobs (needs:): every Actions run for the head must also have completed. */
function confirmRuns(cwd: string, head: string): { state: 'green' | 'red' | 'pending' | 'error'; failed: Check[]; detail: string } {
  const r = gh(cwd, ['run', 'list', '--commit', head, '--json', 'status,conclusion,name,url']);
  if (r.status !== 0) return { state: 'error', failed: [], detail: 'could not read the workflow runs: ' + (r.stderr || r.error?.message || 'gh exited ' + r.status).trim() };
  let runs: any[];
  try { runs = JSON.parse(r.stdout); if (!Array.isArray(runs)) throw new Error('not a list'); } catch { return { state: 'error', failed: [], detail: 'could not read the workflow runs: gh did not print a JSON list' }; }
  const lower = (x: unknown) => String(x ?? '').toLowerCase();
  if (runs.some((x) => lower(x.status) !== 'completed')) return { state: 'pending', failed: [], detail: 'checks are green so far, but a workflow run for the head has not finished' };
  const failed = runs.filter((x) => !RUN_PASSED.includes(lower(x.conclusion))).map((x) => ({ name: String(x.name ?? 'workflow run'), url: String(x.url ?? '') }));
  return failed.length ? { state: 'red', failed, detail: 'failed: ' + failed.map((x) => x.name).join(', ') } : { state: 'green', failed: [], detail: 'checks are green' };
}

export function readChecks(cwd: string, branch: string, head: string): { state: Rollup | 'error'; failed: Check[]; detail: string } {
  const r = gh(cwd, ['pr', 'view', branch, '--json', 'headRefOid,statusCheckRollup']);
  const error = (why: string) => ({ state: 'error' as const, failed: [], detail: 'could not read the checks: ' + why });
  if (r.status !== 0) return error((r.stderr || r.error?.message || 'gh exited ' + r.status).trim());
  let pr: any;
  try { pr = JSON.parse(r.stdout); } catch { return error('gh did not print JSON'); }
  if (pr?.headRefOid !== head) return { state: 'pending', failed: [], detail: 'the PR head is ' + String(pr?.headRefOid).slice(0, 7) + ', not ' + head.slice(0, 7) + ' yet' };
  const s = summarize(pr.statusCheckRollup ?? []);
  if (s.state === 'green') return confirmRuns(cwd, head);
  return { ...s, detail: s.failed.length ? 'failed: ' + s.failed.map((c) => c.name).join(', ') : 'checks are ' + s.state };
}

/** GitHub's branch filter patterns: * stops at /, ** does not, ? is one character. */
const filterRe = (p: string) => new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*|\*|\?/g, (m) => (m === '**' ? '.*' : m === '*' ? '[^/]*' : '[^/]')) + '$');
/** Later patterns win, and a leading ! excludes (GitHub's rule for branches lists). */
const matchesFilter = (patterns: unknown[], name: string) => patterns.map(String).reduce((hit, p) => (p.startsWith('!') ? (filterRe(p.slice(1)).test(name) ? false : hit) : filterRe(p).test(name) || hit), false);
/** Whether a push of `branch` fires this push trigger. Tags-only triggers and branch filters that exclude it do not; paths filters are not judged. */
function pushFires(push: any, branch: string): boolean {
  if (!push || typeof push !== 'object') return true;
  const list = (v: unknown) => (Array.isArray(v) ? v : v == null ? undefined : [v]);
  const only = list(push.branches), ignore = list(push['branches-ignore']);
  if (only) return matchesFilter(only, branch);
  if (ignore) return !matchesFilter(ignore, branch);
  return push.tags === undefined && push['tags-ignore'] === undefined; // only tag filters: a branch push never fires it
}
/** A workflow that cannot be parsed counts: it cannot prove the repository has no CI. */
function runsOnPr(text: () => string, branch: string): boolean {
  try {
    const on = parse(text())?.on;
    if (typeof on === 'string' || Array.isArray(on)) return (typeof on === 'string' ? [on] : on).some((e) => TRIGGERS.includes(e));
    return Object.keys(on ?? {}).some((e) => TRIGGERS.includes(e) && (e !== 'push' || pushFires(on.push, branch)));
  } catch { return true; }
}

function inWorkingTree(cwd: string, branch: string): boolean {
  const dir = join(cwd, WORKFLOWS);
  return existsSync(dir) && readdirSync(dir).filter((n) => YAML_FILE.test(n)).some((n) => runsOnPr(() => readFileSync(join(dir, n), 'utf8'), branch));
}

function inCommit(cwd: string, ref: string, branch: string): boolean {
  const ls = git(cwd, ['ls-tree', '-z', '--name-only', ref, '--', WORKFLOWS + '/']);
  if (ls.status !== 0) return true; // same rule: an unreadable commit proves nothing
  return ls.stdout.split('\0').filter((p) => YAML_FILE.test(p)).some((p) => runsOnPr(() => git(cwd, ['show', ref + ':./' + p]).stdout, branch));
}

/** A name standing for every run branch (daylight/run-<id>) when the caller has none. */
export const RUN_BRANCH = 'daylight/run-x';
/** True when the working tree, or the commit `ref`, has a workflow that runs on a pull request, or on a push of `branch`. */
export function hasPrWorkflow(cwd: string, ref?: string, branch = RUN_BRANCH): boolean {
  return inWorkingTree(cwd, branch) || (ref !== undefined && inCommit(cwd, ref, branch));
}

/** The wait between polls. A real gh is never busy-polled: poll_s below 1 is raised to 1 unless gh is a stub (DAYLIGHT_GH). */
export const pollSeconds = (cfg: any): number => (process.env.DAYLIGHT_GH ? Number(cfg.ci.poll_s) : Math.max(1, Number(cfg.ci.poll_s) || 0));

export async function waitForChecks(cwd: string, branch: string, head: string, cfg: any): Promise<{ state: 'green' | 'red' | 'skipped' | 'missing' | 'timeout' | 'error'; failed: Check[]; detail: string }> {
  const { timeout_s, appear_s } = cfg.ci, poll_s = pollSeconds(cfg), start = Date.now();
  for (let failures = 0, greens = 0; ;) {
    const r = readChecks(cwd, branch, head), waited = (Date.now() - start) / 1000;
    failures = r.state === 'error' ? failures + 1 : 0;
    greens = r.state === 'green' ? greens + 1 : 0; // one green read can precede checks that have not registered yet
    if ((r.state === 'green' && greens >= 2) || r.state === 'red' || (r.state === 'error' && failures >= MAX_READ_FAILURES)) return { ...r, state: r.state };
    if (r.state === 'none' && waited >= appear_s) {
      return hasPrWorkflow(cwd, head, branch)
        ? { state: 'missing', failed: [], detail: 'a workflow runs on pushes or pull requests, but no checks appeared within ' + appear_s + 's' }
        : { state: 'skipped', failed: [], detail: 'no checks and no workflow that runs on pushes or pull requests' };
    }
    if (r.state !== 'error' && r.state !== 'green' && waited >= timeout_s) return { state: 'timeout', failed: r.failed, detail: 'checks not finished after ' + timeout_s + 's: ' + r.detail };
    await new Promise((done) => setTimeout(done, poll_s * 1000));
  }
}

/** The tail of each failed Actions run; checks from elsewhere have no log to fetch, so name and URL only. */
export function failureLog(cwd: string, failed: Check[]): string {
  const seen = new Set<string>();
  return failed.map((c) => {
    const title = '### ' + c.name + ' ' + c.url, id = c.url.match(/\/actions\/runs\/(\d+)(?:\/|$)/)?.[1];
    if (!id || seen.has(id)) return title;
    seen.add(id);
    const r = gh(cwd, ['run', 'view', id, '--log-failed']);
    if (r.status !== 0) return title;
    return title + '\n' + r.stdout.trimEnd().split('\n').slice(-LOG_LINES).join('\n').slice(-LOG_CHARS);
  }).join('\n');
}
