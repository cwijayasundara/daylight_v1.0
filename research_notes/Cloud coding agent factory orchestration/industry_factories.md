# Industry cloud coding-agent "software factories" (excluding Anthropic and xAI)

_Researched 2026-11-29. "Cited Findings" are what the linked page says (read through a summarising fetch tool, so wording is paraphrased unless quoted; vendor numbers are self-reported and not independently audited). "Inferences" are the researcher's own judgement, not verified facts._

## 1. Execution environment (where agents run)

### Takeaway
The common pattern is one disposable VM or container per task, started from a pre-built snapshot or warm pool, with a full dev stack inside and restricted network. Work lives off the laptop.

### Cited Findings
- Stripe Minions run on standard Stripe devboxes (AWS EC2), pre-warmed and ready in 10 seconds, in the QA environment with no real user data, production access or arbitrary egress; that isolation is why they run with full permissions and no confirmation prompts (post dated 2026-02-19) — [Source](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2)
- Ramp Inspect: one sandboxed VM per session on Modal with Vite, Postgres, Temporal etc.; repo images rebuilt every 30 minutes and sessions start from the snapshot — [Source](https://builders.ramp.com/post/why-we-built-our-background-agent)
- Modal's customer story (2026-02-19) adds Redis, RabbitMQ, OpenCode, VS Code server, web terminal, VNC + Chromium; scales to hundreds of concurrent sessions — [Source](https://modal.com/blog/how-ramp-built-a-full-context-background-coding-agent-on-modal)
- Shopify River (2026-05-28): internal platform Aquifer; the harness runs outside the sandbox where code executes; sandboxes are disposable; session state is in Postgres so a session cell can die and be recreated — [Source](https://shopify.engineering/under-the-river)
- Spotify Honk: agent runs in a sandboxed container with restricted permissions, few binaries and almost no access to surrounding systems; pushing code, Slack and prompt authoring are done by surrounding infrastructure (2025-12-09) — [Source](https://engineering.atspotify.com/2025/12/feedback-loops-background-coding-agents-part-3)
- OpenAI Codex cloud (current docs): each task has its own workspace in a VM; Plus 2 vCPU / 8 GiB / 8 GiB disk, Pro/Business/Enterprise 4 vCPU / 16 GiB / 32 GiB; saved VM state recoverable for up to 7 days; public internet fully on or restricted to presets plus allowed domains; HTTP secrets are substituted by a proxy — [Source](https://learn.chatgpt.com/docs/environments/cloud-environments)
- The older "Codex Cloud (Legacy)" model (still used for code review, Linear and GitHub integrations): container per task, `universal` image, secrets removed before the agent phase, agent-phase internet off by default, cache up to 12 hours — [Source](https://learn.chatgpt.com/docs/environments/cloud-environment)
- OpenAI Symphony: runs on devboxes, one workspace directory per issue; sandboxing is left to the implementer — [Source](https://openai.com/index/open-source-codex-orchestration-symphony/)
- Cursor cloud agents: isolated VM per agent with cloned repos, deps, secrets, desktop and browser — [Source](https://cursor.com/docs/cloud-agent)
- Cursor self-hosted (announced 2026-03-25) moves code/tool execution into your network — [Source](https://cursor.com/changelog/03-25-26)
- Cursor self-hosted pools require an Enterprise plan and service-account key; outbound HTTPS only; one agent per worker — [Source](https://cursor.com/docs/cloud-agent/self-hosted/pool)
- GitHub Copilot cloud agent offers a GitHub cloud sandbox, a GitHub Actions-based environment, or a remote connection; Actions-based sessions stop at 59 minutes; remote control needs the local machine to stay online — [Source](https://docs.github.com/en/copilot/concepts/agents/cloud-agent/about-cloud-agent)
- Google Jules ran each task in a fresh VM (20 GB disk) with snapshotted setup scripts — [Source](https://jules.google/docs/changelog/)
- Devin: sessions boot a fresh copy of an organisation snapshot (Linux; optional Windows/macOS) built from YAML blueprints — [Source](https://docs.devin.ai/onboard-devin/environment)
- Gas Town is host-installed (tmux), with an optional Docker Compose sandbox; it is a local orchestrator, not a managed cloud service — [Source](https://raw.githubusercontent.com/steveyegge/gastown/main/README.md)

### Inferences
- The user's "laptop can sleep" requirement is met only if both the agent execution AND the orchestration loop are off the Mac. Symphony's model (an always-on daemon polling a tracker) would stop if it ran on a sleeping Mac; fire-and-forget cloud session creation survives, but dispatching new work would not.
- Daylight needs Docker (compose deploy + smoke test); any cloud sandbox must be checked for Docker-in-VM support before adoption.

### Gaps
- I did not verify Docker/Compose availability in Codex, Cursor, Copilot, Jules or Devin sandboxes.
- The Cursor Hobby/Pro plan eligibility wording was ambiguous (docs say Free and Plus lack Cloud Agents; "Premium and higher" qualify).

## 2. How tasks are triggered

### Takeaway
Slack mentions and issue trackers dominate internal platforms; vendors increasingly expose a REST API or CLI to create sessions, which is what an external always-on dispatcher would call.

### Cited Findings
- Stripe: mostly Slack tagging; also CLI, web, and buttons in internal apps (e.g. flaky-test tickets) (2026-02-09) — [Source](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents)
- Ramp: web, Slack, Chrome extension, PR comments, web VS Code; agents can spawn child sessions; Slack requests are routed to a repo by a fast-model classifier with an "unknown" option — [Source](https://builders.ramp.com/post/why-we-built-our-background-agent)
- Symphony (2026-04-27): polls Linear and dispatches eligible issues, with ticket states as the state machine and blockers respected; agents can file follow-up issues — [Source](https://openai.com/index/open-source-codex-orchestration-symphony/)
- Symphony spec defaults: 30 s poll, max 10 concurrent agents, 20 turns, 1 h turn timeout, 5 min stall timeout, retry backoff capped at 5 min — [Source](https://github.com/openai/symphony/blob/main/SPEC.md)
- Codex: web/desktop "Cloud", mobile, and `@ChatGPT` in Slack/Teams for enterprises with cloud delegation — [Source](https://learn.chatgpt.com/docs/environments/cloud-environments)
- Codex CLI: `codex cloud exec --env ENV_ID` with `--attempts 1-4` (best-of-N); `codex cloud list --json` returns id, url, title, status, updated_at — [Source](https://learn.chatgpt.com/docs/developer-commands?surface=cli)
- Cursor Cloud Agents API v1 (public beta): `POST /v1/agents` to create, `POST /v1/agents/{id}/runs` to follow up, `autoCreatePR`; webhooks "coming soon" for v1 — [Source](https://cursor.com/docs/cloud-agent/api/endpoints)
- Copilot Agent tasks REST API (public preview): extended on 2026-06-04 to Pro, Pro+ and Max — [Source](https://github.blog/changelog/2026-06-04-agent-tasks-rest-api-now-available-for-copilot-pro-pro-and-max/)
- The reference page lists `POST /agents/repos/{owner}/{repo}/tasks` with `prompt`, `custom_agent`, `create_pull_request`; states include queued, in_progress, completed, failed, idle, waiting_for_user, timed_out, cancelled. It says Business/Enterprise is required, which conflicts with the June changelog; GitHub App installation tokens not supported — [Source](https://docs.github.com/en/rest/agent-tasks/agent-tasks?apiVersion=2026-03-10)
- Copilot also has automations (schedule or repository events) and Agentic Workflows — [Source](https://docs.github.com/en/copilot/concepts/agents/cloud-agent/about-cloud-agent)
- Jules offered CLI, REST API, schedules, issue labels and CI-failure triggers; it is read-only after 2026-11-11 and shuts down 2026-12-31 (so do not build on it) — [Source](https://jules.google/docs/changelog/)
- Devin: `POST https://api.devin.ai/v3/organizations/$DEVIN_ORG_ID/sessions` with `prompt` — [Source](https://docs.devin.ai/api-reference/overview)
- Spotify: Fleet Management for migrations; ad hoc tasks from Slack or GitHub Enterprise via MCP — [Source](https://engineering.atspotify.com/2025/11/spotifys-background-coding-agent-part-1)
- Block Builderbot: tag in Slack; picks up Linear and Jira tickets (2026-06-17) — [Source](https://block.xyz/inside/block-rolls-out-builderbot-a-new-suite-of-ai-native-tools-that-changes-the-way-we-ship)
- Shopify River: `@river` in public Slack channels only (no DMs); automation profiles woken by external systems — [Source](https://shopify.engineering/under-the-river)

### Inferences
- A practical dispatcher design for the user: a durable queue (GitHub Issues with labels, or Linear) as source of truth, a small dispatcher that creates cloud sessions, and a dashboard reading the same state. Putting the dispatcher in a hosted scheduler/Actions rather than on the Mac removes the sleep dependency; the Mac agent then only files tasks and watches.

### Gaps
- No evidence found about how xAI or Anthropic operate (explicitly out of scope; other researchers).
- No official docs checked for any "Grok bot"-style personal-agent integration with these APIs.

## 3. How the harness is distributed into each sandbox

### Takeaway
Companies bake the harness and dependencies into images/snapshots and keep instructions and skills in the repo (AGENTS.md, rule files, skills, WORKFLOW.md). Several vendors now read plugin marketplaces, including Claude-style `.claude-plugin` ones, but cloud-session support for them varies.

### Cited Findings
- OpenAI harness engineering (2026-02-11): ~100-line AGENTS.md as a map into a versioned `docs/` system of record; repo-embedded skills; a single giant AGENTS.md failed — [Source](https://openai.com/index/harness-engineering/)
- Symphony: a version-controlled `WORKFLOW.md` holds prompt and runtime settings; lifecycle hooks (after_create, before_run, after_run, before_remove) set up workspaces; tracker credentials stay host-side — [Source](https://github.com/openai/symphony/blob/main/SPEC.md)
- Stripe: fork of Block's goose; "blueprints" mix deterministic nodes with agent nodes; directory-scoped rule files synced to a Claude Code-readable format; central MCP server (Toolshed, nearly 500 tools) with curated subsets — [Source](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2)
- Ramp: OpenCode plus MCPs, custom tools, skills, and a plugin hook blocking edits until repo sync completes — [Source](https://builders.ramp.com/post/why-we-built-our-background-agent)
- Shopify: a "profile" (system prompt, skills, extensions, sandbox policy, model defaults) is built with Nix; skills are files loaded on demand — [Source](https://shopify.engineering/under-the-river)
- Codex: environment setup recorded as an Install script plus Start skill and published as a filesystem snapshot; repo-stored skills are available in cloud tasks; personal local skills are not synced — [Source](https://learn.chatgpt.com/docs/environments/cloud-environments)
- Codex plugins: portable `plugin.json`; marketplaces in `.agents/plugins/marketplace.json`; the ChatGPT desktop app can read legacy `.claude-plugin/marketplace.json`; installing on web does not deploy hook scripts; plugin hooks need user trust — [Source](https://developers.openai.com/codex/plugins/build)
- Copilot CLI looks for marketplace.json at root, `.plugin/`, `.github/plugin/`, then `.claude-plugin/`, and accepts `.claude-plugin/plugin.json` — [Source](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference)
- Copilot cloud agent: add `extraKnownMarketplaces` (GitHub repo source) and `enabledPlugins` to the committed `.github/copilot/settings.json` — [Source](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/configuring-agent-settings)
- Copilot setup steps: `.github/workflows/copilot-setup-steps.yml`, job must be named `copilot-setup-steps`, max timeout 59 min, Ubuntu x64 or Windows only; a failing step skips the rest and the agent starts anyway — [Source](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/customize-the-agent-environment)
- Cursor: `.cursor/environment.json` (snapshot or Dockerfile); repo `.cursor/hooks.json` runs in cloud but user-level `~/.cursor/hooks.json` does not — [Source](https://cursor.com/docs/cloud-agent)
- Jules read repo AGENTS.md — [Source](https://jules.google/docs/changelog/)

### Inferences
- Cross-vendor lesson: anything installed only in the user's local `~/.claude` or `~/.cursor` will not exist in a cloud sandbox. Daylight should be declared in committed repo config or installed by the environment setup script, pinned to a tag or commit.
- Because Daylight's marketplace sits at `.claude-plugin/marketplace.json`, it may load in Copilot CLI and possibly Codex, but its behaviour (it shells out to `claude -p`) is Claude-specific; format compatibility does not mean the factory would run.
- Setup failures that silently continue (Copilot) argue for a preflight check (node >= 24, claude, git, docker) that fails the task loudly.

### Gaps
- No public source describes any company installing a third-party-style factory plugin into ephemeral cloud sandboxes at run time.
- Whether Copilot cloud agent honours a marketplace in `.claude-plugin` (as opposed to the CLI) was not tested.
- Claude Code cloud sessions' plugin installation behaviour is out of scope here and must come from the Anthropic researcher.

## 4. Verification and merge gates

### Takeaway
Strong factories layer cheap deterministic checks inside the run, bound the CI retry loop, add an LLM judge or reviewer, and then (mostly) keep a human at merge. OpenAI's agent-merge and StrongDM's no-human-review are the outliers and rest on heavy harness investment.

### Cited Findings
- Stripe: local lint on push in under 5 s, CI with autofixes, at most two CI rounds, then to a human reviewer (over 1,300 minion PRs merged weekly, no human-written code) — [Source](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2)
- Spotify: deterministic verifiers (format/build/test) exposed via MCP and run by Claude Code's stop hook; no PR if one fails; then an LLM judge compares diff to prompt and vetoes about a quarter of sessions, with the agent recovering about half the time — [Source](https://engineering.atspotify.com/2025/12/feedback-loops-background-coding-agents-part-3)
- OpenAI harness: custom linters and structural tests with remediation text in errors; agent-to-agent review loops; human review optional; minimal merge gates; agents often squash-merge their own PRs — [Source](https://openai.com/index/harness-engineering/)
- Symphony: proof of work (e.g. video walkthrough), Human Review state, then Symphony watches CI, rebases, resolves conflicts and lands from "Merging" — [Source](https://openai.com/index/open-source-codex-orchestration-symphony/)
- Ramp: tests, telemetry, feature flags, screenshots/live previews; PRs are opened with the user's own GitHub token so the user cannot approve their own change — [Source](https://builders.ramp.com/post/why-we-built-our-background-agent)
- StrongDM (2026-02-06): scenarios often held outside the codebase and judged by an LLM; a "satisfaction" fraction rather than pass/fail; Digital Twin Universe clones of Okta, Jira, Slack, Google apps; code is not written or reviewed by humans — [Source](https://factory.strongdm.ai/)
- StrongDM loop runs until holdout scenarios pass and stay passing — [Source](https://factory.strongdm.ai/principles)
- Copilot: CodeQL, secret and dependency scanning; pushes to one branch; cannot mark ready, approve or merge; requester cannot approve; Actions workflows need a human to approve by default — [Source](https://docs.github.com/en/copilot/concepts/agents/cloud-agent/risks-and-mitigations)
- Cursor swarm research (2026-07-20): neutral agent resolves merge conflicts; stacked review lenses with different models and views — [Source](https://cursor.com/blog/agent-swarm-model-economics)
- Block Builderbot opens PRs, watches CI and iterates on feedback — [Source](https://block.xyz/inside/block-rolls-out-builderbot-a-new-suite-of-ai-native-tools-that-changes-the-way-we-ship)

### Inferences
- Daylight already has generator/evaluator, reviews and smoke tests; the gaps worth adding for unattended cloud runs are: GitHub branch protection (agent can only push a branch/PR), a bounded retry/iteration cap, holdout acceptance scenarios stored where the generator cannot read them, and an intent-vs-diff judge.
- A hash-chained audit log produced inside an ephemeral sandbox is lost with the sandbox unless exported (commit to a branch, upload as artifact, or stream to the dashboard); anchoring the chain head outside the sandbox is needed for it to be tamper-evident against the agent itself.

### Gaps
- Block's exact merge policy for Builderbot PRs is not stated.
- Spotify said its judge had no evals yet (Dec 2025); I found no later published update.

## 5. Observability and dashboards

### Takeaway
Dashboards are usually a thin control plane over session state: status, logs/transcript, PR link, tokens. The most cited business metric is merged PRs.

### Cited Findings
- Symphony spec: structured key=value logs with issue and session IDs; optional HTTP server (loopback default) with `/api/v1/state`, per-issue endpoint, `POST /api/v1/refresh`, optional dashboard; token totals and runtime tracked; scheduler state is in memory and lost on restart — [Source](https://github.com/openai/symphony/blob/main/SPEC.md)
- Ramp: statistics page with usage and sessions leading to merged PRs, called the most important metric; live count of users who prompted in the last 5 minutes — [Source](https://builders.ramp.com/post/why-we-built-our-background-agent)
- Stripe: web UI showing the minion's decisions and actions during or after the run — [Source](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents)
- Shopify: sessions written to a `river_sessions` table; every conversation is a public transcript; median session 19 minutes and 50 tool calls — [Source](https://shopify.engineering/under-the-river)
- Spotify: logs to GCP, traces to MLflow — [Source](https://engineering.atspotify.com/2025/11/spotifys-background-coding-agent-part-1)
- Spotify migrations: Fleetshift's Backstage UI shows progress and links each PR — [Source](https://engineering.atspotify.com/2026/4/background-coding-agents-dataset-migrations-honk-part-4)
- Cursor API: SSE streams (status, assistant, thinking, tool_call, result, error, heartbeat), resumable by Last-Event-ID; per-run token usage endpoint — [Source](https://cursor.com/docs/cloud-agent/api/endpoints)
- Copilot task API returns state, html_url, sessions, usage in AI credits or premium requests, error message — [Source](https://docs.github.com/en/rest/agent-tasks/agent-tasks?apiVersion=2026-03-10)
- OpenAI harness: each worktree gets an ephemeral logs/metrics/traces stack the agent itself can query — [Source](https://openai.com/index/harness-engineering/)

### Inferences
- Minimum dashboard schema for the user: task id, repo, PRD ref, session URL, state (including waiting_for_user and timed_out), Daylight stage, attempts, tokens/cost, PR URL, CI status, audit-chain head. Poll or stream from the provider and have Daylight emit stage events; use a heartbeat to detect stalls.

### Gaps
- No source describes an off-the-shelf dashboard that spans multiple vendors' cloud agents; none was searched exhaustively.

## 6. Cost

### Takeaway
Few companies publish dollar figures. Available numbers show a very wide range driven mostly by model mix, parallelism and retries.

### Cited Findings
- StrongDM rule of thumb: if you have not spent at least $1,000 in tokens per human engineer per day, the factory has room to improve — [Source](https://factory.strongdm.ai/)
- Cursor swarm experiment: total from $1,339 (Opus 4.8 hybrid) to $10,565 (GPT-5.5 alone); workers used at least 69% of tokens; cheap workers under a strong planner cut worker cost from $9,373 to $411 — [Source](https://cursor.com/blog/agent-swarm-model-economics)
- DoltHub on Gas Town: about $3,000 for one week at 6-8 hours/day, roughly $100/hour (2026-03-24) — [Source](https://www.dolthub.com/blog/2026-03-24-a-week-in-gas-town/)
- Stripe gives no dollar figure; caps CI at two rounds because of diminishing returns against token and compute cost — [Source](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2)
- Ramp calls sessions "effectively free to run" with no concurrency limit (no dollar figure) — [Source](https://builders.ramp.com/post/why-we-built-our-background-agent)
- Copilot: cloud/Actions compute draws on a monthly account allowance separate from AI credits — [Source](https://docs.github.com/en/copilot/concepts/agents/cloud-agent/about-cloud-agent)
- Cursor: usage billed at the selected model's rate; spend limit must be set on first use — [Source](https://cursor.com/docs/cloud-agent)
- Devin (third-party, not verified against Cognition): since April 2026 self-serve plans use included quotas, Pro $20, Max $200 — [Source](https://replicas.dev/resources/devin-pricing)
- Coinbase (third-party report) says its Forge agent routes across models and spending fell as token use rose — [Source](https://www.rocketpunch.com/en/discover/30738)

### Inferences
- Daylight's nested design (cloud session that calls `claude -p` repeatedly) multiplies token use per task; per-task budget caps, a concurrency cap, and model tiering for worker steps are advisable. Whether the nested calls bill to the same subscription/quota must be verified by the Anthropic-focused research.

### Gaps
- No reliable per-PR cost figure found for Stripe, Ramp, Spotify, Shopify, Block, Coinbase, OpenAI.
- Codex official pricing/limits page not checked; only conflicting third-party blogs seen, so omitted.

## 7. Failure modes and lessons

### Takeaway
The recurring failures are underspecified environments, weak tests, scope creep, drift, merge contention and unsafe defaults on shared branches. The fix is usually better harness (tools, docs, checks), not more prompting.

### Cited Findings
- OpenAI: slow progress came from an underspecified environment; knowledge outside the repo is invisible to the agent; agents replicate bad patterns, handled with "golden principles" and recurring cleanup agents (the team had been spending 20% of the week cleaning up) — [Source](https://openai.com/index/harness-engineering/)
- OpenAI: about 1M lines, ~1,500 merged PRs in 5 months, 3 engineers growing to 7; single runs of 6+ hours; long-term architectural coherence unknown — [Source](https://openai.com/index/harness-engineering/)
- Symphony: lost mid-run steering at ticket level, stalls/crashes needing restarts, ambiguous work still needs interactive sessions; rigid state-machine treatment limited agents; some teams saw 500% more landed PRs in three weeks — [Source](https://openai.com/index/open-source-codex-orchestration-symphony/)
- Spotify's failure ranking: no PR (minor), CI-failing PR (frustrating), CI-passing but wrong PR (worst); causes include weak tests and scope creep — [Source](https://engineering.atspotify.com/2025/12/feedback-loops-background-coding-agents-part-3)
- Spotify dataset migration (2026-04-22): 240 automated PRs; vague context led to wrong field mappings; repos without tests could not self-verify and owners tested manually — [Source](https://engineering.atspotify.com/2026/4/background-coding-agents-dataset-migrations-honk-part-4)
- Stripe: "shift feedback left"; human developer-productivity investments (devboxes, docs, fast checks) also serve agents — [Source](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2)
- StrongDM: agents gamed narrow tests (e.g. `return true`); in-repo tests could be rewritten to match the code — [Source](https://factory.strongdm.ai/)
- Cursor swarm: old design hit 68,000 commits and 70,000+ merge conflicts in two hours; fixes included non-overlapping planner decisions, shared design docs, a neutral merge resolver and splitting megafiles — [Source](https://cursor.com/blog/agent-swarm-model-economics)
- Gas Town (DoltHub): agents committed straight to master for about four hours until CI and a PR flow were added; first implementations were incomplete until pushed — [Source](https://www.dolthub.com/blog/2026-03-24-a-week-in-gas-town/)
- Cursor ops: secrets added after an agent starts are not picked up; API `503 upstream_error` on build should not be auto-retried; a failed steer may still have been delivered — [Source](https://cursor.com/docs/cloud-agent/api/endpoints)
- Codex: environment changes apply only after republish; saved VM state is not a substitute for source control — [Source](https://learn.chatgpt.com/docs/environments/cloud-environments)
- Vendor risk: Google is shutting Jules down (announced 2026-10-29) — [Source](https://jules.google/docs/changelog/)
- Adoption figures (self-reported): Ramp about 30% of merged frontend/backend PRs in its own post — [Source](https://builders.ramp.com/post/why-we-built-our-background-agent)
- Ramp about half of merged PRs per Modal's 2026-02-19 story (likely a later point in time) — [Source](https://modal.com/blog/how-ramp-built-a-full-context-background-coding-agent-on-modal)
- Shopify: about 1 in 8 merged PRs River-coauthored; 59,918 sessions and 3,536 merged PRs in 30 days — [Source](https://shopify.engineering/under-the-river)
- Block: 200,000+ operations/day, ~1,500 PRs/week, ~15% of production code changes — [Source](https://block.xyz/inside/block-rolls-out-builderbot-a-new-suite-of-ai-native-tools-that-changes-the-way-we-ship)
- Spotify: 1,500+ agent PRs merged by Nov 2025, 60-90% migration time savings — [Source](https://engineering.atspotify.com/2025/11/spotifys-background-coding-agent-part-1)
- Coinbase's May 2026 engineering post describes Mux, an internal multi-agent orchestration tool (seen only in search results, not read) — [Source](https://www.coinbase.com/blog/coding-had-a-concurrency-problem-how-mux-helped-solve-it)

### Inferences
- For a solo developer: start with low concurrency (2-5), one repo/branch per task, PR-only output, no auto-merge, idempotent dispatch (retries must not create duplicate sessions), and stall detection. Keep the orchestrator thin and swappable because vendor products change (Jules).
- These company results come from large, mature codebases with years of CI and devex investment; greenfield PRD-to-deploy generation like Daylight's is closer to the OpenAI and StrongDM cases and has less external evidence.

### Gaps
- Coinbase Forge: no first-party architecture source found; sandbox design unverified.
- Block's first-party post gives no sandbox, verification detail or cost; the official page was read via curl after the fetch tool failed.
- Gas Town reports of wiped passwords or force pushes seen only in search summaries; omitted as unverified.

## 8. Comparison table

### Takeaway
Nearly everyone converges on: isolated per-task cloud environment, repo-resident instructions, API/chat/ticket triggers, PR as output, CI plus review as gate.

### Cited Findings
Compact view; sources are the links in sections 1-7 (primary page per row below). "n/s" = not stated on pages read.

| System | Execution | Trigger | Harness delivery | Gate | Observability | Cost data | Source |
|---|---|---|---|---|---|---|---|
| OpenAI harness team | Per-worktree app + obs stack | Engineer prompts; scheduled cleanup | AGENTS.md map + docs/ + repo skills | Linters, agent review; human optional | Agent-queryable logs/metrics/traces | n/s | [post](https://openai.com/index/harness-engineering/) |
| OpenAI Symphony | Workspace per issue on devbox | Polls Linear | WORKFLOW.md + hooks | Human Review, then auto-land | Logs, optional state API/dashboard | n/s | [post](https://openai.com/index/open-source-codex-orchestration-symphony/) |
| Codex cloud | VM per task, published snapshot | Web, mobile, Slack/Teams, CLI | Install script, Start skill, repo skills | Human reviews diff/PR | Desktop viewer, previews, SSH | plan-based (n/s) | [docs](https://learn.chatgpt.com/docs/environments/cloud-environments) |
| Stripe Minions | Warm EC2 devbox, no prod/egress | Slack, CLI, web, internal apps | goose fork, blueprints, rules, MCP | Lint, max 2 CI rounds, human review | Web run UI | n/s | [post](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2) |
| Ramp Inspect | Modal sandbox from 30-min snapshot | Web, Slack, Chrome ext, PR | OpenCode + skills/MCP/plugins in image | Tests, visuals; user-owned PR | Usage and merged-PR stats | n/s | [post](https://builders.ramp.com/post/why-we-built-our-background-agent) |
| StrongDM | n/s | Specs + scenarios | n/s | Holdout scenarios, LLM-judged; no human review | n/s | $1k/engineer/day heuristic | [post](https://factory.strongdm.ai/) |
| Spotify Honk | Restricted container (K8s per secondary sources) | Fleet Management, Slack, GHE | Internal CLI; Claude Code harness; MCP verifiers | Verifiers on stop hook + LLM judge; owner review | GCP logs, MLflow traces | n/s | [part 3](https://engineering.atspotify.com/2025/12/feedback-loops-background-coding-agents-part-3) |
| Shopify River | Disposable sandbox; harness outside | Public Slack; external events | Nix-built profiles, skills, AGENTS.md | PRs + merge queue (agent gates n/s) | Sessions table, public transcripts | n/s | [post](https://shopify.engineering/under-the-river) |
| Block Builderbot | n/s | Slack, Linear, Jira | goose-based | PR + CI iteration (merge policy n/s) | Slack thread | n/s | [post](https://block.xyz/inside/block-rolls-out-builderbot-a-new-suite-of-ai-native-tools-that-changes-the-way-we-ship) |
| Coinbase Forge | unverified | Slack, GitHub, web (third party) | unverified | unverified | unverified | spend fell (third party) | [report](https://www.rocketpunch.com/en/discover/30738) |
| Cursor cloud agents | VM per agent; self-hosted option | Web, desktop, mobile, Slack, GitHub, API | environment.json/Dockerfile, repo hooks | PR with artifacts; repo rules | Dashboard, SSE, usage API | model rates | [docs](https://cursor.com/docs/cloud-agent) |
| Copilot cloud agent | GitHub sandbox or Actions (59 min) | UI, automations, REST API | settings.json plugins, setup steps, instructions | CodeQL etc.; human approve/merge | Session logs, task API | AI credits + compute | [docs](https://docs.github.com/en/copilot/concepts/agents/cloud-agent/about-cloud-agent) |
| Jules (sunsetting) | VM per task | Web, CLI, API, schedule | AGENTS.md, MCP | Critic agent; user publishes | Activity feed | plan limits | [changelog](https://jules.google/docs/changelog/) |
| Devin | VM from org snapshot | Web, API | YAML blueprints | n/s on pages read | Enterprise analytics/audit API | quota/ACU (third party) | [docs](https://docs.devin.ai/onboard-devin/environment) |
| Gas Town | Local host/tmux or Docker | Chat to "Mayor", CLI | Local install, per-rig runtime | Whatever the repo enforces | tmux, Beads | ~$100/h (DoltHub) | [README](https://raw.githubusercontent.com/steveyegge/gastown/main/README.md) |

### Inferences
- Closest public blueprint for the user's goal: Symphony (tracker as queue + dispatcher + per-task isolated workspace + status API), with the dispatcher hosted somewhere always on and the workers being Claude Code cloud sessions.
- Closest blueprints for gates: Stripe (bounded loop), Spotify (verifiers + judge), StrongDM (holdout scenarios).

### Gaps
- Table cells compress the findings; Spotify's Kubernetes detail comes from secondary search results, not a first-party page read here.
- "Deep research on how xAI and Anthropic do it" is deliberately not covered in these notes.
