| Custom file | Lines | Reuses |
|---|---|---|
| src/agent.ts | 32 | the claude CLI's own isolation and spend flags (--setting-sources, --strict-mcp-config, --tools, --max-budget-usd). Glue: one argument list per role and one reading of a failed result. |
| src/approve.ts | 94 | gate.decide/prSatisfied, pr.mergePr, deploy.deploy, reflect.reflect. Glue: one human command per gate that records the decision and finishes what the run was waiting for. |
| src/audit.ts | 37 | Claude Code hook payloads (PreToolUse/PostToolUse/SubagentStart/Stop). Glue only: map payload -> event. |
| src/autofix.ts | 72 | the project's own formatters (sensors.autofix commands) and a git tree snapshot (temporary GIT_INDEX_FILE). Glue: pick the changed files the task may edit, run each fixer on them, undo any write outside them. |
| src/benchmark.ts | 29 | claude -p --output-format json usage and the session transcript (Code Mode runs are interactive-only, so its arm is read from a transcript). |
| src/ci.ts | 78 | gh (pr view for check results, run view for failed logs) and the yaml parser. Glue: reduce GitHub Actions and external checks on one head SHA to one state. |
| src/cli.ts | 249 | node argv parsing only; dispatches to config/doctor/ledger modules. |
| src/compose.ts | 43 | docker compose / docker ps and the yaml parser. Glue: turn compose output into the line a generator can act on, and find host ports another project already holds. |
| src/config.ts | 50 | ajv (JSON Schema validation), yaml (parser). Only glue: defaults merge + error formatting. |
| src/context.ts | 30 | spec.md AC format. Glue: the facts a generator needs on attempt 1 (AC text, sensor limits, repo conventions), so it stops guessing and failing sensors it never saw. |
| src/contract.ts | 46 | globRe from tiers.ts. Glue: the task contract in ONE place (who may edit what, who can fix a failure) so loop.ts, judge.ts and both prompts agree (deep-dive 2, root cause 2). |
| src/definition.ts | 11 | git diff / git show; yaml parser. The Daylight definition is code (ADR-017). |
| src/delivery.ts | 28 | docker compose and the project's own health/smoke commands (same ones deploy uses). Glue: prove a delivery task by RUNNING it before merge, always cleaning up (deep-dive 2, root cause 1). |
| src/deploy.ts | 49 | docker compose (deploy), the project's own smoke command, S4's PreToolUse-hook deploy-guard pattern. Glue: gate check, health wait, regression-to-task. |
| src/design.ts | 52 | Superpowers brainstorming + mattpocock to-spec produce the artefacts; this file only lints them (AC-19..23) and stamps revisions. |
| src/docs.ts | 75 | the Res shape of sensors.ts and the plan file of plan.ts. Glue: every app Daylight builds ships run-ready docs |
| src/doctor.ts | 24 | Claude Code's own settings mechanism (we only detect and instruct; the plugin never sets the variable) and gh auth status for token scopes. |
| src/dream.ts | 54 | claude -p (Opus, headless), pstack /reflect idea, /schedule or cron for timing, gh for the harness PR, git worktrees. |
| src/efficiency.ts | 51 | the audit JSONL only (x_usage, x_context, tool_pre, x_task_end, degraded_evaluator). Res shape follows sensors.ts; pure scans, no config, no network. |
| src/gate.ts | 97 | claude -p (agent approver) with a rubric skill; brainstorming's reject loop. Glue: state machine, hashes, escalation. |
| src/guard.ts | 83 | Claude Code PreToolUse hook protocol (exit 2 = deny). Deny patterns come from daylight.yaml (base branch) defaults. |
| src/hook.ts | 6 | Claude Code hooks protocol (JSON on stdin). Never blocks: audit failures must not stop the session. |
| src/ingest.ts | 102 | the repo's own config files as evidence (package.json, tsconfig, ESLint config), README conventions; wiki.ts for the starter wiki. |
| src/init.ts | 92 | git, yaml, ingest.ts, GitHub's published setup actions, and the plugin's own skills/rules/config. Glue: one-command target repo scaffolding (/daylight:init). |
| src/judge.ts | 43 | Superpowers SDD spec-compliance review idea; claude -p with the judge agent. Scope check is computational (ADR-013). |
| src/ledger.ts | 32 | node:fs only. Enforces AC-8 (reuse headers + custom-line budget) and AC-6 (no Code Mode variable set by the plugin). |
| src/lib/events.ts | 64 | node:crypto (sha256 hash chain), JSONL files; secret patterns follow gitleaks-style prefixes. |
| src/lib/files.ts | 6 | node:fs only. Glue: the one source-file walk shared by the sensors and the docs check. |
| src/lib/json.ts | 21 | JSON.parse. Glue: one tolerant parser for all model replies. |
| src/lib/lock.ts | 17 | O_EXCL file creation. Glue: one cross-process lock for files that several factory processes update (audit log, review ledger). |
| src/lib/testcmd.ts | 2 | RegExp only. Glue: recognises a test-runner invocation in a shell command, so generator suite runs can be counted from hook events. |
| src/loop.ts | 166 | claude -p subagents (--agent daylight:generator|evaluator), git worktrees, Superpowers SDD loop shape. Glue: retry cap, fresh context, escalation, parallel scheduling. |
| src/metrics.ts | 15 | the audit log only. Human touchpoints (AC-68) and run metrics inputs. |
| src/mode.ts | 26 | config.ts defaults + sensors.ts. Glue: persistent "vibe mode" state so hooks can enforce the harness on every session, not only inside daylight runs. |
| src/notice.ts | 17 | Claude Code UserPromptSubmit hook (stdout is shown to the model/user). Prints the degraded-evaluator warning (AC-112). |
| src/notify.ts | 21 | osascript (macOS notifications) or a configured shell command. Glue: one gate-request file plus a best-effort ping when the run needs a human. |
| src/pipeline.ts | 351 | every Daylight module (this is only the sequencing, G16), claude -p for authoring/approvals, git, docker via deploy.ts. |
| src/plan.ts | 41 | Superpowers writing-plans produces the tasks; this only checks AC coverage (AC-36). |
| src/planlint.ts | 45 | globRe (tiers.ts), acIds spec format (plan.ts). Glue: deterministic plan checks run before any task starts. |
| src/pr-decision.ts | 32 | parseFindings/classify from review.ts (AC-60 blocking rule). Glue: Gate 2 as a pure function of evidence, so approval is deterministic and testable. |
| src/pr.ts | 105 | gh (PR create/merge), ci.ts (check results), /code-review + /security-review artefacts, the audit log. Glue: required-section assembly and the head-SHA merge check. |
| src/preflight.ts | 35 | git, docker, runFast sensors. Glue: cheap checks before any model is paid for, so a broken environment fails in seconds, not minutes into a run. |
| src/propcheck.ts | 84 | runCmd + Res contract (sensors.ts), globRe (tiers.ts), srcFiles (lib/files.ts), audit events (lib/events.ts). |
| src/reflect.ts | 23 | the audit log only; pstack /reflect and /correct provide the human-facing flow, this is the machine-readable lesson file the dream job reads. |
| src/replay.ts | 45 | daylight's own inner-loop and sensors commands (run as child processes), claude -p cost JSON. Glue: side-by-side cost vs quality table. |
| src/report.ts | 68 | the audit JSONL only; plain HTML/CSS, no framework, no network (AC-16). Metrics follow the S16/S17 factory metrics. |
| src/review.ts | 50 | /code-review and /security-review (run headless via claude -p) and the artefacts they print. Glue: capture + blocking rule (AC-60, extended 2026-11-28: important/high/critical findings block too). |
| src/reviewledger.ts | 53 | the .daylight/reviews artefacts. Glue: a once-per-intent ledger so /code-review and /security-review never run twice on the same PR (ship-style review once, then verify fixes). |
| src/sensorcache.ts | 30 | git (HEAD tree id, porcelain status) and node:crypto. Glue: a sensor result is reused only for a byte-identical clean tree and identical sensor config. |
| src/sensors.ts | 127 | the project's own test/tsc/eslint commands (run as configured), npm advisory data shape, gitleaks-style patterns (events.ts). |
| src/state.ts | 9 | ADR-010 (state lives in files, not the session). Plain JSON; no library. |
| src/stopcheck.ts | 48 | autofix.ts (changedFiles, autofixTargets, runAutofix), sensors.ts runFast/format, contract.ts scopeViolations, lib/events.ts ledger, the Claude Code Stop hook protocol. Glue: the generator cannot stop while cheap checks fail. |
| src/tdd.ts | 65 | git history + the test runner's exit code. Enforces AC-38 (tests first, AC-tagged) and AC-39 (recorded red). |
| src/tiers.ts | 29 | daylight.yaml (tiers.rules) + shipped defaults. Glue: glob->regex and first-match-wins classification. |
| src/trace.ts | 29 | the test runner's TAP output (node --test --test-reporter=tap). Glue: AC id -> test-name mapping. |
| src/triage.ts | 23 | tiers.ts + audit events. The model-based triage skill refines size/spec-needed; this is the deterministic, headless-safe core. |
| src/verdict.ts | 12 | Superpowers SDD review loop shape. Glue: ADR-002 contract (uncited fail = inconclusive). |
| src/vibe.ts | 17 | sensors.ts runFast, mode.ts, lib/events.ts ledger. Glue: Stop hook that keeps vibe-coding inside the daylight harness. |
| src/wiki.ts | 67 | git (HEAD sha), the design artefacts (intent/spec/ADRs) for the why-trail, claude -p for optional summaries (Sonnet, low effort). |
| src/workitem.ts | 23 | gh CLI for issues (DAYLIGHT_GH overrides the binary for tests). Glue: normalise to one work-item shape. |
| src/worktree.ts | 29 | git worktree. Daylight creates worktrees itself and never combines with claude --worktree (spike 6). |
| **Total** | 3354 | |
