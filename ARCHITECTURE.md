# Daylight architecture

![Daylight factory architecture](docs/factory-architecture.svg)

How Daylight is designed and built. For usage see [README.md](README.md); for the approved design documents see [docs/design/](docs/design/) (intent, spec with 112 acceptance criteria, architecture with ADR-001..018, build plan) and [docs/adr/ADR-019-build-deviations.md](docs/adr/ADR-019-build-deviations.md) for what changed during the build.

## 1. Principles
1. **Reuse, do not reinvent.** Claude Code supplies subagents, hooks, skills, plugins, headless mode, `/code-review` and `/security-review`; git supplies worktrees; docker compose supplies deploy. Custom code is plumbing only, and every source file starts with a `Reuses:` header enforced by `daylight ledger --check` (see [docs/reuse-ledger.md](docs/reuse-ledger.md)).
2. **Lights on, not dark.** One append-only, hash-chained event log records every action; one HTML report renders it.
3. **Generator and evaluator on every task.** Sonnet 5.5 generates; Opus 5.5 grades against an explicit rubric with cited evidence. Computational sensors decide pass/fail; models never overrule them.
4. **Every phase works headless.** Code Mode is an interactive optimisation only; state lives in files, not in the session.
5. **Judges are out of reach of what they judge.** Config, rubrics and deny-lists come from the base branch; the generator cannot edit them.

### 1.1 Why Daylight is a Lights-On Factory
In contrast to a *dark factory* (a black box that generates and ships code with no visibility or steering), Daylight is a **lights-on software factory**: autonomy is bounded by visible specs, deterministic evidence, independent cited evaluation, a tamper-evident audit trail, and explicit human decision points.

| Lights-on pillar | Concrete mechanism in Daylight |
|---|---|
| **Human gates by default, autonomous by choice** | Defaults to **2 human gates** — Gate 1 (Design: `intent.md`, `spec.md`, `architecture.md`) and Gate 2 (PR: reviewed diff + traceability matrix). Even in 0-gate (`--agents`) or `/daylight:goal` mode, hitting a retry cap or plan/harness failure escalates loudly to `.daylight/escalations/<task>.md` with cited `file:line` evidence (and seeds `--resume` with those findings). |
| **Full observability** | Every tool call, subagent dispatch, model, token count, cost, sensor result, verdict, and gate decision is written to a **SHA-256 hash-chained audit ledger** (`.daylight/audit/<run>.jsonl`, verified via `daylight ledger --check`) and rendered into `summary.json` + an offline HTML report. |
| **Deterministic evidence overrides LLM opinion** | Every AC is traced to a passing test (`trace`) and proven **red-at-base** (`tdd.ts`). Deterministic sensors (`pytest` / `npm test` / `cargo test`, complexity, duplication, secrets, layers) can never be overridden by an evaluator LLM (ADR-002). Delivery is proven by actually running Docker + smoke tests (`delivery.ts`), not by an LLM reading a `Dockerfile`. |
| **Separation of powers & hard guardrails** | Generator (Sonnet) ≠ Evaluator (Opus) ≠ Run Judge (Opus); uncited fails are rejected as inconclusive. `PreToolUse` hooks (`guard.ts`) block the generator from editing rubrics/specs/config, block pushes to `main`, block real deploys, and deny credential paths. |
| **Lights stay on outside factory runs** | Each run updates `docs/wiki/` (the "why-trail") and records machine-readable lessons (`reflect.ts`). **`/daylight:mode on`** (vibe mode) keeps `rules/guides.md` injected on every prompt (`notice.ts`) and fast sensors blocking on every session stop (`vibe.ts`) during interactive coding. **`/daylight:init`** scaffolds any TypeScript, Python 3.14, or Rust repo in one command. |

## 2. System context

```mermaid
flowchart TB
  subgraph Operator
    H[Human: optional gate decisions, config]
  end
  subgraph Claude_Code[Claude Code session or claude -p]
    PL[Daylight plugin: hooks, agents, skills, commands]
    SUB[Subagents: generator Sonnet, evaluator Opus, judge Opus]
    REV[/code-review and /security-review/]
  end
  subgraph Target_repo[Target repo]
    CFG[daylight.yaml on base branch]
    SRC[Source, tests, design docs, wiki]
    RT[.daylight runtime state and audit log]
  end
  EXT[(GitHub: PRs and merges via gh)]
  DK[(Docker compose: local or test target)]
  H --> PL
  PL --> SUB
  PL --> REV
  PL <--> CFG
  PL <--> SRC
  PL --> RT
  PL --> EXT
  PL --> DK
```

## 3. Phases and the pipeline

```mermaid
flowchart TD
  BS[Phase 0 brainstorm: interactive discovery, URL/SDK grounding, prd check] -.->|prd.md| PF
  PF[Preflight: git, docker, free ports, fast sensors before any model call] --> P0
  P0[P0 Triage: workitem, size, tier, spec-needed] -->|out of scope| HUM[Route to human]
  P0 --> P1[P1 Ingest, brownfield only]
  P1 --> P2[P2 Design: intent.md, spec.md, architecture.md]
  P2 --> L1[design lint: ACs unique and verifiable, NFRs mapped, ADR complete]
  L1 --> G1{{Gate 1}}
  G1 -->|reject: feedback, revision+1| P2
  G1 -->|approve: artefact hashes stored| P3[P3 Plan: tasks to AC ids, deps, paths]
  P3 --> PL[plan lint: one owner per AC file, small tasks, sensor ACs mapped]
  PL --> P4[P4 Inner loop]
  P4 --> P5[P5 Sensors, propcheck, docs sensor, trace matrix, scope check]
  P5 -->|fail| FIX[Fix task with cited findings]
  FIX --> P4
  P5 --> P6[P6 Run judge and code and security reviews against the pinned diff]
  P6 -->|a review fails or spends its budget| STOP[Stop for a human]
  P6 --> P7[P7 PR with matrix, sensors, verdicts, reviews, HTML report]
  P7 --> CI[CI: wait for the checks on that head, remote only]
  CI -->|red, under ci.max_rounds| FIX
  CI -->|red at the cap, missing, timeout, unreadable| STOP
  CI -->|green, or no CI configured| G2{{Gate 2: keyed to head SHA, tier policy}}
  G2 -->|reject: blocking or important located findings, capped fix rounds| FIX
  G2 -->|approve| MRG[Squash merge, delete branch, wiki update]
  MRG --> P8[P8 Deploy and smoke: service up + health, or job build + smoke run]
  P8 --> P9[P9 Monitor]
  P9 -.->|regression becomes a task file| P0
  P8 --> P11[P11 Reflect] --> P12[P12 Dream: PR to the harness repo]
```

Each box is one or more CLI commands. `src/pipeline.ts` (`daylight run`) is only the sequencer; every phase is also runnable on its own, which is how the tests exercise them. Every run, finished or stopped, writes a self-contained HTML report to `.daylight/reports/<run>.html`.

### Entry points

| Command | What it does |
|---|---|
| `/daylight:brainstorm` | Phase 0: interactive discovery (scope, contracts, stack and deploy mode), reads referenced URLs/SDK docs before asking, writes a `prd.md` that passes `daylight prd check` |
| `/daylight:init` | Scaffolds a TypeScript, Python 3.14 or Rust target repo (`daylight.yaml`, starter PRD, `.gitignore` keeping `.env*` out; ingest on brownfield); `--github` creates the GitHub repo |
| `/daylight:run` | One pipeline run on a PRD, issue or task file; `--agents` for 0 gates, `--resume` from checkpoints |
| `/daylight:goal` | Supervised auto-resume: keeps resuming across generator-class escalations (bounded by `--max-resumes`) until done, a human gate, or a plan/harness failure; runs the CLI in the background |
| `/daylight:ship` | Idea to deployed app: init → brainstorm → one PRD approval → auto-commit → goal |
| `/daylight:mode` | Vibe mode on/off: guides injected on every prompt and fast sensors blocking at every session stop, outside factory runs too |

### Phase table: Code Mode capable vs headless
Machine-readable copy: `plugin/config/phases.json`; the headless rows are run through a real `claude -p` without Code Mode by test AC-87.

| Phase | Mode | Notes |
|---|---|---|
| P0 doctor, triage, triggers | headless | scheduled triggers run with no human |
| P1 ingest, P2 design, gates (human), P3 plan, P4 inner loop | Code Mode capable | batch reads, sensor runs, multi-file edits when interactive; same skills run under `claude -p` |
| P5 sensors, P6 judge and reviews, P7 PR, P8 deploy, P9 monitor, P10 wiki, P11 reflect, P12 dream, audit | headless | plain scripts and `claude -p` |

## 4. The inner loop (generator and evaluator)

```mermaid
sequenceDiagram
  autonumber
  participant O as Orchestrator (loop.ts)
  participant W as Task worktree (branch daylight/ID)
  participant G as Generator (Sonnet 5.5)
  participant S as Sensors (scripts)
  participant E as Evaluator (Opus 5.5)
  participant A as Audit log
  O->>W: git worktree add from the run branch
  loop attempt 1..retries.task+1
    O->>A: x_context (tokens passed), x_dispatch (model, effort)
    O->>G: task + allowed paths (+ diff and cited feedback on retries)
    G->>W: failing AC-tagged tests, commit
    G->>W: implement to green, refactor, commit
    G->>S: on stop: autofix, cheap sensors, scope (blocks up to inner.stop_blocks)
    O->>W: autofix the changed files, commit
    O->>S: red-at-base, tests, typecheck, lint, complexity, duplication, secrets
    O->>E: diff, rubric, traceability matrix
    E-->>O: JSON verdict with citations
    O->>A: verdict (computational failure always wins)
    alt pass
      O->>O: merge branch into run branch
    else fail and attempts left
      O->>O: fresh generator context: task, diff, cited feedback only
    end
  end
  O->>A: x_escalation and escalations/ID.md after the cap (other tasks continue)
```

Key rules (all unit-tested):
- **Effort** follows task size and risk: small low, default medium, risky or attempt 3+ high; the choice is logged.
- **Fresh minimal context** on retry: task, diff and cited feedback only; passed-context size is logged against `context.budget_tokens`.
- **Uncited fail is inconclusive** and cannot block; a failing required sensor makes the verdict fail regardless of the evaluator (ADR-002).
- **Parallelism**: tasks with no dependency edge run as concurrent subagents in separate worktrees; overlapping windows show in the log.
- **Stale branches**: a task branch left unmerged by an earlier run is reset, not reused; a resumable branch from the current run is reattached.
- **Resume with context**: on `--resume` the generator is seeded with the escalation file's cited findings, so fresh attempts do not repeat known failures; the escalation file is cleared when the task passes.
- **Property anti-weakening** (ADR-026): from attempt 2 the diff is checked for weakened property evidence; a violation records `x_property_weakened` and fails computationally.
- **Degraded fallback**: if the evaluator model is unavailable the loop retries on `models.evaluator_fallback`, logs `degraded_evaluator`, marks verdicts degraded and writes a notice that the next prompt displays.

## 5. Gate state machine

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> approved: approve or edit (hashes or head SHA stored)
  pending --> rejected: reject with feedback
  rejected --> pending: re-request (revision+1)
  rejected --> escalated: rejections reach retry cap
  escalated --> approved: human decision only
  approved --> pending: artefact hash or PR head SHA changed (invalidated)
```

Gate 1 subject = SHA-256 of intent, spec and architecture. Gate 2 subject = PR head SHA. `gate satisfied` evaluates the tier policy:

```mermaid
flowchart LR
  T{Risk tier from the real diff} -->|low| A1[Agent-only gate allowed, unless human_required]
  T -->|medium| A2[Follow config: human_after_agent / human_required]
  T -->|high| A3[Human decision required]
  D{Only degraded approvals?} -->|yes| A3
```

**Gate 2 decision rule** (`pr-decision.ts`, ADR-022): a pure function from evidence to approve/reject, recorded through `gate.ts`. A review finding blocks when it is located (file and line) and either has a reproducing command or is rated important, high or critical; nits, `pre_existing` and unlocated findings stay advisory. Blocking findings become fix tasks (fed the repro, or else the reviewer's failure scenario) in capped fix rounds; past the cap the run stops for a human instead of merging. The review ledger (`reviewledger.ts`) tracks code and security reviews by commit range and marks findings addressed after fix rounds. Uncovered changes trigger a fresh full review (`x_review_skipped` on reuse).

## 6. Audit, hooks and guards

```mermaid
flowchart LR
  subgraph Hooks[plugin hooks]
    PRE[PreToolUse: guard.ts then hook.ts]
    POST[PostToolUse and PostToolUseFailure: hook.ts]
    SUBH[SubagentStart/Stop, Stop: hook.ts]
    STP[Stop: stopcheck.ts, generator sessions only]
    UPS[UserPromptSubmit: notice.ts]
  end
  PRE -->|exit 2 = deny| DENY[x_denial event]
  PRE --> LOG[(.daylight/audit/RUN.jsonl)]
  POST --> LOG
  SUBH --> LOG
  PIPE[pipeline, loop, sensors, gates, deploy] --> LOG
  LOG --> VER[audit verify: hash chain and head anchor]
  LOG --> REP[report.ts: self-contained HTML]
  LOG --> REF[reflect.ts: lessons] --> DRM[dream.ts]
```

- **REPL-aware** (Code Mode): `REPL` calls are logged with the full JavaScript and `stdout/stderr/result`; inner calls link via `parent_id` (verified in a live session, see [docs/spikes.md](docs/spikes.md); inner calls did not fire their own hooks, so the REPL record is the audit of the batch). `audit reconstruct` rebuilds a batch from the log.
- **Hash chain**: each line carries the SHA-256 of the previous line; a `.head` file anchors the last hash and count, so edits, removals and tail truncation are detected.
- **Redaction** of secret patterns happens per string before serialisation, so escapes are never corrupted; readers skip a malformed line instead of crashing.
- **Guards** (all PreToolUse, none sandbox-dependent): credential paths, push to default branch, foreign deploy targets, generator edits to rubric / spec / sensor config / `daylight.yaml` / `.github/workflows/**`, and (from attempt 2) edits to property-evidence files under `guard.property_globs`.
- `DAYLIGHT_AUDIT_ROOT` makes hooks fired inside task worktrees write to the run's main log.

## 7. Module map

| Concern | Files (plugin/src) | Reuses |
|---|---|---|
| Config | `config.ts`, `../config/*.json` | ajv, yaml |
| Setup and reuse | `doctor.ts`, `ledger.ts`, `init.ts`, `preflight.ts` | Claude Code settings, git, docker |
| Vibe mode | `mode.ts`, `vibe.ts` | Stop hook protocol, `sensors.ts` |
| Audit | `lib/events.ts`, `audit.ts`, `hook.ts`, `notice.ts`, `metrics.ts`, `report.ts` | hooks protocol, node crypto |
| Intake and risk | `workitem.ts`, `triage.ts`, `tiers.ts`, `guard.ts` | gh, hook protocol |
| Design and gates | `design.ts`, `gate.ts`, `state.ts` | Superpowers brainstorming, `claude -p` approver |
| Plan and inner loop | `plan.ts`, `planlint.ts`, `contract.ts`, `context.ts`, `loop.ts`, `worktree.ts`, `tdd.ts`, `verdict.ts` | subagents, git worktrees |
| Verification | `sensors.ts`, `propcheck.ts`, `docs.ts`, `trace.ts`, `review.ts`, `reviewledger.ts`, `judge.ts`, `pr-decision.ts` | project test/tsc/lint commands, `/code-review`, `/security-review` |
| Agent sessions | `agent.ts` | `claude` isolation, tool and budget flags |
| In-session checks and autofix | `stopcheck.ts`, `autofix.ts` | Stop hook protocol, `sensors.ts`, the project's formatters, git |
| Delivery | `pr.ts`, `ci.ts`, `delivery.ts`, `compose.ts`, `deploy.ts`, `pipeline.ts` | gh, docker compose |
| Knowledge | `wiki.ts`, `ingest.ts` | git, README and tool configs as evidence |
| Improvement | `reflect.ts`, `dream.ts`, `efficiency.ts`, `replay.ts`, `definition.ts`, `benchmark.ts` | `claude -p` JSON usage, git, cron |
| Entry | `cli.ts`, `../bin/daylight` | node |

## 8. Sensors and traceability
Fast sensors run after every task by script (never by asking the model): configured commands (tests, typecheck, lint), plus built-in TypeScript analysers for cyclomatic complexity, duplication (token-shingle similarity), dependency-layer rules, offline vulnerable-version list and secrets. Output is rewritten into short fix-oriented lines ("file:line rule -> suggestion") capped at `sensors.output_line_cap`. Slow sensors (mutation, full suites) run detached with status files, so no single wait nears Code Mode's 10-minute limit. The **traceability matrix** parses the test runner output (TAP or spec style) and maps `AC-n` in test names to results; an unmapped or failing AC fails the check, and the evaluator may judge only whether mapped tests really assert the AC. ACs may be tagged `[test]` (AC-named automated test), `[property]` (AC-named property-based test over generated inputs — the `properties` fast sensor must be in `sensors.required`; ADR-025), `[run]` (delivery proven by executing it) or `[sensor:x]`. From attempt 2 the generator cannot modify property-evidence files (`guard.property_globs`): a weakened suite cannot grade the fix that weakened it (ADR-026). Property suites are also graded for vacuity (`daylight propcheck`, ADR-025 V3): the suite must stay green on the current tree and kill a minimum share of token mutants of the source — a tautological, todo-gated or oracle-agreeing suite kills nothing and fails.

The **docs sensor** (`docs.ts`, `docs.required` defaults to true) checks by script that every app ships run-ready docs: a README with Prerequisites, Setup, Run, Test and Deploy sections and every template variable; an ARCHITECTURE.md naming every `src` module; and a blank `.env_template` listing every variable the code or compose file reads. The last plan task owns the docs, and the finished branch is re-checked before the PR. `deploy.mode` is `service` (compose up, health check, smoke) or `job` for one-shot batch agents (compose build, then the smoke command runs the job; no health wait). A service deploy (and `[run]` delivery) runs a `docker ps` preflight first: a published host port held by another project fails at once as an environment failure, naming the container.

## 9. Self-improvement loop

```mermaid
flowchart LR
  RUN[Runs] --> LOGS[(Audit logs)]
  LOGS --> RFL[reflect: failure, retry, reviewer finding, human correction, improvement signal - each cites event ids]
  RFL --> DRM[dream: Opus proposes edits]
  DRM --> F{On allowlist and has evidence, effect, revert?}
  F -->|no| DROP[x_dropped event]
  F -->|yes| BR[Branch in the harness repo]
  BR --> PRH[Pull request: human or agent gate]
  PRH -->|merge| DEF[Updated definition: skills, rubrics, rules, thresholds]
  DEF -.-> RUN
```
The Daylight definition (daylight.yaml, rubrics, deny-lists, skills) is versioned code; `daylight definition diff <ref> <ref>` lists what changed, and `daylight replay` re-runs fixture specs under two or more configurations to compare cost against quality, with a per-config Pareto summary (pass rate, total cost, cost per pass). Frozen plans replay offline through the real inner loop with a stubbed `claude` (`plugin/tests/cases/bh11/`): $0, no model, no Docker.

**Efficiency** (`daylight efficiency <run>`, `--json`, `--strict`): every `x_usage` event lands in one phase × role × model cost cell, with unpriced calls as the only residual, and six deterministic anti-patterns are scanned from the ledger: `over_budget_prompt`, `repeated_tool_calls`, `attempt_churn`, `cold_cache`, `idle_gap` (human-gate waits excluded) and `degraded_evaluator`. Both appear in the HTML report and feed `reflect` as `category: efficiency` lessons for the dream job.

## 9a. Waste cut (2026-12-06)

Measured on Auto-Resolve 01c (91 min, about $14): the suite ran 4-5 times per attempt, tasks ran one at a time, fix rounds could not pass, and the summary under-counted spend. Changes, all behind tests:

- **Metering.** Every model call records `x_usage` under the phase that paid for it (fix rounds as `fix`); a call without usage is flagged `unmetered` instead of counted as free. `runCmd`, red-at-base and trace emit `x_cmd`; `summarize().totals` reports seconds, cost, unmetered calls, harness and generator suite runs, cache hits, and human touch points and wait.
- **One full test run per attempt.** Red-at-base runs only the changed test files (`sensors.commands.test_files`); sensor results are cached by clean committed tree + sensor config (`sensorcache.ts`); trace parses the saved tests output for the same tree.
- **Fix rounds that can pass.** Findings fixes are `tdd` with `FIX-` tags; both reviews re-read `pre..head` of the fix; `closedFindings` closes only red-proven or waived findings; Gate 2 parses the re-reviews; the PR body regenerates each round. The review ledger is updated under a lock with atomic writes (the two reviews are parallel processes).
- **Parallel tasks.** The planner builds a dependency graph; `runInner` runs up to `inner.max_parallel`; plan lint forbids two concurrent `manifests` tasks.
- **Gates and state.** Gates reset per run; design `human_required` is honoured; a human Gate 2 approval of HEAD survives `--resume` (ingest's config proposal is accepted only before design, so HEAD does not move); local merge checks out base and proves the head landed; command timeout is configurable.
- **Human touch points.** `notify.ts` writes `.daylight/gate-request.md` and notifies; `approve.ts` records a human decision and finishes the waiting step (resume, or merge/deploy/reflect).
- **Tokens.** Retries get the diff stat and a `git diff` pointer instead of up to 20 kB of diff; the design prompt names what to read and asks not to survey the repository.

## 9b. Agent sessions, in-session checks and CI (2026-12-07)

Design: [docs/superpowers/specs/2026-12-07-minions-items-1-5-design.md](docs/superpowers/specs/2026-12-07-minions-items-1-5-design.md). Tested with stubbed `claude` and `gh` only: **the live checks and the before/after measurement have not been run.**

- **Launcher** (`agent.ts`). `agentArgs(role, prompt, cfg)` builds the arguments of every `claude` call: `--setting-sources project,local --strict-mcp-config` (dropped when `agents.inherit_user_settings`), `--plugin-dir`, `--tools` and `--allowedTools` from `ROLE_TOOLS`, and `--max-budget-usd` from `agents.max_budget_usd.<role>`.
- **Spent budget.** `agentFailure` tells a spent budget from other errors. It is never retried and never falls back to another model: a generator or evaluator escalates the task as a harness failure; judge, design, plan and the Gate 2 approver stop the run; the design approver, wiki and dream fail with the reason.
- **Failed reviews** (`review.ts`). A non-zero exit, an error result or empty text leaves no review artefact (the raw output goes to `<file>.failed`, event `x_review_failed`) and the run stops for a human before any fix task. A failed re-review of a fix is saved in run state and runs again on `--resume`.
- **Autofix** (`autofix.ts`). Targets are files changed since the task started, inside the task's editable paths, not protected, not property files from attempt 2, and not symlinks. The worktree is snapshotted through a temporary git index; any write outside the targets is restored. Without a snapshot no fixer runs. Event `x_autofix`.
- **Stop hook** (`stopcheck.ts`). Active only with `DAYLIGHT_ROLE=generator` and the contract the loop passes in `DAYLIGHT_STOP_CONTRACT`. Runs autofix, the sensors except tests, coverage, properties and docs, and the scope check; blocks at most `inner.stop_blocks` times per attempt. It records `x_stop_check` and writes no `sensor` or `x_cmd` events, so unfinished work is not a gate result. A crash in the hook lets the session stop; the loop's own checks still apply.
- **CI** (`ci.ts`). One state per head SHA from `gh pr view` (GitHub Actions and external checks). A green rollup is confirmed with `gh run list --commit <sha>`: a workflow run still in progress (jobs behind `needs:` register late) keeps it pending, a completed unsuccessful run makes it red, and a failed read is an error. `waitForChecks` returns green only after two green reads in a row. `ci.poll_s` below 1 is raised to 1 second unless `DAYLIGHT_GH` points at a stub. A workflow counts as PR CI (`hasPrWorkflow`) when it runs on pull requests, or on a push of the run branch: a push trigger whose `branches` / `branches-ignore` filter excludes `daylight/run-*`, or that has only tag filters, does not count; `paths` filters are not judged, so such a workflow still counts. With no git remote the step is skipped and recorded (`x_ci` state `skipped`, detail `no remote`). The count of red results is kept in run state and survives `--resume`; CI fixes do not use up review fix rounds. A resumed run edits the open PR instead of creating a second one. `mergePr` re-reads the checks and merges with `--match-head-commit`. Event `x_ci`.
- **Protected workflows.** `config.ts` adds `.github/workflows/**` to `guard.protected_paths` after merging `daylight.yaml`. The guard hook and the task scope check apply it to the generator, and autofix skips it. Design, plan and review sessions are not covered by this guard.
- **Scaffold** (`init.ts`, `doctor.ts`). `init` writes a CI workflow only where it can pass (see README); `doctor` reports a missing `workflow` token scope.

Known limits: the property-weakening check does not run inside the session; a git failure inside autofix after the generator exits escalates the task as a harness failure (`x_autofix_error`), after committing what git can still read; autofix has not been run with real fixers and the workflow has never run on GitHub.

## 10. Key decisions
| ADR | Decision |
|---|---|
| 001, 015 | Compose existing plugins; reuse by install, replicate with attribution only when impractical |
| 002 | Evaluator verdicts cite evidence; computational sensors decide |
| 003, 010 | Every phase headless; run state in files, not the session |
| 004 | Audit through hooks, REPL-aware, hash-chained |
| 005, 017 | Gate and sensor config read from the base branch; the definition is code |
| 006 | Gate 1 human and Gate 2 agent-then-human by default; both configurable |
| 009 | TypeScript only in v1 (since extended to Python 3.14 and Rust) |
| 012, 013 | Triage, risk tiers, whole-run judge, computational scope check |
| 016 | Opus only at judgments; loud bounded fallback to Sonnet |
| 019 | Build-time deviations (read this one for what differs from the original design) |
| 020 | Resumable pipeline with phase checkpoints; stubbed end-to-end test |
| 022 | Deterministic Gate 2: a pure decision from evidence; Opus approver only for the high tier |
| 023 | Preflight, plan lint, generator context, concurrency and the small-change fast path |
| 024 | Verification modes per AC, one shared task contract, failure triage, narrow evaluator |
| 025 | Verification-strength ladder: `[property]` mode and the properties-mutation vacuity check |
| 026 | Anti-weakening guard and the patch penalty |

## 11. How it was built
Thirteen increments, one commit each on `factory/build`, strict TDD (a failing test, named by AC id, before every implementation): spikes, plugin skeleton and config, audit log, triage and tiers, outer loop and Gate 1, inner loop, sensors and traceability, PR and Gate 2, report, wiki, ingest, deploy and monitor, reflection and dream, then efficiency, validation and the pipeline. Real runs against sample repos found harness bugs that were fixed test-first (test-output parsing, scope baseline, planner rules) and exposed gaps that became features (the Gate 2 reject-then-fix loop); see [docs/demos/README.md](docs/demos/README.md). Test strategy: unit and fixture tests with stubs for `claude`, `gh`, `docker`, plus a real-model test (AC-87) and the end-to-end demos.
