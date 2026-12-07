// Reuses: the project's own formatters (sensors.autofix commands) and a git tree snapshot (temporary GIT_INDEX_FILE). Glue: pick the changed files the task may edit, run each fixer on them, undo any write outside them.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { git } from './worktree.ts';
import { isEditable } from './contract.ts';
import { globRe } from './tiers.ts';
import { quote } from './tdd.ts';
import { cmdTimeoutS } from './sensors.ts';
import { append, auditFile } from './lib/events.ts';

const zlist = (out: string) => out.split('\0').filter(Boolean);
/** A symlink would let a fixer write through to a file that is not a target, possibly outside the worktree. */
const isFile = (p: string) => { try { return lstatSync(p).isFile(); } catch { return false; } };

/** Files the branch and the worktree changed since the task started: committed, staged, unstaged and untracked. Deleted files are excluded. */
export function changedFiles(wt: string, base: string): string[] {
  const from = git(wt, ['merge-base', base, 'HEAD']).stdout.trim() || base;
  const tracked = zlist(git(wt, ['diff', '--name-only', '--no-renames', '--diff-filter=d', '-z', from]).stdout);
  const untracked = zlist(git(wt, ['ls-files', '--others', '--exclude-standard', '-z']).stdout);
  return [...new Set([...tracked, ...untracked])].filter((f) => existsSync(join(wt, f)));
}

export function autofixTargets(changed: string[], o: { editable: string[]; protectedGlobs: string[]; propertyGlobs: string[]; attempt: number }): string[] {
  const barred = [...o.protectedGlobs, ...(o.attempt >= 2 ? o.propertyGlobs : [])].map(globRe); // ADR-026, as in the guard hook
  return changed.filter((f) => isEditable(f, o.editable) && !barred.some((re) => re.test(f)));
}

/** Tree ids of the worktree as it is now, written through a throwaway index so the real one is never touched. */
function snapshotter(wt: string, dir: string) {
  const index = join(dir, 'index'), env = { ...process.env, GIT_INDEX_FILE: index };
  const real = resolve(wt, git(wt, ['rev-parse', '--git-path', 'index']).stdout.trim());
  if (existsSync(real)) copyFileSync(real, index); // keeps tracked-but-ignored files in the snapshot
  return (): string => {
    if (existsSync(index)) utimesSync(index, 1, 1); // an old index makes git compare contents, not just timestamps
    const add = spawnSync('git', ['add', '-A'], { cwd: wt, env, encoding: 'utf8' });
    const tree = spawnSync('git', ['write-tree'], { cwd: wt, env, encoding: 'utf8' });
    return add.status === 0 && tree.status === 0 ? tree.stdout.trim() : '';
  };
}

export interface AutofixResult { changed: string[]; reverted: string[]; failed: string[] }
export function runAutofix(wt: string, targets: string[], entries: { glob: string; cmd: string }[], cfg: any, audit: { file?: string; phase?: string; task?: string; attempt?: number } = {}): AutofixResult {
  const res: AutofixResult = { changed: [], reverted: [], failed: [] };
  const files = targets.filter((f) => isFile(join(wt, f)));
  const jobs = entries.map((e) => ({ cmd: e.cmd, files: files.filter((f) => globRe(e.glob).test(f)) })).filter((j) => j.files.length);
  if (!jobs.length) return res;
  const dir = mkdtempSync(join(tmpdir(), 'daylight-autofix-'));
  try {
    const snapshot = snapshotter(wt, dir), before = snapshot();
    if (!before) res.failed = jobs.map((j) => j.cmd); // without a snapshot the boundary cannot be enforced, so nothing runs
    else {
      const { NODE_TEST_CONTEXT: _nested, ...env } = process.env;
      for (const j of jobs) {
        const r = spawnSync('bash', ['-c', j.cmd.split('{files}').join(j.files.map(quote).join(' '))], { cwd: wt, env, encoding: 'utf8', timeout: cmdTimeoutS(cfg) * 1000 });
        if (r.status !== 0) res.failed.push(j.cmd);
      }
      restoreOthers(wt, before, snapshot(), new Set(files), res);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const { file = auditFile(wt), ...fields } = audit;
  append(file, { kind: 'x_autofix', ...fields, ...res });
  return res;
}

/** Sorts what changed between the two snapshots: a target keeps its fix, everything else goes back to how it was. */
function restoreOthers(wt: string, before: string, after: string, targets: Set<string>, res: AutofixResult): void {
  if (!after) throw new Error('autofix: could not snapshot ' + wt + ' after the fixers ran, so their writes cannot be checked');
  const diff = zlist(git(wt, ['diff-tree', '-r', '--no-renames', '--name-status', '-z', before, after]).stdout);
  const restore: string[] = [];
  for (let i = 0; i < diff.length; i += 2) {
    const status = diff[i], f = diff[i + 1];
    if (targets.has(f)) { res.changed.push(f); continue; }
    res.reverted.push(f);
    if (status === 'A') rmSync(join(wt, f), { force: true }); else restore.push(f); // additions go first: one may sit where a removed file belongs
  }
  if (restore.length && git(wt, ['--literal-pathspecs', 'restore', '--source=' + before, '--worktree', '--', ...restore]).status !== 0) throw new Error('autofix: could not restore ' + restore.join(', ') + ' in ' + wt);
}
