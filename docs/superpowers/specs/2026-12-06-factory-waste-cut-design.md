# Daylight factory: cut the waste, keep every check

Date: 2026-12-06. Status: draft for approval.

## Intent and why

The daylight factory (`plugin/`) builds Auto-Resolve v2 one PRD at a time. Its runs are slow and expensive for reasons that have nothing to do with its quality checks. Run 01c-enterprise-sources (the baseline, audit log `auto_resolve_v2.0/.daylight/audit/01c-enterprise-sources.jsonl`) took 91 minutes of factory time, about $14 in model spend that was metered (some was not), then about 80 minutes waiting for a human, and two fix rounds that could not succeed. Eleven more runs remain. The owner wants the factory as efficient, fast and token-efficient as possible, with all the waste cut.

## Goals

1. Fewer wall-clock minutes per run, from repeated test runs and serial tasks.
2. Fewer tokens per run, where tokens buy nothing.
3. No doomed fix rounds: a fix round can pass when it fixes what it was told to fix.
4. Fewer and shorter human touch points: the factory asks only when a human must decide, says exactly what to run, and does not sit idle silently.
5. Honest numbers: every model call, test-suite run and human wait is metered, so before/after can be compared.

## Non-goals

- Changing models, efforts or the evaluator/approver line-up.
- Re-architecting the inner loop (long-lived sessions, shared caches across tasks).
- Cloud orchestration.

## Anti-goals (failure even if it "works")

**Every quality check stays and stays as strict.** The owner confirmed each of these must remain:
- the Opus evaluator on every task attempt;
- the test-first proof (new tests must fail on the old code);
- `/security-review` and `/code-review`;
- the run judge;
- the AI approver at Gate 2.

Also:
- No change may let a run pass that would have failed before. Specifically, nothing skips a sensor on a tree it has not seen, and nothing hides an unresolved finding.
- The factory's own suite (`npm test`, 48 files) stays green, and `npm run typecheck` stays clean.

## Baseline (01c)

| Phase | Wall | Model $ | Note |
|---|---|---|---|
| design | 632 s | 3.95 | Opus high effort, 4 calls; the first read 1.57 M cached tokens |
| plan | 18 s | 0.15 | |
| inner (t1–t5) | 2150 s | 6.73 | tasks strictly serial; t2 and t5 needed 2 attempts |
| sensors + trace | 197 s | 0 | the full suite again, twice |
| judge + review | 205 s | 1.83 | code-review usage recorded as 0 |
| fix (2 rounds) | 1052 s | ~1.2 | fix usage is logged under phase `inner`, so `summary` shows 0 for `fix` |
| gate2 | 31 s | 0.36 | |
| human wait | ~80 min | | |

The full test suite ran about 4–5 times per task attempt:
1. by the generator, often more than once;
2. by `redAtBase` on the base tree, using the whole `tests` sensor command;
3. by the per-task sensors;
4. by the run-level sensors;
5. by `trace`.

## Changes

Each change ships with factory tests and is behaviour-preserving for the checks.

### 1. One full test run per attempt (`tdd.ts`, `trace.ts`, `sensors.ts`, `pipeline.ts`, `context.ts`)

**a. Targeted red-at-base.**
- New optional config `sensors.commands.test_files`: a command template with a `{files}` placeholder, e.g. `uv run pytest -q {files}` or `node --test {files}`.
- `redAtBase` runs only the added or changed test files against the base tree. Without the template it falls back to today's behaviour.
- This also fixes a correctness bug. Today the whole `tests` command (ruff + coverage threshold) runs on the base tree, so a coverage failure counts as "red" even when the new tests pass.

**b. Trace reuses sensor output.**
- The `tests` sensor's stdout is saved to `.daylight/sensors/tests.out`, keyed by the tree hash (`git rev-parse HEAD^{tree}`).
- `trace` parses that file when the key matches the current tree, and runs the tests itself only when it doesn't.

**c. Tree-hash sensor cache.**
- A sensor result is reused only when the tree hash and the sensor config hash are identical to a recorded passing run.
- Typical hit: the run-level sensors right after the last task merged, when nothing changed in between.
- Any difference re-runs everything, so a tree is never certified without being tested.

**d. Generator guidance.**
- The generator prompt tells it to run only the tests it touched while iterating, and the full suite once before finishing.
- The harness's sensors still run the full suite, so nothing is skipped.

### 2. Independent tasks in parallel (`pipeline.ts` planner prompt, `planlint.ts`, `loop.ts`)

- The planner may give behaviour tasks a dependency graph instead of a forced linear chain. Tasks with no dependency between them must have disjoint non-test `paths`; `plan lint` enforces that.
- The delivery task stays last and depends on all the others.
- `runInner` already schedules by deps. Add `inner.max_parallel` (default 2) so concurrent worktrees running the suite don't starve the machine.
- An integration merge conflict still escalates, as it does today.
- **Manifests.** A task that needs to change a dependency manifest is marked `"manifests": true` in the plan. `plan lint` rejects two such tasks that could run at the same time, so lockfile edits are always serialised.
- **Gate 1 feedback.** A human's Gate 1 feedback (`approve --feedback`) is copied into every task's `feedback` automatically, replacing today's manual step.

### 3. Fix rounds that can pass (`pipeline.ts` `fixTask`, `pr.ts` `buildBody`, `review.ts`, `reviewledger.ts`)

**a. Regression tests.**
- A fix task runs in test-first mode, so its new tests must fail on the pre-fix head.
- When a finding is not test-provable (docs, config), the waiver must name the finding.
- Today fix tasks are `tdd: false`, which guarantees the Gate 2 approver rejects them for "no tests".

**b. Re-review the fix.**
- After a passed fix task, `/code-review` and `/security-review` run again, scoped to the fix diff (pre-fix head → new head).
- Gate 2 then judges current evidence, instead of marking findings "addressed" on trust.
- Both reviews stay; they just see the change that matters.

**c. A PR body that reflects the current state.**
- `buildBody` lists findings addressed by a passed fix (with fix id and commit) under "Addressed", not under "Blocking".
- The body is regenerated after every fix round. This fixes factory bug 2.

### 3d. Rules settled in review (builder questions)

**Fix tests are tagged `FIX-<findingKey>`.**
- For a fix task, `redAtBase` accepts `AC-n` or `FIX-` tags. `trace` ignores `FIX-` tags.
- Fix rounds triggered by a sensor, trace or judge failure stay in today's mode: a coverage or lint failure cannot produce a test that fails first. Only review findings and Gate 2 rejections require test-first.

**When a blocking finding counts as closed:**
- the fix task passed;
- its `FIX-` test was red at the pre-fix head and green after, or the fix task recorded a waiver that names the finding;
- the scoped re-review raised no new blocking finding.

**If the re-review raises a new blocking finding**, it feeds the next fix round under the existing cap of 2. At the cap, the run stops with a gate request; a finding is never closed on trust.

### 4. Factory bugs behind the manual steps (`gate.ts`, `state.ts`, `pipeline.ts`, `pr.ts`, `contract.ts`, `sensors.ts`)

| # | Bug | Fix |
|---|---|---|
| 1 | Tasks cannot edit dependency manifests (`pyproject.toml`, `uv.lock`, `package.json`, lockfiles) | Any task may edit manifests. Manifest changes are listed in the PR body |
| 3 | On `--resume`, the Gate 2 agent approver re-runs and overwrites a human approval | If `gates.pr` holds a human approval for the current head, skip checks and approver and go straight to merge |
| 4 | `gates.design.human_required` is ignored | After agent approval, stop with a gate request (change 5) until a human decision is recorded |
| 5 | Command timeout fixed at 120 s unless an env var is set | New config `sensors.cmd_timeout_s` (default 600); the env var still overrides |
| 6 | Gate state carries over between runs | A new run id (not `--resume`) resets `gates.design` and `gates.pr` |
| 7 | Low tier merges on agent approval although `human_after_agent: true` is set (`gatePolicy` honours it only above low tier) | Keep the defaults: changing `human_after_agent` would add a human gate to every low-tier run of every project. A repo that wants a human at every tier sets `gates.pr.human_required: true`, which `gatePolicy` already honours. A test pins that, and the schema description says so. 01d sets it. The Opus PR approver still runs only at high tier (ADR-022) |
| 9 | Triage sizes a PRD by how many paths it mentions and ignores its acceptance criteria. 01d (57 ACs) was sized "small, low tier", so it took the fast path: deterministic design approval, one task for every AC, no human gate | A PRD with more than 12 distinct ACs is never `small`, so it never takes the fast path. 01d's `daylight.yaml` also sets `fast_path: false` |
| 8 | `pr merge --local` reports `merged` while leaving the base untouched when run from another branch | Check out the base, merge, verify `merge-base --is-ancestor head base`; on failure return an error, never `merged` |

### 5. Human touch points (`pipeline.ts`, `cli.ts`, new `notify.ts`)

**a. Gate request.**
- When a run stops for a human (Gate 1 with `human_required`, Gate 2 for a human, or an escalation), it writes `.daylight/gate-request.md`.
- The file holds what is being decided, where the evidence is, and the one exact command to run.
- The factory then runs a notification: config `notify.command`, default `osascript -e 'display notification ...'` on macOS, nothing elsewhere.

**b. `daylight approve <gate> [--feedback ..]` and `daylight reject <gate> --feedback ..`.**
- `approve --feedback` means approve with feedback.
- `reject design` resumes the run into a design revision carrying the feedback.
- `reject pr` resumes the run into a fix round carrying the feedback.
- One command records a human decision.
- For `pr`, it performs the post-gate steps in order: `satisfied` → merge → deploy → reflect. It is idempotent and stops at the first failure.
- For `design`, it records the decision and resumes the run in the background, logging to `.daylight/run-<id>.log`.
- This replaces today's five-command sequence and `--stop-after design` + `--resume` juggling.

**c. Waiting time is metered** (change 6).

### 6. Honest metering (`loop.ts`, `review.ts`, `pipeline.ts` `summarize`, `metrics.ts`)

- Usage is logged under the caller's phase, so fix rounds show under `fix`.
- Review capture records the usage of both reviews.
- New audit event `x_cmd {label, seconds, cached}` for every test-suite or sensor command the harness runs. The generator's own test runs are counted from hook `tool_pre` Bash events whose command contains the configured test command, so change 1d shows up in the numbers.
- When the CLI result carries no usage (e.g. `/code-review` run through subagents), the event records `unmetered: true`, and the summary lists unmetered calls instead of showing $0.
- New `x_human_wait {gate, seconds}`, measured from gate request to decision.
- `summarize` reports totals:
  - wall time and $ per phase;
  - full-suite runs and their seconds;
  - cache hits;
  - human touch points and wait minutes.

### 7. Token trims that keep every check (`loop.ts`, `pipeline.ts` design prompt)

- Generator retries get the diff stat plus "inspect with `git diff <base>`" instead of up to 20,000 characters of diff pasted into the prompt. The agent is in the worktree and can read it.
- Evaluator prompts keep the full diff, because the evaluator must see it.
- The design prompt names the files to read: PRD, `docs/wiki/overview.md`, `conventions.md` and the modules the PRD touches. It asks the agent not to survey the repo broadly. Model and effort are unchanged.

## Approaches considered

- **A. Targeted waste removal, measured.** Chosen by the owner. Same pipeline and checks, waste removed in order of payoff, measured on a real run.
- **B. Re-architect the inner loop**, e.g. long-lived sessions per task with shared cached context. More token savings are possible, but it takes much longer and puts the factory's tested guarantees at risk. Deferred until A's numbers say it is needed.
- **C. Config tuning only** (lower efforts, cheaper models). Quick, but it leaves the repeated test runs, serial tasks, doomed fix loop and human waits untouched, which is most of the waste.

## Measurement

- The benchmark is Auto-Resolve run **01d-replay**. It is held at the design stage with Gate 1 already decided by the Fable approver, and it resumes on the optimized factory with `fast_path: false`, so the LLM planner, parallel tasks and the full checks run.
- Change 7's design-prompt trim cannot be measured on 01d, because its design already ran. It is measured on 02a.
- Compare against 01c, normalised per task:
  - wall time per phase;
  - $ per phase;
  - full-suite runs;
  - fix rounds and whether they passed;
  - human touch points and wait.
- 01d's `daylight.yaml` gains `fast_path: false`, `sensors.commands.test_files`, `sensors.cmd_timeout_s`, `gates.pr.human_required: true`, `inner.max_parallel: 2` and `notify`.

## Order of work

Changes go in this order: **6** (metering first, so every later change is measurable), **4**, **1**, **3**, **2**, **5**, **7**. Each is a separate commit with its own tests. The factory suite and typecheck run after each.

## Constraints

- TypeScript, run with Node; no new dependencies (`ajv` and `yaml` only).
- New config keys must be added to `config/daylight.schema.json` and `config/defaults.json`, and default to today's behaviour where they change semantics. Exceptions, as agreed: the 600 s timeout and the gate reset.
- Python repos are first-class. The TypeScript-only complexity and duplication analysers stay as they are; that is out of scope.
- Nothing else uses the factory right now, so there is no compatibility shim for in-flight runs.

## Left to the builder

- Exact file and function boundaries.
- The cache file format.
- The notification text.
- How `approve design` spawns the background resume.
- Test structure.
