# Daylight — Lights-On Software Factory for Claude Code

Daylight is a local Claude Code plugin that takes a PRD (or GitHub issue / scheduled task) and delivers reviewed, tested, Docker-deployed code with **0 human gates** (fully unattended) or **2 human gates** (design + PR approval). Every tool call, model, token count, sensor result, verdict, and gate decision is written to a hash-chained audit log and HTML report.

![Daylight Factory Architecture](docs/factory-architecture.svg)

## Requirements
- **Node.js 24+** (runs TypeScript directly via type stripping)
- **Claude Code** (`claude` CLI logged in with `claude-sonnet-5-5` and `claude-opus-5-5`)
- **git** and **Docker** (for local compose deploy & smoke verification)
- **gh**, logged in, for runs on a repo with a GitHub remote. Pushing workflow files needs the `workflow` token scope (`gh auth refresh -s workflow`)
- **Supported stacks:** TypeScript, Python 3.14 (`uv` + `pytest`), and Rust (`cargo`)

## Quick Start: Scaffold & Run

### 1. Clone and install plugin dependencies (one-time)
```bash
git clone https://github.com/cwijayasundara/daylight-factory.git
cd daylight-factory/plugin && npm ci
```

### 2. Launch Claude Code in your target folder (no marketplace needed)
```bash
cd /path/to/your-target-repo
claude --plugin-dir /path/to/daylight-factory/plugin
```

### 3. Brainstorm until aligned, then kick off `/daylight:goal`

The recommended lights-on workflow separates **human alignment** from **autonomous execution**:

1. **One-command flow (recommended):**
   ```text
   /daylight:ship "describe your idea or point to docs/" --stack python --gates 0
   ```
   This scaffolds the repo (`init`), brainstorms with you until the factory understands precisely what you want (`brainstorm` → validated `prd.md`), waits for **one PRD approval**, then auto-commits and runs `/daylight:goal` unattended to a tested, Docker-deployed app.

2. **Step-by-step flow:**
   ```text
   /daylight:init --stack python --gates 0
   /daylight:brainstorm "describe your idea or point to docs/"
   # review & approve prd.md, then:
   /daylight:goal prd.md --agents
   ```
   *(Use `/daylight:run prd.md` without `--agents` for 2 human gates: Design + PR.)*

`/daylight:goal` and `/daylight:run` drive **all phases themselves** — preflight → triage → design (+ design lint) → Gate 1 → plan (+ plan lint) → TDD inner loop (generator + evaluator) → sensors → judge → reviews → PR → Gate 2 → deploy → smoke → wiki — keeping the lights on with a SHA-256 hash-chained audit log, an auto-generated offline HTML report (`.daylight/reports/<run>.html` with expandable verdict citations and escalations), deterministic sensors, and loud escalation (with escalation-seeded `--resume`) if anything truly blocks.

- **External URLs, SDKs & APIs:** `brainstorm` and `design` can fetch referenced URLs (`WebFetch`/`WebSearch`) to ground external libraries/model IDs and define a deterministic mock/dry-run mode (`MOCK_EXTERNAL_APIS=1`) for offline tests and smoke runs.
- **Services and scheduled/batch jobs:** Set `deploy.mode: service` (default, `docker compose up -d --build` + health + smoke) or `deploy.mode: job` (`docker compose build` + one-shot `smoke_command`, no daemon/port check) in `daylight.yaml`.

### What every app Daylight builds ships with
Besides the code, tests, Dockerfile and smoke script, every run delivers three files at the repository root:

- **`README.md`**: Prerequisites, Setup (copy `.env_template` to `.env`), Configuration (every variable), Run, Test and Deploy.
- **`ARCHITECTURE.md`**: the system as built: Overview, Components (every module under `src/`), Data flow, Configuration, Deployment and Decisions.
- **`.env_template`**: every environment variable the app reads, one `NAME=` per line with **blank** values. Real values go in `.env`, which is never committed.

The last task in the plan writes them. The `docs` sensor checks them by script on that task and again on the finished branch, before the PR. A failure gets a fix round, like any other sensor. To check a repo yourself, run `daylight sensors run --only docs`. To opt out, set `docs: { required: false }` in `daylight.yaml`. The sensor finds variables that the code reads directly (`os.environ`, `os.getenv`, `process.env`, `env::var`, compose `${VAR}`). Indirect reads, such as settings built from field names, are listed by the generator, which is told to include them.

## How the factory keeps itself honest
The [architecture diagram](docs/factory-architecture.svg) shows the full loop; the mechanisms behind it:

- **Preflight before any model call:** git, Docker, free host ports and the fast sensors are checked first, so a broken environment fails in seconds. A port already held by another project's container is named and escalated at once instead of burning retries.
- **Design lint and plan lint:** ACs must be unique and verifiable and NFRs mapped before Gate 1; plans are kept to small tasks, and an AC that names a file another task owns is an error (one owner, or split it).
- **Isolated tasks:** each task runs in its own git worktree; a task branch left unmerged by an earlier run is reset, not reused. Guard hooks block credential paths, protected-path edits and pushes to the default branch.
- **Clean, budgeted agent sessions:** every model call is built by one launcher, without your user settings or MCP servers, limited to its role's tools and a spend cap.
- **Cheap errors fixed early:** configured fixers repair the changed files without a model, and the generator cannot stop while cheap checks fail (up to `inner.stop_blocks` times).
- **CI before merge:** on a repo with a remote, the run waits for the checks on the pushed head before Gate 2, and the merge refuses a head whose checks are not green.
- **Four AC modes**, each proven by script, never by model opinion:
  - `[test]`: red-at-base TDD (the AC-named test fails at the base and passes at head).
  - `[run]`: pre-merge Docker delivery (up · health · smoke · down).
  - `[property]`: an AC-named property-based test. From attempt 2 the generator cannot weaken the property suite (anti-weakening guard, ADR-026), and `daylight propcheck` grades the suite for vacuity: it must stay green and kill a minimum share of source mutants, so tautological or `todo`-gated suites fail (ADR-025).
  - `[sensor:x]`: a named sensor (complexity, duplication, layers, …).
- **Multi-layer review:** fast sensors, the traceability matrix, a narrow Opus evaluator with cited verdicts, an Opus run judge, then code and security reviews tied to the reviewed commit range. Factory fixes get a diff review, and a manually changed head gets a fresh full review. A missing, failed or malformed review stops the run.
- **Deterministic Gate 2:** a located review finding blocks when it has a repro **or** is rated important, high or critical; blocking findings go to capped fix rounds, and past the cap the run stops for a human instead of merging. Approved PRs are squash-merged with `--delete-branch`, pinned to the checked commit.
- **Telemetry:** a hash-chained audit log, an HTML report per run, cost decomposed per phase × role × model, a scan for six efficiency anti-patterns, and offline replay of frozen plans with a Pareto summary across configs. `reflect` turns findings (including efficiency) into lessons, and the dream job proposes PRs to the factory itself.

## Command Reference
| Command | Purpose |
|---|---|
| `/daylight:ship <idea \| docs/file> [--stack ts\|python\|rust] [--gates 0\|2] [--github]` | **One-command end-to-end:** `init` (optional private GitHub repo) → `brainstorm` → (1 PRD approval) → auto-commit → `/daylight:goal` |
| `/daylight:init [--stack ts\|python\|rust] [--gates 0\|2] [--github]` | Scaffold the factory into the target repo (`.daylight/factory/`, `daylight.yaml`, starter `prd.md`, optional `gh repo create`) |
| `/daylight:brainstorm [topic \| docs/file] [--out prd.md]` | Phase 0: interactively brainstorm a feature/app and write a triage-validated `prd.md` |
| `/daylight:run <work-item> [--agents] [--resume]` | Run the full factory on a PRD, task file or GitHub issue URL; resumes after timeouts/escalations |
| `/daylight:goal <prd.md> [--agents] [--max-resumes 3]` | Supervised auto-resume loop across inner-loop escalations (seeded with prior evaluator findings) until `done` or a human gate |
| `/daylight:mode on\|off\|status` | Vibe mode: guides + sensors enforced on every edit, not just factory runs |
| `daylight doctor` | Verify your environment (node, claude, docker, git); reports a `gh` token without the `workflow` scope |
| `daylight config --resolved` | Show the merged `daylight.yaml` configuration |
| `daylight gate present \| decide` | Inspect/approve a human gate (design or PR) |
| `daylight approve design [--feedback "..."] [--no-resume]` | Record a human Gate 1 approval; the feedback is added to every plan task; the run resumes in the background (log `.daylight/run-<id>.log`) |
| `daylight approve pr` | Record a human Gate 2 approval for the run branch head, then check it is satisfied, merge, deploy and reflect. Safe to re-run: done steps report `already` |
| `daylight reject <design\|pr> --feedback "..."` | Record a human rejection and resume the run in the background: the design is redone with the feedback, or a fix round runs on it (`--no-resume` to only record) |

`approve` and `reject` act only on the gate the run is waiting at (the latest gate request), and `approve pr` only on the head that request was raised for; `--force` overrides and is audited. Neither runs while a pipeline holds `.daylight/run.lock`. `run --resume` without `DAYLIGHT_RUN` continues the run recorded in `.daylight/run-state.json`; resuming an unknown run id is refused and leaves gate state untouched.
| `daylight ledger --check` | Verify the hash-chained audit log |
| `daylight propcheck [--src <glob>] [--suite <path>] [--min 0.5]` | Properties-mutation vacuity check: the property suite must be green and kill at least `--min` of the source mutants; exit 1 on fail |
| `daylight replay --cases <dir> --configs a.yaml,b.yaml [--n 3]` | Re-run frozen fixture plans under each config; per-case cost/sensors/verdict table plus a Pareto summary (pass rate, cost, cost per pass) |
| `daylight efficiency <run>` | Cost decomposition per phase × role × model (dominant term, unpriced residual) + deterministic efficiency anti-pattern scan; `--json`, `--strict` |

## Vibe Mode: the harness on every edit
Run `/daylight:mode on` (or `daylight mode on`) to keep the factory enforcing even when you vibe-code outside `/daylight:run`:
- **Guidelines** from `rules/guides.md` (TDD, SOLID, SRP) are injected into every prompt.
- **Fast sensors** (`secrets`, `complexity`, `duplication`) run on every session stop; failures are fed back so the session must fix them before it can stop.
- The always-on guards still apply: no pushes to the default branch, no real deploys, no credential-path access, and every tool call is audited to the ledger.

Turn it off with `/daylight:mode off`; check state with `/daylight:mode status`. Opt into slower sensors with `/daylight:mode on --sensors secrets,complexity,duplication,tests`.

## Headless CLI, Resume & Frozen Runs

You can also run the factory directly from your terminal (same engine as `/daylight:run`):

```bash
# 0-gate unattended run
DAYLIGHT_RUN=run1 node /path/to/daylight-factory/plugin/src/cli.ts run prd.md --agents --summary-out summary.json

# 2-human-gate run
DAYLIGHT_RUN=run1 node /path/to/daylight-factory/plugin/src/cli.ts run prd.md --summary-out summary.json

# Resume an interrupted or escalated run from its last checkpoint
DAYLIGHT_RUN=run1 node /path/to/daylight-factory/plugin/src/cli.ts run prd.md --agents --resume --summary-out summary.json

# Frozen-plan run (skip design/plan model calls; test the inner loop cheaply)
DAYLIGHT_RUN=run1 node /path/to/daylight-factory/plugin/src/cli.ts run prd.md --agents --design-from docs/design --plan-from .daylight/plan.json --stop-after inner
```

Use `--base <branch>` to start from a different local branch. Daylight records the base commit and uses it for subsequent checks and resumes. Automatic merge stops if the local base branch moves. To run on a GitHub issue, pass its URL in place of `prd.md`. The issue needs a title and description. When `origin` points to GitHub, the issue must belong to that repository. Resume with the same URL to reuse the saved issue snapshot.

### When a run waits for you

Every stop that needs a person (design `human_required`, Gate 2 needing a human, an escalated task, the fix-round cap) writes `.daylight/gate-request.md` with the evidence paths and the one command to run, and sends a notification: `notify.command` in `daylight.yaml` (it gets `DAYLIGHT_SUBJECT` and `DAYLIGHT_GATE_REQUEST`), a macOS notification by default, nothing when `DAYLIGHT_NOTIFY=off`. A failed notification never fails the run. The run summary reports human touch points and wait minutes.

### Configuration keys that control cost and speed

| Key | Default | Effect |
|---|---|---|
| `inner.max_parallel` | 2 | Tasks with no dependency between them run at the same time, up to this many. Plan lint requires their non-test paths to be disjoint |
| `sensors.commands.test_files` | unset | Command with `{files}` (each single-quoted) that runs only given test files. The test-first proof runs the new test files with it instead of the whole suite, so suite-wide gates such as coverage cannot fake a red |
| `sensors.cmd_timeout_s` | 600 | Seconds a sensor or test command may run (`DAYLIGHT_CMD_TIMEOUT_S` overrides) |
| `gates.pr.human_required` | false | A human Gate 2 decision at every tier (`human_after_agent` applies above low tier only) |
| `notify.command` | "" | See above |
| `agents.inherit_user_settings` | false | `true` lets spawned sessions load your user settings and MCP servers (for example for a custom API endpoint) |
| `agents.max_budget_usd.<role>` | generator 5, evaluator 3, judge 3, design 8, plan 2, approver 3, gate 3, review 6, wiki 1, dream 5 | Spend cap in USD for one `claude` call. A call that hits it is reported and not retried |
| `sensors.autofix` | [] | List of `{ glob, cmd }`; `{files}` in `cmd` is replaced by the changed files that match `glob` |
| `inner.stop_blocks` | 2 | Times a generator session is sent back to fix failing cheap checks (0-5; 0 turns the stop hook off) |
| `ci.max_rounds` | 2 | Distinct red commit SHAs per run. At 2, the first gets a repair task and the second stops for a human |
| `ci.timeout_s` | 1800 | Longest wait for checks to finish |
| `ci.appear_s` | 120 | Longest wait for any check to appear |
| `ci.poll_s` | 15 | Seconds between reads of the checks |

Sensor results are cached under `.daylight/sensors/` by committed tree and sensor config, and reused only for a byte-identical clean tree; the trace stage reuses the tests output the sensors stage saved. A plan task may set `"manifests": true` to edit root dependency manifests and lockfiles; a task that no other task can run beside may edit them anyway; two concurrent tasks may never both be marked. Triage counts AC, FR and NFR ids: more than 12 makes a PRD at least medium, so it skips the fast path.

Fix rounds driven by review findings are test-first: each finding carries a `[FIX-xxxxxxxx]` id, the fix must add a regression test named with it that fails on the pre-fix tree, both reviews re-read only the fix diff, and a finding is closed only on that evidence (or a waiver naming the id). The PR body lists closed findings under **Addressed** and dependency-manifest changes in their own section.

## Agent sessions, in-session checks and CI

> **Not yet verified live.** These features are covered by tests that stub `claude` and `gh`. The live checks (isolation of a real session of each role, reviews and the stop hook with real models, a run on GitHub with the generated workflow) and the before/after measurement have **not** been run.

### One launcher for every model call
Generator, evaluator, judge, design, plan, approvers, both reviews, wiki and dream are all started with `--setting-sources project,local --strict-mcp-config`, the Daylight plugin (so its audit and guard hooks apply), the role's own tool list and `--max-budget-usd`. Project settings still load; user settings, user plugins and MCP servers do not, unless `agents.inherit_user_settings` is true. Reviews pass no `--model`, so they use whatever model those settings give.

### Autofix
`sensors.autofix` runs your formatters on the files the task changed and may edit, after the generator exits and before the sensors (and inside the stop hook). Protected paths are never passed, nor are property tests from attempt 2. A fixer's write to any other file is reverted. A fixer that exits non-zero is recorded; the sensors decide. `ingest` proposes entries only for tools the repo already configures (ruff, eslint, prettier) and `rustfmt` for Rust.

```yaml
sensors:
  autofix:
    - { glob: "**/*.py", cmd: "uv run ruff check --fix {files}" }
    - { glob: "**/*.py", cmd: "uv run ruff format {files}" }
```

### Stop hook
In generator sessions only, trying to stop runs autofix, the cheap sensors and the scope check. "Cheap" means everything except tests, coverage, properties and docs. On failure the session is told what to fix, up to `inner.stop_blocks` times. The harness runs all sensors again afterwards, so the hook is a shortcut and never the verdict.

### CI
When the repo has a git remote, each PR create or update is followed by a wait for the checks on that exact head, before Gate 2:

| Checks | What happens |
|---|---|
| green | continue to Gate 2 |
| red | a fix task gets the failed job logs, both reviews re-read its diff, push and wait again; at `ci.max_rounds` distinct red heads the run stops for a human. Resuming on the same red commit reuses the repair task |
| none, and no workflow runs on pushes or pull requests | continue; the PR body says no CI is configured |
| none although such a workflow exists, still pending at `ci.timeout_s`, or unreadable three times in a row | stop for a human |

Green means every check on the head passed, every GitHub Actions run for the head has completed successfully, and that was read twice in a row; checks still registering read as pending. "A workflow runs on pushes or pull requests" counts only triggers that fire for the run branch: a `push` trigger whose `branches` or `branches-ignore` filter excludes `daylight/run-*`, or that only lists tags, does not count. A `paths` filter is not judged, so such a workflow still counts. `ci.poll_s` below 1 second is raised to 1 second.

The merge itself (also from `daylight approve pr`) refuses unless the checks are green for the head, or there are none and no such workflow. There is no override: to merge a red PR, do it on GitHub. Without a git remote the CI step is skipped and recorded in the audit log (`x_ci` state `skipped`, detail `no remote`); the PR body then says nothing about CI.

`.github/workflows/**` is always a protected path, whatever `daylight.yaml` says: the generator cannot change a workflow to make it pass.

`/daylight:init` writes `.github/workflows/daylight-ci.yml` (test, typecheck and lint commands on pull requests) when the repo has a GitHub remote or `--github` is given, and has no workflow yet. It skips it, and says why, for Python that is not managed by `uv`, for a detected language it does not support (such as Go, Java or Ruby), and when no such command is configured. Add your own workflow in those cases. A language it cannot detect at all is treated as TypeScript, and TypeScript repos are set up with `npm` even if they use pnpm or yarn. The workflow is not regenerated when commands change later.

> **Tip:** Always run from a fresh throwaway branch at your baseline commit — runs squash-merge into their base branch, and preflight refuses a base that already contains the feature.

## Testing & Further Reading
- Run plugin tests: `cd plugin && npm run typecheck && npm test`
- Architecture & internals: [ARCHITECTURE.md](ARCHITECTURE.md)
- Reuse ledger: [docs/reuse-ledger.md](docs/reuse-ledger.md)
- Daylight vs Rig comparison: [docs/daylight-vs-rig-comparison.html](docs/daylight-vs-rig-comparison.html)
