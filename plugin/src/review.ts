// Reuses: /code-review and /security-review (run headless via claude -p) and the artefacts they print. Glue: capture + blocking rule (AC-60, extended 2026-11-28: important/high/critical findings block too).
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { append, auditFile } from './lib/events.ts';
import { reviewed, recordReview } from './reviewledger.ts';
import { agentArgs, agentFailure } from './agent.ts';
import { resolveConfig } from './config.ts';

/** Runs a review at most once per intent (the PR branch by default): a repeat returns the stored artefact unless force is set.
 *  A failed call (error, spent budget, empty result) returns status 1 and leaves no artefact: absent output must never read as "no findings". */
export function capture(cwd: string, kind: 'code-review' | 'security-review', level = 'medium', target = '', o: { intent?: string; force?: boolean; range?: string } = {}) {
  const intent = o.intent || target || 'default';
  const prior = o.force ? undefined : reviewed(cwd, intent, kind);
  if (o.force && reviewed(cwd, intent, kind)) append(auditFile(cwd), { kind: 'x_review_forced', phase: 'review', review: kind, intent });
  if (prior) { append(auditFile(cwd), { kind: 'x_review_skipped', phase: 'review', review: kind, intent, file: prior.file, reason: 'already reviewed this intent; fixes are verified, not re-reviewed' }); return { file: prior.file, status: 0, skipped: true as const }; }
  const hasOrigin = !!process.env.DAYLIGHT_CLAUDE || spawnSync('git', ['rev-parse', '--verify', '-q', 'origin/HEAD'], { cwd, encoding: 'utf8' }).status === 0;
  const cmd = reviewPrompt(kind, level, target, o.range ?? '', hasOrigin);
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
    recordReview(cwd, { kind, intent, file, level });
    append(auditFile(cwd), { kind: 'x_review', phase: 'review', review: kind, file, bytes: text.length, usage, cost_usd: cost, ...(o.range ? { range: o.range, intent } : {}) });
  }
  append(auditFile(cwd), { kind: 'x_usage', phase: 'review', model: kind, ...(usage == null && cost == null ? { usage: null, cost_usd: null, unmetered: true } : { usage, cost_usd: cost }) });
  return { file, status: error ? 1 : 0, skipped: false as const, error };
}
/** The prompt for one review: a fix diff and the no-origin security fallback ask for a JSON array; otherwise the slash commands. */
export function reviewPrompt(kind: 'code-review' | 'security-review', level: string, target: string, range: string, hasOrigin: boolean): string {
  return range ? 'Review the changes in `git diff ' + range + '` (a fix for earlier review findings) for ' + (kind === 'security-review' ? 'security vulnerabilities' : 'correctness bugs') + '. Report findings as a JSON array of {"file","line","summary","severity","repro"} or [] if none.'
    : kind === 'code-review' ? ('/code-review ' + level + ' ' + target).trim()
    : hasOrigin ? '/security-review'
    : 'Perform a thorough security review of the changes on this branch compared to its base commit (inspect `git diff` against the base branch). Report any security vulnerabilities as a JSON array of {"file","line","summary","repro"} or [] if none.';
}
const UNKNOWN_COMMAND = /^\s*unknown (?:slash )?(?:command|skill)\b/i;
/** Why a non-empty reply is still not a review, or undefined. A prompt that asks for a JSON array needs one; a slash command that was not found did not review anything. */
export function reviewProblem(text: string, prompt: string): string | undefined {
  if (prompt.startsWith('/')) return UNKNOWN_COMMAND.test(text) ? 'unknown command: ' + text.trim().split('\n')[0].slice(0, 120) : undefined;
  return hasJsonArray(text) ? undefined : 'no JSON array in the reply';
}
/** True when some balanced [...] in text parses as a JSON array. */
export function hasJsonArray(text: string): boolean {
  for (let i = text.indexOf('['); i !== -1; i = text.indexOf('[', i + 1)) {
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < text.length; j++) {
      const c = text[j];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '[') depth++;
      else if (c === ']' && --depth === 0) { try { if (Array.isArray(JSON.parse(text.slice(i, j + 1)))) return true; } catch { /* not JSON */ } break; }
    }
  }
  return false;
}
/** Reviewers print findings as JSON arrays (optionally fenced); pull them out of the raw text. */
export function parseFindings(text: string): any[] {
  const out: any[] = [];
  for (const m of text.matchAll(/\[\s*\{[\s\S]*?\}\s*\]/g)) { try { const a = JSON.parse(m[0]); if (Array.isArray(a)) out.push(...a.filter((x) => x && typeof x === 'object')); } catch { /* not JSON */ } }
  return out;
}
/** Severities that block Gate 2 without a repro: the finding goes to a capped fix round, and after the cap the run stops for a human. */
export const BLOCKING_SEVERITY = /^(important|high|critical)$/i;
/** Blocking: a located finding (file and line) with a reproducing command, or rated important/high/critical. Everything else is advisory. */
export function classify(findings: any[]) {
  const blocking = findings.filter((f) => f.file && f.line && (f.repro || BLOCKING_SEVERITY.test(String(f.severity ?? ''))));
  return { blocking, advisory: findings.filter((f) => !blocking.includes(f)) };
}
