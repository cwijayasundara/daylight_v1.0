// Reuses: reviewFindings/classify from review.ts (AC-60 blocking rule). Glue: Gate 2 as a pure function of evidence, so approval is deterministic and testable.
import { reviewFindings, classify } from './review.ts';
import { findingKey, fixTag } from './reviewledger.ts';

export interface Evidence {
  matrix: { ac: string; result: string }[];
  sensorsOk: boolean;
  scopeErrors: string[];
  judge: 'pass' | 'fail' | 'inconclusive' | 'missing';
  /** raw reviewer output by kind; a missing key means the review did not run */
  reviews: Record<string, string | undefined>;
  /** findingKey()s of blocking findings a fix task closed on evidence (closedFindings) */
  addressed?: string[];
}
export interface Gate2Result { decision: 'approve' | 'reject'; reasons: string[]; blocking: any[]; advisory: any[] }
const REVIEWS = ['code-review', 'security-review'];
/** One line per finding for the fix task: the repro when there is one, else the reviewer's failure scenario. */
export const findingFeedback = (f: any): string => '- [' + fixTag(f) + '] ' + f.file + ':' + f.line + ' ' + (f.summary ?? '') + (f.repro ? ' (repro: ' + f.repro + ')' : f.failure_scenario ? ' (scenario: ' + f.failure_scenario + ')' : '');

export function gate2(e: Evidence): Gate2Result {
  const reasons: string[] = [];
  if (!e.matrix.length) reasons.push('traceability matrix is empty');
  const notPass = e.matrix.filter((r) => r.result !== 'PASS');
  if (notPass.length) reasons.push('matrix not all PASS: ' + notPass.map((r) => r.ac + ' ' + r.result).join(', '));
  if (!e.sensorsOk) reasons.push('sensors are not green');
  if (e.scopeErrors.length) reasons.push('scope drift: ' + e.scopeErrors.join('; '));
  if (e.judge !== 'pass') reasons.push('run judge verdict is ' + e.judge);
  const findings: any[] = [];
  for (const k of REVIEWS) if (e.reviews[k] === undefined) reasons.push(k + ' is missing');
  for (const [kind, text] of Object.entries(e.reviews)) {
    if (text === undefined) continue;
    const parsed = reviewFindings(text);
    if (parsed) findings.push(...parsed);
    else reasons.push(kind + ' has no usable review verdict');
  }
  const done = new Set(e.addressed ?? []), all = classify(findings);
  const blocking = all.blocking.filter((f) => !done.has(findingKey(f))), advisory = all.advisory;
  if (blocking.length) reasons.push(blocking.length + ' blocking finding(s): ' + blocking.map((f) => f.file + ':' + f.line).join(', '));
  return { decision: reasons.length ? 'reject' : 'approve', reasons, blocking, advisory };
}
