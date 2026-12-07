# Minions Items 1-5 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Clean agent sessions, in-session checks, autofix, CI before merge, and consistent generator instructions in the Daylight factory.

**Architecture:** One launcher module builds every `claude -p` argument list. Three small modules (`ci.ts`, `autofix.ts`, `stopcheck.ts`) plug into the existing loop, pipeline and merge function. No existing check is changed or removed.

**Tech Stack:** TypeScript on Node (type stripping), `node:test`, `ajv`, `yaml`, `git`, `gh`, Claude Code hooks.

**Spec:** `docs/superpowers/specs/2026-12-07-minions-items-1-5-design.md`

## Global Constraints

- Work in `plugin/`, on a branch `minions-1-5` off `main`. Commit per task. Do not push.
- No new dependencies. Every new `src/` file starts with a `// Reuses:` header (`node src/cli.ts ledger --check` enforces it).
- New config keys go in both `config/defaults.json` and `config/daylight.schema.json`.
- After every task: `npm run typecheck` is clean and `npm test` passes (363 tests before this work).
- Tests stub `claude` and `gh` with `DAYLIGHT_CLAUDE` and `DAYLIGHT_GH`. No test makes a live model or GitHub call.
- No existing check gets weaker or is skipped. No extra full test-suite run per attempt.
- Never edit `plugin/src` while a live factory run is in flight.
- Test code below uses the helpers in `tests/helpers.ts` (`tmp`, `put`, `cli`, `events`) and `tests/pipelinelib.ts` (`fixture`, `sh`).

## Review Focus

1. Just after a push, GitHub still reports the previous head: it must count as pending, never green (Task 4).
2. A formatter rewrites files it was not given (rustfmt follows child modules): those edits are undone (Task 7).
3. A review exits 0 but returns `is_error` or empty text: it is a failed review (Task 3).
4. A check ends `CANCELLED` or `TIMED_OUT`: red, not green (Task 4).
5. The stop hook itself crashes: the session ends normally and the harness still grades the work (Task 8).

---

### Task 0: Baseline measurement (needs a go-ahead for spend)

Roughly $12-30 for this round. **Ask before running it.** If the answer is no or not yet, skip it, say in the final report that there is no "before" number, and carry on. The baseline can still be taken later from the commit the branch started at.

- [ ] Three `daylight run`s on each sample repo (brownfield from `86591ed`, greenfield from `780ff09`), each on a fresh throwaway branch, using the plugin at the branch's starting commit.
- [ ] Record per run in `docs/demos/minions-baseline.md`: finished with no resume or human help (y/n), first-attempt passes per task, attempts, cost, wall time.

---

### Task 1: Consistent generator instructions (spec 5)

**Files:** Modify `agents/generator.md`, `rules/guides.md`, `skills/tdd-guides/SKILL.md`. Test: `tests/instructions.test.ts` (new).

**Interfaces:** none. The `daylight red` CLI command stays; fix tasks use it for waivers (`src/context.ts`).

- [ ] **Step 1: Failing test**

```ts
test('generator instructions ask for no red proof and name no unreachable file', () => {
  const read = (f: string) => readFileSync(join(PLUGIN, f), 'utf8');
  const task = { id: 't1', acs: ['AC-1'], paths: ['src/'] } as any;
  const assembled = read('agents/generator.md') + tddInstruction(task, 'cli', 'npm test', 'tdd');
  for (const text of [assembled, read('rules/guides.md'), read('skills/tdd-guides/SKILL.md')]) assert.doesNotMatch(text, /daylight red|prove (it )?red/i);
  assert.doesNotMatch(assembled, /guides\.md/);
  for (const w of ['TDD', 'SOLID', 'SRP']) assert.match(read('agents/generator.md'), new RegExp(w));
});
```

- [ ] **Step 2:** `node --test tests/instructions.test.ts` fails.
- [ ] **Step 3:** Remove the red-proof sentences from the three files. In `generator.md`, replace the pointer to `plugin/rules/guides.md` with the four guide bullets themselves, and say "when the task prompt asks for test-first, commit the AC-tagged failing tests before the implementation; the harness proves they were red". Keep the words red, green, refactor in `guides.md` (test AC-48).
- [ ] **Step 4:** `npm test` passes.
- [ ] **Step 5:** Commit `fix: generator instructions no longer ask for a red proof`.

---

### Task 2: One launcher for every model call (spec 1)

**Files:** Create `src/agent.ts`. Modify `src/loop.ts`, `src/judge.ts`, `src/pipeline.ts`, `src/gate.ts`, `src/review.ts`, `src/wiki.ts`, `src/dream.ts`, both config files. Test: `tests/agent.test.ts` (new).

**Interfaces:**
- Produces:
  - `type Role = 'generator'|'evaluator'|'judge'|'design'|'plan'|'approver'|'gate'|'review'|'wiki'|'dream'`
  - `ROLE_TOOLS: Record<Role, string>`
  - `agentArgs(role: Role, prompt: string, cfg: any, o?: { model?: string; effort?: string; agent?: string }): string[]`
  - `agentFailure(r: { code: number; stdout: string }): { kind: 'budget' | 'error'; detail: string } | null`
- Config: `agents.inherit_user_settings: false`; `agents.max_budget_usd`: generator 5, evaluator 3, judge 3, design 8, plan 2, approver 3, gate 3, review 6, wiki 1, dream 5.

Tools per role (`--tools` and `--allowedTools` both get this value):

| Role | Tools |
|---|---|
| generator | Read,Write,Edit,Bash,Grep,Glob |
| design | Read,Write,Edit,Glob,Grep,Bash,WebFetch,WebSearch |
| plan | Read,Write,Edit,Glob,Grep,Bash |
| evaluator, judge, approver, dream | Read,Grep,Glob |
| gate, wiki | Read |
| review | Read,Grep,Glob,Bash,Agent,Skill (`/code-review` uses subagents and skills) |

- [ ] **Step 1: Failing tests**

```ts
const cfg = resolveConfig(tmp());
test('every role is isolated and budgeted', () => {
  for (const role of Object.keys(ROLE_TOOLS) as Role[]) {
    const a = agentArgs(role, 'P', cfg);
    assert.deepEqual(a.slice(0, 2), ['-p', 'P']);
    assert.equal(a[a.indexOf('--setting-sources') + 1], 'project,local');
    for (const flag of ['--strict-mcp-config', '--plugin-dir', '--tools', '--allowedTools', '--max-budget-usd']) assert.ok(a.includes(flag), role + ' ' + flag);
    assert.equal(a[a.indexOf('--tools') + 1], ROLE_TOOLS[role]);
  }
});
test('inherit_user_settings drops only the isolation flags', () => {
  const a = agentArgs('judge', 'P', { ...cfg, agents: { ...cfg.agents, inherit_user_settings: true } });
  assert.ok(!a.includes('--setting-sources') && !a.includes('--strict-mcp-config') && a.includes('--tools'));
});
test('agentFailure', () => {
  assert.equal(agentFailure({ code: 0, stdout: '{"result":"ok"}' }), null);
  assert.equal(agentFailure({ code: 1, stdout: '' })?.kind, 'error');
  assert.equal(agentFailure({ code: 0, stdout: '{"is_error":true,"subtype":"error_during_execution"}' })?.kind, 'error');
  assert.equal(agentFailure({ code: 1, stdout: '{"is_error":true,"subtype":"error_max_budget_usd"}' })?.kind, 'budget');
});
test('no module builds its own claude arguments', () => {
  for (const f of readdirSync(join(PLUGIN, 'src')).filter((n) => n.endsWith('.ts') && n !== 'agent.ts'))
    assert.doesNotMatch(readFileSync(join(PLUGIN, 'src', f), 'utf8'), /\[\s*'-p'/, f);
});
```

- [ ] **Step 2:** Tests fail.
- [ ] **Step 3:** Confirm the budget subtype name with one cheap live probe (`claude -p hi --model claude-haiku-5-5 --max-budget-usd 0.000001 --output-format json`; well under $0.01). If it differs, match what it prints and update the test.
- [ ] **Step 4:** Implement `src/agent.ts` and move all call sites to `agentArgs`. Spawning stays where it is (`loop.claude`, `spawnSync`). `--output-format json` is part of the returned list. `review.ts` reads config with `resolveConfig(cwd)`.
- [ ] **Step 5:** In `loop.ts`, a `budget` failure of the generator or evaluator escalates the task with failure class `harness` and no retry. Other generator errors keep today's behaviour (partial work is still graded). Add a stubbed test in `tests/agent.test.ts`: a generator stub printing the budget result yields one `x_dispatch` for the task and an `x_escalation` with `failure_class: 'harness'`.
- [ ] **Step 6:** `npm run typecheck && npm test` pass. Commit `feat: isolated, budgeted sessions for every model call`.

---

### Task 3: A failed review stops the run (spec 1)

**Files:** Modify `src/review.ts`, `src/cli.ts` (review branch), `src/pipeline.ts` (`checks`, `fixTask`, loop start). Modify `tests/pipelinelib.ts`. Test: `tests/reviewfail.test.ts` (new).

**Interfaces:**
- Consumes: `agentFailure` (Task 2).
- Produces: `capture()` returns `status: 1` on failure; CLI `review capture` exits 1; `rs.pendingReview?: { intent: string; range: string }` in run state.

On failure: write the raw output to `<file>.failed`, delete any existing `<file>`, do not record it in the ledger, append `x_review_failed`. Empty result text counts as failure.

- [ ] **Step 1:** Add to the claude stub: when the prompt is a review and `STUB_REVIEW_FAIL` is `full` (for `/code-review`) or `fix` (for `Review the changes in`), print `{"is_error":true,"result":""}` and exit 0.
- [ ] **Step 2: Failing tests**

```ts
test('a failed review stops the run before Gate 2', () => {
  const f = fixture(); const r = f.run([], 'e1', { STUB_REVIEW_FAIL: 'full' });
  assert.equal(r.res.stage, 'review', JSON.stringify(r.res));
  assert.ok(!existsSync(join(f.d, '.daylight/reviews/code-review.txt')));
  assert.ok(events(f.d, 'e1').some((e) => e.kind === 'x_review_failed'));
  assert.ok(!events(f.d, 'e1').some((e) => e.kind === 'x_gate2_eval'));
  assert.equal(f.run(['--resume']).res.stage, 'done');
});
test('a failed fix re-review is run again on resume', () => {
  const f = fixture(); const r = f.run([], 'e1', { STUB_FINDING: '1', STUB_REVIEW_FAIL: 'fix' });
  assert.equal(r.res.stage, 'review');
  const before = f.count('fixreview');
  const again = f.run(['--resume'], 'e1', { STUB_FINDING: '1' });
  assert.ok(f.count('fixreview') >= before + 2, again.err);
});
```

- [ ] **Step 3:** Tests fail.
- [ ] **Step 4:** Implement. A failed review calls `stopHuman('review', …, 'escalation', …)`; it must not become a fix task. In `fixTask`, save `rs.pendingReview` before the re-review and clear it after; on resume, run a pending review (and the finding-closing that follows it) before `checks()`. Store the fed findings in `pendingReview` too so they can be closed.
- [ ] **Step 5:** `npm test` passes. Commit `fix: a failed review stops the run instead of reading as no findings`.

---

### Task 4: Read CI results and guard the merge (spec 4)

**Files:** Create `src/ci.ts`. Modify `src/pr.ts` (`mergePr`, `createPr`), both config files. Test: `tests/ci.test.ts` (new).

**Interfaces:**
- Produces:
  - `interface Check { name: string; url: string }`
  - `summarize(rollup: any[]): { state: 'green'|'red'|'pending'|'none'; failed: Check[] }`
  - `readChecks(cwd: string, branch: string, head: string): { state: 'green'|'red'|'pending'|'none'|'error'; failed: Check[]; detail: string }`
  - `waitForChecks(cwd, branch, head, cfg): Promise<{ state: 'green'|'red'|'skipped'|'missing'|'timeout'|'error'; failed: Check[]; detail: string }>`
  - `hasPrWorkflow(cwd: string): boolean` (a `.github/workflows/*.y{a,}ml` whose `on` includes `push`, `pull_request` or `pull_request_target`)
  - `failureLog(cwd: string, failed: Check[]): string`
- Config: `ci.max_rounds: 2`, `ci.timeout_s: 1800`, `ci.appear_s: 120`, `ci.poll_s: 15` (all minimum 0 in the schema, `max_rounds` minimum 1).

Read with `gh pr view <branch> --json headRefOid,statusCheckRollup`. A `headRefOid` other than `head` is `pending`. A `CheckRun` passes when `status` is `COMPLETED` and `conclusion` is `SUCCESS`, `NEUTRAL` or `SKIPPED`; a `StatusContext` when `state` is `SUCCESS`. Stay `pending` while anything is unfinished. No checks after `appear_s`: `missing` if `hasPrWorkflow`, else `skipped`. Failure logs: take the run id from `/actions/runs/<id>/` in the URL, use `gh run view <id> --log-failed`, keep the last 150 lines (8000 characters at most); for other URLs give name and URL only.

- [ ] **Step 1: Failing tests**

```ts
const run = (name: string, conclusion: string | null) => ({ __typename: 'CheckRun', name, status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion, detailsUrl: 'https://github.com/o/r/actions/runs/7/job/1' });
test('summarize', () => {
  assert.equal(summarize([]).state, 'none');
  assert.equal(summarize([run('a', 'SUCCESS'), run('b', 'SKIPPED')]).state, 'green');
  assert.equal(summarize([run('a', 'FAILURE'), run('b', null)]).state, 'pending');
  for (const bad of ['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED']) assert.equal(summarize([run('a', bad)]).state, 'red', bad);
  assert.equal(summarize([{ __typename: 'StatusContext', context: 'circle', state: 'ERROR', targetUrl: 'u' }]).state, 'red');
});
```

Plus, with a bash `DAYLIGHT_GH` stub that prints a JSON file for `pr view`:
- `readChecks` with a different `headRefOid` returns `pending` even when every check passed.
- `waitForChecks` with `appear_s: 0, poll_s: 0` and an empty rollup returns `skipped` with no workflow and `missing` with `on: pull_request`.
- `waitForChecks` with `timeout_s: 0` and a running check returns `timeout`.
- Remote `mergePr` (approved gate, as in `tests/mergefix.test.ts`) returns an error matching `/checks/` for a red rollup, and the stub's argument log contains no `pr merge`.
- Remote `createPr` when `pr view --json state,url` reports `OPEN` returns that URL and calls `pr edit`, not `pr create`.

- [ ] **Step 2:** Tests fail.
- [ ] **Step 3:** Implement `ci.ts`. In the remote branch of `mergePr`, before `gh pr merge`: proceed only if `readChecks` is `green`, or `none` with `!hasPrWorkflow(cwd)`; otherwise `{ error: 'merge refused: checks are <state> for <sha7>' }`. The local branch of `mergePr` is unchanged. Update `createPr` for an existing open PR.
- [ ] **Step 4:** `npm test` passes. Commit `feat: refuse a remote merge without green checks on the head`.

---

### Task 5: Wait for CI in the pipeline and fix red results (spec 4)

**Files:** Modify `src/pipeline.ts`, `src/pr.ts` (`buildBody`), `tests/pipelinelib.ts`. Test: `tests/cipipeline.test.ts` (new).

**Interfaces:**
- Consumes: `waitForChecks`, `failureLog` (Task 4); `fixTask(round, feedback, 'checks')`.
- Produces: `rs.ciRed: number`; audit events `x_ci { state, head, detail }`; `remoteFixture(ciSequence: string[])` in `pipelinelib.ts`.

`remoteFixture` is `fixture()` plus a bare repo as `origin` and a `DAYLIGHT_GH` stub: `pr create` and `pr edit` succeed; `pr view --json headRefOid,statusCheckRollup` reports the bare repo's current run-branch head with the next entry of `ciSequence` (`green`, `red`, `none`; the last repeats, advancing once per new head); `pr merge` squash-merges the branch into `main` through a temporary clone and pushes. Its yaml adds `ci: { poll_s: 0, appear_s: 0 }`.

Flow, inside the Gate 2 loop, after PR create/update and only when there is a remote:
- `green` or `skipped`: continue to Gate 2.
- `red`: `rs.ciRed++`. If `rs.ciRed >= ci.max_rounds`, `stopHuman('ci', …, 'escalation', …)`. Otherwise `fixTask` with `'CI failed:\n' + failureLog(...)`, then loop again **without using up a review fix round**.
- `missing`, `timeout`, `error`: `stopHuman('ci', …, 'escalation', …)`.
- `skipped` also adds the line `CI: no checks configured for this repository` to the PR body, which is updated before Gate 2.

- [ ] **Step 1: Failing tests** (each asserts `res.stage` and the `x_ci` events)

| Test | `ciSequence` | Expect |
|---|---|---|
| green merges | `green` | `done`; `x_ci` green precedes `x_gate2_eval` |
| red then fixed | `red, green` | `done`; one task `fix1`; both fix re-reviews ran |
| red at the cap | `red, red` | stage `ci`; gate request is `escalation`; `main` unchanged |
| resume after a manual fix | `red, red, green`, with a hand commit pushed to the run branch before `--resume` | `done` |
| no checks | `none` | `done`; PR body contains `no checks configured` |
| CI fix keeps review rounds | `red, green` with `STUB_FINDING=1` | `done` |

- [ ] **Step 2:** Tests fail.
- [ ] **Step 3:** Implement. Reset `rs.ciRed` only for a new run, never on resume.
- [ ] **Step 4:** `npm run typecheck && npm test` pass. Commit `feat: wait for CI before Gate 2 and fix red results once`.

---

### Task 6: Protect workflows, scaffold CI, check the token (spec 4)

**Files:** Modify `src/config.ts`, `config/defaults.json`, `src/init.ts`, `src/doctor.ts`, `src/cli.ts` (doctor output). Test: `tests/ciscaffold.test.ts` (new).

**Interfaces:**
- Produces: `resolveConfig` and `loadConfig` always include `.github/workflows/**` in `guard.protected_paths`, even when `daylight.yaml` replaces the list. `ciWorkflow(stack: 'ts'|'python'|'rust', commands: Record<string,string>): string`. `doctor()` result gains `workflowScope: boolean | null`.

- [ ] **Step 1: Failing tests**
  - A `daylight.yaml` with `guard: { protected_paths: [x] }` still protects `.github/workflows/ci.yml`.
  - `ciWorkflow('python', { tests: 'uv run pytest -v', lint: 'uv run ruff check .' })` parses as YAML, has `on.pull_request`, and contains both commands and not `typecheck`.
  - `initRepo` with `github: true` (with `DAYLIGHT_GH` stubbed) writes `.github/workflows/daylight-ci.yml`; with an existing workflow file it writes nothing; with no GitHub remote and no `--github` it writes nothing.
  - `doctor` with a `gh` stub: `Token scopes: 'repo'` gives `false`, `'repo', 'workflow'` gives `true`, a failing `gh` gives `null`.
- [ ] **Step 2:** Tests fail.
- [ ] **Step 3:** Implement. Workflow setup steps: ts `actions/setup-node@v4` (node 24) and `npm ci` if there is a lockfile, else `npm install`; python `astral-sh/setup-uv@v5` and `uv sync`; rust `dtolnay/rust-toolchain@stable` with clippy and rustfmt. Run `tests`, `typecheck`, `lint` from `daylight.yaml`, each as its own step. A GitHub remote is `--github` or an `origin` URL containing `github.com`. `doctor` runs `gh auth status --active`.
- [ ] **Step 4:** `npm test` passes. Commit `feat: scaffold CI and protect workflow files`.

---

### Task 7: Autofix without a model (spec 3)

**Files:** Create `src/autofix.ts`. Modify `src/loop.ts`, `src/ingest.ts`, both config files. Test: `tests/autofix.test.ts` (new).

**Interfaces:**
- Produces:
  - `changedFiles(wt: string, base: string): string[]` (committed, staged, unstaged and untracked; deleted files excluded)
  - `autofixTargets(changed: string[], o: { editable: string[]; protectedGlobs: string[]; propertyGlobs: string[]; attempt: number }): string[]`
  - `runAutofix(wt: string, targets: string[], entries: { glob: string; cmd: string }[], cfg: any): { changed: string[]; reverted: string[]; failed: string[] }`
- Config: `sensors.autofix: []`, items `{ glob, cmd }`, both required.

`autofixTargets` uses `isEditable` from `contract.ts` and `globRe` from `tiers.ts`. `runAutofix` runs each entry with `{files}` replaced by the matching targets, single-quoted as for `test_files`; skips an entry with no match; uses `sensors.cmd_timeout_s`. To enforce the boundary whatever the tool does, snapshot the worktree first (a temporary `GIT_INDEX_FILE`, `git add -A`, `git write-tree`) and afterwards restore every changed file that is not a target. Audit `x_autofix`.

- [ ] **Step 1: Failing tests**
  - `autofixTargets` drops a protected file and a file outside `editable`; keeps a test file; drops a property file at attempt 2 and keeps it at attempt 1.
  - `runAutofix` with a script that rewrites its argument **and** another file: the target stays rewritten, the other file is byte-identical to before and listed in `reverted`.
  - An entry whose command exits 1 is listed in `failed` and does not throw.
  - A file name containing a space and an apostrophe reaches the command as one argument.
  - `entries: []` changes nothing and writes no audit event.
  - Through `runTask` with a stubbed generator that leaves `TODO_FORMAT` in its file and an autofix that removes it, a lint command that rejects the marker passes on attempt 1.
  - `ingest` on a repo with ruff configured proposes `ruff check --fix {files}` then `ruff format {files}`; without ruff it proposes no entry.
- [ ] **Step 2:** Tests fail.
- [ ] **Step 3:** Implement. In `runTask`, call it after the generator returns and before the harness's `git add -A`. Ingest proposals, only for configured tools: ruff (`**/*.py`, prefixed `uv run ` under uv); eslint `--fix` and prettier `--write` (one entry each per extension `ts`, `tsx`, `js`, `jsx`, because `globRe` has no braces; prefixed `npx `); rust `rustfmt --edition <edition from Cargo.toml, else 2021> {files}`.
- [ ] **Step 4:** `npm test` passes. Commit `feat: autofix changed files before sensors`.

---

### Task 8: Checks inside the generator session (spec 2)

**Files:** Create `src/stopcheck.ts`. Modify `hooks/hooks.json`, `src/loop.ts`, both config files. Test: `tests/stopcheck.test.ts` (new).

**Interfaces:**
- Consumes: `changedFiles`, `autofixTargets`, `runAutofix` (Task 7); `runFast`, `scopeViolations`.
- Produces: env `DAYLIGHT_STOP_CONTRACT` (JSON: `{ task: {id, paths}, base, editable, attempt, sensors, guard, blocks }`), set by `runTask` for the generator only. Config `inner.stop_blocks: 2` (0 to 5).

The hook does nothing unless `DAYLIGHT_ROLE=generator` and the contract is set. It runs autofix, then `runFast` with `tests`, `coverage`, `properties` and `docs` removed from `sensors.required` (no cache), then the scope check. On failure it prints `{"decision":"block","reason":…}` with at most `sensors.output_line_cap` message lines. Blocks are counted in `<audit root>/.daylight/stop/<task>-<attempt>`; at the limit it allows the stop. Every run appends `x_stop_check { task, attempt, ok, blocked, seconds }`. Any internal error is written to stderr and exits 0.

- [ ] **Step 1: Failing tests** (spawn `node src/stopcheck.ts` in a temp git worktree, payload on stdin as in `helpers.hook`)
  - No role, or no contract: empty stdout, exit 0.
  - A failing `lint` command: stdout parses to `decision: 'block'` and `reason` includes the lint output; the third call with `blocks: 2` prints nothing.
  - `required: ['tests','lint']` with a `tests` command that creates a marker file: the marker is not created.
  - A file outside `editable`: blocked, reason names the file.
  - `DAYLIGHT_STOP_CONTRACT='not json'`: exit 0, empty stdout.
  - `blocks: 0`: never blocks.
  - `runTask` passes the contract to the generator and not to the evaluator (stub records its env).
- [ ] **Step 2:** Tests fail.
- [ ] **Step 3:** Implement and register as a third `Stop` entry in `hooks.json`. `vibe.ts` is unchanged.
- [ ] **Step 4:** `npm run typecheck && npm test` pass. Commit `feat: generator cannot stop while cheap checks fail`.

---

### Task 9: Docs and live checks

**Files:** Modify `README.md`, `ARCHITECTURE.md`, `docs/STATUS.md`, `docs/reuse-ledger.md`.

- [ ] **Step 1:** Document the new config keys, the CI step, the stop hook, autofix and the launcher. Regenerate the reuse ledger table with `node src/cli.ts ledger`.
- [ ] **Step 2:** `npm run typecheck && npm test && node src/cli.ts ledger --check` pass.
- [ ] **Step 3:** Commit `docs: Minions items 1-5`.
- [ ] **Step 4 (ask first: live spend of a few dollars):** In a throwaway repo with one planted bug: each role started through `agentArgs` reports no MCP servers and no user plugins in its `stream-json` init event; `/code-review` and `/security-review` return findings; a generator with a planted lint failure logs an `x_stop_check` block and then fixes it.
- [ ] **Step 5 (ask first: pushes to a sample repo on GitHub):** One run on the greenfield sample with its workflow; confirm the merge happens only after CI passes.
- [ ] **Step 6 (ask first: spend):** Repeat Task 0 and write the comparison next to the baseline. Three runs per case only shows large differences.
