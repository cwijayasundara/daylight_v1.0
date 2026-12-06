# Factory waste cut Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cut the daylight factory's wasted time, tokens and human round-trips without weakening any quality check.

**Architecture:**
- Small, local changes to the existing pipeline modules under `plugin/src/`, each behind tests in `plugin/tests/`.
- New code lives in three focused files: `sensorcache.ts`, `notify.ts` and `approve.ts`.
- Metering lands first, so each later change shows up in `summarize`.

**Tech Stack:** TypeScript run directly by Node (`node --test`, `tsc --noEmit`); dependencies are `ajv` and `yaml` only.

**Spec:** `docs/superpowers/specs/2026-12-06-factory-waste-cut-design.md` (read it first; this plan argues from it).

## Global Constraints

- **Every check stays and stays as strict:**
  - the Opus evaluator on every attempt;
  - red-at-base;
  - `/code-review` and `/security-review`;
  - the judge;
  - the Gate 2 approver (high tier, as today).
- No change may let a run pass that would have failed before.
- No new npm dependencies.
- Every new config key goes into both `plugin/config/daylight.schema.json` and `plugin/config/defaults.json`. Its default keeps today's behaviour, except for two agreed changes: `sensors.cmd_timeout_s` = 600, and gate state reset on a new run.
- After every task, run `cd plugin && npm test` (all pass; baseline 297 tests, ~62 s) and `npm run typecheck` (clean).
- One commit per task. Message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Audit events go through `append()` in `src/lib/events.ts`. Register new kinds in `KINDS` if `validateLog` requires it.

## Review Focus

1. **Sensor cache on a dirty worktree.** An uncommitted or untracked file must never produce a cache hit, even when `HEAD^{tree}` matches. (Task 4)
2. **`test_files` with paths containing spaces, or many files.** Every path is shell-quoted, and the command runs exactly those files. (Task 4)
3. **`approve pr` run while the run branch is checked out and `main` has moved on** (the 01c incident). The merge must land on the base, or report an error; it must never report `merged` for a no-op. (Tasks 3 and 7)
4. **Two parallel tasks finishing close together.** Both get integrated and neither is lost; a real conflict escalates. (Task 6)
5. **A failing notification command.** `notify.command` exiting non-zero or missing never fails or blocks the run. (Task 7)

---

### Task 1: Honest metering

**Files:**
- Modify: `plugin/src/loop.ts` (Opts, the generator/evaluator `x_usage`/`x_dispatch` events), `plugin/src/pipeline.ts` (`fixTask` passes the phase, `summarize`), `plugin/src/review.ts` (`capture`), `plugin/src/sensors.ts` (`runCmd`), `plugin/src/tdd.ts` (`redAtBase`), `plugin/src/trace.ts` (`runTests`), `plugin/src/lib/events.ts` (KINDS)
- Create: `plugin/src/lib/testcmd.ts`
- Test: `plugin/tests/metering.test.ts`

**Interfaces:**
- Produces:
  - `Opts.phase?: string` in `loop.ts` (default `'inner'`);
  - audit event `x_cmd {label: string, seconds: number, cached: boolean}`;
  - `x_usage.unmetered?: true`;
  - `isTestCommand(cmd: string): boolean` in `src/lib/testcmd.ts`;
  - `summarize(file, extra).totals`: `{ seconds: number; cost_usd: number; unmetered_calls: number; suite_runs: { harness: number; generator: number; harness_seconds: number }; cache_hits: number; human: { touchpoints: number; wait_minutes: number } }`.

- [ ] **Step 1: Write the failing tests** in `tests/metering.test.ts`:
  - `fix-round usage is attributed to phase fix`: call `runInner` with `{phase:'fix'}` and `DAYLIGHT_CLAUDE` pointed at a stub that prints `{"result":"{\"verdict\":\"pass\"}","usage":{"input_tokens":1,"output_tokens":1},"total_cost_usd":0.01}`. Assert every `x_usage` event has `phase === 'fix'`. Reuse the stub pattern from `tests/inner.test.ts`.
  - `a CLI result without usage is recorded as unmetered`: the stub prints `{"result":"x"}`. Assert the `x_usage` event has `unmetered === true`, and `summarize(...).totals.unmetered_calls === 1`.
  - `runCmd emits x_cmd with label and seconds`: `runCmd('tests', 'true', dir)`. Assert one `x_cmd` event with `label:'tests'`, `cached:false`, `typeof seconds === 'number'`.
  - `isTestCommand`: true for `uv run pytest -q tests/x.py`, `node --test tests/`, `npm test`, `cargo test`, `go test ./...`; false for `ls tests` and `git diff`.
  - `summarize counts generator suite runs from tool_pre Bash events`: write a log with two `tool_pre` events whose Bash command is `uv run pytest` and one `ls`. Assert `totals.suite_runs.generator === 2`. Read `src/hook.ts` for the `tool_pre` field names before writing this test.
- [ ] **Step 2:** Run `node --test tests/metering.test.ts`. Expected: FAIL (no `phase` option, no `x_cmd`, no `totals`).
- [ ] **Step 3: Implement.**
  - `loop.ts` uses `opts.phase ?? 'inner'` in its `append` calls.
  - `pipeline.ts` `fixTask` passes `phase: 'fix'`.
  - Wherever `x_usage` is appended (`loop.ts`, `pipeline.ts` `ask`, `gate.ts` `agentDecide`, `review.ts`): if `usage == null && cost == null`, add `unmetered: true`. `review.ts` must append `x_usage` in that case too, rather than skipping it.
  - `runCmd`, `redAtBase` and `runTests` time their `spawnSync` and append `x_cmd`, with labels `<sensor name>`, `red-at-base` and `trace`.
  - `isTestCommand` is a regex over `pytest|node --test|npm (run )?test|vitest|jest|cargo test|go test`.
  - `summarize` adds `totals`:
    - human wait is the sum of `x_human_wait.seconds` / 60 (the event comes in Task 7);
    - cache hits are `x_cmd` events with `cached:true`.
- [ ] **Step 4:** Run `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 5: Commit** — `feat: meter fix-phase usage, unmetered calls, test-command runs and run totals`

### Task 2: Gate and state bugs (3, 4, 6, 7)

**Files:**
- Modify: `plugin/src/state.ts`, `plugin/src/pipeline.ts` (start of `runPipeline`, after design approval, before the Gate 2 loop), `plugin/config/daylight.schema.json` (description of `human_after_agent`)
- Test: `plugin/tests/gatestate.test.ts`

**Interfaces:**
- Produces:
  - `resetGates(cwd: string): void` in `state.ts`. It sets `gates.design` and `gates.pr` to `{status:'pending',revision:0,rejections:0,decisions:[]}`.
  - `humanApprovedHead(cwd: string, head: string): boolean` in `gate.ts`. True when `gates.pr.status==='approved'`, `head` matches, and a non-degraded `human` approve decision exists for that head.
  - `humanDesignApproved(cwd: string, dir: string): boolean` in `gate.ts`. True when the design gate is approved for the current artefact hashes, and the last decision is a human `approve`.

- [ ] **Step 1: Write the failing tests:**
  - `a new run id resets both gates`: seed `state.json` with `pr.rejections: 2` and a design approval. Run `runPipeline` with a new `DAYLIGHT_RUN` up to `--stop-after design`, with the design model stubbed. Assert `gates.pr.rejections === 0`. Follow `tests/pipeline.test.ts` for stubbing.
  - `resume keeps gate state`: same, with `resume: true` and the same run id. Assert the state is unchanged.
  - `design human_required stops after agent approval until a human decides`: config `gates.design.human_required: true`, the agent approver stubbed to approve. Assert the result is `{ok:false, stage:'gate1'}` with a message containing `human`. Record `decide(... source:'human')` and resume; assert the run proceeds past design.
  - `resume with a human Gate 2 approval for HEAD skips the approver`: a state with a human PR approval for the current head. Resume; assert no `x_usage` event with `phase:'gate2'` is appended, and `gates.pr.decisions` still ends with the human decision.
  - `human_required: true requires a human at low tier`: `gatePolicy('low', {gates:{pr:{human_required:true}}}).human_required === true`.
- [ ] **Step 2:** Run `node --test tests/gatestate.test.ts`. Expected: FAIL on the first, third and fourth tests (the fifth already passes and pins the behaviour).
- [ ] **Step 3: Implement.**
  - In `runPipeline`, call `resetGates(cwd)` when `!(o.resume && oldRs?.run === run)`.
  - After the design gate is approved: if `cfg.gates.design.human_required && !humanDesignApproved(cwd, dir)`, return `stop('gate1', 'a human decision is required for the design gate')`. Task 7 routes this stop through `requestHuman`.
  - Before the Gate 2 loop: if `humanApprovedHead(cwd, git rev-parse HEAD)`, set `head`, compute `tier` and go straight to `gate satisfied` and merge.
  - In the schema, `human_after_agent` gets the description "applies above low tier; set human_required for every tier".
- [ ] **Step 4:** Run `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 5: Commit** — `fix: reset gate state per run, honour design human_required, keep human Gate 2 approvals on resume`

### Task 3: Merge, timeout, manifest and triage bugs (8, 5, 1, 9)

**Files:**
- Modify: `plugin/src/pr.ts` (`mergePr`, `buildBody`), `plugin/src/sensors.ts` (`cmdTimeoutS`), `plugin/src/tdd.ts` (`recordRed`, `redAtBase`), `plugin/src/contract.ts` (`editablePaths`/`isEditable`), `plugin/src/plan.ts` (`Task`), `plugin/src/triage.ts`, `plugin/config/daylight.schema.json`, `plugin/config/defaults.json`
- Test: `plugin/tests/mergefix.test.ts`, `plugin/tests/manifests.test.ts`, extend `plugin/tests/triage.test.ts` and `plugin/tests/timeouts.test.ts`

**Interfaces:**
- Produces:
  - `cmdTimeoutS(cfg?: any): number`: `DAYLIGHT_CMD_TIMEOUT_S` env, else `cfg.sensors.cmd_timeout_s`, else 600.
  - `Task.manifests?: boolean`.
  - `MANIFEST: RegExp` in `contract.ts`, matching repo-root `pyproject.toml`, `uv.lock`, `package.json`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `Cargo.toml`, `Cargo.lock`, `go.mod`, `go.sum` and `requirements*.txt`.
  - `concurrentWith(t: Task, tasks: Task[]): Task[]` in `contract.ts`: the tasks with no dependency path to or from `t`.
  - Config key `sensors.cmd_timeout_s` (integer, default 600).

- [ ] **Step 1: Write the failing tests:**
  - `mergePr --local from the run branch lands on base`:
    1. Set up a git repo: `main` with commit A, run branch `daylight/run-x` with commit B. Move `main` on with commit C (an unrelated file). Check out `daylight/run-x`. Record a human PR approval for B's head in state.
    2. Call `mergePr(cwd, cfg, {branch:'daylight/run-x', tier:'high', local:true, base:'main'})`.
    3. Assert `git merge-base --is-ancestor B main` exits 0 and the result has `merged`.
  - `mergePr --local refuses when the base has uncommitted tracked changes`: assert `error` matches `/uncommitted/` and the state is untouched.
  - `mergePr never reports merged when head is not on base afterwards`: stub `git merge` with `DAYLIGHT_GIT` if needed, or make the merge a no-op by pointing `branch` at an ancestor of `main`. Assert `error` matches `/not on/`.
  - `cmdTimeoutS reads config, env overrides, default 600`.
  - `a manifest is editable when the task has no concurrent task`: `isEditable('pyproject.toml', editablePaths(t, [t]))` is true.
  - `a manifest is not editable for a concurrent task unless manifests:true`.
  - `buildBody lists changed manifests`: a run-state with `base` set and `pyproject.toml` changed. The body contains `## Dependency manifests changed` and `pyproject.toml`.
  - `triage: a PRD with 13 distinct ACs and 2 paths is not small`: `triage(...).size !== 'small'`, so `isFastPath` is false.
- [ ] **Step 2:** Run the new tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **`mergePr` local:**
    1. Refuse if `git status --porcelain --untracked-files=no` is non-empty.
    2. `git checkout -q <base>`.
    3. `git merge --no-ff`.
    4. Verify `merge-base --is-ancestor <head> <base>`. If it isn't an ancestor, return `{error:'merge did not land: '+head+' is not on '+base}`.
  - **`buildBody`:** read `base` from `.daylight/run-state.json` and list `git diff --name-only base...HEAD` entries matching `MANIFEST`.
  - **`editablePaths`:** add root manifests when `concurrentWith(t, tasks).length === 0 || t.manifests`. The scope-violation message for a manifest names `manifests: true`.
  - **Triage:** use the existing `acCount`; `size` is at least `'medium'` when `acCount > 12`.
  - **Timeouts:** `runCmd`, `recordRed` and `redAtBase` use `cmdTimeoutS(cfg)`. Thread `cfg` through, or read it via `resolveConfig(cwd)` where no `cfg` is in scope.
- [ ] **Step 4:** Run `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 5: Commit** — `fix: merge lands on base or errors, 600 s command timeout, manifests editable, AC-count triage`

### Task 4: One full test run per attempt

**Files:**
- Create: `plugin/src/sensorcache.ts`
- Modify: `plugin/src/tdd.ts` (`redAtBase`), `plugin/src/sensors.ts` (`runFast` stores tests output and uses the cache), `plugin/src/cli.ts` (the `trace` branch reuses saved output), `plugin/src/loop.ts` (pass `test_files`), `plugin/src/context.ts` (`tddInstruction`), schema/defaults (`sensors.commands.test_files` is just another string under `commands`, which allows extra keys; add a schema description)
- Test: `plugin/tests/testruns.test.ts`

**Interfaces:**
- Consumes: `x_cmd` (Task 1), `cmdTimeoutS` (Task 3).
- Produces:
  - `treeKey(cwd: string, cfg: any, extra: string): string | null` in `sensorcache.ts`. Returns null when `git status --porcelain` (untracked included) is non-empty; otherwise `sha256(HEAD^{tree} + JSON.stringify(cfg.sensors) + extra)`.
  - `cacheGet(root: string, key: string): { ok: true; results: Res[] } | undefined` and `cachePut(root: string, key: string, results: Res[]): void`. Storage is `<root>/.daylight/sensors/cache.json`, and only all-passing results are stored.
  - `saveTestsOutput(root: string, key: string, out: string): void` and `loadTestsOutput(root: string, key: string): string | undefined`. Storage is `<root>/.daylight/sensors/tests.out` plus `tests.key`.
  - `runFast(cwd, cfg, only?, o: { docs?: boolean; cacheRoot?: string })`.
  - `redAtBase(cwd, base, branch, testCmd, o?: { filesCmd?: string; tag?: RegExp })`. The default tag is `/AC-\d+/`.

- [ ] **Step 1: Write the failing tests** in `tests/testruns.test.ts`:
  - `redAtBase runs only the changed test files with filesCmd`. The `filesCmd` is `echo {files} > ran.txt; false`. Add `tests/a test.ts` (with a space in the name) tagged AC-1. Assert `kind==='red'`, and that `ran.txt` in the base worktree contains exactly `'tests/a test.ts'`. Capture the file by having the command write to an absolute temp path.
  - `redAtBase without filesCmd behaves as before`: the existing `redatbase.test.ts` stays green unchanged.
  - `coverage-only failure is not red with filesCmd`. The full `testCmd` is `false` (simulating a coverage threshold); `filesCmd` is `true`. Assert `kind==='already'`.
  - `runFast cache hit on an identical clean tree`. Run `runFast` twice on a clean committed repo with `sensors.commands.tests = 'echo AC-1 PASSED; true'`. Assert the second call appends `x_cmd {cached:true}` and does not spawn: the command touches a counter file, which must be written once.
  - `no cache hit with an untracked file` (Review Focus 1). After the first run, add `scratch.txt` without committing. Assert the command runs again.
  - `no cache hit after a failing run`: a failing tests command is not cached.
  - `trace reuses saved tests output for the same tree`. After `runFast`, run `cli(['trace','--spec',spec])` with a tests command that would fail if run. Assert the trace rows come from the saved output.
- [ ] **Step 2:** Run `node --test tests/testruns.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **`redAtBase`:** when `filesCmd` is set, substitute `{files}` with the changed test files, each single-quoted (`'` escaped as `'\''`). Accept a file as tagged when it matches `o.tag`.
  - **`runTask`** passes `filesCmd: cfg.sensors.commands.test_files`.
  - **`runFast`:**
    - When `!only` and `o.cacheRoot` is set, compute `treeKey(cwd, cfg, String(!!o.docs))`. On a hit, append `x_cmd {label:'sensors', seconds:0, cached:true}` and return the cached results.
    - After running, save the `tests` sensor's raw stdout with `saveTestsOutput`. That requires `runCmd` to return the output; add `out?: string` to `Res`, and don't log it.
    - Then `cachePut` if everything passed.
  - **`pipeline.ts`** passes `cacheRoot: cwd` for the per-task sensors and the run-level sensors.
  - **The `trace` CLI branch:** if `loadTestsOutput(cwd, treeKey(cwd, cfg, 'true'))` exists, parse it instead of running the tests.
  - **`tddInstruction`** appends: "While iterating, run only the test files you changed; run the full suite once before you finish. The harness runs the full suite itself."
- [ ] **Step 4:** Run `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 5: Commit** — `perf: targeted red-at-base, tree-keyed sensor cache, trace reuses sensor output`

### Task 5: Fix rounds that can pass

**Files:**
- Modify: `plugin/src/plan.ts` (`Task.fix`, `taskMode`), `plugin/src/reviewledger.ts`, `plugin/src/pr-decision.ts` (`findingFeedback`, `gate2` with addressed and extra reviews), `plugin/src/review.ts` (`capture` with a range), `plugin/src/pr.ts` (`buildBody`), `plugin/src/pipeline.ts` (`fixTask`, `gate2Evidence`, the round loop), `plugin/src/trace.ts` (ignore FIX tags), `plugin/src/tdd.ts` (`x_red_at_base` records tags)
- Test: `plugin/tests/fixrounds.test.ts`

**Interfaces:**
- Consumes: `redAtBase(..., {tag})` (Task 4).
- Produces:
  - `Task.fix?: boolean`. `taskMode` returns `'tdd'` when `t.fix && t.tdd !== false`.
  - `fixTag(f): string` in `reviewledger.ts`: `'FIX-' + sha(findingKey(f)).slice(0, 8)`.
  - `findingFeedback(f)` now starts each line with `[<fixTag>]`.
  - `closedFindings(cwd: string, fixId: string, findings: any[], newBlocking: any[]): any[]` in `reviewledger.ts`. It returns `[]` when `newBlocking.length`. Otherwise it returns the findings whose tag appears in an `x_red_at_base` event for `fixId` with `outcome:'red'`, or in an `x_tdd_waiver` reason for `fixId`.
  - `capture(cwd, kind, level, target, { intent, force, range?: string })`. With `range` set, it uses the explicit-diff prompt for both kinds ("Review the changes in `git diff <range>` …, JSON array of {file,line,summary,severity,repro}") and writes `.daylight/reviews/<kind>.<intent>.txt`.
  - `Evidence.reviews` may hold extra keys (`code-review.fix1` …). `gate2` parses every key, and requires both base kinds to be present.

- [ ] **Step 1: Write the failing tests:**
  - `a findings fix task runs in tdd mode`: `taskMode({acs:[],paths:['src/'],fix:true}) === 'tdd'`.
  - `a checks fix task (sensor/trace/judge) stays none`: `fix:false` → `'none'`.
  - `redAtBase accepts FIX tags for fix tasks`: a test file containing `FIX-1a2b3c4d`, with `tag:/FIX-[0-9a-f]{8}|AC-\d+/`, gives `ok`.
  - `closedFindings closes only red-proven or waived findings`. Two findings; an audit log with `x_red_at_base {task:'fix1', outcome:'red', tags:[fixTag(f1)]}`. Assert the result is `[f1]`. With `newBlocking=[x]`, assert `[]`.
  - `buildBody shows addressed findings under Addressed, not Blocking`. A ledger with f1 addressed. The body's `### Blocking (1)` lists only f2, and `### Addressed (1)` lists f1 with `fix1`.
  - `gate2 sees new blocking findings from a fix re-review`: `reviews` with `code-review.fix1` holding one important finding. Assert `decision==='reject'`.
  - `trace ignores FIX tags`: a test named `test_FIX-1a2b3c4d_x` adds no AC row.
  - `fix round re-reviews the fix diff and never marks findings addressed on trust`: a pipeline-level test with stubbed claude/review following `tests/pipeline.test.ts`. Assert `capture` was called with `range: '<prefix>..<head>'` and that `markAddressed` received only `closedFindings` output.
- [ ] **Step 2:** Run `node --test tests/fixrounds.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **`fixTask(round, feedback, kind: 'findings' | 'checks')`**:
    - It records `pre = HEAD` and builds the task with `fix: kind === 'findings'`. `runTask` passes `tag: /FIX-[0-9a-f]{8}|AC-\d+/` to `redAtBase` when `t.fix`.
    - For a waiver, the generator must name the tag: `tddInstruction` for fix tasks says "tag each regression test with the [FIX-…] id of the finding it proves; if a finding cannot be tested, run daylight red --waive naming its FIX id".
    - After a passed findings round it:
      1. runs both reviews with `range: pre + '..' + HEAD` and `intent: fixId`;
      2. parses the new blocking findings;
      3. calls `markAddressed(cwd, closedFindings(...))`;
      4. carries any new blocking findings into the next round's feedback.
  - **The Gate 2 round loop** uses `kind:'findings'` for gate2 rejections and `'checks'` for `checks()` failures, and regenerates the PR body after every round (`pr update`).
  - **`x_red_at_base`** gains `tags: string[]`: the tags found in the red test files.
  - **The `trace` matrix** skips names that only match `FIX-`.
- [ ] **Step 4:** Run `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 5: Commit** — `fix: fix rounds need regression tests, re-review the fix diff, and close findings on evidence`

### Task 6: Independent tasks in parallel

**Files:**
- Modify: `plugin/src/pipeline.ts` (planner prompt), `plugin/src/loop.ts` (`runInner` concurrency cap), `plugin/src/planlint.ts` (manifests rule), schema/defaults (`inner.max_parallel`)
- Test: `plugin/tests/parallel.test.ts`

**Interfaces:**
- Consumes: `Task.manifests` (Task 3).
- Produces: config `inner: { max_parallel: integer >= 1 }`, default 2.

- [ ] **Step 1: Write the failing tests:**
  - `runInner never runs more than max_parallel tasks at once`. Three independent tasks; the stub generator sleeps 300 ms and logs its start and end times to a file. With `max_parallel: 2`, assert at most 2 overlapping intervals.
  - `two parallel tasks that finish together are both integrated` (Review Focus 4). Assert both `daylight/t1` and `daylight/t2` are ancestors of the integration branch.
  - `plan lint rejects two concurrent manifests tasks`. Assert the error matches `/manifests/`.
  - `the planner prompt allows a dependency graph`. Read the prompt string through an exported `plannerPrompt(specPath, cli, err)` in `pipeline.ts`. Assert it does not contain `Never run two behaviour tasks in parallel`, and does contain `disjoint`.
- [ ] **Step 2:** Run `node --test tests/parallel.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **`plannerPrompt`** extracts today's prompt and replaces the LINEAR-chain rule with: "behaviour tasks form a dependency graph; tasks with no dependency between them run in parallel and must have disjoint non-test paths; mark a task `"manifests": true` if it must change dependency manifests (never two concurrent ones); at most four behaviour tasks plus one delivery task".
  - **`runInner`** starts new tasks only while `running.size < (cfg.inner?.max_parallel ?? 2)`.
  - **`lintPlan`** errors when two tasks are concurrent (the same closure test it already uses) and both have `manifests`.
- [ ] **Step 4:** Run `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 5: Commit** — `perf: plan independent tasks as a graph and run up to max_parallel at once`

### Task 7: Human touch points

**Files:**
- Create: `plugin/src/notify.ts`, `plugin/src/approve.ts`
- Modify: `plugin/src/pipeline.ts` (every human stop calls `requestHuman`; run-state stores `prd` and `gate1Feedback`; the design loop seeds human reject feedback; resume handles a human PR reject; Gate 1 feedback goes into plan tasks), `plugin/src/cli.ts` (`approve`, `reject`), schema/defaults (`notify.command`, default `""`)
- Test: `plugin/tests/approve.test.ts`

**Interfaces:**
- Consumes: `mergePr` (Task 3), `humanApprovedHead` (Task 2), `x_human_wait` totals (Task 1).
- Produces:
  - `requestHuman(cwd: string, cfg: any, o: { gate: 'design' | 'pr' | 'escalation'; subject: string; evidence: string[]; command: string }): string`. It writes `.daylight/gate-request.md`, appends `x_gate_request {gate, subject}` and runs the notification. A failure is ignored and logged as `x_notify {ok:false}`. With `notify.command` empty, the default is `osascript -e 'display notification "<subject>" with title "daylight"'` on darwin and nothing elsewhere. `DAYLIGHT_NOTIFY=off` disables it. It returns the file path.
  - `approve(cwd: string, cfg: any, gate: 'design' | 'pr', o: { feedback?: string }): Promise<{ ok: boolean; steps: string[]; error?: string }>`.
  - `reject(cwd: string, cfg: any, gate: 'design' | 'pr', o: { feedback: string }): Promise<{ ok: boolean; error?: string }>`.
  - CLI `daylight approve <design|pr> [--feedback ".."]` and `daylight reject <design|pr> --feedback ".."`.
  - Event `x_human_wait {gate, seconds}`.

- [ ] **Step 1: Write the failing tests:**
  - `requestHuman writes the gate request with the exact command`. The file contains the subject, every evidence path, and `daylight approve pr`.
  - `a failing notify command never fails the run` (Review Focus 5): `notify.command: 'exit 3'` → returns the path, and `x_notify.ok === false`.
  - `approve pr runs satisfied → merge → deploy → reflect in order and is idempotent`. Deploy and reflect are stubbed via `DAYLIGHT_CLAUDE` and a deploy config that is `{target:'none'}` or similar; read `deploy.ts`. Run it twice: the second run reports the steps as already done and does not merge again.
  - `approve pr from the run branch with main moved on lands on main` (Review Focus 3, end to end through `approve`).
  - `approve design records feedback and it reaches every plan task on resume`. After `approve design --feedback F` and a planned resume (stubbed planner writes two tasks), each task's `feedback` contains F.
  - `reject pr feeds a fix round on resume`. The state has a human reject for HEAD; resume calls `fixTask` with the feedback.
  - `x_human_wait measures from gate request to decision`. Write `x_gate_request` with `ts` 120 s earlier, then approve; assert `seconds >= 120`.
- [ ] **Step 2:** Run `node --test tests/approve.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **`approve pr`:**
    1. head = `git rev-parse daylight/run-<id>` (run id from run-state);
    2. `decide(source:'human')`;
    3. `prSatisfied`;
    4. `mergePr` (skip if the head is already an ancestor of base);
    5. `deploy --head` (skip if an `x_deploy_result ok` exists for this head);
    6. `reflect`.
    It stops at the first error.
  - **`approve design`:**
    1. `decide(human)`;
    2. store the feedback in run-state `gate1Feedback`;
    3. spawn detached `node cli.ts run <prd> --resume` with `DAYLIGHT_RUN`, `DAYLIGHT_CMD_TIMEOUT_S` inherited, and stdout/stderr appended to `.daylight/run-<id>.log`.
    The CLI flag `--no-resume` skips the spawn (tests use it).
  - **The pipeline:**
    - After the plan exists, appends `gate1Feedback` to every task's `feedback` once (mark it applied in run-state).
    - Every `stop()` that needs a human calls `requestHuman`: gate1 human_required, `gate satisfied` failing for a human, the inner escalation, and the fix cap.
- [ ] **Step 4:** Run `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 5: Commit** — `feat: gate requests with notification, one-command approve/reject`

### Task 8: Token trims

**Files:**
- Modify: `plugin/src/loop.ts` (retry prompt), `plugin/src/pipeline.ts` (design prompt)
- Test: extend `plugin/tests/inner.test.ts` and `plugin/tests/design.test.ts`

- [ ] **Step 1: Write the failing tests:**
  - `a generator retry prompt carries the diff stat and a git diff pointer, not the diff`. On attempt 2 with a 30 kB diff, the prompt (captured by the stub claude through its argv) is under 12,000 characters and contains `git diff` and the stat line.
  - `the evaluator prompt still carries the full diff`: it contains a unique line from the diff.
  - `the design prompt names the files to read and asks not to survey the repo`: export `designPrompt(...)`; assert it contains `docs/wiki/overview.md` and `do not survey`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The `runTask` retry section becomes `'## Changes so far\n' + git diff --stat + '\nInspect them with: git diff ' + wt.base`.
  - `designPrompt` extracts today's design prompt and adds: "Read the PRD, docs/wiki/overview.md, .daylight/ingest/conventions.md and only the modules the PRD names; do not survey the repository broadly."
- [ ] **Step 4:** Run `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 5: Commit** — `perf: retries reference the diff instead of pasting it; focused design prompt`

### Task 9: Docs, the 01d configuration and the benchmark

**Files:**
- Modify: `plugin/README.md` (the new commands and config keys), `ARCHITECTURE.md` (one paragraph per change), `STATUS.md`
- Modify (Auto-Resolve repo, `main`): `/Users/cwijayasundaragmail.com/Documents/learning_103/auto_resolve_v2.0/daylight.yaml`

- [ ] **Step 1: Document** `approve`/`reject`, `gate-request.md`, `notify.command`, `sensors.commands.test_files`, `sensors.cmd_timeout_s`, `inner.max_parallel`, `Task.manifests` and the AC-count triage rule. Commit in the factory repo with `docs: waste-cut changes`.
- [ ] **Step 2: Configure Auto-Resolve.** Set:
  - `fast_path: false`;
  - `gates.pr.human_required: true`;
  - `inner.max_parallel: 2`;
  - `sensors.cmd_timeout_s: 600`;
  - `sensors.commands.test_files: uv run pytest -q -p no:cacheprovider {files}`;
  - the tests sensor gains the scoped `coverage report --include='*/autorca/world/replay/*' --fail-under=80` (Fable 01d item 12).

  Check with `node <cli> config --resolved`. Commit on `main`.
- [ ] **Step 3: Resume 01d.**
  1. `DAYLIGHT_RUN=01d-replay node <cli> run docs/prd/01d-replay.md --resume --stop-after plan`.
  2. Check that the plan has at most 4 behaviour tasks plus 1 delivery task, and that it is a graph where the mock-API clock task is independent.
  3. Copy Fable's Gate 1 feedback (`gate1Feedback` is applied automatically if the decision is re-recorded through `daylight approve design --feedback`).
  4. `--resume`.
- [ ] **Step 4: Compare.** Run `node <cli> report` or `summarize` for 01d against 01c on:
  - wall time per phase;
  - $ per phase;
  - `totals.suite_runs`;
  - fix rounds (and whether they passed);
  - human touch points and wait.

  Report the table to the owner.
