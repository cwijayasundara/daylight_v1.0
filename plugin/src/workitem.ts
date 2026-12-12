// Reuses: gh CLI for issues (DAYLIGHT_GH overrides the binary for tests). Glue: normalise to one work-item shape.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

export interface WorkItem { id: string; source: 'prd' | 'issue' | 'task'; title: string; body: string; evidence: { kind: string; ref: string }[]; paths: string[]; scope?: string }

const PATH_RE = /[\w.-]+(?:\/[\w.-]+)+(?:\.\w+)?|\bDockerfile\b/g;
export const findPaths = (text: string) => [...new Set((text.match(PATH_RE) ?? []).filter((p) => /\.\w+$|Dockerfile/.test(p) && !p.startsWith('http')))];
const idOf = (s: string) => 'wi-' + createHash('sha256').update(s).digest('hex').slice(0, 8);

export const isIssueUrl = (arg: string) => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+\/?$/.test(arg);

export function normalize(arg: string, cwd = process.cwd()): WorkItem {
  if (isIssueUrl(arg)) {
    const r = spawnSync(process.env.DAYLIGHT_GH || 'gh', ['issue', 'view', arg, '--json', 'title,body,number,url'], { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error('gh issue view failed: ' + (r.stderr || r.error?.message || 'exit ' + r.status).trim());
    const j = JSON.parse(r.stdout);
    if (typeof j.title !== 'string' || !j.title.trim() || typeof j.body !== 'string' || !j.body.trim()) throw new Error('the issue needs a title and a description of the requested change');
    return { id: idOf(arg), source: 'issue', title: j.title.replace(/\s+/g, ' ').trim(), body: j.body, evidence: [{ kind: 'issue', ref: arg }], paths: findPaths(j.body) };
  }
  return fileWorkItem(arg, readFileSync(resolve(cwd, arg), 'utf8'));
}

export function fileWorkItem(arg: string, text: string): WorkItem {
  const fm = text.match(/^---\n([\s\S]*?)\n---\n/);
  const body = fm ? text.slice(fm[0].length) : text;
  const title = (body.match(/^#\s+(.+)$/m) ?? [])[1] ?? arg;
  const isTask = !!fm && /kind:\s*task/.test(fm[1]);
  const scope = fm?.[1].match(/scope:\s*(\w+)/)?.[1];
  const origin = fm?.[1].match(/origin_run:\s*(\S+)/)?.[1];
  return { id: idOf(arg + text), source: isTask ? 'task' : 'prd', title, body, evidence: [{ kind: isTask ? 'task-file' : 'prd', ref: arg }, ...(origin ? [{ kind: 'originating-run', ref: origin }] : [])], paths: findPaths(body), ...(scope ? { scope } : {}) };
}
