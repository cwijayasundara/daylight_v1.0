// Reuses: git, yaml, ingest.ts, GitHub's published setup actions, and the plugin's own skills/rules/config. Glue: one-command target repo scaffolding (/daylight:init).
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { git } from './worktree.ts';
import { detectLanguage, ingest } from './ingest.ts';
import { resolveConfig } from './config.ts';

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), '..');
const STACK_CFG: Record<string, { tests: string; smoke: string; lang: string }> = {
  ts: { tests: 'npm test', smoke: 'npm run smoke', lang: 'TypeScript / Node.js' },
  python: { tests: 'uv run pytest -v', smoke: 'python3 scripts/smoke.py', lang: 'Python 3.14 (uv + pytest)' },
  rust: { tests: 'cargo test', smoke: 'cargo run --bin smoke', lang: 'Rust (cargo)' },
};

type Stack = 'ts' | 'python' | 'rust';
const CI_SETUP: Record<Stack, object[]> = {
  ts: [{ uses: 'actions/setup-node@v4', with: { 'node-version': 24 } }, { run: 'if [ -f package-lock.json ]; then npm ci; else npm install; fi' }],
  python: [{ uses: 'astral-sh/setup-uv@v5' }, { run: 'uv sync' }],
  rust: [{ uses: 'dtolnay/rust-toolchain@stable', with: { components: 'clippy, rustfmt' } }],
};
const CI_COMMANDS = ['tests', 'typecheck', 'lint'];
const CI_FILE = '.github/workflows/daylight-ci.yml';
const DETECTED: Record<string, Stack> = { TypeScript: 'ts', JavaScript: 'ts', Python: 'python', Rust: 'rust' };

export function ciWorkflow(stack: Stack, commands: Record<string, string>): string {
  const checks = CI_COMMANDS.filter((n) => commands[n]).map((n) => ({ name: n, run: commands[n] }));
  const steps = [{ uses: 'actions/checkout@v4' }, ...CI_SETUP[stack], ...checks];
  return stringify({ name: 'daylight-ci', on: { pull_request: {} }, jobs: { checks: { 'runs-on': 'ubuntu-latest', steps } } });
}

/** Why a generated workflow could never pass. Agents may not edit workflows, so such a file must not be written. */
function ciBlocker(cwd: string, language: string, commands: Record<string, string>): string | undefined {
  if (!Object.hasOwn(CI_SETUP, language)) return 'unknown stack ' + language;
  const configured = CI_COMMANDS.filter((n) => commands[n]);
  if (!configured.length) return 'daylight.yaml has no tests, typecheck or lint command';
  if (language !== 'python') return;
  const other = configured.find((n) => !commands[n].startsWith('uv run '));
  if (other) return 'the ' + other + ' command does not start with "uv run", and the python setup only supports uv';
  const manifest = ['requirements.txt', 'poetry.lock'].find((f) => existsSync(join(cwd, f)));
  if (manifest && !existsSync(join(cwd, 'uv.lock'))) return manifest + ' without uv.lock, and the python setup only supports uv';
}

/** A line for the init report, or nothing when no workflow is wanted. An existing workflow is never touched. */
function scaffoldCi(cwd: string, language: string, github?: boolean): string | undefined {
  if (!github && !git(cwd, ['remote', 'get-url', 'origin']).stdout.includes('github.com')) return;
  const dir = join(cwd, dirname(CI_FILE));
  if (existsSync(dir) && readdirSync(dir).some((n) => /\.ya?ml$/.test(n))) return;
  const commands = resolveConfig(cwd).sensors.commands;
  const blocker = ciBlocker(cwd, language, commands);
  if (blocker) return 'ci workflow skipped: ' + blocker;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cwd, CI_FILE), ciWorkflow(language as Stack, commands));
  return CI_FILE;
}

export async function initRepo(cwd: string, cfg: any, o: { stack?: string; gates?: string; github?: boolean } = {}) {
  const created: string[] = [];
  if (!existsSync(join(cwd, '.git'))) { git(cwd, ['init', '-q', '-b', 'main']); created.push('.git (main)'); }
  const gi = join(cwd, '.gitignore');
  if (!existsSync(gi) || !readFileSync(gi, 'utf8').includes('.daylight/')) { appendFileSync(gi, '\n# daylight\n.daylight/\n.DS_Store\n.idea/\nnode_modules/\n__pycache__/\n.venv/\ntarget/\n\n# secrets (never commit)\n.env\n.env.*\n!.env.example\n'); created.push('.gitignore'); }
  const fdir = join(cwd, '.daylight/factory');
  mkdirSync(fdir, { recursive: true });
  for (const d of ['skills', 'rules', 'config']) cpSync(join(PLUGIN, d), join(fdir, d), { recursive: true });
  created.push('.daylight/factory/{skills,rules,config}');

  const det = detectLanguage(cwd);
  const stack = (o.stack ?? (det.primary === 'Python' ? 'python' : det.primary === 'Rust' ? 'rust' : 'ts')).toLowerCase();
  const s = Object.hasOwn(STACK_CFG, stack) ? STACK_CFG[stack] : STACK_CFG.ts;
  // unlike the scaffold defaults above, CI never assumes Node for a language it does not know
  const language = o.stack || !det.primary ? stack : (DETECTED[det.primary] ?? det.primary.toLowerCase());
  const zero = o.gates === '0';
  if (det.primary && !existsSync(join(cwd, 'daylight.yaml'))) {
    const r = await ingest(cwd, cfg, {});
    if (r.code === 0) { await ingest(cwd, cfg, { accept: true }); created.push('daylight.yaml (from ingest)'); }
  }
  if (!existsSync(join(cwd, 'daylight.yaml'))) {
    const doc = {
      gates: { design: { approver: zero ? 'agent' : 'human' }, pr: { approver: 'agent', human_after_agent: !zero } },
      ...(zero ? { tiers: { use_defaults: false } } : {}),
      deploy: { target: 'local', smoke_command: s.smoke },
      sensors: { required: ['tests', 'secrets'], commands: { tests: s.tests } },
    };
    writeFileSync(join(cwd, 'daylight.yaml'), stringify(doc));
    created.push('daylight.yaml (' + stack + ', ' + (zero ? '0-gate' : '2-gate') + ')');
  }
  if (!existsSync(join(cwd, 'prd.md'))) {
    writeFileSync(join(cwd, 'prd.md'), '# Feature PRD (' + s.lang + ')\n\n## Requirements\n- Describe the behaviour, endpoints, and Docker/smoke requirements here.\n\n## Non-functional requirements\n- ' + s.lang + ' with automated tests.\n- Container passes health check and smoke script exits 0.\n');
    created.push('prd.md');
  }
  if (o.github && !git(cwd, ['remote', 'get-url', 'origin']).stdout.trim()) {
    const gh = spawnSync(process.env.DAYLIGHT_GH || 'gh', ['repo', 'create', basename(cwd), '--private', '--source=.', '--remote=origin'], { cwd, encoding: 'utf8' });
    if (gh.status === 0) created.push('github repo (' + basename(cwd) + ', private, remote=origin)');
    else created.push('github repo skipped: ' + (gh.stderr || gh.stdout).trim().slice(0, 120));
  }
  const ci = scaffoldCi(cwd, language, o.github);
  if (ci) created.push(ci);
  return { ok: true, stack, gates: zero ? 0 : 2, created, next: 'Commit baseline (git add -A && git commit -m "initial baseline"), then run /daylight:run prd.md' + (zero ? ' --agents' : '') };
}
