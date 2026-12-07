# Daylight factory: five changes from Stripe's Minions

Date: 2026-12-07. Status: approved 2026-12-07. Live measurement runs still need a go-ahead for the spend.

Sources: Stripe, "Minions" [part 1](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents) and [part 2](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2).

## Intent and why

Daylight already splits work into fixed steps and agent loops, as Stripe does. The gaps are around the agents: each headless call inherits the operator's personal setup, cheap lint errors cost a whole new session, nothing fixes mechanical errors without a model, and a PR can merge without any check on a clean machine. These five changes close those gaps so more runs finish unaided, more cheaply and the same way on any machine.

## Goals

1. Every model call sees only what the factory gives it.
2. Lint, type and static-check failures are fixed inside the generator session.
3. Mechanical failures are fixed by tools, not by a model.
4. No remote merge without green checks on the exact head being merged, wherever the repo has PR checks.
5. The generator's instructions agree with each other.

## Non-goals

- Container or sandbox isolation, and stripping the environment passed to agents.
- Context gathering for issues, directory-scoped rules, new entry points, concurrent runs, task-specific workflows.
- Changing models or efforts, or lowering `retries.task` (decide that from the measurements).

## Anti-goals

- Weakening or skipping any existing check. The sensors, test-first proof, evaluator, judge, both reviews and Gate 2 stay as they are.
- Letting autofix or an agent change files that grade the work.
- Adding a full test-suite run per attempt.

## Constraints

- TypeScript on Node, no new dependencies.
- New config keys go in `config/defaults.json` and `config/daylight.schema.json`.
- `npm test` and `npm run typecheck` stay green. Tests stub `claude` and `gh` through `DAYLIGHT_CLAUDE` and `DAYLIGHT_GH`.

## Approaches considered

| Approach | Trade-off |
|---|---|
| **A. Targeted changes in the existing pipeline (chosen)** | Smallest change; reuses hooks, `gh` and the fix loop. |
| B. Run every agent with `--safe-mode` or `--bare` | Shorter, but it turns off the plugin hooks that audit and guard agents. |
| C. One long-lived generator session driven by the harness, instead of a stop hook | More control over the inner loop, but re-architects it. |
| D. Merge with GitHub auto-merge and branch protection | Little code, but needs repo settings Daylight does not control, and gives no fix round. |

The choice of A is the author's call, for approval with this document.

## 1. Clean agent sessions

**Today** (probed 2026-12-07 on the operator's machine, from an empty directory):

| Session | MCP servers | Skills | User plugins and hooks |
|---|---|---|---|
| Plain `claude -p` | 43 (59 tools) | 167 | superpowers, pstack and others; a SessionStart hook runs |
| `--agent daylight:generator` | 43 (0 tools exposed) | 167 | same |
| Either, with `--setting-sources project,local --strict-mcp-config` | 0 | 27 | none; Daylight plugin still loaded |

For the plain call, context written plus read fell from about 33.6k to 20.7k tokens. For the generator the token count barely changed; the gain there is that unrelated hooks stop running.

**Change**
- One shared launcher builds the arguments for every spawn: generator, evaluator, judge, design, plan, gate approver, both reviews, and any other `claude -p` in `src/`.
- A review that exits non-zero, returns an error or hits its budget stops the run. Today its output is saved anyway, the pipeline ignores the exit status, and Gate 2 can read it as a review with no findings.
- It always passes `--setting-sources project,local`, `--strict-mcp-config`, `--plugin-dir`, and `--tools` with the tools that role needs.
- Reviews gain `--plugin-dir`, so Daylight's audit and guard hooks apply to them. Today they do not, although reviewers have Bash.
- New `agents.max_budget_usd` (per call, by role), passed as `--max-budget-usd`. Defaults are well above observed costs. Hitting it is a harness failure that is reported, not retried.
- New `agents.inherit_user_settings` (default false) as an escape hatch for setups that need user settings, such as a custom API endpoint.

**Done when**
- A test asserts the isolation flags on every spawn.
- A live probe of each role shows no MCP servers and no user plugins.
- `/code-review` and `/security-review` still run and produce findings under isolation.
- A test shows that a failed review cannot pass Gate 2.

## 2. Checks inside the generator session

**Today** sensors run after the generator exits. Any failure starts a new session.

**Change**
- A Stop hook, active only when `DAYLIGHT_ROLE=generator`, runs autofix (section 3), then the cheap sensors and the scope check on the worktree.
- On failure it blocks the stop and returns the cited messages, capped at `sensors.output_line_cap`.
- New `inner.stop_blocks` (default 2, 0 disables). After that the session ends and the normal loop handles it.
- "Cheap sensors" means whatever the harness would run for this task, except tests, coverage, properties and docs. That includes complexity, duplication, layers and advisories even when `sensors.required` does not list them.
- The harness runs all sensors again afterwards. The hook is a shortcut, never the verdict.
- Each hook run is audited (`x_stop_check`) with pass or fail and seconds.

**Done when**
- A lint error introduced by a stubbed generator is fixed within attempt 1.
- A generator that cannot fix it stops after the cap, and the harness still records the failure.
- The hook does nothing outside generator sessions, and vibe mode is unchanged.

## 3. Autofix without a model

**Change**
- New `sensors.autofix`: a list of `{ glob, cmd }`, where `cmd` contains `{files}`. Default empty.
- It runs in the stop hook, and again after the generator exits, before the harness commits.
- It receives only files this task changed and may edit. Protected paths are always excluded, as are property files from attempt 2.
- A non-zero exit is recorded and ignored. The sensors decide.
- `ingest` proposes entries only for tools the repo already configures: ruff (check with fix, then format), eslint with fix, prettier, rustfmt. No `clippy --fix`.

**Done when**
- A fixable formatting error never reaches a model.
- A test shows autofix cannot touch a protected file or a file outside the task's paths.
- With no `autofix` entries, behaviour is the same as today.

## 4. CI before merge

**Today** the remote merge runs `gh pr merge` without reading PR checks, and `init` creates no workflow.

**Change**
- After the PR is created or updated, and before Gate 2, the pipeline waits for the checks on that head SHA.
- Green: continue to Gate 2.
- Red: collect the failed job logs, trimmed, and run a fix task of the existing `checks` kind. Autofix applies, both reviews re-read the fix diff, then push and wait again.
- At most `ci.max_rounds` red CI results per run (default 2): the first gets a fix, the second stops with an `escalation` gate request. The count is separate from review fix rounds and survives `--resume`.
- `--resume` always reads the checks for the current head again, even with the cap used up. If a person has fixed the cause and they are green, the run continues; if red, it stops again.
- There is no override for red checks. A person who wants to merge anyway does it on GitHub. (Author's call.)
- Resume must update an existing PR. Today it calls `gh pr create` again, which fails on an open PR.
- The merge function itself refuses unless checks are green for the head. This also covers `daylight approve pr` and resumed runs.
- Waiting longer than `ci.timeout_s` (default 1800) stops for a human.
- Checks reported on the head SHA decide, whether they come from GitHub Actions or an external CI.
- No GitHub remote: skip, audited.
- No checks appear after a short wait: if a workflow in the repo runs on pull requests or pushes, stop for a human. Otherwise skip, audited and noted in the PR body. An external CI slower than that wait would be missed.
- `.github/workflows/**` joins `guard.protected_paths`, so no agent can edit CI to make it pass.
- `init` writes a workflow that runs the configured test, lint and typecheck commands, when the repo has or is getting a GitHub remote and has no workflow. It never overwrites one.
- `doctor` reports a missing `workflow` token scope, which pushing workflow files needs.

**Done when** stubbed-`gh` tests cover green, red then fixed, red at the cap, resume after a manual fix, timeout, no checks, external checks, and a refused merge through `approve pr`; and one live run on a sample repo merges only after CI passes.

## 5. Consistent generator instructions

**Today** `agents/generator.md`, `rules/guides.md` and `skills/tdd-guides/SKILL.md` say to prove red with `daylight red`. The task prompt says there is no red command. `generator.md` also points to `plugin/rules/guides.md`, which does not exist inside a target repo.

**Change**
- Remove the red-proof instruction from all three. The harness proves red itself.
- Keep the `daylight red` command: fix tasks still use it to record a waiver for a finding that cannot be tested.
- Put the guide text in the generator's instructions instead of pointing to a path.

**Done when** a test fails if the generator's assembled instructions ask for a red proof or name an unreachable file.

## Measurement

Before any change, do three full `daylight run`s on each of the two sample repos with live models: brownfield from commit `86591ed` and greenfield from `780ff09`, each with its existing PRD and a fresh throwaway branch per run (runs merge into their base). Repeat after the changes.

Earlier successful runs cost about $2 to $5 each, so expect roughly $25 to $60 for both rounds. This is an estimate from old runs.

Compare:
- share of runs that reach a mergeable PR with no resume and no human help (the headline number);
- first-attempt pass rate per task, and attempts per task;
- cost and wall time per task;
- for the new steps, stop-hook blocks, autofix changes and CI rounds.

Three runs per case only shows large differences. Treat small ones as noise.

## Order of work

Baseline, then 5, 1, 4, 3, 2. Each is a separate commit with its own tests.

## Open question

For a new repo, `init` configures only tests and secret scanning. Sections 2 and 3 therefore do little for greenfield work until a linter exists. Should `init` also set up linters for new repos? This draft says no.

## Left to the builder

- Module boundaries and function names.
- Which tools each role needs, as long as no role gains one it lacks today.
- Default budget values, CI polling interval and log trimming.
- The text of the generated workflow.
