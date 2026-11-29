# xAI (now SpaceXAI / "SpaceXSI") practices for running coding agents, and what "Grok Bot" is (research date 2026-11-29)

## 1. What is "Grok Bot"? Official product vs community projects

### Takeaway
"Grok Bot" is an official first-party product (launched 11 Aug 2026), but it is NOT a local agent: Bots run on a persistent cloud computer and the Mac app is a client that can optionally let Bots execute commands on the Mac. It matches the developer's "always-on agent that dispatches work and survives laptop sleep" idea better than a Mac-hosted daemon would.

### Cited Findings
Official (x.ai / docs.x.ai):
- Announcement dated 11 Aug 2026, beta: "always-on" AI teammates, each with its own cloud computer, working across apps and websites; multiple Bots can run in parallel with a "chief of staff" Bot overseeing specialists. The page is branded SpaceXSI (footer "SpaceX Super Intelligence LLC"). It lists inclusion in SuperGrok tiers, Cursor Pro/Pro+/Ultra and Cursor Teams, with an Enterprise waitlist. — [Introducing Grok Bot](https://x.ai/news/introducing-grok-bot)
- Clients: macOS, Windows, Linux desktop, iOS/iPadOS, Android, X Chat, @bot on X, Team Bots in Slack. Bot work runs on the cloud computer, so it continues when the laptop is closed. One cloud computer per user, shared by all that user's Bots (not a security boundary). No model picker; models are SpaceXSI or third-party providers on Cursor's sub-processor list. Approvals from unattended work expire after about 30 minutes. — [Grok Bot FAQ](https://docs.x.ai/grok-bot/faq)
- Local execution is opt-in (Settings > Computer > Your computer: Ask every time / Always allow / Never allow; default asks per command). Bots can run commands, read files and move files between cloud and member machine through the desktop app. Admins can cap it. — [Grok Bot security](https://docs.x.ai/grok-bot/security), [FAQ](https://docs.x.ai/grok-bot/faq)
- Routines run in the cloud (laptop may be closed). Up to 50 per Bot; schedules at least 5 minutes apart. Triggers: schedule; Slack; GitHub, Linear, Sentry or PagerDuty events; email to the Bot's address; inbound webhook (URL + Bearer key, POST with optional JSON; 200 means started, not finished). Limits: 200 runs/hour per routine, 300/hour total; a known shared-limit failure is not auto-retried. — [Skills and routines](https://docs.x.ai/grok-bot/skills-routines-and-automations)
- Monitoring: desktop Bot "Details" tab lists routines with pause/resume/test; phone app shows Run history (Running/Succeeded/Failed, with failure reason), keeping only the 20 most recent runs per routine. — [Skills and routines](https://docs.x.ai/grok-bot/skills-routines-and-automations)
- Audit logs are Enterprise only; "Action Recording" is off by default with 90-day retention; OpenTelemetry export is Enterprise only. — [Grok Bot security](https://docs.x.ai/grok-bot/security)
- MCP servers/connectors are supported (Slack, Notion, Google apps, any MCP server or API). — [Grok Bot overview](https://docs.x.ai/grok-bot/overview)

Community projects (third-party, small, unaudited; star counts via GitHub API on 2026-11-29):
- Delegating Grok Bot -> Codex / Claude Code CLOUD sessions (`claude --cloud "task"`) / OpenCode; its README says the setup has not been tested end to end inside Grok Bot (4 stars, last push 29 Oct). — [codejunkie99/grok-bot-code-agents](https://github.com/codejunkie99/grok-bot-code-agents)
- Grok Bot webhook routine + local CLI `gbb`: Bots run Claude Code/Codex on your computer; terminal can query Bots; needs local execution enabled (6 stars). — [anup-a/grok-bot-bridge](https://github.com/anup-a/grok-bot-bridge)
- Custom MCP connector over a Cloudflare tunnel so Grok delegates to locally logged-in claude/codex CLIs; README cites Anthropic's legal page that Pro/Max assume ordinary individual use and forbid routing other people's requests through your credentials (15 stars). — [HarjjotSinghh/locum](https://github.com/HarjjotSinghh/locum)
- Local macOS dashboard reading the official client's local cache (Bot status, events, weekly quota); pauses when the Mac sleeps (2 stars). — [kissy-yang/grok-radar](https://github.com/kissy-yang/grok-radar)
- Other dashboards/alternatives surfaced in search but not inspected: [SuperTost100/Grok-Bot-Dashboard](https://github.com/SuperTost100/Grok-Bot-Dashboard), [elie222/rakazo](https://github.com/elie222/rakazo) (open-source alternative), [jiji262/ProkBot](https://github.com/jiji262/ProkBot) (self-hosted host for official clients).
- OpenClaw, a general self-hostable personal agent (MIT, ~395k stars, "Any OS. Any Platform"), is a community project unrelated to xAI by its repo metadata; it is a plausible thing someone means by "a local agent like Grok Bot". Its features were not researched here. — [openclaw/openclaw](https://github.com/openclaw/openclaw)

### Inferences
- The developer's phrase most likely refers to official Grok Bot (always-on, dashboard-ish app) but "runs in my machine" is inaccurate for it: execution is cloud-side, with optional local execution. Local execution from a sleeping Mac would presumably not work, so dispatch to Claude Code cloud should originate from the Bot's cloud computer.
- Viable pattern: webhook/schedule -> Grok Bot routine -> on its cloud computer run Claude CLI `claude --cloud` (logged in to the developer's account) -> Claude cloud session installs Daylight. Only community-demonstrated, not an official integration. Storing a Claude login on a vendor's cloud computer shared by all Bots is a security consideration; terms-of-use compliance should be checked.
- A custom monitoring dashboard would have to be built by the developer: Grok Bot's native run history is shallow (20 runs) and only shows the routine run, not the downstream Claude session.

### Gaps
- No official public API for creating/listing Grok Bot runs or reading status was found (only inbound webhooks and an admin Organization API for computers, [docs](https://docs.x.ai/grok-bot/computers)). I did not exhaustively read docs.x.ai.
- Whether the Grok Bot cloud computer supports Docker or Node 24 was not verified.
- x.ai/news and x.ai/changelog/bot returned 403, so recent changes (including the Oct model-routing change) were not checked against an official changelog.
- Access/pricing statements differ between sources and over time (FAQ now describes "The X Subscription" Premium/Super/Ultra plans; launch post lists SuperGrok/Cursor plans). A third-party page quotes $30/$100/$200 ([SysArt](https://sysart.consulting/insights/grok-bot-enterprise/)); not verified officially.

## 2. Grok Build (xAI/SpaceXAI coding agent): cloud/background offerings

### Takeaway
Grok Build is a local terminal agent (open-sourced, Apache-2.0) with headless mode, parallel subagents, a local multi-session Agent Dashboard and Claude Code plugin compatibility. I found no first-party Grok Build cloud-session mode; the always-on cloud product is Grok Bot (and, via the acquisition, Cursor cloud agents).

### Cited Findings
- Official launch post (page dated 25 May 2026, early beta): plan mode, AGENTS.md/plugins/hooks/skills/MCP, parallel subagents with worktrees, headless `-p`, ACP. No cloud execution mode described. Some secondary sources give 14 May as first beta. — [Grok Build CLI](https://x.ai/news/grok-build-cli)
- Source repo: Rust, synced periodically from the SpaceXAI monorepo; Apache-2.0; ~27.9k stars; last push 29 Sep 2026. — [xai-org/grok-build](https://github.com/xai-org/grok-build)
- Headless: `grok -p`, session create/resume, `--output-format json|streaming-json`, `--always-approve`, `XAI_API_KEY`. — [Headless docs](https://docs.x.ai/build/cli/headless-scripting)
- Docs claim compatibility with Claude Code "with zero configuration": reads Claude Code marketplaces, plugins, skills, MCPs, agents, hooks, CLAUDE.md and .claude/rules. — [Skills, plugins, marketplaces](https://docs.x.ai/build/features/skills-plugins-marketplaces)
- Agent Dashboard (15 Jun 2026): `grok dashboard`; all sessions on one screen, grouped by state (Needs input/Working/Idle/Inactive/Completed/Failed), inline approvals, dispatch new sessions, worktree toggle. It is a terminal UI. — [Announcement](https://x.ai/news/agent-dashboard), [docs](https://docs.x.ai/build/features/dashboard)
- Background tasks, subagents, monitors, and `/loop` (min 60s, expires after 7 days, max 50). Docs do not say they survive machine sleep. — [Background tasks](https://docs.x.ai/build/features/background-tasks)
- Custom models configurable in `~/.grok/config.toml`; docs reference Grok 4.7. — [Overview](https://docs.x.ai/build/overview)

### Inferences
- Because the dashboard and loops live in a local process, they would not meet the "unaffected by laptop sleep" requirement unless Grok Build runs on a remote host.
- Daylight might load in Grok Build thanks to the claimed compatibility, but Daylight shells out to `claude -p`, so its CLI path would still need Claude. Untested.

### Gaps
- No official docs found for Grok Build cloud/remote sessions (searched; absence is not proof).
- Claims of "up to 8 parallel subagents" appear only in secondary blogs ([example](https://www.buildfastwithai.com/blogs/grok-build-xai-cli-ai-agents-2026)).
- A third-party report says Grok Build 1.0.92 (27 Nov 2026) improves unattended headless runs ([Cryptobriefing](https://cryptobriefing.com/grok-build-1092-headless-agent-update/)); low-quality source, not verified.

## 3. How xAI/SpaceXAI engineers use agents internally (many parallel agents, software factory)

### Takeaway
The best public evidence is a conference talk by Lauren Tan (SpaceXSI, Grok Bot team, formerly Cursor), "All Code Is Slop (Except Mine)": very high PR throughput with cloud agents, enabled by heavy investment in verification and architecture guardrails. Figures are self-reported and unaudited; there is no xAI engineering blog post that I found.

### Cited Findings
Official company statement:
- Grok Bot began as an internal prototype at SpaceXSI and spread company-wide (sales, marketing, ops, bug fixes); e.g. an engineering Bot reproduces a UI bug, files a ticket and hands the fix to a debugging Bot. — [Introducing Grok Bot](https://x.ai/news/introducing-grok-bot)

Staff talk (listed on [ai.engineer](https://ai.engineer/code/2026/talks/lauren-tan); org page [SpaceXSI](https://ai.engineer/orgs/spacex-super-intelligence)); details below are via machine summaries of third-party transcript/summary pages, not the video itself:
- PRs per engineer rose from ~3 to ~300; team shipped ~3,000 PRs in one month and ~11,000 in the latest; revert rate ~0.5%; ~70% of daily tokens go to verification; about six months to build a high-trust environment. — [talk summary](https://newsfilter.io/interviews/all-code-is-slop-except-mine-lauren-tan-spacexsi-342ba344fb715c56825bd332d28d494c). Her personal PR count is reported inconsistently (about 2,000 / 2,500) — [blog](https://redreamality.com/blog/lauren-tan-poteto-trust-before-parallel/)
- Verification: runtime checks via Chrome DevTools Protocol and "feature maps", property-based testing (Bombadil), lint rules/dependency-graph constraints, internal Electron framework "Dune"; humans review verification artifacts (videos, screenshots) more than lines; some fuzz-found fixes auto-merge. TLA+/Lean are mentioned — one summary says the team uses them, another says the author has not used them (conflict). — [summary A](https://newsfilter.io/interviews/all-code-is-slop-except-mine-lauren-tan-spacexsi-342ba344fb715c56825bd332d28d494c), [summary B](https://redreamality.com/blog/lauren-tan-poteto-trust-before-parallel/)
- Orchestration: Grok Bot routines can start Cursor cloud agents and "projects"; on each release cut a Cursor project is spun up to fuzz the app. — [transcript page](https://tube.wave.co/all-code-is-slop-except-mine-lauren-tan-spacexsi-O_zcc6Xl12g)
- Warning: running many cloud agents before the repo is trustworthy yields "a pile of garbage pull requests, regressions, and bugs"; she dislikes the "software factory" label. — [blog](https://redreamality.com/blog/lauren-tan-poteto-trust-before-parallel/)

Newsletter relaying staff workflows (secondary, 19 Sep 2026) — [The Code](https://codenewsletter.ai/p/how-developers-at-spacexai-use-grok-bot):
- "Loops" bot (Matt Palmer): pulls context from teammates' commits, drafts prompts, launches a Cursor cloud agent, monitors the transcript; human reviews and merges.
- PR maintenance (Lingxi Li): routine every 30 minutes checks open PRs for failing CI, conflicts, unresolved findings, then has a cloud agent fix; a 3 a.m. audit for dead code and bundle size.
- Token reduction (Sam Sokolin): convert recorded UI network requests into direct API scripts.
- Mentions patterns where one bot orchestrates Claude Code, Codex, Cursor, OpenCode, Grok Build, with per-project "crewmates" and adversarial review before PRs. The summary does not make clear that these are SpaceXAI internal practice rather than general ideas.
- Recommends: one repo, one focused bot, verifiable proof, test run before enabling routine, human-gated merges.

### Inferences
- The SpaceXSI pattern is: event/schedule trigger -> orchestrator agent -> cloud coding agents -> strong automated verification -> human gate on artifacts. Daylight's TDD evaluator, reviews, smoke test and audit log map onto the verification layer; the orchestrator and dashboard are the missing layers.
- The throughput numbers come from a team building the product being promoted (and tied to Cursor, which SpaceX owns), so treat them as marketing-adjacent.

### Gaps
- No official xAI engineering post quantifying internal agent use found.
- No public information on how xAI core (model/infra) teams run coding agents, number of concurrent agents per engineer, or any internal monitoring dashboard.
- Social posts claiming to show "how SpaceXAI engineers use Grok Bot" (e.g. [X post](https://x.com/0xMorlex/status/2115872777660141771)) are unverified reposts; not relied upon.

## 4. Use of other vendors' models and tools; corporate context

### Takeaway
xAI staff used Claude through Cursor until Anthropic cut that off in January 2026; later in 2026 SpaceX bought Cursor, signed a compute deal with Anthropic, and said Grok Bot would route to third-party models including Claude Opus 5.5. Current internal use of Claude for coding is not confirmed.

### Cited Findings
- 9 Jan 2026: Anthropic cut off xAI developers using Claude via Cursor (reported by Kylie Robison); cofounder Tony Wu told staff to expect a productivity hit. Press report of internal message, not an official statement. — [Sherwood News](https://sherwood.news/tech/report-anthropic-cuts-off-xais-access-to-its-models-for-coding/)
- SpaceX's acquisition of Cursor (Anysphere, ~$60B all-stock) was exercised in June and closed 14 Aug 2026 per search summary of press/Wikipedia. — [Wikipedia: Cursor](https://en.wikipedia.org/wiki/Cursor_(company)), [AI Business](https://aibusiness.com/generative-ai/spacex-aims-agentic-coding-60b-cursor-acquisition)
- Anthropic agreed to use SpaceX's Colossus compute and raised Claude usage limits. — [heise](https://www.heise.de/en/news/Anthropic-increases-Claude-usage-for-AI-subscribers-through-SpaceX-cooperation-11285020.html). One outlet says SpaceX teams also get Claude access under the deal ([TestingCatalog](https://www.testingcatalog.com/anthropic-partners-with-spacexai-and-doubles-5-hour-rate-limits/)); not verified.
- 8 Oct 2026: Musk said on X that Grok Bot will use "the best back end model for any given task", naming Claude Opus 5.5 among others; task routing not disclosed. — [Trending Topics](https://www.trendingtopics.eu/grok-bot-claude-opus-musk-rival-models/), [Gizmodo](https://gizmodo.com/grok-bot-is-now-a-model-router-as-spacex-continues-to-pivot-further-toward-ai-infrastructure-2000823057)
- Naming: xAI became SpaceXAI (July 2026) and is reported as renaming to SpaceXSI. — [Trending Topics](https://www.trendingtopics.eu/grok-bot-claude-opus-musk-rival-models/)

### Inferences
- SpaceXSI's ecosystem is now multi-vendor (its docs explicitly consume Claude Code plugin formats), so orchestrating Claude from Grok Bot is not against the product's grain.

### Gaps
- Unverified claim that xAI kept extracting Claude outputs after the block appears in a single Substack; disregarded.
- Whether SpaceXSI engineers currently code with Claude: not publicly confirmed.

## 5. Bearing on the developer's goal (Claude Code cloud side, only what was checked here)

### Takeaway
Anthropic's own docs confirm cloud sessions survive laptop closure and can be launched in parallel from the CLI, so an external orchestrator is optional rather than required.

### Cited Findings
- `claude --cloud "task"` creates a cloud session that clones the GitHub remote at the current branch; each call is an independent parallel session; sessions persist when the laptop is closed; `claude -p "msg" --cloud <session-id>` queues follow-ups. Cloud sessions share account rate limits; idle environments expire and background processes/loops are not restored. — [Claude Code in the cloud](https://code.claude.com/docs/en/claude-code-on-the-web)
- Anthropic also offers native triggered/scheduled runs (routines: schedule, API call, GitHub events) and "projects" that coordinate many parallel cloud sessions. — [same page](https://code.claude.com/docs/en/claude-code-on-the-web), [routines](https://code.claude.com/docs/en/routines.md), [projects](https://code.claude.com/docs/en/claude-projects.md)

### Inferences
- A Mac-resident dispatcher stops dispatching when the Mac sleeps (already-launched cloud sessions continue). For always-on dispatch use Claude routines or a cloud-hosted orchestrator (Grok Bot routine or a small server).

### Gaps
- Docker availability, Node 24, plugin-marketplace installation, nested `claude -p` and headless slash commands inside Claude cloud sessions were not examined here (check the [cloud environments doc](https://code.claude.com/docs/en/cloud-environments.md)).
- Research-method caveat: page fetches were returned as model-generated summaries; verify exact wording before quoting.
