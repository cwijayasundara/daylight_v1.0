// Reuses: O_EXCL file creation. Glue: one cross-process lock for files that several factory processes update (audit log, review ledger).
import { openSync, closeSync, unlinkSync, renameSync, statSync, writeFileSync } from 'node:fs';

const nap = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Runs fn while holding <path>.lock. A lock older than staleMs is a crashed holder and is taken over (rename first, so two waiters cannot both delete it). */
export function withFileLock<T>(path: string, fn: () => T, o: { staleMs?: number; waitMs?: number } = {}): T {
  const lock = path + '.lock', staleMs = o.staleMs ?? 10000, deadline = Date.now() + (o.waitMs ?? 60000);
  for (;;) {
    try { const fd = openSync(lock, 'wx'); writeFileSync(fd, String(process.pid)); closeSync(fd); break; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      try {
        if (Date.now() - statSync(lock).mtimeMs > staleMs) { const grave = lock + '.stale.' + process.pid + '.' + Date.now(); renameSync(lock, grave); unlinkSync(grave); continue; }
      } catch { /* released or taken over meanwhile */ }
      if (Date.now() > deadline) throw new Error('lock busy: ' + lock);
      nap(2 + Math.floor(Math.random() * 4));
    }
  }
  try { return fn(); } finally { try { unlinkSync(lock); } catch { /* gone */ } }
}
