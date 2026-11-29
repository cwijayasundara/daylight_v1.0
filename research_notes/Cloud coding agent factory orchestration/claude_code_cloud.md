# Claude Code in the cloud: running the Daylight factory remotely (researched 2026-11-29)

## 0. Bottom line and Daylight-specific blockers

### Takeaway
The target setup is largely feasible: cloud sessions survive laptop sleep, have Docker, and can be started over HTTP through routines. It will not work unchanged: repo-declared marketplaces are ignored, Node 24 is not preinstalled, Daylight's `gh pr` calls are blocked, and there is no supported API to read a cloud session's status or transcript on individual plans.

### Cited Findings
- A cloud session keeps running after the laptop closes and has no separate VM charge; it consumes the plan's usage limits — [Cloud sessions](https://code.claude.com/docs/en/claude-code-on-the-web)
- Daylight calls `gh pr create`, `gh pr edit`, `gh pr merge --squash --delete-branch` and `gh issue view --json` (local files plugin/src/pr.ts, dream.ts, workitem.ts) — [daylight pr.ts, local checkout](file:///Users/cwijayasundaragmail.com/Documents/learning_101/eigen_work_v2.0/plugin/src/pr.ts)
- The cloud GitHub proxy rejects GraphQL with 403, explicitly including `gh pr` and `gh issue`, even with your own `GH_TOKEN`; it also rejects branch deletions and tag pushes — [Cloud environments, GitHub proxy](https://code.claude.com/docs/en/cloud-environments#github-proxy)
- Daylight spawns nested `claude -p` from gate.ts, loop.ts and review.ts (overridable with `DAYLIGHT_CLAUDE`) — [daylight loop.ts, local checkout](file:///Users/cwijayasundaragmail.com/Documents/learning_101/eigen_work_v2.0/plugin/src/loop.ts)
- The Daylight GitHub repo (daylight-factory) is public (checked with `gh repo view` on the local checkout); marketplace name in .claude-plugin/marketplace.json is `daylight-local`, plugin `daylight` — [marketplace.json, local](file:///Users/cwijayasundaragmail.com/Documents/learning_101/eigen_work_v2.0/.claude-plugin/marketplace.json)

### Inferences
- Daylight's PR phase will fail in Anthropic-hosted cloud sessions. It needs a REST path (`gh api repos/{o}/{r}/pulls`), the built-in GitHub tools, or the UI "Create PR" button; merge must drop `--delete-branch`. `gh repo create` (init.ts) is also unlikely to work because API access is scoped to attached repositories: create target repos beforehand.
- Minimal adaptation list: (1) setup script installing Node 24 and putting it on PATH, (2) install Daylight by clone/`--plugin-dir`/claude.ai plugin sync, not repo settings, (3) REST-based PR step, (4) verify nested `claude -p` auth with a spike, (5) push telemetry/heartbeats out to a public collector, or poll GitHub.

### Gaps
- Nothing here was tested in a live cloud session; all behaviour is from docs and issue reports.
- Industry practice at xAI and other vendors is outside this note's scope (Claude hosted options only) and was not researched here.

## 1. How cloud sessions are triggered programmatically

### Takeaway
The only documented, scriptable, non-interactive way to START a session from a local agent is the routine `/fire` HTTP endpoint (experimental). `claude --cloud "task"` is officially interactive-only; `claude -p --cloud <id>` can only send follow-ups.

### Cited Findings
- Surfaces: claude.ai/code, mobile, Desktop, `claude --cloud`, scheduled tasks; `--remote` is a deprecated alias of `--cloud`; `--teleport` pulls a cloud session into the terminal (one-way handoff). Each `--cloud` call creates an independent session; single repo; it clones the GitHub remote, not your local checkout — [Cloud sessions](https://code.claude.com/docs/en/claude-code-on-the-web)
- `-p` rejects `--cloud` with a task description; `--cloud <session-id>` with `-p` queues a message and exits — [Headless](https://code.claude.com/docs/en/headless); JSON result `{ok, session_id, url}` — [Cloud sessions](https://code.claude.com/docs/en/claude-code-on-the-web)
- `--cloud` and `--teleport` need a claude.ai login; API keys and third-party providers do not work — [Cloud sessions](https://code.claude.com/docs/en/claude-code-on-the-web)
- Routines ("cloud scheduled tasks", research preview): saved prompt + repos + connectors + environment; triggers are schedule (cron, minimum hourly, or one-off), API, GitHub (pull request, release, issue events). Available on Pro, Max, Ultra, Team, Enterprise — [Scheduled tasks/routines](https://code.claude.com/docs/en/routines)
- API: `POST https://api.anthropic.com/v1/claude_code/routines/{trig_id}/fire`, per-routine bearer token, optional `text` up to 65,536 chars; returns `claude_code_session_id` and `claude_code_session_url`; does not stream or wait; token has no read access; experimental; billed to subscription — [Routine fire API](https://platform.claude.com/docs/en/api/claude-code/routines-fire)
- The API trigger and its token can only be created in the web UI, not the CLI — [Scheduled tasks/routines](https://code.claude.com/docs/en/routines)
- `text` arrives wrapped as untrusted `<routine-fire-payload>`; the saved prompt must explicitly say to act on it. Anthropic-hosted routine runs start in auto mode where available and can still stall on permission prompts — [Scheduled tasks/routines](https://code.claude.com/docs/en/routines)
- Version header conflict: the docs page example sends `anthropic-beta: experimental-cc-routine-2026-04-01`; the API reference says the endpoint accepts requests with or without it — [Scheduled tasks/routines](https://code.claude.com/docs/en/routines); [Routine fire API](https://platform.claude.com/docs/en/api/claude-code/routines-fire)
- Slack: the earlier "Claude Code in Slack" is retired; Claude Tag is Team/Enterprise only; Pro/Max/Ultra are told to use Projects or cloud sessions — [Slack](https://code.claude.com/docs/en/slack)
- Projects (public beta, Pro/Max/Ultra, gradual rollout): one coordinator conversation starting parallel cloud threads; not available in the terminal CLI — [Projects](https://code.claude.com/docs/en/claude-projects)
- User report (not official): on v2.1.332, `claude --cloud "<task>"` starts a session from a script under a pseudo-terminal (`script -q /dev/null ...`) in a trusted folder; there is no supported way to read state or replies — [Issue #97450](https://github.com/anthropics/claude-code/issues/97450)

### Inferences
- Recommended trigger design: one "run Daylight" routine per target repo (repos are fixed per routine), the Mac agent calls `/fire` with the PRD or a PRD path in `text`, and the saved prompt says to treat the payload as the PRD. PRDs over 65,536 characters should be committed to the repo and referenced by path.
- The pty workaround is fragile and should not be the primary path.
- If the Mac sleeps, triggers originating on the Mac stop, but already-started sessions continue. Unattended triggering during sleep needs a schedule or GitHub-event trigger (for example, opening an issue that carries a PRD).

### Gaps
- No documented public API to create an ad-hoc (non-routine) Claude Code cloud session, or to create routines programmatically from outside Claude Code.
- GitHub-trigger hourly caps are mentioned but numbers are not published on the page.

## 2. Installing plugins and marketplaces in a cloud session

### Takeaway
`.claude/settings.json` `extraKnownMarketplaces` does NOT work in Anthropic-hosted sessions. Use claude.ai account plugin sync, or install from a setup script, or clone and load with `--plugin-dir`.

### Cited Findings
- Marketplaces declared in the repo's `.claude/settings.json` are not added, because that requires the workspace trust dialog — [Plugin loading](https://code.claude.com/docs/en/plugins/loading); [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- Plugins enabled only in local user settings do not carry over. Documented route: add the plugin/marketplace at claude.ai/customize/plugins, then start a new session — [Install plugins](https://code.claude.com/docs/en/plugins/install)
- claude.ai accepts a GitHub `owner/repo` marketplace; private GitHub repos require connecting GitHub and granting the Claude GitHub App access — [claude.com plugins](https://claude.com/docs/plugins/overview)
- Account limits: up to 25 self-added marketplaces; each plugin up to 5,000 files and 200 MB; hooks and agents load in Claude Code — [Platform support](https://claude.com/docs/plugins/platform-support)
- Account plugins load in cloud sessions as `<name>@synced` — [Plugin loading](https://code.claude.com/docs/en/plugins/loading)
- `claude plugin marketplace add` / `claude plugin install` run from a shell, "for example from a setup script" — [Install plugins](https://code.claude.com/docs/en/plugins/install)
- `claude -p` loads installed plugins; `--bare` skips plugins and hooks and does not read OAuth credentials; `--bare` is slated to become the `-p` default in a future release; `--plugin-dir` loads a plugin for one session — [Headless](https://code.claude.com/docs/en/headless)
- `CLAUDE_CODE_SYNC_PLUGIN_INSTALL=1` makes `-p` wait for plugin installation; `CLAUDE_CODE_PLUGIN_SEED_DIR` pre-seeds plugins in container images — [Env vars](https://code.claude.com/docs/en/env-vars)
- Repo `.claude/skills/`, agents, commands and (single-repo sessions) hooks and permission rules do carry over; multi-repo sessions do not read repo hooks/permissions — [Cloud environments](https://code.claude.com/docs/en/cloud-environments); [Settings](https://code.claude.com/docs/en/settings)
- v2.1.330 added a notice when a plugin marketplace can't be fetched because its repo isn't one of the session's — [Changelog](https://code.claude.com/docs/en/changelog)
- Open user bug reports say declared plugins never install in cloud sessions (some predate the current docs wording) — [Issue #88214](https://github.com/anthropics/claude-code/issues/88214)

### Inferences
- Simplest robust approach: because Daylight is public, a setup script that clones it to e.g. /opt/daylight, runs `npm ci` in plugin/, and optionally `claude plugin marketplace add /opt/daylight && claude plugin install daylight@daylight-local`. This also gives a known path for `node /opt/daylight/plugin/src/cli.ts`. Pin a tag/SHA, since the setup-script cache keeps an old copy for up to ~7 days.
- Alternative: claude.ai marketplace sync gives `/daylight:goal` with no script, but the on-disk path for the CLI entry is not documented.
- If Daylight becomes private: attach it to the session as a second repository (or vendor it); a setup-script clone of a private unattached repo should not be assumed to work.
- A routine prompt cannot rely on a human typing `/daylight:goal`; instruct Claude in the saved prompt to run the plugin skill/CLI.

### Gaps
- Not documented: whether setup scripts can `git clone` a repo not attached to the session (public or private) through the GitHub proxy. API and archive downloads of unattached repos are explicitly 403. Needs a spike.
- Not verified: that plugin hooks from synced or setup-installed plugins fire in routine sessions.

## 3. VM image, network, secrets, limits, pricing

### Takeaway
Ubuntu 24.04 x86_64, 4 vCPU / 16 GB / 30 GB, Docker included, Node 20/21/22 only. Individual plans suffice; throughput is bounded by shared subscription limits.

### Cited Findings
- Image: Ubuntu 24.04 x86_64; Python 3 with uv; Node 20, 21, 22 (22 default, under /opt/nodeNN); rustc/cargo; git, gh, jq; docker, dockerd, docker compose; PostgreSQL 16, Redis 7 — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- ~4 vCPUs, 16 GB RAM, 30 GB disk, "may change" — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- Setup script runs as root before Claude Code; non-zero exit can fail the session; cached filesystem snapshot only if it finishes in ~5 minutes; cache rebuilds on script/allowlist change or ~7 days; processes are not cached; environment variables are not yet set when it runs — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- Docker Compose works for services; Docker Hub and common registries are on the default allowlist — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- Network levels: None, Limited (default allowlist incl. package registries, GitHub, nodejs.org, Docker Hub; plus custom domains), Full. (Older "Trusted/Custom" labels map to these.) Outbound traffic passes a security proxy; Bun has proxy problems — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- Environment variables are readable by anyone using the environment. "Network secrets" are injected by a proxy outside the VM for listed hosts, but never for GitHub, api.anthropic.com, public registries, setup-script requests, or Claude Code's telemetry export; not available in self-hosted environments — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- Time: Bash default 2 min, up to 10 min foreground; timed-out commands go to background for up to 30 more min (raise with `BASH_DEFAULT_TIMEOUT_MS`/`BASH_MAX_TIMEOUT_MS`); SessionStart hooks 600 s; idle VMs pause and are later reclaimed; reclaimed VMs restore conversation but lose running shell commands and subagents — [Cloud environments](https://code.claude.com/docs/en/cloud-environments); [Cloud sessions](https://code.claude.com/docs/en/claude-code-on-the-web)
- Plans for cloud sessions: Pro, Max, Ultra, Team, Enterprise premium/Chat+Code seats. ZDR, HIPAA and CMEK organizations cannot use them — [Cloud sessions](https://code.claude.com/docs/en/claude-code-on-the-web)
- List prices: Pro $20/month ($200/year), Max $100, Ultra $200; Team standard $25 monthly, premium $125 monthly; Enterprise $20/seat/month annual, 20-seat minimum (usage terms not captured). Max includes $100/month and Ultra $200/month API credits; Team up to $500 pooled — [claude.com/pricing](https://claude.com/pricing)
- Routine hourly limits: scheduled runs 100/h per account; Run now + API fires 30/h per routine; API fires 100/h per account; no overage on these. At subscription limit, runs are rejected unless usage credits are on — [Scheduled tasks/routines](https://code.claude.com/docs/en/routines)
- A concurrency cap exists ("You were at the limit for tasks Claude can work on at the same time") but no number is given — [Scheduled tasks/routines](https://code.claude.com/docs/en/routines)
- Projects: no fixed concurrent-thread number; enforced 500 new threads/day — [Projects](https://code.claude.com/docs/en/claude-projects)
- Cloud sessions share rate limits with all other Claude usage — [Cloud sessions](https://code.claude.com/docs/en/claude-code-on-the-web)
- "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage"; developers building products/services should use API keys; third parties may not route requests through consumer-plan credentials on behalf of users or collect them — [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- Unverified (secondary): third-party Routines guides state daily run caps (Pro 5, Max 15, Team/Enterprise 25), which do not appear in the current official page, which lists hourly limits instead — [Better Stack](https://betterstack.com/community/guides/ai/claude-code-routines/) vs [Scheduled tasks/routines](https://code.claude.com/docs/en/routines)
- Unverified (secondary): cloud sessions left research preview about 2026-09-23 with a one-time $100/$250 credit, reportedly expiring 2026-11-04 — [gHacks](https://www.ghacks.net/2026/09/26/anthropic-offers-up-to-250-in-free-claude-code-cloud-credits-to-pro-and-max-subscribers/)

### Inferences
- Node 24 must be installed by setup script (nodejs.org is allowlisted). Because the script cannot export variables to the session and Daylight's hooks call plain `node`, symlink Node 24 ahead of /opt/node22 on PATH or set PATH in the environment; then verify with `node -v` inside a session.
- dockerd presumably needs starting per session (the cache keeps files, not processes). "Docker compose deploy + smoke test" can only be a throwaway in-VM deploy; it is not a lasting deployment.
- A full factory run likely exceeds foreground command timeouts. Run the CLI as a resumable background step, or raise the Bash timeout; a single background command over the limit will be stopped.
- A personal agent firing the owner's own routines for the owner looks like individual use, but heavy fleet use could strain the "ordinary, individual usage" assumption. This is a judgment, not an official ruling.

### Gaps
- Maximum total session duration, concurrent cloud session count, and token quotas per plan are not published (as found).
- Whether the "docker" daemon is running by default is not stated.

## 4. Git push, PR creation, branch restriction

### Takeaway
Credentials stay outside the VM and pushes work, but the proxy does not restrict which branches can be updated: protect branches on GitHub. PRs via `gh pr` are blocked.

### Cited Findings
- GitHub connection: Claude GitHub App (private repos only where installed) or `/web-setup` (uploads your `gh` token; any repo it can access) — [Cloud sessions](https://code.claude.com/docs/en/claude-code-on-the-web)
- Proxy: scoped credential swapped server-side; allows branch pushes only (no tags, no deletions); "doesn't limit which branches a push can update", use branch protection/rulesets; API scoped to attached repos; GraphQL blocked — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- Routines push to `claude/`-prefixed branches unless the prompt directs otherwise; start from default branch; commits/PRs appear as your GitHub user; a rule your access can bypass will not block the push — [Scheduled tasks/routines](https://code.claude.com/docs/en/routines)
- `gh` is installed; `GH_TOKEN` reads as `proxy-injected`; `gh api` REST works for attached repos — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- Cloud commits carry a `Claude-Session:` trailer and PR bodies the session URL; `CLAUDE_CODE_REMOTE_SESSION_ID` exposes the ID — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- PRs can be created from the web UI's "Create PR"/draft button — [Web quickstart](https://code.claude.com/docs/en/web-quickstart)
- Auto-fix watches PRs for CI failures and review comments; requires the GitHub App — [Cloud sessions](https://code.claude.com/docs/en/claude-code-on-the-web)
- Cloning and PR creation require GitHub — [Cloud sessions](https://code.claude.com/docs/en/claude-code-on-the-web)

### Inferences
- Set a ruleset on main (require PR, no bypass for the connected identity if possible) since an unattended session acting as you could otherwise push to main.
- Daylight's hash-chained audit log should be committed to the branch or exported before the session ends, because the VM is reclaimed. Tag-based anchoring would fail.

### Gaps
- Whether Daylight's own branch names/worktrees interact badly with the session's `claude/` branch convention was not checked.

## 5. Can nested `claude -p` run inside a cloud session?

### Takeaway
No official documentation confirms it. A user report shows it working in cloud routines (billed to plan usage), but credential-passing to subprocesses has known rough edges: spike this first.

### Cited Findings
- User report (open, marked stale): ~20 one-off cloud routines each ran `claude -p --model haiku` subprocesses without `ANTHROPIC_API_KEY`, ~140M tokens, billed to plan usage rather than cloud credit — [Issue #106850](https://github.com/anthropics/claude-code/issues/106850)
- Open reports: `CLAUDE_CODE_OAUTH_TOKEN` is stripped from Bash/hook/MCP subprocesses (macOS and Linux, local), so a nested `claude -p` cannot authenticate with it; `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` pass through — [Issue #101890](https://github.com/anthropics/claude-code/issues/101890); [Issue #108645 (closed as duplicate)](https://github.com/anthropics/claude-code/issues/108645)
- Bash subprocesses get `CLAUDECODE=1` and `CLAUDE_CODE_CHILD_SESSION=1`; docs describe how nested `claude -p` sessions persist — [Env vars](https://code.claude.com/docs/en/env-vars)
- In cloud sessions "the hosting environment manages the session's API connection" — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- `claude setup-token` makes a one-year subscription OAuth token for CI/scripts; `--bare` ignores it — [Authentication](https://code.claude.com/docs/en/authentication)

### Inferences
- Likely works via session-provided auth, per #106850, but Daylight passes no auth itself, so behaviour depends on the cloud's internal credential mechanism, which may change.
- Fallback: `ANTHROPIC_API_KEY` as an environment variable (readable inside the VM, billed at API rates) or via `DAYLIGHT_CLAUDE` wrapper. A network secret cannot be used for api.anthropic.com.
- Alternative: have Daylight use slash commands/subagents inside the single cloud session and avoid the headless CLI there.

### Gaps
- Official support statement, auth mechanism, and rate/billing treatment of nested processes: not found.

## 6. Reading status, transcripts and cost from an external dashboard

### Takeaway
There is no supported pull API for cloud session status/transcripts on Pro/Max/Ultra. Build a push model: OpenTelemetry and/or HTTP hooks from the session to an internet-reachable collector, plus GitHub polling.

### Cited Findings
- Cloud telemetry: set `CLAUDE_CODE_ENABLE_TELEMETRY` and `OTEL_*` in environment variables (or server-managed settings); add the collector domain to the allowlist; metrics/events carry `ccr.session.id`, which maps to the transcript URL — [Monitoring](https://code.claude.com/docs/en/monitoring-usage)
- Don't put collector credentials in environment variables (readable); network secrets are not applied to the telemetry export — [Monitoring](https://code.claude.com/docs/en/monitoring-usage)
- `OTEL_*` variables are not passed to commands Claude runs — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)
- Hooks fire in cloud sessions; HTTP hooks POST event JSON to a URL, with `allowedEnvVars` for header interpolation; an organization can restrict them — [Hooks](https://code.claude.com/docs/en/hooks)
- Anthropic's own self-hosted CI recipe reads replies through a Stop hook writing `last_assistant_message` — [Self-hosted testing](https://code.claude.com/docs/en/self-hosted-environments-testing)
- Routine "Succeeded" only means the session ended without reported failure, not that the task was done. Run history is viewable in the UI and via `/schedule` inside Claude Code — [Scheduled tasks/routines](https://code.claude.com/docs/en/routines)
- Compliance API lists remote session transcripts, but only for Claude Enterprise with a compliance key — [Compliance sessions](https://platform.claude.com/docs/en/manage-claude/compliance-sessions)
- Open feature request: no headless start/read/stop/list of cloud sessions — [Issue #97450](https://github.com/anthropics/claude-code/issues/97450)

### Inferences
- Dashboard design: record the `/fire` response (session ID + URL); have the session send heartbeats (SessionStart, PostToolUse, Stop HTTP hooks; or Daylight ledger events) tagged with `CLAUDE_CODE_REMOTE_SESSION_ID`; collector must be always-on and public (not the sleeping Mac). Also poll GitHub for branches/PRs as the ground truth for "done".
- Hooks have to live in the target repo's .claude/settings.json (single-repo, non-project sessions) or in the plugin.
- Token/cost figures from OTEL are the available cost signal; on a subscription they are estimates, not an invoice.
- `--teleport` gives a manual transcript pull, not a monitoring API.

### Gaps
- Per-session billing/cost API for subscription cloud sessions: none found.
- Whether OTEL export works in routine runs specifically was not separately confirmed.

## 7. Self-hosted / remote environment options

### Takeaway
Self-hosted cloud-session runners are Team/Enterprise only. Individuals' alternative is Remote Control on their own always-on machine, which a sleeping laptop is not.

### Cited Findings
- Self-hosted environments: public beta, Team and Enterprise, off by default; runners poll outbound; usage consumes the org's Claude Code usage; no network secrets; unavailable with ZDR/HIPAA — [Self-hosted](https://code.claude.com/docs/en/self-hosted-environments)
- Dispatch with `claude -p ... --environment ccpool_...` uses claude.ai OAuth; API keys not accepted — [Self-hosted testing](https://code.claude.com/docs/en/self-hosted-environments-testing)
- Remote Control, available on Pro/Max/Ultra, drives a session running on your own machine — [Self-hosted](https://code.claude.com/docs/en/self-hosted-environments); [Remote Control](https://code.claude.com/docs/en/remote-control)
- Cloud environments' base image can't be replaced; run custom images alongside via docker compose — [Cloud environments](https://code.claude.com/docs/en/cloud-environments)

### Inferences
- A cheap always-on Linux box or VPS running `claude -p`/Agent SDK (or Remote Control) avoids all cloud-session restrictions (Node 24, `gh pr`, status reading) at the cost of operating it. Unmodified Daylight would run there.

### Gaps
- Remote Control behaviour during host sleep was not separately researched.

## 8. Alternatives: Managed Agents, Agent SDK hosting, claude-code-action

### Takeaway
claude-code-action on GitHub Actions is the closest fit for unchanged Daylight plus a real status API; Managed Agents gives the best dashboard API but needs API billing and a port from plugin packaging.

### Cited Findings
Managed Agents
- Beta (`managed-agents-2026-04-01`), API key; agents/environments/sessions/events; SSE event stream; cron "scheduled deployments"; cloud or self-hosted sandbox — [Overview](https://platform.claude.com/docs/en/managed-agents/overview)
- Pricing: token rates plus $0.08 per running session-hour (idle not counted) — [Pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- Sandbox: Linux x86_64, Node 20/21/22, up to 8 GB RAM, 10 GB disk, Docker "limited availability" — [Sandbox reference](https://platform.claude.com/docs/en/managed-agents/cloud-sandboxes-reference)
- Limits: 300 create and 1,200 read requests/min per org — [Reference](https://platform.claude.com/docs/en/managed-agents/reference)
- Dashboard support: webhooks for status changes — [Webhooks](https://platform.claude.com/docs/en/managed-agents/webhooks); session `usage` including tracked list cost, Console session list — [Observability](https://platform.claude.com/docs/en/managed-agents/session-observability); hard dollar budgets — [Budgets](https://platform.claude.com/docs/en/managed-agents/budgets)
- GitHub: mount repo with your token (needed to push); PRs via GitHub MCP — [GitHub](https://platform.claude.com/docs/en/managed-agents/github)
- Extensions are Skills (attached or loaded from a mounted repo) — [Skills](https://platform.claude.com/docs/en/managed-agents/skills)

Agent SDK hosting
- You run it; each agent session is a long-lived `claude` subprocess with local transcripts; persist via a `SessionStore`; cookbook covers Docker, Modal, Kubernetes — [Hosting](https://code.claude.com/docs/en/agent-sdk/hosting)
- Monthly API credits (2026-10-07) for Max/Ultra/Team cover API, Managed Agents, and SDK/`claude -p` with a linked Console key; plan-signed-in SDK/`claude -p` still draws subscription limits; the announced June 15 2026 split was paused — [Help center](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)

claude-code-action
- Runs in your GitHub Actions workflows; auth by API key, `CLAUDE_CODE_OAUTH_TOKEN` (subscription), or workload identity; `plugin_marketplaces` (Git URL) and `plugins` inputs install plugins; pass `/plugin:skill` as the prompt — [GitHub Actions](https://code.claude.com/docs/en/github-actions)
- GitHub-hosted job limit 6 h; workflow 35 days; concurrent jobs Free 20, Pro 40, Team 60 — [Actions limits](https://docs.github.com/en/actions/reference/limits)
- Standard hosted runners are free for public repos; private repos use included quota — [Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

Anthropic engineering practice (context)
- 2026-03-24: planner/generator/evaluator harness; separate evaluator because agents over-praise their work; a DAW build took 3h50m and $124.70; components should be removed as models improve — [Harness design](https://www.anthropic.com/engineering/harness-design-long-running-apps)
- 2026-04-08: Managed Agents decouples session log, harness and sandbox; disposable containers; credentials kept out of the sandbox — [Scaling Managed Agents](https://www.anthropic.com/engineering/managed-agents)

### Inferences
- GitHub Actions: Docker available on hosted Ubuntu runners and setup-node can provide Node 24 (general knowledge, not verified here); real `gh pr` works with a workflow token; the dashboard can poll the Actions REST API; the Mac agent triggers with `workflow_dispatch`. Workflows triggered by the default token have GitHub-specific restrictions to check.
- Suggested ranking for this user: (1) routines + `/fire` if staying on subscription and willing to adapt Daylight; (2) claude-code-action for minimal changes and queryable status; (3) Managed Agents/SDK for a product-grade control plane with API billing.
- Subscription OAuth in the user's own CI is documented; a product serving others must use API keys ([Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)).

### Gaps
- No evidence that Managed Agents can install Claude Code plugins/marketplaces; only skills were found.
- Agent SDK hosting costs depend on the chosen infrastructure; not priced.
- The harness and Managed Agents posts were read through a summarizing fetch tool; check quotes against the originals before quoting.
