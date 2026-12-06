// Reuses: the .daylight/reviews artefacts. Glue: a once-per-intent ledger so /code-review and /security-review never run twice on the same PR (ship-style review once, then verify fixes).
import { existsSync, readFileSync, writeFileSync, mkdirSync, openSync, closeSync, unlinkSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readEvents, auditFile } from './lib/events.ts';

export interface ReviewEntry { kind: string; intent: string; at: string; file: string; level?: string }
export interface Ledger { reviews: Record<string, ReviewEntry>; addressed: string[]; addressedBy?: Record<string, string> }
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const ledgerFile = (cwd: string) => join(cwd, '.daylight/reviews/ledger.json');
export const reviewKey = (intent: string, kind: string) => sha(intent + '\0' + kind).slice(0, 16);
/** Stable identity of a finding, so a fix round can mark it addressed without re-running the review. */
export const findingKey = (f: { file?: string; line?: number | string; summary?: string }) => String(f.file) + ':' + String(f.line) + ':' + sha(String(f.summary ?? '')).slice(0, 8);

export function readLedger(cwd: string): Ledger {
  try { const j = JSON.parse(readFileSync(ledgerFile(cwd), 'utf8')); return { reviews: j.reviews ?? {}, addressed: j.addressed ?? [], addressedBy: j.addressedBy ?? {} }; } catch { return { reviews: {}, addressed: [], addressedBy: {} }; }
}
/** Atomic replace: a concurrent reader never sees a half-written file. */
function write(cwd: string, l: Ledger) { mkdirSync(join(cwd, '.daylight/reviews'), { recursive: true }); const tmp = ledgerFile(cwd) + '.' + process.pid + '.tmp'; writeFileSync(tmp, JSON.stringify(l, null, 2)); renameSync(tmp, ledgerFile(cwd)); }
const nap = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Read-modify-write under an exclusive lock file: the code and security reviews run as parallel processes and both update the ledger. */
function update(cwd: string, fn: (l: Ledger) => void) {
  mkdirSync(join(cwd, '.daylight/reviews'), { recursive: true });
  const lock = ledgerFile(cwd) + '.lock';
  for (let i = 0; ; i++) {
    try { closeSync(openSync(lock, 'wx')); break; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      try { if (Date.now() - statSync(lock).mtimeMs > 30000) unlinkSync(lock); } catch { /* released meanwhile */ } // a crashed holder
      if (i > 4000) throw new Error('review ledger lock busy: ' + lock);
      nap(5);
    }
  }
  try { const l = readLedger(cwd); fn(l); write(cwd, l); } finally { try { unlinkSync(lock); } catch { /* gone */ } }
}

/** The earlier review of this kind for this intent, if its artefact is still on disk. */
export function reviewed(cwd: string, intent: string, kind: string): ReviewEntry | undefined {
  const e = readLedger(cwd).reviews[reviewKey(intent, kind)];
  return e && existsSync(e.file) ? e : undefined;
}
export function recordReview(cwd: string, e: Omit<ReviewEntry, 'at'>) {
  update(cwd, (l) => { l.reviews[reviewKey(e.intent, e.kind)] = { ...e, at: new Date().toISOString() }; });
}
export function markAddressed(cwd: string, findings: any[], by?: string) {
  update(cwd, (l) => {
    l.addressed = [...new Set([...l.addressed, ...findings.map(findingKey)])];
    if (by) for (const f of findings) (l.addressedBy ??= {})[findingKey(f)] = by;
  });
}
/** The regression-test tag for a finding: tests named with it prove the fix. */
export const fixTag = (f: { file?: string; line?: number | string; summary?: string }) => 'FIX-' + sha(findingKey(f)).slice(0, 8);
/** Findings a fix task closed on evidence: its regression test carrying the finding's tag failed on the pre-fix tree, or it declared a waiver naming the tag.
 *  Nothing closes while the re-review of the fix diff found new blocking findings. */
export function closedFindings(cwd: string, fixId: string, findings: any[], newBlocking: any[]): any[] {
  if (newBlocking.length) return [];
  const evs = readEvents(auditFile(cwd)).filter((e) => e.task === fixId);
  const red = new Set(evs.filter((e) => e.kind === 'x_red_at_base' && e.outcome === 'red').flatMap((e) => e.tags ?? []));
  const waived = evs.filter((e) => e.kind === 'x_tdd_waiver').map((e) => String(e.reason ?? '')).join('\n');
  return findings.filter((f) => red.has(fixTag(f)) || waived.includes(fixTag(f)));
}
export const addressedKeys = (cwd: string) => readLedger(cwd).addressed;
