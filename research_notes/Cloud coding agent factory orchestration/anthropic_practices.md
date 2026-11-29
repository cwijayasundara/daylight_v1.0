# Anthropic practices for cloud/long-running coding agents, and what transfers to a solo developer running Daylight

Research date: 2026-11-29. "Cited Findings" are from the linked source. "Secondary" marks mirrors or press rather than an Anthropic page. "Local code check" means read from this repo. Docs pages were read on the research date; several describe preview or beta features that may change.

## 1. How does Anthropic design long-running agent harnesses?

### Takeaway
The recurring Anthropic pattern is: durable state outside the context window (git, progress file, feature list or event log), a machine-checkable definition of done, a skeptical evaluator separate from the generator, and removal of harness parts as models improve.

### Cited Findings
- Two-part harness (initializer + coding agent). The initializer creates init.sh, claude-progress.txt, a JSON feature list (all failing; 200+ features in the claude.ai-clone example) and an initial commit. Each later session reads progress and git log, runs a basic end-to-end check, does one feature, commits and updates notes. Agents may only flip the "passes" field. Published 2025-11-26. — [Effective harnesses](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- Planner / generator / evaluator harness (Prithvi Rajasekaran, 2026-03-24). Generator and evaluator agree a "sprint contract" defining done, communicate through files, and the evaluator drives the running app with Playwright against hard thresholds. "tuning a standalone evaluator to be skeptical turns out to be far more tractable" than making a generator self-critical. — [Harness design](https://www.anthropic.com/engineering/harness-design-long-running-apps)
- Cost of that harness: retro game maker (Opus 4.5) solo 20 min / $9 vs full harness 6 hr / $200. Later simplified harness (Opus 4.6) built a DAW in about 3 hr 50 min for $124.70, of which QA rounds were $3.24, $3.09, $4.06. — [Harness design](https://www.anthropic.com/engineering/harness-design-long-running-apps)
- "every component in a harness encodes an assumption about what the model can't do on its own". Sprints were removed for Opus 4.6 and the evaluator moved to one end-of-run pass; the evaluator is "worth the cost when the task sits beyond what the current model does reliably solo". — [Harness design](https://www.anthropic.com/engineering/harness-design-long-running-apps)
- Parallel agents (Nicholas Carlini, 2026-02-05): 16 agents, nearly 2,000 sessions, two weeks, just under $20,000, 100,000-line Rust C compiler that builds Linux 6.9. A bash loop restarts Claude Code; each agent has its own Docker container; shared bare git repo; tasks claimed with lock files in current_tasks/; no orchestrator agent. — [C compiler](https://www.anthropic.com/engineering/building-c-compiler)
- Same post: "the task verifier [must be] nearly perfect, otherwise Claude will solve the wrong problem"; CI added to stop regressions; terse test output with greppable ERROR lines; a fast sampled test mode; READMEs/progress files for fresh containers. Author warns "it is easy to see tests pass and assume the job is done, when this is rarely the case". — [C compiler](https://www.anthropic.com/engineering/building-c-compiler)
- Long-running scientific computing (Siddharth Mishra-Sharma, 2026-03-23): CLAUDE.md as plan, CHANGELOG.md as memory including failed approaches, a reference implementation as test oracle, tests before every commit, commit+push after each unit, run inside tmux on a cluster job (48 h limit), and a "Ralph loop" (max 20 iterations) that re-prompts when the agent claims completion too early. — [Long-running Claude](https://www.anthropic.com/research/long-running-claude)
- Anthropic's example repo of harness primitives (event take-home, not maintained): default-FAIL contract (test-results.json plus hooks that require evidence to be read before passing); fresh-context evaluator subagent with no Write/Edit that returns PASS/NEEDS_WORK; commit-on-stop hook; kill-switch hook (halts tool calls while AGENT_STOP file exists); steer hook (injects STEER.md once). — [anthropics/cwc-long-running-agents](https://github.com/anthropics/cwc-long-running-agents)
- Managed Agents architecture (Martin, Cemaj, Cohen, 2026-04-08): three swappable parts, session (append-only event log), harness (loop), sandbox. Crashed harness resumes with wake(sessionId) from the log; container failure surfaces as a tool error; credentials never enter the sandbox ("The harness is never made aware of any credentials"). p50 time-to-first-token fell about 60%, p95 over 90%. — [Managed Agents post](https://www.anthropic.com/engineering/managed-agents)
- Multi-agent research system (2025-06-13, research not coding): orchestrator-worker; token usage explained about 80% of performance variance on BrowseComp; agents use about 4x chat tokens, multi-agent about 15x; each subagent needs objective, output format, tool guidance, boundaries; persist outputs externally; checkpoint and resume rather than restart. — [Multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)
- Evals (2026-01-09): start with 20-50 tasks from real failures; isolate trials; grade outcomes not paths; deterministic tests for coding agents; read transcripts. — [Demystifying evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)

### Inferences
- Daylight's generator/evaluator TDD loop and hash-chained audit log already resemble the evaluator split and the append-only session log. The audit log lives on an ephemeral VM in cloud mode, so it should be committed/pushed (or exported) incrementally, not only at the end.
- For a solo developer, the C-compiler style (16 agents on one repo) is less relevant than "one cloud session per PRD/work item, state in git", which also avoids merge contention.
- Periodically testing whether each Daylight stage is still load-bearing matches Anthropic's guidance and would cut cost.

### Gaps
- The cost figures are from older models (Opus 4.5/4.6) and API pricing; they do not predict cost on current models or subscription limits.
- No Anthropic source evaluates a PRD-to-deploy pipeline with Daylight's exact stages.

## 2. How do Anthropic teams and engineers use Claude Code (parallel, remote, overnight)?

### Takeaway
Anthropic reports very heavy agent delegation (over 80% of merged code authored by Claude as of May 2026), and the Claude Code lead describes many parallel sessions, scheduled loops and phone-based monitoring. These are vendor self-reports from a company with unusual internal tooling and token budgets.

### Cited Findings
- As of May 2026 Claude authored more than 80% of merged code; engineers shipped about 8x as much code per day in Q2 2026 as in 2024 (the article calls lines of code an imperfect measure); a Claude reviewer checks every proposed change before merge. — [When AI builds itself](https://www.anthropic.com/institute/recursive-self-improvement)
- Anthropic's monorepo merges rose from about 2,500/day (May 2026) to over 30,000/day (September), forcing a custom VCS; reviewers examine intent rather than every line; Claude agents monitor components via telemetry; investment moved to post-merge and pre-deploy testing (2026-10-13). — [Redesigning source control](https://www.anthropic.com/research/redesigning-source-control)
- Claude Code team tips (secondary: fan-made, unaffiliated compilation): about 5 local parallel instances plus 5-10 web sessions; "give Claude a way to verify its work" (claimed 2-3x quality); add each mistake to CLAUDE.md; use auto mode, /loop, /schedule, /goal. — [howborisusesclaudecode.com](https://howborisusesclaudecode.com/)
- Boris Cherny in a Sequoia interview (secondary press report, May 2026): "Usually, every night, I have like a few thousand that are doing kind of deeper work", shown from his phone. — [AOL/press](https://www.aol.com/articles/claude-codes-creator-says-setup-091701000.html). A search-result summary of a third-party transcript of the same episode supported "a few hundred" but not "a few thousand" ([Podscan listing](https://podscan.fm/podcasts/training-data/episodes/anthropics-boris-cherny-codings-printing-press-moment), not fetched); treat the exact number as unverified.
- The 2025 "How Anthropic teams use Claude Code" article (2025-07-24, now dated) describes CLAUDE.md, MCP, GitHub Actions PR comments, TDD, and autonomous write-test-iterate loops; it says little about cloud orchestration. — [claude.com](https://claude.com/resources/articles/how-anthropic-teams-use-claude-code)

### Inferences
- "Thousands of agents" refers to subagents/loops inside an environment with very different limits; a solo developer on a subscription should plan for a handful of concurrent cloud sessions, since parallel sessions share one rate limit (see section 3).

### Gaps
- Found no Anthropic engineering post that documents Anthropic's internal overnight cloud-agent orchestration setup end to end.
- Found nothing from Anthropic on driving cloud agents from a third-party always-on personal agent ("Grok bot"-style). xAI practices are outside this note's scope.

## 3. What does Anthropic officially offer for cloud sessions, triggering and orchestration (as of 2026-11-29), and what constrains Daylight?

### Takeaway
The goal is feasible with official features: `claude --cloud`, cloud scheduled tasks with an HTTP /fire endpoint, and Projects (beta). But Daylight will not run unmodified: Node 24 is not preinstalled, and Daylight's `gh pr ...` calls hit the cloud GitHub proxy's GraphQL block.

### Cited Findings
**Cloud sessions**
- Cloud sessions keep running when the laptop closes; available on Pro, Max, Ultra, Team, Enterprise premium seats; share plan usage limits; no separate VM charge. — [docs: claude-code-on-the-web](https://code.claude.com/docs/en/claude-code-on-the-web)
- `claude --cloud "task"` creates a session from the current directory's GitHub remote and branch (one repo); each call is an independent parallel session. `claude -p "msg" --cloud <session-id>` queues a follow-up and exits (JSON output available: ok, session_id, url). `claude --teleport <id>` pulls a session to the terminal. `--cloud` requires an Anthropic account (not Bedrock/Google). — [docs: claude-code-on-the-web](https://code.claude.com/docs/en/claude-code-on-the-web)
- VM: Ubuntu 24.04 x86_64, about 4 vCPU, 16 GB RAM, 30 GB disk. Preinstalled: Node 20/21/22 (22 on PATH), uv, Rust, Docker + compose, gh. Idle VMs pause then may be reclaimed; shell commands and in-session loops are not restored. Foreground commands default 2 min (max 10); backgrounded-on-timeout commands get up to 30 more minutes by default. — [docs: cloud-environments](https://code.claude.com/docs/en/cloud-environments)
- Setup script runs as root before Claude starts; filesystem is snapshotted and reused (rebuild about every 7 days) if it finishes in about 5 minutes. Default network level "Limited" allows package registries and an allowlist. — [docs: cloud-environments](https://code.claude.com/docs/en/cloud-environments)
- Network secrets: keys stored on the environment are attached by Anthropic's proxy so they never enter the VM; plain environment variables are readable by anyone using the environment. — [docs: cloud-environments](https://code.claude.com/docs/en/cloud-environments)

**Getting a plugin into a cloud session**
- User-scope plugins on your Mac are NOT available in cloud sessions; marketplaces listed under extraKnownMarketplaces in a repo's .claude/settings.json are NOT added in Anthropic-hosted environments. — [docs: cloud-environments](https://code.claude.com/docs/en/cloud-environments)
- Documented route: add the plugin (or its GitHub marketplace) to your claude.ai account at claude.ai/customize/plugins, then start a new session. — [docs: plugins/install](https://code.claude.com/docs/en/plugins/install)
- Private GitHub marketplaces can be added if the Claude GitHub App has access; account plugins sync to Claude Code; skills, commands and agents are listed as working in Claude Code. — [claude.com plugins](https://claude.com/docs/plugins/overview)
- GitHub proxy limits: rejects branch deletions and non-branch pushes; does not restrict which branch can be updated (use branch protection); API requests limited to repos attached to the session; GraphQL is rejected with 403, explicitly including `gh pr` and `gh issue`, with REST `gh api repos/{owner}/{repo}/...` as the fallback. Source archives of unattached repos (even public) get 403; raw.githubusercontent.com stays reachable. — [docs: cloud-environments](https://code.claude.com/docs/en/cloud-environments)
- Local code check: Daylight calls `gh pr create` (plugin/src/pr.ts:50, plugin/src/dream.ts:47), `gh pr edit` (pr.ts:59), `gh pr merge --squash --delete-branch` (pr.ts:66), `gh issue view` (workitem.ts:14), `gh repo create` (init.ts:50), and spawns nested `claude -p` (gate.ts:54, loop.ts:34, review.ts:18). Plugin hooks run `node .../src/hook.ts` (plugin/hooks/hooks.json). Files under /Users/cwijayasundaragmail.com/Documents/learning_101/eigen_work_v2.0/plugin/.

**Scheduled tasks (formerly "routines"), research preview**
- Saved prompt + repos + connectors, triggered by schedule, API POST, or GitHub events; runs in the cloud. Each run clones the repo and creates claude/-prefixed branches. Commits/PRs appear as your GitHub user. — [docs: routines](https://code.claude.com/docs/en/routines)
- API: POST https://api.anthropic.com/v1/claude_code/routines/{trigger_id}/fire with a per-task bearer token and beta header experimental-cc-routine-2026-04-01; returns session id and URL. The optional "text" payload arrives labelled as untrusted data, so the saved prompt must explicitly say to act on it. API triggers are created on the web only; claude.ai users only. — [docs: routines](https://code.claude.com/docs/en/routines)
- Limits: 30 fires/hour per task, 100 API fires/hour per account, 100 scheduled runs/hour; plus normal subscription usage. — [docs: routines](https://code.claude.com/docs/en/routines)

**Projects (public beta, Pro/Max/Ultra, gradual rollout)**
- One coordinator conversation starts parallel cloud "threads", each on its own branch/PR, with shared instructions and memory and an Overview pane of states; threads can wake on CI failure or review comments; enforced limit 500 new threads/day. Project threads do not load the repo's .claude/settings.json hooks, permissions or env, or .mcp.json; plugins enabled on your claude.ai account do load. A thread can run on your own machine via Remote Control (only while it is awake). — [docs: claude-projects](https://code.claude.com/docs/en/claude-projects)

**Messaging, local-session features, self-hosting**
- A local session connected to Remote Control can list and message your cloud sessions; cloud sessions cannot reply across machines (read the transcript). — [docs: cross-session-messaging](https://code.claude.com/docs/en/cross-session-messaging)
- Channels (research preview; Telegram, Discord, iMessage, webhooks) push events into a running session only while it is open, so need an always-on process. — [docs: channels](https://code.claude.com/docs/en/channels)
- Agent teams are experimental (one team per session, no nesting, no resumption of in-process teammates). — [docs: agent-teams](https://code.claude.com/docs/en/agent-teams)
- Self-hosted environments: public beta, Team and Enterprise only. — [docs: self-hosted-environments](https://code.claude.com/docs/en/self-hosted-environments)

**Managed Agents (API alternative, beta)**
- Hosted harness on the API with agent/environment/session/events, cloud or self-hosted sandbox, and cron "scheduled deployments". — [Managed Agents overview](https://platform.claude.com/docs/en/managed-agents/overview)
- Billed at token rates plus $0.08 per running session-hour. Current list prices per MTok in/out include Opus 5.5 $4/$20, Sonnet 5.5 $2/$10. — [Pricing](https://platform.claude.com/docs/en/about-claude/pricing)

**Policy**
- Subscription OAuth is for ordinary use of Claude Code and native apps; advertised limits "assume ordinary, individual usage"; developers building products/services (including with the Agent SDK) should use API keys; third parties may not route requests through users' plan credentials or collect/intermediate Claude.ai session tokens. — [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)

### Inferences
- Simplest architecture: the Mac agent/dashboard holds only per-task /fire tokens (or shells out to `claude --cloud`), records the returned session URL, and treats GitHub (branches, PRs, checks, a status file pushed by the session) as the source of truth for monitoring. It should not scrape or hold claude.ai session tokens.
- A sleeping Mac cannot send triggers. Already-started cloud sessions continue; for new work while asleep, use cloud schedules, GitHub-event triggers (e.g. a labelled issue/PR), or put the dispatcher on an always-on host.
- Daylight changes likely needed: (a) install Node 24 in the setup script and put it first on PATH, including for hooks; (b) replace `gh pr/issue` calls with REST `gh api` or a cloud-mode adapter that leaves PR creation to the session's built-in GitHub tools; (c) drop `--delete-branch` and tag pushes; (d) deliver Daylight either through claude.ai account plugins, or by vendoring/attaching its repo so the CLI (plugin/src/cli.ts) is on disk; cloning an unattached repo's archive is restricted.
- Compose deploy + smoke test can run inside the VM as a verification step, but it is not a lasting deployment: the VM is reclaimed.
- A single Daylight run may exceed foreground/background command time limits; run it in the background with a raised BASH_DEFAULT_TIMEOUT_MS and make it resumable from committed state.
- For personal use, subscription cloud sessions appear to be within "ordinary individual use", but heavy automated fan-out is a judgement call the docs do not settle; API-key/Managed Agents is the unambiguous route for product-like automation.

### Gaps
- NOT VERIFIED: whether nested `claude -p` spawned from a shell inside a cloud session authenticates and works. Official docs I read do not say. Community GitHub issues report the OAuth token being stripped from tool subprocesses in local/CI setups ([#108645](https://github.com/anthropics/claude-code/issues/108645), [#101890](https://github.com/anthropics/claude-code/issues/101890); seen only as search summaries). Needs a spike; this is the biggest technical risk.
- NOT VERIFIED: whether account-synced plugin hooks execute in Anthropic-hosted cloud sessions, and whether `${CLAUDE_PLUGIN_ROOT}/src/...` scripts are present there. The component table lists skills, commands, connectors, agents, not hooks.
- Found no documented public API to list cloud sessions or poll their status/cost for a custom dashboard (not exhaustively searched; the /fire response and OpenTelemetry are what I found).
- Whether the default Node 22 on the VM can run Daylight's .ts hooks was not tested.

## 4. How does Anthropic verify and review agent-written PRs?

### Takeaway
Layered verification: the agent proves its work before opening a PR, an independent multi-agent reviewer checks every PR, deterministic CI and security gates block, and human attention is scaled by risk; humans stay accountable.

### Cited Findings
- Claude Code team process (InfoQ, 2026-11-15, summarising a post by Addy Osmani and colleagues; secondary): tests/build/lint and a fresh-context review before the PR; automated multi-agent PR review; blocking security review; risk tiers (some low-risk changes need no human approval, medium one, high two, CI workflow changes always human); review capped at three rounds. Reported: merged PRs more than doubled June-September, revert share down over 40%, one-round pass rate 65% to 78%, 5+ rounds 8.9% to 1.5%; "the person directing an AI agent remains accountable". — [InfoQ](https://www.infoq.com/news/2026/11/claude-code-review/)
- A GitHub mirror of the same article adds (secondary, unverified copy): REVIEW.md per area, approvals expire on new commits, reviewer evaluated against past incidents, "You land it, you own it". I found no primary claude.com page; the original appears to be an X article, which refused fetching. — [mirror](https://github.com/winnr-dotcom/claude-inbox/issues/14)
- Code Review product post (2026-03-09): parallel finder agents plus verification; substantive review comments on PRs rose 16% to 54%; under 1% of findings marked incorrect; about 20 min and $15-25 per review; "It won't approve PRs" (at launch). — [claude.com/blog/code-review](https://claude.com/blog/code-review)
- Claude Ship (Code Review, PR Steward, Claude Approvals) is for Team and Enterprise only; Steward is designed not to approve or merge; the docs warn auto-merge with a policy requiring no person can merge without anyone acting. Locally, /ship does review and fixes on your own PRs. — [docs: claude-ship](https://code.claude.com/docs/en/claude-ship)
- Auto-fix for PRs is available to cloud sessions where the Claude GitHub App is installed. — [docs: claude-code-on-the-web](https://code.claude.com/docs/en/claude-code-on-the-web)
- A retrospective estimated the automated reviewer would have caught about one third of bugs behind past claude.ai incidents. — [When AI builds itself](https://www.anthropic.com/institute/recursive-self-improvement)

### Inferences
- Solo equivalent: Daylight evaluator + fresh-context review pre-PR; branch protection requiring CI (and a security scan); a second review pass on the PR; you approve merges for anything touching auth, data, CI or deploy config; disable auto-merge. This conflicts with Daylight's `gh pr merge` path for unattended cloud runs.
- Cap fix/review rounds (about three) and report "stuck" to the dashboard.

### Gaps
- Primary Anthropic page for the October 2026 review article not retrieved.
- All quality metrics are Anthropic self-reports without published methodology.

## 5. Monitoring, safety, and the concrete patterns that transfer to a solo developer

### Takeaway
Prefer containment over per-action approval, run unattended work in auto mode inside disposable VMs, make progress visible in git and telemetry, and give yourself stop/steer controls.

### Cited Findings
- Auto mode (2026-03-25): a transcript classifier reviews risky actions; on the authors' real overeager-action set it misses 17% (0.4% false positives on real traffic); 3 consecutive or 20 total denials escalate, and in headless `claude -p` the process terminates. — [Auto mode engineering](https://www.anthropic.com/engineering/claude-code-auto-mode)
- Auto mode became default (post dated 2026-08-07, updated 10-22): in a 1,053-person study humans caught 13.6% of dangerous commands vs 89% for auto mode; users approve 97% of prompts. — [claude.com blog](https://claude.com/blog/auto-mode-default-in-claude-code)
- Containment (2026-05-25): "cap the blast radius"; deterministic boundaries back up probabilistic ones; allowlisted domains are capability grants (an allowlisted api.anthropic.com was used to exfiltrate with an attacker's key); persistent memory poisoning and multi-agent trust escalation are open problems. — [How we contain Claude](https://www.anthropic.com/research/how-we-contain-claude)
- Cloud sessions can export OpenTelemetry by setting CLAUDE_CODE_ENABLE_TELEMETRY and OTEL_* in environment variables or server-managed settings; the collector must be reachable from the environment, and a collector credential should not be put in environment variables (readable by anyone using the environment). — [docs: monitoring-usage](https://code.claude.com/docs/en/monitoring-usage)
- /goal keeps a session working until a model judges a completion condition met or impossible. — [docs: goal](https://code.claude.com/docs/en/goal)
- Parallel cloud sessions consume the shared account rate limit proportionately. — [docs: claude-code-on-the-web](https://code.claude.com/docs/en/claude-code-on-the-web)
- A Projects thread stopped at a usage limit waits and by default resumes when it resets; scheduled tasks without usage credits are rejected until the window resets. — [docs: claude-projects](https://code.claude.com/docs/en/claude-projects), [docs: routines](https://code.claude.com/docs/en/routines)

### Inferences (transferable pattern checklist)
1. One work item = one cloud session = one claude/ branch = one PR. Let GitHub be the queue and ledger.
2. Commit a machine-readable status file (default-FAIL feature/gate list, progress notes, audit-log head hash) and push after each stage; the dashboard reads GitHub, which survives VM reclamation.
3. Make "done" deterministic: tests, compose smoke test, CI re-run outside the agent's VM. Do not trust the agent's own claim.
4. Evaluator in a fresh context without write tools.
5. Bounded loops: max iterations, max review rounds, token/cost budget; handle "limit reached" as a state.
6. Stop/steer: a kill-switch and steer file checked by hooks (note: in a cloud VM the file has to arrive via git fetch or a follow-up message), or `claude -p --cloud <id>` follow-ups.
7. Least privilege: Limited network, network secrets, narrow GitHub App repo access, branch protection on main; treat PRD text, issues and fire payloads as untrusted.
8. Keep the local assistant a thin dispatcher/monitor; try Projects or scheduled tasks before building a custom orchestrator.
9. Start with 2-3 concurrent sessions and measure usage before scaling.
10. Suggested spike order: Node 24 setup script; Daylight load route; nested claude -p; REST-based PR creation; then fan-out and dashboard.

### Gaps
- No Anthropic guidance found specifically on dashboards for solo developers, or on a verified end-to-end example of a plugin "factory" running in cloud sessions.
- Cloud telemetry content/metrics sufficient for per-run cost tracking was not verified in detail.
- Preview/beta features (scheduled tasks, Projects, Channels, Managed Agents, agent teams) may change.
