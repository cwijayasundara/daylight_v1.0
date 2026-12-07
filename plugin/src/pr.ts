// Reuses: gh (PR create/merge), ci.ts (check results), /code-review + /security-review artefacts, the audit log. Glue: required-section assembly and the head-SHA merge check.
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { auditFile, runId } from './lib/events.ts';
import { load } from './metrics.ts';
import { render } from './trace.ts';
import { prSatisfied } from './gate.ts';
import { git } from './worktree.ts';
import { MANIFEST } from './contract.ts';
import { readLedger, findingKey } from './reviewledger.ts';
import { parseFindings, classify } from './review.ts';
import { gh, readChecks, hasPrWorkflow } from './ci.ts';

export function buildBody(cwd: string): { body: string; missing: string[] } {
  const evs = load(auditFile(cwd)), missing: string[] = [];
  const parts: string[] = [];
  const tr = join(cwd, '.daylight/trace.json');
  if (existsSync(tr)) parts.push('## Traceability matrix\n' + render(JSON.parse(readFileSync(tr, 'utf8')).rows)); else missing.push('Traceability matrix (.daylight/trace.json)');
  const sensors = new Map<string, any>(); for (const e of evs.filter((x) => x.kind === 'sensor')) sensors.set(e.name, e);
  if (sensors.size) parts.push('## Sensors\n| sensor | result |\n|---|---|\n' + [...sensors.values()].map((e) => '| ' + e.name + ' | ' + (e.ok ? 'pass' : 'FAIL') + ' |').join('\n') + '\n'); else missing.push('Sensor results');
  const vs = evs.filter((x) => x.kind === 'verdict');
  if (vs.length) parts.push('## Evaluator verdicts\n' + vs.map((e) => '- ' + e.role + (e.task ? ' (' + e.task + ')' : '') + ': ' + e.verdict + (e.degraded ? ' [DEGRADED evaluator: fallback model, not a full approval]' : '')).join('\n') + '\n'); else missing.push('Evaluator verdicts');
  for (const k of ['code-review', 'security-review']) {
    const f = join(cwd, '.daylight/reviews', k + '.txt');
    if (existsSync(f)) parts.push('## /' + k + '\n' + readFileSync(f, 'utf8') + '\n'); else missing.push('/' + k + ' output');
  }
  const rdir = join(cwd, '.daylight/reviews'), reviewFiles = existsSync(rdir) ? readdirSync(rdir).filter((n) => /^(code|security)-review(\.[\w-]+)?\.txt$/.test(n)) : [];
  const found = reviewFiles.flatMap((n) => parseFindings(readFileSync(join(rdir, n), 'utf8')).map((x) => ({ ...x, from: n.replace(/\.txt$/, '') })));
  if (found.length) {
    const led = readLedger(cwd), done = new Set(led.addressed), all = classify(found), seen = new Set<string>();
    const uniq = (xs: any[]) => xs.filter((x) => { const k = findingKey(x); if (seen.has(k)) return false; seen.add(k); return true; });
    const addressed = uniq(all.blocking.filter((x) => done.has(findingKey(x)))), blocking = uniq(all.blocking.filter((x) => !done.has(findingKey(x)))), advisory = all.advisory;
    const line = (x: any) => '- ' + (x.file ?? '?') + ':' + (x.line ?? '?') + ' [' + (x.severity ?? 'n/a') + ', ' + x.from + '] ' + String(x.summary ?? '').slice(0, 240) + (x.repro ? ' (repro: ' + x.repro + ')' : '');
    parts.push('## Review findings (blocking needs file, line and a reproducing command; everything else is advisory)\n### Blocking (' + blocking.length + ')\n' + (blocking.map(line).join('\n') || '_none_') + '\n### Addressed (' + addressed.length + ')\n' + (addressed.map((x) => line(x) + ' — closed by ' + (led.addressedBy?.[findingKey(x)] ?? 'a fix round')).join('\n') || '_none_') + '\n### Advisory (' + advisory.length + ')\n' + (advisory.map(line).join('\n') || '_none_') + '\n');
  }
  if (evs.some((e) => e.kind === 'x_degraded_evaluator' || e.kind === 'degraded_evaluator')) parts.unshift('> WARNING: some verdicts were produced by the fallback evaluator model (degraded). A human decision is required.\n');
  const hist = [
    ...evs.filter((e) => e.kind === 'x_check' && e.ok === false).map((e) => '- ' + e.stage + ' check failed: ' + String(e.msg ?? '').replace(/\s+/g, ' ').slice(0, 200)),
    ...evs.filter((e) => e.kind === 'verdict' && e.verdict !== 'pass').map((e) => '- ' + e.role + (e.task ? ' (' + e.task + ')' : '') + ' verdict ' + e.verdict + (e.citations?.length ? ' citing ' + e.citations.join(', ') : '')),
    ...evs.filter((e) => e.kind === 'gate' && e.decision === 'reject').map((e) => '- gate ' + e.gate + ' rejected' + (e.head ? ' (' + String(e.head).slice(0, 7) + ')' : '') + (e.feedback ? ': ' + String(e.feedback).replace(/\s+/g, ' ').slice(0, 200) : '')),
    ...evs.filter((e) => e.kind === 'x_task_end' && /^fix/.test(String(e.task))).map((e) => '- ' + e.task + ' ' + e.status + ' after ' + e.attempts + ' attempt(s)'),
    ...evs.filter((e) => e.kind === 'x_tdd_waiver').map((e) => '- TDD waiver for ' + e.task + ': ' + e.reason),
  ];
  const rsf = join(cwd, '.daylight/run-state.json'), base = existsSync(rsf) ? (JSON.parse(readFileSync(rsf, 'utf8')).base ?? 'main') : 'main';
  const manifests = git(cwd, ['diff', '--name-only', base + '...HEAD']).stdout.split('\n').filter((f) => MANIFEST.test(f));
  if (manifests.length) parts.push('## Dependency manifests changed\n' + manifests.map((f) => '- ' + f).join('\n') + '\n');
  if (hist.length) parts.push('## Run history (failed checks, rejected verdicts and fix rounds in this run)\n' + hist.join('\n') + '\n');
  const lastCi = evs.filter((e) => e.kind === 'x_ci').at(-1);
  if (lastCi?.state === 'skipped' && lastCi.detail !== 'no remote') parts.push('CI: no checks configured for this repository\n');
  parts.push('Daylight-Run: ' + runId());
  return { body: parts.join('\n'), missing };
}
function openPrUrl(cwd: string, branch: string): string | undefined {
  const r = gh(cwd, ['pr', 'view', branch, '--json', 'state,url']);
  if (r.status !== 0) return undefined; // no PR for this branch yet
  try { const pr = JSON.parse(r.stdout); return pr.state === 'OPEN' ? pr.url : undefined; } catch { return undefined; }
}
export function createPr(cwd: string, o: { branch: string; base: string; title: string; push: boolean; local?: boolean }) {
  const { body, missing } = buildBody(cwd);
  if (missing.length) return { error: 'PR body is missing required sections: ' + missing.join(', ') };
  if (['main', 'master', o.base].includes(o.branch)) return { error: 'refusing to open a PR from the default branch' };
  if (o.push) { const p = git(cwd, ['push', '-u', 'origin', o.branch]); if (p.status !== 0) return { error: 'push failed: ' + p.stderr }; }
  mkdirSync(join(cwd, '.daylight'), { recursive: true });
  const f = join(cwd, '.daylight/pr-body.md'); writeFileSync(f, body);
  if (o.local) return { url: 'local-pr:' + o.branch + ' (no GitHub remote; body at .daylight/pr-body.md)' };
  const url = openPrUrl(cwd, o.branch);
  if (url) { // a resumed run: gh refuses to create a second PR for the branch
    const e = gh(cwd, ['pr', 'edit', o.branch, '--body-file', f]);
    return e.status === 0 ? { url } : { error: 'gh pr edit failed: ' + e.stderr };
  }
  const r = spawnSync(process.env.DAYLIGHT_GH || 'gh', ['pr', 'create', '--base', o.base, '--head', o.branch, '--title', o.title, '--body-file', f], { cwd, encoding: 'utf8' });
  return r.status === 0 ? { url: r.stdout.trim() } : { error: 'gh pr create failed: ' + r.stderr };
}
export function updatePr(cwd: string, o: { branch: string; local?: boolean }) {
  const { body, missing } = buildBody(cwd);
  if (missing.length) return { error: 'PR body is missing required sections: ' + missing.join(', ') };
  const f = join(cwd, '.daylight/pr-body.md'); writeFileSync(f, body);
  if (o.local) return { updated: o.branch, body: f };
  const p = git(cwd, ['push', 'origin', o.branch]); if (p.status !== 0) return { error: 'push failed: ' + p.stderr };
  const r = spawnSync(process.env.DAYLIGHT_GH || 'gh', ['pr', 'edit', o.branch, '--body-file', f], { cwd, encoding: 'utf8' });
  return r.status === 0 ? { updated: o.branch } : { error: 'gh pr edit failed: ' + r.stderr };
}
export async function mergePr(cwd: string, cfg: any, o: { branch: string; tier: 'low' | 'medium' | 'high'; local?: boolean; base?: string }) {
  const head = git(cwd, ['rev-parse', o.branch]).stdout.trim();
  const s = prSatisfied(cwd, cfg, o.tier, head);
  if (!s.ok) return { error: 'merge refused: ' + s.missing.join('; ') };
  if (o.local) { // bug 8: merge into base explicitly and prove it landed; a merge from the run branch into itself is a silent no-op
    const base = o.base ?? 'main';
    if (git(cwd, ['status', '--porcelain', '--untracked-files=no']).stdout.trim()) return { error: 'merge refused: the working tree has uncommitted changes to tracked files; commit or stash them first' };
    const co = git(cwd, ['checkout', '-q', base]);
    if (co.status !== 0) return { error: 'merge failed: could not check out ' + base + ': ' + co.stderr.trim() };
    const m = git(cwd, ['merge', '--no-ff', '-m', 'Merge ' + o.branch + '\n\nDaylight-Run: ' + runId(), o.branch]);
    if (m.status !== 0) { git(cwd, ['merge', '--abort']); return { error: 'merge failed: ' + (m.stderr || m.stdout).trim() }; }
    if (git(cwd, ['merge-base', '--is-ancestor', head, base]).status !== 0) return { error: 'merge failed: ' + head.slice(0, 7) + ' is not on ' + base + ' after the merge' };
  } else {
    const { state, detail } = readChecks(cwd, o.branch, head);
    if (state !== 'green' && !(state === 'none' && !hasPrWorkflow(cwd, head, o.branch))) return { error: 'merge refused: checks are ' + state + ' for ' + head.slice(0, 7) + ': ' + detail };
    const r = spawnSync(process.env.DAYLIGHT_GH || 'gh', ['pr', 'merge', o.branch, '--squash', '--delete-branch', '--match-head-commit', head], { cwd, encoding: 'utf8' });
    if (r.status !== 0) return { error: 'gh pr merge failed: ' + r.stderr };
  }
  if (!o.local && o.base) {
    const pl = git(cwd, ['pull', '-q', '--ff-only', 'origin', o.base]); // bring the squashed merge into the local base
    if (pl.status !== 0) return { error: 'merged on the remote, but the local ' + o.base + ' could not fast-forward (diverged?); not deploying a stale tree: ' + pl.stderr.trim() };
  }
  const { update } = await import('./wiki.ts');
  return { merged: head, wiki: await update(cwd, cfg, { sha: head }) };
}
