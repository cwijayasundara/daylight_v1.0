// Reuses: globRe from tiers.ts. Glue: the task contract in ONE place (who may edit what, who can fix a failure) so loop.ts, judge.ts and both prompts agree (deep-dive 2, root cause 2).
import { globRe } from './tiers.ts';
import type { Task } from './plan.ts';

export const TEST_FILE = /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[jt]sx?$|(?:^|\/)test_[^/]+\.py$|_test\.(py|rs)$/;

/** Paths a task may edit: its own plus those of every task in its dependency closure (they ran strictly earlier, so nothing can conflict). */
type TaskRef = Pick<Task, 'id' | 'paths' | 'deps'> & { manifests?: boolean };
/** Root-level dependency manifests and lockfiles. */
export const MANIFEST = /^(pyproject\.toml|uv\.lock|poetry\.lock|requirements[\w.-]*\.txt|package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum)$/;
const MANIFEST_MARK = '<manifests>';
const closure = (id: string, tasks: TaskRef[]) => { const seen = new Set<string>(), walk = (x: string) => { for (const d of tasks.find((t) => t.id === x)?.deps ?? []) if (!seen.has(d)) { seen.add(d); walk(d); } }; walk(id); return seen; };
/** Tasks that may run at the same time as t: neither is in the other's dependency closure. */
export function concurrentWith<T extends TaskRef>(t: TaskRef, tasks: T[]): T[] {
  const mine = closure(t.id, tasks);
  return tasks.filter((x) => x.id !== t.id && !mine.has(x.id) && !closure(x.id, tasks).has(t.id));
}
/** Paths a task may edit: its own plus those of every task in its dependency closure (they ran strictly earlier, so nothing can conflict).
 *  Root dependency manifests are editable when no task can run concurrently with this one, or when the plan marks it manifests: true (the planner then serialises it). */
export function editablePaths(t: TaskRef, tasks: TaskRef[]): string[] {
  const seen = closure(t.id, tasks);
  const own = [...new Set([...t.paths, ...tasks.filter((x) => seen.has(x.id)).flatMap((x) => x.paths)])];
  return t.manifests || concurrentWith(t, tasks).length === 0 ? [...own, MANIFEST_MARK] : own;
}
export const isEditable = (f: string, editable: string[]) => TEST_FILE.test(f) || (MANIFEST.test(f) && editable.includes(MANIFEST_MARK)) || editable.some((p) => p !== MANIFEST_MARK && (f === p || f.startsWith(p)));

/** Messages for changed files that are outside what the task may edit or on the protected list. Test files are always allowed. */
export function scopeViolations(files: string[], t: Pick<Task, 'id' | 'paths'>, protectedGlobs: string[], editable: string[] = t.paths): string[] {
  const out: string[] = [];
  for (const f of files) {
    if (protectedGlobs.some((g) => globRe(g).test(f))) { out.push(f + ' is a protected path (rubrics, sensor config, spec): the generator may not change it'); continue; }
    if (!isEditable(f, editable)) out.push(MANIFEST.test(f) ? f + ' is a dependency manifest: task ' + t.id + ' may change it only if no other task runs concurrently or the plan marks it manifests: true' : f + ' changed by task ' + t.id + ' outside its declared paths (' + editable.filter((p) => p !== MANIFEST_MARK).join(', ') + ')');
  }
  return out;
}
/** True when the previous attempt failed with at least one identical computational message. */
export const repeatsPrevious = (prev: string[] | undefined, now: string[]) => !!prev && now.some((m) => prev.includes(m));

/** File paths named by evaluator citations ("src/main.ts:4", "Dockerfile:1-8 (CMD)"); labels such as "TDD-waiver" are not files. */
export const citedFiles = (citations: string[]): string[] => [...new Set(citations.map((c) => /^([\w./-]+?)(?::\d|\s|$)/.exec(c.trim())?.[1] ?? '').filter((f) => (/[./]/.test(f) || /^(Dockerfile|Makefile)$/.test(f)) && !/^\d/.test(f)))];

export type FailureClass = 'generator' | 'plan' | 'harness' | 'environment';
/** Who can act on this failure. Only the generator class is worth another attempt (deep-dive 2, root cause 5). */
export function classifyFailure(o: { messages: string[]; citations?: string[]; editable: string[]; history?: string[][] }): { cls: FailureClass; reason: string } {
  if (o.messages.some((m) => /^(delivery check failed: )?environment: /.test(m))) return { cls: 'environment', reason: 'the machine, not the code: ' + o.messages.find((m) => /environment: /.test(m))!.replace(/^.*?environment: /, '').slice(0, 200) };
  if (o.messages.some((m) => /^[\w-]+ timed out after \d+s|returned no usable verdict|changed nothing/.test(m))) return { cls: 'harness', reason: 'tooling failure, not the generator' };
  const files = citedFiles(o.citations ?? []);
  if (files.length && files.every((f) => !isEditable(f, o.editable))) return { cls: 'plan', reason: 'every cited file (' + files.join(', ') + ') is outside what this task may edit: the plan or the AC assignment is wrong' };
  const cur = (o.citations ?? []).join('|'), h = o.history ?? []; // identical findings on three consecutive evaluations: the generator is not converging
  if (cur && h.length >= 2 && h.slice(-2).every((x) => x.join('|') === cur)) return { cls: 'plan', reason: 'the same evaluator citations three times in a row: retrying is not converging' };
  return { cls: 'generator', reason: 'generator can act on this feedback' };
}
