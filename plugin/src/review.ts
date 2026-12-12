// Reuses: /code-review and /security-review (run headless via claude -p) and the artefacts they print. Glue: capture + blocking rule (AC-60, extended 2026-11-28: important/high/critical findings block too).
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { append, auditFile } from './lib/events.ts';
import { reviewed, recordReview } from './reviewledger.ts';
import { agentArgs, agentFailure } from './agent.ts';
import { resolveConfig } from './config.ts';

/** Reuses validated review output for the same intent and range unless force is set.
 *  An unsuccessful review returns status 1 and removes the active artefact. */
export function capture(cwd: string, kind: 'code-review' | 'security-review', level = 'medium', target = '', o: { intent?: string; force?: boolean; range?: string; fullRange?: string } = {}) {
  const intent = o.intent || target || 'default';
  const range = o.fullRange ?? o.range;
  const prior = o.force ? undefined : reviewed(cwd, intent, kind);
  if (o.force && reviewed(cwd, intent, kind)) append(auditFile(cwd), { kind: 'x_review_forced', phase: 'review', review: kind, intent });
  const hasOrigin = !!process.env.DAYLIGHT_CLAUDE || spawnSync('git', ['rev-parse', '--verify', '-q', 'origin/HEAD'], { cwd, encoding: 'utf8' }).status === 0;
  const cmd = reviewPrompt(kind, level, target, range ?? '', hasOrigin, !!o.fullRange);
  if (prior && prior.range === range && !reviewProblem(readFileSync(prior.file, 'utf8'), cmd)) {
    append(auditFile(cwd), { kind: 'x_review_skipped', phase: 'review', review: kind, intent, range, file: prior.file, reason: 'this range is already reviewed' });
    return { file: prior.file, status: 0, skipped: true as const };
  }
  const r = spawnSync(process.env.DAYLIGHT_CLAUDE || 'claude', agentArgs('review', cmd, resolveConfig(cwd)), { cwd, encoding: 'utf8' });
  let text = r.stdout, usage = null, cost = null;
  try { const j = JSON.parse(r.stdout); text = String(j.result ?? ''); usage = j.usage ?? null; cost = j.total_cost_usd ?? null; } catch { /* raw */ }
  mkdirSync(join(cwd, '.daylight/reviews'), { recursive: true });
  const file = join(cwd, '.daylight/reviews', kind + (o.range ? '.' + intent : '') + '.txt');
  const error = agentFailure({ code: r.status ?? 1, stdout: r.stdout ?? '' })?.detail ?? (text?.trim() ? reviewProblem(text, cmd) : 'empty result');
  if (error) {
    writeFileSync(file + '.failed', r.stdout ?? '');
    rmSync(file, { force: true });
    append(auditFile(cwd), { kind: 'x_review_failed', phase: 'review', review: kind, intent, file: file + '.failed', error });
  } else {
    writeFileSync(file, text);
    recordReview(cwd, { kind, intent, file, level, range });
    append(auditFile(cwd), { kind: 'x_review', phase: 'review', review: kind, file, bytes: text.length, usage, cost_usd: cost, ...(range ? { range, intent } : {}) });
  }
  append(auditFile(cwd), { kind: 'x_usage', phase: 'review', model: kind, ...(usage == null && cost == null ? { usage: null, cost_usd: null, unmetered: true } : { usage, cost_usd: cost }) });
  return { file, status: error ? 1 : 0, skipped: false as const, error };
}
/** An explicit diff range gets a JSON findings prompt. Standalone captures can use the Claude review commands. */
export function reviewPrompt(kind: 'code-review' | 'security-review', level: string, target: string, range: string, hasOrigin: boolean, full = false): string {
  return range ? (full ? 'Review the complete candidate in ' : 'Review the changes in ') + '`git diff ' + range + '` for ' + (kind === 'security-review' ? 'security vulnerabilities' : 'correctness bugs') + '. Return a JSON array of {"file","line","summary","severity","repro"}, or [] only if you completed the review and found no issues. If the review cannot be completed, say what blocked it.'
    : kind === 'code-review' ? ('/code-review ' + level + ' ' + target).trim()
    : hasOrigin ? '/security-review'
    : 'Perform a thorough security review of the changes on this branch compared to its base commit (inspect `git diff` against the base branch). Report any security vulnerabilities as a JSON array of {"file","line","summary","repro"} or [] if none.';
}
const UNKNOWN_COMMAND = /^\s*unknown (?:slash )?(?:command|skill)\b/i;
/** Returns an error when the reply supplies no usable verdict. */
export function reviewProblem(text: string, prompt: string): string | undefined {
  if (UNKNOWN_COMMAND.test(text.trim())) return 'unknown command: ' + text.trim().split('\n')[0].slice(0, 120);
  if (prompt.startsWith('/') && noFindings(text)) return undefined;
  return reviewFindings(text, false) ? undefined : 'no JSON array of review findings in the reply';
}
const noFindings = (text: string) => /^no (?:findings|issues|vulnerabilities)(?: found)?\.?$/i.test(text.trim());

/** Accept an explicit clean verdict or a final findings array. A malformed reply has no verdict. */
export function reviewFindings(text: string, allowCleanProse = true): any[] | undefined {
  if (allowCleanProse && noFindings(text)) return [];
  const output = text.trim().replace(/\n```$/, '');
  const start = output.indexOf('[');
  if (start < 0) return undefined;
  const prefix = output.slice(0, start).trim();
  try {
    const findings = JSON.parse(output.slice(start));
    if (!Array.isArray(findings) || !findings.every((f) => f && typeof f.summary === 'string' && f.summary.trim())) return undefined;
    if (!findings.length && !/^(?:(?:result|done):\s*)?(?:```(?:json)?)?$/i.test(prefix)) return undefined;
    return findings;
  } catch { return undefined; }
}
export const parseFindings = (text: string): any[] => reviewFindings(text) ?? [];
/** Severities that block Gate 2 without a repro: the finding goes to a capped fix round, and after the cap the run stops for a human. */
export const BLOCKING_SEVERITY = /^(important|high|critical)$/i;
/** Blocking: a located finding (file and line) with a reproducing command, or rated important/high/critical. Everything else is advisory. */
export function classify(findings: any[]) {
  const blocking = findings.filter((f) => f.file && f.line && (f.repro || BLOCKING_SEVERITY.test(String(f.severity ?? ''))));
  return { blocking, advisory: findings.filter((f) => !blocking.includes(f)) };
}
