// Reuses: the .daylight/reviews artefacts. Glue: a once-per-intent ledger so /code-review and /security-review never run twice on the same PR (ship-style review once, then verify fixes).
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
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
function write(cwd: string, l: Ledger) { mkdirSync(join(cwd, '.daylight/reviews'), { recursive: true }); writeFileSync(ledgerFile(cwd), JSON.stringify(l, null, 2)); }

/** The earlier review of this kind for this intent, if its artefact is still on disk. */
export function reviewed(cwd: string, intent: string, kind: string): ReviewEntry | undefined {
  const e = readLedger(cwd).reviews[reviewKey(intent, kind)];
  return e && existsSync(e.file) ? e : undefined;
}
export function recordReview(cwd: string, e: Omit<ReviewEntry, 'at'>) {
  const l = readLedger(cwd); l.reviews[reviewKey(e.intent, e.kind)] = { ...e, at: new Date().toISOString() }; write(cwd, l);
}
export function markAddressed(cwd: string, findings: any[], by?: string) {
  const l = readLedger(cwd); l.addressed = [...new Set([...l.addressed, ...findings.map(findingKey)])];
  if (by) for (const f of findings) (l.addressedBy ??= {})[findingKey(f)] = by;
  write(cwd, l);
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
