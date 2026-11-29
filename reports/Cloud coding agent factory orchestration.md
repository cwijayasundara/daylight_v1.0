# Fire Daylight from the cloud, not your Mac

Your goal is achievable, but not with Daylight as it stands and not with a dispatcher that lives on the Mac. Claude Code cloud sessions keep running when your laptop closes ([Anthropic](https://code.claude.com/docs/en/claude-code-on-the-web)), and each one can be started by an HTTP call to a saved "routine" ([fire API](https://platform.claude.com/docs/en/api/claude-code/routines-fire)). The recommended design is an always-on dispatcher that holds only routine tokens, one cloud session per PRD, GitHub as the system of record, and a pull request as the end of every run. Daylight blocks this today: its `gh pr` calls fail behind the cloud GitHub proxy, it needs Node 24, it auto-merges before it deploys, and its audit log would vanish with the virtual machine. Whether its nested `claude -p` calls authenticate inside a cloud session is undocumented, so test that before building anything. One correction to the premise: the official Grok Bot does not run on your machine; it runs on its own cloud computer, which works in your favour ([xAI](https://docs.x.ai/grok-bot/faq)). Nothing in this report has been run in a live cloud session.

## Leading teams spend their effort on verification, not fan-out

The public evidence from xAI is thin. We found no xAI engineering post on internal agent use. The best source is a talk by Lauren Tan of the Grok Bot team, which we read only through third-party summaries: PRs per engineer rose from about 3 to about 300, **about 70% of daily tokens go to verification**, and building a high-trust environment took about six months ([talk summary](https://newsfilter.io/interviews/all-code-is-slop-except-mine-lauren-tan-spacexsi-342ba344fb715c56825bd332d28d494c)). Her warning is that many cloud agents on an untrustworthy repo produce a pile of garbage PRs and regressions ([blog summary](https://redreamality.com/blog/lauren-tan-poteto-trust-before-parallel/)). Grok Bot routines there start Cursor cloud agents ([transcript page](https://tube.wave.co/all-code-is-slop-except-mine-lauren-tan-spacexsi-O_zcc6Xl12g)). These are self-reported figures from a team that builds the product.

Anthropic reports that Claude authored more than 80% of its merged code as of May 2026, with a Claude reviewer checking every change ([Anthropic](https://www.anthropic.com/institute/recursive-self-improvement)). Its published harnesses keep state outside the context window and define "done" in a machine-checkable way ([long-running harnesses](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)), and separate a skeptical evaluator from the generator ([harness design](https://www.anthropic.com/engineering/harness-design-long-running-apps)). Its 16-agent C compiler experiment used no orchestrator agent at all, only containers, a shared git repo and lock files, and its author stressed that the task verifier must be nearly perfect ([Anthropic](https://www.anthropic.com/engineering/building-c-compiler)). We found no Anthropic account of its internal overnight cloud orchestration.

Other companies converge on the same shape: an isolated environment per task, a trigger from chat or a tracker, a PR as output, and checks before merge.

| Team | Where agents run | Gate before merge |
|---|---|---|
| Stripe | Pre-warmed devboxes with no production access | Lint, at most two CI rounds, human review ([Stripe](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2)) |
| Spotify | Restricted containers | Build and test verifiers, then an LLM judge ([Spotify](https://engineering.atspotify.com/2025/12/feedback-loops-background-coding-agents-part-3)) |
| Ramp | One sandboxed VM per session | Tests and visual checks; the requester cannot self-approve ([Ramp](https://builders.ramp.com/post/why-we-built-our-background-agent)) |
| OpenAI Symphony | One workspace per issue; a daemon polls the tracker | Human review state, then automated landing ([OpenAI](https://openai.com/index/open-source-codex-orchestration-symphony/)) |

Symphony is the closest blueprint for your idea: a queue, a dispatcher, isolated workers and a status view. Daylight already has much of the verification layer these teams describe. What it lacks is the layer around it.

## Put the dispatcher and the record off the Mac

A Mac-hosted agent stops dispatching when the Mac sleeps, even though sessions already started carry on. If you use the official Grok Bot, its routines run in the cloud and accept schedules, GitHub events and inbound webhooks ([xAI](https://docs.x.ai/grok-bot/skills-routines-and-automations)). If you meant a self-hosted agent such as OpenClaw, move it to an always-on host or let it dispatch only while you are awake.

```
You / Grok Bot UI
      |
Always-on dispatcher (Grok Bot routine, or a small server)
      |  POST .../routines/{trigger_id}/fire   (PRD path in "text")
      v
Claude Code cloud sessions: one per PRD, Daylight installed by setup script
      |  branch + PR + run summary + audit log
      v
GitHub (record of truth) ---> dashboard (GitHub polling + HTTP hook heartbeats)
```

**Trigger with the routine `/fire` endpoint.** It takes a per-routine token that cannot read anything, accepts up to 65,536 characters, and returns the session ID and URL without waiting ([fire API](https://platform.claude.com/docs/en/api/claude-code/routines-fire)). The payload arrives marked as untrusted, so the saved prompt must say to treat it as the PRD to build ([routines](https://code.claude.com/docs/en/routines)). You create the token in the web UI. The feature is experimental, so send the beta header `experimental-cc-routine-2026-04-01`; the two official pages disagree on whether it is required. There is no idempotency key, so a retried call creates a duplicate session and your dispatcher must de-duplicate. Limits are 30 fires per hour per routine and 100 per account.

The tempting alternative, `claude --cloud "task"`, is worse for automation. Claude Code rejects it with `-p` ([headless docs](https://code.claude.com/docs/en/headless)); a user reports scripting it under a pseudo-terminal ([issue](https://github.com/anthropics/claude-code/issues/97450)). It also needs your claude.ai login on whatever machine runs it ([cloud docs](https://code.claude.com/docs/en/claude-code-on-the-web)). Community Grok Bot bridges do exactly that, and one says it has not been tested end to end ([project](https://github.com/codejunkie99/grok-bot-code-agents)).

**Build the dashboard on push signals.** We found no supported API to list cloud sessions or read their status on individual plans. Record each `/fire` response, treat branches and PRs as proof of work, and have HTTP hooks post heartbeats tagged with `CLAUDE_CODE_REMOTE_SESSION_ID` to an always-on collector ([hooks](https://code.claude.com/docs/en/hooks)). OpenTelemetry export also works from cloud sessions ([monitoring](https://code.claude.com/docs/en/monitoring-usage)). Flag silent sessions as stalled, and do not read a routine's "Succeeded" as success: it means only that the session ended without a reported failure ([routines](https://code.claude.com/docs/en/routines)). Before building any of this, try claude.ai/code or the beta [Projects](https://code.claude.com/docs/en/claude-projects) overview as your dashboard.

**Stay inside the terms.** Subscription limits "assume ordinary, individual usage", and third parties may not collect or route your Claude credentials ([legal page](https://code.claude.com/docs/en/legal-and-compliance)). The Consumer Terms also bar automated access except with an API key or where Anthropic explicitly permits it ([terms](https://www.anthropic.com/legal/consumer-terms)). Our reading, not legal advice, is that firing your own routines through the official endpoint is a permitted feature, while parking your Claude login on a third party's computer or running a heavy round-the-clock fleet is much less clearly so. Cloud sessions also share your account's rate limits, so start with two or three concurrent runs.

## Eight things in Daylight will break or mislead in the cloud

The VM is Ubuntu with about 4 vCPUs, 16 GB of RAM and Docker, but only Node 20 to 22 ([cloud environments](https://code.claude.com/docs/en/cloud-environments)). Daylight [requires Node 24](https://github.com/cwijayasundara/daylight-factory/blob/main/README.md). The rest of the problems come from how Daylight assumes a persistent laptop.

| Blocker | Why it matters | Change |
|---|---|---|
| `gh pr create`, `edit`, `merge` and `gh issue view` ([pr.ts](https://github.com/cwijayasundara/daylight-factory/blob/main/plugin/src/pr.ts), [workitem.ts](https://github.com/cwijayasundara/daylight-factory/blob/main/plugin/src/workitem.ts), [dream.ts](https://github.com/cwijayasundara/daylight-factory/blob/main/plugin/src/dream.ts)) | The proxy rejects GraphQL with 403, including these, and rejects branch deletion ([docs](https://code.claude.com/docs/en/cloud-environments#github-proxy)) | Use REST (`gh api`) or the session's GitHub tools; drop `--delete-branch` |
| Merge runs before deploy ([pipeline.ts](https://github.com/cwijayasundara/daylight-factory/blob/main/plugin/src/pipeline.ts)) | Low and medium tier PRs are approved without a person; a refused merge also stops the smoke test | Add a cloud mode that opens the PR, deploys and smoke-tests the branch head, and never merges |
| Node 24 missing | Hooks and CLI call plain `node` | Install it in the setup script and put it first on `PATH` |
| Plugin delivery | Marketplaces in a repo's `.claude/settings.json` are not added, and local user plugins do not carry over ([docs](https://code.claude.com/docs/en/cloud-environments)) | Clone Daylight (it is public) at a pinned commit in the setup script, or add it at claude.ai/customize/plugins |
| Nested `claude -p` ([loop.ts](https://github.com/cwijayasundara/daylight-factory/blob/main/plugin/src/loop.ts), [gate.ts](https://github.com/cwijayasundara/daylight-factory/blob/main/plugin/src/gate.ts), [review.ts](https://github.com/cwijayasundara/daylight-factory/blob/main/plugin/src/review.ts)) | Not documented for cloud sessions | Spike first |
| `.daylight/` is git-ignored ([init.ts](https://github.com/cwijayasundara/daylight-factory/blob/main/plugin/src/init.ts)) | Audit log, checkpoints and escalations die with the VM, and so does `--resume` from a new session | Push them to a run branch or export them after each phase |
| Run ID defaults to the date ([run.md](https://github.com/cwijayasundara/daylight-factory/blob/main/plugin/commands/run.md)) | Two same-day runs on one repo get the same `daylight/run-*` branch name | Set a unique `DAYLIGHT_RUN` per session |
| Long runs | Foreground commands cap at 10 minutes; idle VMs can be reclaimed, losing running commands ([docs](https://code.claude.com/docs/en/cloud-environments)) | Run in the background, checkpoint remotely, test the real ceiling |

For plugin delivery, the setup-script clone is the better first choice because it gives the CLI a known path. Two caveats apply: we have not confirmed that a setup script can clone a repo not attached to the session, and the environment snapshot can keep an old copy for about seven days, hence the pinned commit. We also have not confirmed that plugin hooks fire in cloud sessions. Daylight's inner sessions load it with `--plugin-dir`, but your outer session's guardrails depend on this.

On the nested calls, one user reports about 20 cloud routines running `claude -p` subprocesses on plan usage with no API key ([report](https://github.com/anthropics/claude-code/issues/106850)). Other open reports say an OAuth token in the environment is stripped from subprocesses in local setups ([report](https://github.com/anthropics/claude-code/issues/101890)). Cloud sessions always use subscription credentials, so setting an API key does not switch the outer session ([auth](https://code.claude.com/docs/en/authentication)). The docs also say `--bare`, which skips OAuth and plugins, will become the default for `-p` ([headless](https://code.claude.com/docs/en/headless)), a future break to watch.

**If the nested-call spike fails, run Daylight on GitHub Actions instead.** The official action installs plugins from a Git marketplace and accepts a subscription token or an API key ([docs](https://code.claude.com/docs/en/github-actions)), jobs can run six hours ([limits](https://docs.github.com/en/actions/reference/limits)), and the cloud proxy restrictions do not apply there. The subprocess token problem could recur, so plan on an API key for that route. A small always-on VPS is the other option. Managed Agents offers a better status API but bills at API rates and we found no support for installing plugins ([overview](https://platform.claude.com/docs/en/managed-agents/overview)).

## Run these tests in order and stop at the first failure

Use a throwaway private repo. Create it beforehand, with a baseline commit holding `daylight.yaml`, `.gitignore` and a passing placeholder test. Install the Claude GitHub App on that repo only, and protect `main`.

| # | Test | Pass condition |
|---|---|---|
| 1 | In one cloud session, run `claude -p "reply OK" --output-format json` from the shell, then again with `--plugin-dir` | Both answer; note how usage is billed |
| 2 | Setup script installs Node 24 and clones Daylight | `node -v` shows 24; CLI and `daylight doctor` run; `docker info` succeeds (start the daemon if needed) |
| 3 | Run a tool call with the plugin loaded in the outer session | Daylight's hooks write audit events |
| 4 | Create and update a PR with `gh api`; push a `daylight/run-*` branch | Both succeed; confirm `gh pr create` returns 403 |
| 5 | From the session, try to push to `main` and merge via REST on the throwaway repo | GitHub refuses both |
| 6 | Create the routine and fire it with `curl`, then shut the Mac lid | Session finishes; branch appears |
| 7 | Full Daylight run with `--agents` on a tiny PRD, after the code changes | PR opens, smoke passes, audit log is on GitHub and verifies |
| 8 | A run longer than 45 minutes, then leave the session idle | It completes, or resumes from pushed state |
| 9 | Heartbeat hook to your collector; kill one run | Dashboard shows live state, then "stalled" |
| 10 | Fire the same PRD twice, then three different PRDs on separate repos | Duplicate is suppressed; measure usage consumed per run |

Test 5 matters more than it looks. The proxy does not restrict which branch a push can update ([docs](https://code.claude.com/docs/en/cloud-environments)), and rules your own GitHub access can bypass do not stop the agent ([routines](https://code.claude.com/docs/en/routines)). Cloud PRs are authored as you, so you cannot be your own required approver, and an approval rule needs a second identity. Without one, a required CI check and "no bypass" protect quality, but your instructions are what keep the agent from merging a green PR. Treat PRD text, issue bodies and dispatcher payloads as untrusted, keep network access at the limited level, and put no production secrets in the environment, whose variables are readable inside the VM.

## Conclusion

The research changes the order of work. The instinct is to build the orchestrator and dashboard, yet Anthropic already supplies a trigger, parallel sessions and a basic view. The unproven part is Daylight itself, an orchestrator of local Claude processes running inside another orchestrator. Spend the first effort on test 1 and a cloud mode that ends at a pull request with its evidence pushed to GitHub. Those two results decide whether cloud sessions or GitHub Actions is the right home, and the same cloud mode serves either.

The harder limit comes later. Once many runs work, your review time and shared usage limits cap throughput before the number of agents does. The teams with the most impressive figures earned them by making checks trustworthy first, so raise concurrency only as the share of PRs you merge without rework rises.
