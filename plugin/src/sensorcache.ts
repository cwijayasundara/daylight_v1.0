// Reuses: git (HEAD tree id, porcelain status) and node:crypto. Glue: a sensor result is reused only for a byte-identical clean tree and identical sensor config.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './worktree.ts';
import type { Res } from './sensors.ts';

const dir = (root: string) => { const d = join(root, '.daylight/sensors'); mkdirSync(d, { recursive: true }); return d; };
/** Key for the committed tree plus sensor config; null when anything (tracked or untracked, not ignored) is uncommitted. */
export function treeKey(cwd: string, cfg: any, extra: string): string | null {
  const st = git(cwd, ['status', '--porcelain']);
  if (st.status !== 0 || st.stdout.trim()) return null;
  const tree = git(cwd, ['rev-parse', 'HEAD^{tree}']);
  if (tree.status !== 0) return null;
  return createHash('sha256').update(tree.stdout.trim() + JSON.stringify(cfg?.sensors ?? {}) + extra).digest('hex');
}
const readCache = (root: string): Record<string, Res[]> => { const f = join(root, '.daylight/sensors/cache.json'); try { return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {}; } catch { return {}; } };
export function cacheGet(root: string, key: string): { ok: true; results: Res[] } | undefined {
  const r = readCache(root)[key];
  return r ? { ok: true, results: r } : undefined;
}
/** Stores only all-passing results: a failure must always be re-run. */
export function cachePut(root: string, key: string, results: Res[]): void {
  if (!results.every((r) => r.ok)) return;
  const c = readCache(root); c[key] = results.map(({ name, ok, messages }) => ({ name, ok, messages }));
  writeFileSync(join(dir(root), 'cache.json'), JSON.stringify(c));
}
export function saveTestsOutput(root: string, key: string, out: string): void { const d = dir(root); writeFileSync(join(d, 'tests.out'), out); writeFileSync(join(d, 'tests.key'), key); }
export function loadTestsOutput(root: string, key: string): string | undefined {
  const d = join(root, '.daylight/sensors');
  try { return readFileSync(join(d, 'tests.key'), 'utf8') === key ? readFileSync(join(d, 'tests.out'), 'utf8') : undefined; } catch { return undefined; }
}
