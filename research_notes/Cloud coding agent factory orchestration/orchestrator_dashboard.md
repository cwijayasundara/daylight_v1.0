# Orchestrator and dashboard for many Claude Code cloud sessions (research date 2026-11-29)

## 1. Where should the orchestrator, queue and dashboard live, given the laptop sleeps?

### Takeaway
Anything that must act while the Mac sleeps cannot run on the Mac. The lowest-build option is Anthropic's own surfaces (cloud sessions, scheduled tasks/routines, Projects, claude.ai/code as dashboard); a custom queue/dashboard needs an always-on host (VPS, GitHub, or a hosted personal agent such as Grok Bot), with the Mac only as a viewer and enqueuer.

### Cited Findings
Anthropic-native
- Cloud sessions keep running after you close the laptop, can be steered from any device, count against plan usage limits, with no separate VM charge. Available on Pro, Max, Ultra, Team, some Enterprise seats. — [Cloud docs](https://code.claude.com/docs/en/claude-code-on-the-web)
- `claude --cloud "task"` creates a session from a terminal (`--remote` is a deprecated alias); it takes one repository at a time and clones the GitHub remote at the current branch, so local commits must be pushed. Parallel invocations create independent sessions. — [Cloud docs](https://code.claude.com/docs/en/claude-code-on-the-web)
- `claude -p "msg" --cloud <session-id>` queues a follow-up and exits without waiting for a reply; `--output-format json` returns {ok, session_id, url}. — [Cloud docs](https://code.claude.com/docs/en/claude-code-on-the-web)
- Scheduled tasks (formerly "routines", research preview) run on Anthropic cloud, with schedule, API and GitHub-event triggers; they push to `claude/`-prefixed branches unless the prompt says otherwise; runs start in auto mode and can stop to wait for a human answer. — [Routines docs](https://code.claude.com/docs/en/routines)
- API trigger: POST https://api.anthropic.com/v1/claude_code/routines/{trig_id}/fire with a per-routine bearer token; returns session id and URL only, does not wait or stream. Token is created in the web UI, is scoped to one routine, grants no read access. — [Fire API](https://platform.claude.com/docs/en/api/claude-code/routines-fire)
- `text` payload max 65,536 chars; no idempotency key (a retried webhook creates duplicate sessions); limits 30 fires/hour per routine and 100 API fires/hour per account; 429 carries Retry-After. — [Fire API](https://platform.claude.com/docs/en/api/claude-code/routines-fire)
- The fire `text` arrives wrapped as untrusted data; the saved prompt must explicitly opt in to acting on it. — [Routines docs](https://code.claude.com/docs/en/routines)
- Version note: the Claude Code docs page shows header `anthropic-beta: experimental-cc-routine-2026-04-01` as required for the preview, while the platform reference says the endpoint accepts requests with or without it. — [Routines docs](https://code.claude.com/docs/en/routines) vs [Fire API](https://platform.claude.com/docs/en/api/claude-code/routines-fire)
- Other hourly limits: 100 scheduled runs/hour per account. Runs beyond subscription limits are rejected unless usage credits are on. — [Routines docs](https://code.claude.com/docs/en/routines)
- Projects (public beta, Pro/Max/Ultra, gradual rollout): one coordinator conversation starts parallel cloud-session threads, each on its own branch; an Overview pane shows which finished, which PRs are ready and which wait on you. Cloud threads do not load repo `.claude/settings.json` hooks, permission rules, env or `.mcp.json`. — [Projects docs](https://code.claude.com/docs/en/claude-projects)
- Claude Code GitHub Action runs on @claude mentions/issues with either ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`, a one-year subscription token). — [GitHub Actions docs](https://code.claude.com/docs/en/github-actions), [Auth docs](https://code.claude.com/docs/en/authentication)
- Self-hosted environments (your own compute) are Team/Enterprise public beta only. — [Self-hosted docs](https://code.claude.com/docs/en/self-hosted-environments)

Personal-agent frameworks
- Grok Bot (xAI): vendor page says bots have their own computer, run 24/7 and keep working with the laptop closed. — [x.ai/bot](https://x.ai/bot)
- Grok Bot routines run in the cloud; they accept schedules, events and an HTTP POST webhook with a bearer key; a 200 means a run started, not finished. — [xAI docs](https://docs.x.ai/grok-bot/skills-routines-and-automations) (some third-party guides dispute webhook support; the official page was used here)
- Community project (4 stars, MIT, README says not tested end to end inside Grok Bot): Grok Bot skills delegate to Claude Code cloud with `claude --cloud` using subscription login, no API key. — [grok-bot-code-agents](https://github.com/codejunkie99/grok-bot-code-agents)
- Community project (3 stars, no license, Spanish docs): Grok Bot launches `claude --cloud`; Claude Code hooks (Stop, StopFailure, Notification, PermissionRequest, SessionEnd) post to a private Slack channel, which wakes the bot's keyword routine, no polling; Slack token injected as a cloud network secret. — [grokbot-claude-code](https://github.com/luck-prg/grokbot-claude-code)
- Hermes Agent ships a bundled Claude Code skill: `claude -p` preferred, or interactive via tmux; auth by browser OAuth or ANTHROPIC_API_KEY; the page describes no cloud-session delegation mode. — [Hermes skill](https://hermes-agent.nousresearch.com/docs/user-guide/skills/bundled/autonomous-ai-agents/autonomous-ai-agents-claude-code)
- OpenClaw can reuse a local Claude Code login on the same host; its docs say an API key "is preferable for shared automation or predictable production spend". — [OpenClaw Anthropic](https://docs.openclaw.ai/providers/anthropic)
- Repo scale on 2026-11-29 (GitHub API): openclaw/openclaw ~395k stars, NousResearch/hermes-agent ~267k stars, both MIT. — [OpenClaw](https://github.com/openclaw/openclaw), [Hermes](https://github.com/NousResearch/hermes-agent)

How large orgs do it (limited evidence)
- Anthropic engineering built a C compiler with parallel Claudes: a bash loop restarting fresh sessions, one Docker container per agent, a shared bare git repo, lock files in `current_tasks/`, no orchestrator agent; ~2,000 sessions over two weeks, ~2B input and 140M output tokens, just under $20,000 API cost. The author flagged that passing tests can create false confidence. — [Anthropic engineering](https://www.anthropic.com/engineering/building-c-compiler)
- I found no primary source on how xAI engineers orchestrate coding agents internally. Reporting says xAI's Grok Build CLI uploaded repository data, including unrelated files, to an xAI-controlled bucket and was then open-sourced. — [DevOps.com](https://devops.com/xai-open-sources-grok-build-coding-agent-after-cloud-upload-exposes-ssh-keys-repos) (secondary)

### Inferences
- Option A (recommended start, near-zero infra): Mac agent or phone enqueues by calling routine /fire or `claude --cloud`; claude.ai/code (or Projects Overview) is the dashboard; GitHub PRs/checks are the durable record.
- Option B (queue in GitHub): one Issue per PRD with labels as queue states; an Actions workflow (concurrency group = WIP limit) or a routine GitHub trigger starts the work; sessions report back by PR/comment. No server to patch. Note routine GitHub events are capped and excess events are dropped, so a reconciler is needed. Routine GitHub triggers are documented around repo events such as PRs and releases; whether issue events are supported was not checked.
- Option C (custom dashboard): small VPS or serverless function holds queue + state + webhook receiver; it fires routines (storing only per-routine tokens, which cannot read anything). This keeps Claude account credentials off the server and is the cleanest design for terms and blast radius. Calling `claude --cloud` from a VPS requires a `claude auth login` on that box.
- An always-on Mac "Grok bot"-style agent contradicts the sleep requirement unless it only dispatches (cloud work continues) while monitoring/retry logic lives elsewhere. The scheduler/retry loop must not be on the Mac.

### Gaps
- Found no documented public API to list cloud sessions or read their status/output. A dashboard cannot poll Anthropic for state as far as the docs checked show; it must rely on push signals (hooks, GitHub, OTel).
- Did not research VPS or serverless pricing, or GitHub Actions minute limits.
- Whether `claude --cloud` runs non-interactively from a headless server/cron (TTY needs, output format for session creation) was not verified.

## 2. Anthropic's terms: subscription (Pro/Max) automation via third-party tools vs API keys

### Takeaway
Using Anthropic's own features (cloud sessions, routines, Projects, official CLI/Action with your own login) on your own account is documented. A third-party tool or product that takes, stores or routes your claude.ai credentials is prohibited; for programmatic/shared/heavy automation Anthropic directs developers to API keys. Personal-agent wrappers driving the official CLI sit in a grey area against the Consumer Terms' automation clause.

### Cited Findings
- Consumer Terms (effective Oct 8, 2025; apply to Free/Pro/Max/Ultra) prohibit, verbatim: "Except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it, to access the Services through automated or non-human means, whether through a bot, script, or otherwise." — [Consumer Terms](https://www.anthropic.com/legal/consumer-terms)
- Verbatim: "You may not share your Account login information, Anthropic API key, or Account credentials with anyone else or make your Account available to anyone else." — [Consumer Terms](https://www.anthropic.com/legal/consumer-terms)
- Claude Code legal page, verbatim: "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK." — [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- Verbatim: "OAuth authentication is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team, and Enterprise subscription plans and is designed to support ordinary use of Claude Code and other native Anthropic applications." — [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- Verbatim: "Developers building products or services that interact with Claude's capabilities, including those using the Agent SDK, should use API key authentication through Claude Console or a supported cloud provider. Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users. Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow." — [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- Verbatim: "Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code". Platforms preinstalling Claude Code need Commercial Terms, must not modify the binary or pay/resell/intermediate usage. "Anthropic reserves the right to take measures to enforce these restrictions and may do so without prior notice." — [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- Agent SDK docs: unless previously approved, third-party developers may not offer claude.ai login or rate limits for their products, including agents built on the SDK. — [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)
- Official explicit permissions for unattended subscription use: `claude setup-token` is documented "for CI pipelines, scripts, or other environments where interactive browser login isn't available". — [Auth docs](https://code.claude.com/docs/en/authentication)
- Billing status: the announced June 15, 2026 split of Agent SDK usage into a separate credit was paused; Agent SDK, `claude -p` and third-party app usage still draw from subscription limits. Since Oct 7, 2026, Max/Ultra/Team include monthly API credits usable with an API key from a linked Console org. — [Anthropic help](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)
- History: in Feb 2026 Anthropic revised terms/docs to bar subscription OAuth in third-party harnesses. — [The Register](https://www.theregister.com/software/2026/02/20/anthropic-clarifies-ban-on-third-party-tool-access-to-claude/5014546). Secondary reports say enforcement blocked tools such as OpenClaw from April 4, 2026. — [Hongkiat](https://www.hongkiat.com/blog/anthropic-closed-openclaw-loophole/) (not verified against an Anthropic statement)
- OpenClaw's docs state "Claude CLI reuse (`claude -p`-style usage) is also sanctioned for this integration". This is the project's claim; I found no published Anthropic policy confirming it. — [OpenClaw auth docs](https://docs.openclaw.ai/gateway/authentication)
- Usage Policy: agentic use must comply with it; prohibits intentionally bypassing product guardrails, and creating multiple accounts / coordinating across accounts to evade detection. — [Usage Policy](https://www.anthropic.com/legal/aup)

### Inferences
- Allowed on its face: you, one account, official features (routines /fire with its token, `--cloud`, web UI, official GitHub Action with setup-token).
- Higher risk: (a) a hosted/third-party agent (Grok Bot's computer, a SaaS dashboard) holding your claude.ai login or setup-token, since the legal page bars developers collecting/storing/intermediating credentials, though it permits the end user signing into the unmodified binary on a hosting platform; (b) a bot scripting claude.ai or reusing OAuth tokens outside Claude Code; (c) high-volume 24/7 fan-out that is not "ordinary, individual usage"; (d) letting other people trigger runs on your account.
- A bot calling the official fire endpoint is automated access that Anthropic provides a feature for, which plausibly counts as "explicitly permit"; that reading is my interpretation, not a stated policy.
- If Daylight is distributed to other users, each must bring their own credentials; any hosted version should use API keys.
- For a factory dispatching "many" agents with hard budget caps, API key (or Managed Agents / API credits) is the unambiguous route, but cloud sessions always use subscription credentials (see section 5), so API-key execution means GitHub Actions, a VPS runner, or API-based hosted agents instead of claude.ai cloud sessions. This is not legal advice; contact Anthropic for a definitive answer.

### Gaps
- No Anthropic statement found that defines "ordinary use" quantitatively, or that addresses personal agents (OpenClaw/Hermes/Grok Bot) driving one's own CLI.
- Commercial Terms not read in this pass. Third-party reports of account bans not verified.

## 3. How can agents report status?

### Takeaway
Use push signals from inside the session (repo or plugin hooks posting HTTP/Slack), GitHub artifacts (branch, PR, checks, comments), and optionally OpenTelemetry; correlate with the session id.

### Cited Findings
- Hooks support `type: "http"`: the hook JSON is POSTed to a URL, with header env interpolation limited to `allowedEnvVars`; `onFailure` can be "block" or "continue". `CLAUDE_CODE_REMOTE` is "true" in cloud sessions. — [Hooks reference](https://code.claude.com/docs/en/hooks)
- In Anthropic-hosted single-repo sessions, repo `.claude/settings.json` hooks run; user-level hooks on your machine do not; Project threads do not run repo hooks. — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- Session can read `CLAUDE_CODE_REMOTE_SESSION_ID`; cloud commits get a `Claude-Session:` trailer and PR bodies include the session URL. — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- OTel: set CLAUDE_CODE_ENABLE_TELEMETRY and OTEL_* in the cloud environment's variables (or server-managed settings); collector domain must be allowlisted; metrics/events carry `session.id` and `ccr.session.id`. Environment variables are readable by anyone using the environment, and network secrets are not attached to telemetry export, so collector auth requires server-managed settings. — [Monitoring](https://code.claude.com/docs/en/monitoring-usage)
- Network secrets: stored on the environment, injected by Anthropic's proxy for listed hosts so the key never enters the VM; not applied to GitHub, Anthropic API, public registries or setup-script requests. — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- Auto-fix: with the Claude GitHub App, a session watches a PR and reacts to CI failures and review comments; it replies under your GitHub username (labeled as Claude Code), which can trigger comment-driven automation. — [Cloud docs](https://code.claude.com/docs/en/claude-code-on-the-web)
- The GitHub proxy rejects GraphQL: `gh pr` and `gh issue` get 403 in cloud sessions; REST via `gh api repos/...` works. — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)

### Inferences
- Minimal dashboard schema: {prd_id, session_id, url, repo, branch, phase, status, last_event_at, pr_url}. Feed it from (1) hooks, (2) GitHub webhooks, and (3) a stale-heartbeat timeout, since a killed VM sends nothing.
- Daylight's hash-chained audit log dies with the VM unless committed to the branch or posted out; commit it (or its head hash) with the PR.
- Daylight blocker (verified in the local repo): plugin/src/pr.ts uses `gh pr create`, `gh pr edit`, `gh pr merge --squash --delete-branch`; plugin/src/workitem.ts uses `gh issue view`; plugin/src/dream.ts uses `gh pr create`. Per the proxy documentation these GraphQL-backed commands fail in cloud sessions, and branch deletion is also rejected. They need REST (`gh api`) or the built-in GitHub tools, or a cloud-mode `--local --no-push` followed by Claude opening the PR.

### Gaps
- Whether hooks shipped inside an account-synced plugin execute in cloud sessions was not confirmed.
- No documented Anthropic outbound webhook for "session finished" was found.

## 4. Existing open-source dashboards/orchestrators

### Takeaway
I found no mature open-source dashboard that manages Anthropic-hosted cloud sessions; existing tools mostly run or watch local/self-hosted sessions.

### Cited Findings
(star counts and last push from the GitHub API on 2026-11-29)
- siteboon/claudecodeui (CloudCLI): ~14.8k stars, AGPL-3.0, web UI for Claude Code/Codex/Cursor/OpenCode sessions on mobile and web; a paid hosted tier is reported. — [repo](https://github.com/siteboon/claudecodeui)
- trillion-labs/claude-code-orchestrator: 22 stars, MIT, dashboard for sessions across local and remote machines. — [repo](https://github.com/trillion-labs/claude-code-orchestrator)
- tombelieber/claude-view: 128 stars, MIT, live monitoring and cost tracking from local session files. — [repo](https://github.com/tombelieber/claude-view)
- phahadek/claude-orchestrator: 1 star, MIT, local dashboard, task dispatch, automated PR review. — [repo](https://github.com/phahadek/claude-orchestrator)
- hardkoded/oss-orchestrator: 0 stars, no detected license; per-GitHub-issue local worker plus hosted dashboard (queue + DB). — [repo](https://github.com/hardkoded/oss-orchestrator)
- anup-a/grok-bot-bridge (6 stars) and AgwaB/grok-bot-agents (1 star): Grok Bot to Claude Code/Codex CLI delegation on a machine. — [bridge](https://github.com/anup-a/grok-bot-bridge), [agents](https://github.com/AgwaB/grok-bot-agents)
- Cloud-oriented Grok Bot glue: see the two projects in section 1. — [grok-bot-code-agents](https://github.com/codejunkie99/grok-bot-code-agents), [grokbot-claude-code](https://github.com/luck-prg/grokbot-claude-code)

### Inferences
- Reuse claude.ai/code + GitHub as the dashboard; build only a thin board (queue state and PR links). The small projects are design references, not dependencies.

### Gaps
- Did not audit code quality or security of any project, or check OpenClaw plugins' repositories (search results suggest they run Claude Code locally).

## 5. Running Daylight inside cloud sessions (feasibility facts that shape the architecture)

### Takeaway
Cloud VMs have Docker, git, uv and Rust, but only Node 20-22; plugin installation, command time limits, the inner `claude -p` calls and `gh pr` are the four things to prove with a spike before building any orchestrator.

### Cited Findings
- VM: Ubuntu 24.04, ~4 vCPU, 16 GB RAM, 30 GB disk; Node 20/21/22 (22 default), Python with uv, Rust, Docker/compose, gh preinstalled. Setup scripts run as root; snapshot cached if they finish in ~5 minutes; environment variables are not yet set when they run. — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- nodejs.org, npm registry, Docker Hub and ghcr.io are on the default allowlist. — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- Marketplaces declared in a repo's `.claude/settings.json` are not added in Anthropic-hosted sessions; user-installed plugins do not carry over. Add the plugin to your claude.ai account at claude.ai/customize/plugins and start a new session. — [Cloud environments](https://code.claude.com/docs/en/cloud-environments), [Install plugins](https://code.claude.com/docs/en/plugins/install)
- A GitHub repo can be added as a marketplace there; private repos need your GitHub connected and the Claude GitHub App granted access; optional "Sync automatically". Added marketplaces are not reviewed by Anthropic. — [Plugins overview](https://claude.com/docs/plugins/overview)
- Bash: 2-minute default foreground, up to 10 minutes; a backgrounded command is stopped after up to 30 more minutes unless BASH_DEFAULT_TIMEOUT_MS is raised above 1800000. Idle VMs pause after a few minutes and may later be reclaimed; background processes are not part of the cache. — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- Cloud sessions "always use your subscription credentials"; ANTHROPIC_API_KEY/ANTHROPIC_AUTH_TOKEN in the environment do not override them. — [Auth docs](https://code.claude.com/docs/en/authentication)
- `claude --bare -p` does not read OAuth and needs an API key; docs say bare will become the default for `-p` in a future release. — [Headless docs](https://code.claude.com/docs/en/headless)

### Inferences
- Setup script should install Node 24 from nodejs.org and pre-pull Docker images.
- A long `node plugin/src/cli.ts run ... --agents` as one Bash call is likely to hit command limits; raise the timeout or drive phases via the `/daylight:goal` slash command so the cloud session itself is the orchestrator.
- Daylight spawns `claude -p` (plugin/src/review.ts, gate.ts, loop.ts, verified locally). Whether a child CLI inside a cloud VM is authenticated is not documented: test it first. A future bare-by-default `-p` would also affect this.
- Giving the VM Daylight source by git clone in a setup script is an alternative to the account plugin, but the GitHub proxy limits API/archive access to repositories attached to the session (private marketplace repo would need attaching), and `--cloud` takes one repo.

### Gaps
- Not verified: inner `claude -p` auth in cloud VMs; whether plugin commands/hooks/agents all load via account sync in cloud; headless selection of plugins per session.

## 6. Security: tokens, branch protection, prompt injection, egress, secrets, budgets, kill switches

### Takeaway
Rely on controls outside the agent: GitHub rulesets/branch protection with no bypass, narrow repo attachment, limited egress, no raw secrets in the VM, human merge, and spend caps. Treat prompt injection as unsolved.

### Cited Findings
- Git credentials never enter Anthropic-hosted VMs; the proxy rejects branch deletion and tag pushes but "doesn't limit which branches a push can update" — use branch protection or rulesets. — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- Those rules apply to the GitHub access you connected: a rule your access can bypass does not block the agent's push. Routine commits/PRs carry your identity. — [Routines docs](https://code.claude.com/docs/en/routines)
- `/web-setup` sends your local gh token, giving sessions any repo that token can access; the GitHub App route covers public repos plus private repos where installed. — [Cloud docs](https://code.claude.com/docs/en/claude-code-on-the-web)
- Network levels: None / Limited (default allowlist plus your domains) / Full. GitHub, MCP connectors, network-secret hosts and the Anthropic API stay reachable regardless; with network disabled data may still exit via the Anthropic API. — [Cloud environments](https://code.claude.com/docs/en/cloud-environments), [Cloud docs](https://code.claude.com/docs/en/claude-code-on-the-web)
- Environment variables are readable by commands Claude runs and by anyone using the environment; network secrets are not exposed to the VM. A GH_TOKEN you set yourself passes into the container. — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- Branch protection: require PR approvals; "Do not allow bypassing the above settings" is needed because admins bypass by default; can require approval of the latest push by someone other than the pusher. — [GitHub docs](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)
- Rulesets docs page indicates availability on GitHub Team and Enterprise (as returned by fetch; verify plan support for your repo type). — [Rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets)
- Fine-grained PATs: selected repositories, minimum permissions, set expiry; some APIs (e.g. Checks) are not supported. — [GitHub docs](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)
- Actions: default GITHUB_TOKEN to read-only, raise per job, handle untrusted input via env vars/actions, prefer OIDC to long-lived cloud secrets. — [GitHub secure use](https://docs.github.com/en/actions/reference/security/secure-use)
- Flatt Security (published 2026-06-01): Claude Code GitHub Action chain from a bot-actor permission bypass plus issue prompt injection to reading /proc/self/environ and obtaining write access; fixed in stages; Anthropic rated CVSS 4.0 7.8; recommends not allowing non-write users and treating injection as unsolved. — [Flatt](https://flatt.tech/research/posts/poisoning-claude-code-one-github-issue-to-break-the-supply-chain/)
- April 2026 "Comment and Control" reports: injection through PR titles/issue comments caused agents (Claude Code Security Review, Gemini CLI, Copilot) to leak credentials. — [Cybersecurity News](https://cybersecuritynews.com/prompt-injection-via-github-comments/) (secondary)
- OpenClaw had multiple 2026 vulnerabilities (e.g. the four-CVE "Claw Chain", patched in 2026.4.22). — [CSA note](https://labs.cloudsecurityalliance.org/research/csa-research-note-openclaw-claw-chain-cve-20260517-csa-style/)
- Spend: usage credits have a settable monthly cap (can also be set to unlimited); auto-reload is optional. — [Anthropic help](https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans). Without usage credits, over-limit routine runs are rejected. — [Routines docs](https://code.claude.com/docs/en/routines)
- Kill switches: delete/regenerate a routine's API token (immediate); pause the routine (fire returns 400 when paused). — [Routines docs](https://code.claude.com/docs/en/routines), [Fire API](https://platform.claude.com/docs/en/api/claude-code/routines-fire)
- Cloud sessions share rate limits with all your other Claude usage. — [Cloud docs](https://code.claude.com/docs/en/claude-code-on-the-web)

### Inferences
- Checklist: dedicated environment per trust level with Limited network and only needed domains; attach only the target repo; GitHub App on selected repos instead of `/web-setup` broad token; protect main with required reviews and checks and no bypass (consider a separate bot identity so you can approve its PRs, since PRs are authored as you); do not enable Daylight's auto-merge in cloud; protect .github/workflows with CODEOWNERS; no production credentials in the VM; deploy+smoke only against throwaway compose inside the VM.
- Treat PRD text, issue bodies, webhook payloads and dashboard-submitted text as untrusted; only your account should enqueue; authenticate and rate-limit the receiver; de-duplicate (fire has no idempotency).
- Kill switch layers: dashboard "stop dispatch" flag and WIP cap; revoke routine tokens; pause routines; archive sessions; suspend GitHub App; usage-credit cap at 0/off.
- Subscription plans give no per-run dollar cap; use turn/iteration limits inside Daylight and a dispatch quota.

### Gaps
- No documented API to stop/cancel a running cloud session was found.
- Whether GitHub free private repos support enforced branch protection was not confirmed from the fetched page.
- Retention/behaviour of auto mode classifier as a defence was not researched.
