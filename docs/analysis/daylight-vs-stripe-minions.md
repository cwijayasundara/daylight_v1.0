# Daylight and Stripe Minions

Review of Daylight at commit `f55c082`, 2026-12-12.

## Recommendation

Pilot a **review-ready PR workflow for small brownfield changes**. Start from a pinned base commit, take an issue as input, preserve Daylight's verification, and hand the tested PR and its evidence to a human. Use the full design-to-deploy path for work that calls for it. Daylight already has the core of Stripe's blueprint design. The biggest opportunities are to pin the runner's inputs, restrict its access, and make the checked PR a terminal result.

Start with correctness before expanding access or concurrency. A local reproduction showed that a run targeting `main` could start from a different branch and include its commits. The public issue URL also failed before reaching the existing issue adapter. Current review caching and CI accounting leave gaps when a run resumes.

## What transfers from Stripe

Stripe's first post describes how an engineer can start from an existing conversation or ticket and come back to a checked branch and a PR for human review. The second describes how replaceable devboxes, code-defined steps with scoped agent calls, task-specific context, and quick local feedback make that workflow practical. Stripe gives the agent one automated repair opportunity after a failed CI run. Daylight should measure the share of runs that reach a reviewable PR without operator intervention, with human-reviewed merges tracked as a downstream outcome. [Stripe Minions, Part 1](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents) · [Stripe Minions, Part 2](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2)

| Pattern | Daylight today | Adaptation |
|---|---|---|
| Code-defined blueprints | The TypeScript pipeline already orders preflight, design, plan, a task dependency graph, verification, PR, CI, gates, merge and deploy. `fast_path` supplies a mechanical plan for small, low-tier changes but still runs design and the delivery tail. | Use a second explicit workflow for bounded brownfield work. Reuse the existing task contract, trace, sensors, judge and reviews. Keep the extraction limited to the phases both workflows need. [Pipeline](../../plugin/src/pipeline.ts#L108) · [Fast plan](../../plugin/src/plan.ts#L34) |
| Devbox per run | Task worktrees isolate edits. Child processes can still see inherited environment and the host filesystem through their runtime permissions. Run state and the checkout lock are local. | Use a disposable runner per run with a pinned toolchain, no personal credentials or production access, and tightly scoped access for GitHub and the model. Give GitHub write credentials to the publisher outside the agent process. Measure cold setup before adding a warm pool. [Launcher](../../plugin/src/loop.ts#L34) · [Checkout lock](../../plugin/src/pipeline.ts#L58) · [Local cloud research](../../reports/Cloud%20coding%20agent%20factory%20orchestration.md) |
| Deterministic context gathering | `WorkItem` can fetch an issue title and body on its own. The pipeline reads a local PRD first. Generator context includes AC text, sensor limits and up to 3,000 characters of repository conventions. Design can choose to browse, and the prompt budget is measured. | Resolve supported issue references once, store a bounded snapshot with source URLs and a digest, and apply repo rules scoped to the task paths using the team's existing rule files. Keep issue text and CI output as evidence. Start with GitHub issues and repository files. [Work item adapter](../../plugin/src/workitem.ts#L12) · [Generator context](../../plugin/src/context.ts#L5) · [Prompt telemetry](../../plugin/src/loop.ts#L58) |
| Fast local feedback | Configured changed-file autofix already exists. The generator Stop hook runs cheap checks and scope checks. Full verification already uses a clean-tree sensor cache. Greenfield scaffolding configures tests and secrets, so first-run lint and autofix depend on the target repo's tooling. | Record stop-hook time and how often a block leads to a passing attempt. Reuse the repository's quick local command and give it a short time budget. Preserve full checks on the integrated candidate. Include the toolchain and dependency lockfile identity in any cache reused across runners. [Stop hook](../../plugin/src/stopcheck.ts#L19) · [Sensor cache](../../plugin/src/sensorcache.ts#L9) · [Ingest](../../plugin/src/ingest.ts#L48) |
| Bounded CI feedback | CI is checked against the pushed head. The run counts red observations, and review-driven changes can trigger additional CI heads. A remote with no apparent workflow can pass with an empty rollup. | Close review findings locally before the first CI submission, then allow one automated CI repair and verify the resulting head. Make the expected checks explicit on the pilot repo. [CI loop](../../plugin/src/pipeline.ts#L283) · [Check polling](../../plugin/src/ci.ts#L95) |
| Human handoff | Gate 2 can lead directly to automatic merge and deployment. The current `approve pr` path also merges and deploys. | Make a checked PR a successful terminal result for the pilot. A separate human-controlled GitHub action can merge it. Keep local compose and smoke checks for changes whose acceptance criteria require them. [Pipeline tail](../../plugin/src/pipeline.ts#L336) · [Approval command](../../plugin/src/approve.ts#L55) |

## Findings to address before a pilot

### 1. A run can include commits from the wrong checkout

With the stubbed pipeline fixture, I created a commit on a side branch, invoked `run prd.md --base main --stop-after design`, and verified that the side-branch commit was an ancestor of the resulting run branch. Git receives `checkout -b <run-branch>` without a start point. The run fingerprint hashes the PRD contents and the base name, and state writes are direct. Separately, the CLI can turn a resume from a run branch into a fallback to `main` before the pipeline can restore the recorded base. The lock checks the PID, then writes the lock file in a separate operation. [Branch creation and run state](../../plugin/src/pipeline.ts#L58) · [CLI base selection](../../plugin/src/cli.ts#L226)

Resolve the requested base to a commit, create the run from that SHA, and persist the base SHA, immutable input digest, and run branch before paid work. Treat failed Git operations as transitions that stop the run. Use atomic lock acquisition and checkpoint replacement. Cover a non-default base, a side-branch start, two simultaneous launches and a restart from a different checkout in fixtures.

### 2. The issue URL adapter cannot drive an end-to-end run

Running `daylight run` with a GitHub issue URL in a temporary repo returned `ENOENT` for that URL before any model or GitHub call ran. The first read hashes the argument as a filename, and subsequent PRD validation and design also expect a file. The inbox command writes triage results to disk. Triage's `spec_needed` decision currently does not select the pipeline. [Input and design](../../plugin/src/pipeline.ts#L67) · [CLI inbox](../../plugin/src/cli.ts#L56) · [Triage](../../plugin/src/triage.ts#L19)

Normalize the input once at intake. Start with a GitHub issue URL whose repo matches the target, then materialize a compact brief with scope, explicit acceptance criteria and references. Send ambiguous issues for clarification at intake. Reuse the existing design path for larger or higher-risk work and select the short workflow only when the brief and planned paths support it. Preserve the source snapshot on resume.

### 3. Review coverage can fall behind the candidate head

Base review reuse is keyed by branch or intent plus review kind. Factory-generated fixes are re-reviewed using an explicit range. In a stubbed remote run, I let CI stop the run, made a manual commit, and resumed with green CI. Both reviews were reused and the run merged into the fixture's bare repository. In a separate direct probe, the slash-command output validator accepted a reply saying the diff was unavailable, and Gate 2 approved when the other inputs passed. [Review capture](../../plugin/src/review.ts#L10) · [Review ledger](../../plugin/src/reviewledger.ts#L8) · [Fix review](../../plugin/src/pipeline.ts#L231) · [Manual CI recovery fixture](../../plugin/tests/cipipeline.test.ts#L41) · [Gate evidence](../../plugin/src/pr-decision.ts#L20)

Record base and head SHA with each review. Reuse unchanged evidence. Require an explicit review range for every change since the last reviewed head, including manual commits, and fall back to a full review when the range is unknown or ancestry changes. Require a validated result with explicit findings or an explicit empty result, and share the parser between capture and Gate 2. Test malformed replies and a new manual commit containing a finding.

### 4. CI counts repeated red observations of the same commit

I stopped a stubbed run at its first CI repair by making the generator produce no changes. On resume, the same red SHA was counted again and the pipeline escalated on its second red observation without a second CI head. The suite also covers three CI heads when a review fix follows a CI repair. Stripe bounds the standard workflow to two CI submissions. In Daylight, a green rollup can also precede late checks, and an external provider may be expected even when there are no local workflow files. [CI pipeline fixtures](../../plugin/tests/cipipeline.test.ts#L61) · [Resume cap fixture](../../plugin/tests/cipipeline.test.ts#L97) · [Merge checks](../../plugin/src/pr.ts#L84) · [Stripe Minions, Part 2](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2)

Count distinct heads submitted by the workflow and persist the repair decision for each head. A repeated poll or resume on the same red head should report the existing repair or handoff state. Finish local review and any local fixes before sending the candidate to CI. If a repair changes the head, rerun local checks and review the repair diff before the second submission. Use explicit required checks and GitHub branch protection for the pilot. Require an up-to-date base or a merge queue where concurrent changes can invalidate integration evidence. [GitHub required check behavior](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks)

## Pilot workflow and acceptance

```mermaid
flowchart LR
  A[Issue snapshot and pinned base] --> B[Preflight and scoped task]
  B --> C[Implement in isolated runner]
  C --> D[Autofix and local verification]
  D --> E[Review the candidate]
  E --> F[Open PR and check CI]
  F -->|Green| G[Review-ready PR]
  F -->|First red| H[One repair]
  H --> D
  F -->|Second red or unavailable| I[Handoff with evidence]
```

1. **Local fixtures.** Show that a run branches from the requested commit and only one run acquires a checkout. Verify that an issue snapshot survives resume, reviews cover the final head, repeat red observations are idempotent, and the workflow finishes with a PR body and evidence without calling merge or post-merge deploy. Keep a fixture for the existing delivery path.
2. **One remote integration run.** Use a disposable runner and a sample repo with explicit checks. Verify that the runner has the approved toolchain, the intended repo and the expected hooks. Exercise green and red-to-green with a controlled fixture. Make the sanitized trace, test and review summaries available off the runner. Check that a replacement runner can read the checkpoint and continue idempotently. The existing cloud spike records a passing local baseline and has no cloud result. [Cloud probe](../../spikes/cloud-nested-claude/README.md#L20)
3. **Measure matched runs.** Use independent runs from pinned commits and keep the task set stable. Include small brownfield issues and a greenfield control. Use the existing frozen-plan replay for deterministic regressions. Record unattended review-ready rate, first-push CI pass rate, median and tail time to handoff, model and CI cost per review-ready PR, and how often humans need to change code after handoff. Keep failed runs in the denominator. Use the audit chain as the source for metrics and store the published evidence with restricted access. [Pipeline summary](../../plugin/src/pipeline.ts#L347) · [Replay harness](../../plugin/src/replay.ts#L32)

Historic live evidence covers two successful greenfield runs (840 seconds at $2.37 and 897 seconds at $2.15) and one brownfield success (1,361 seconds across five sessions, about $4.80 and two operator touchpoints). Those were earlier harness versions. The first Minions change set has stubbed coverage and no recorded matched live before-and-after results. Cost and speed gains for the proposed workflow are unmeasured. [Demo evidence](../demos/README.md#L29) · [Minions implementation status](../STATUS.md#L5)

Type checking passed during this review. The full suite passed 461 of 463 tests. The preflight port test passed on a focused rerun with local socket permission. The live headless test was blocked by Claude Code sign-in. The reproductions used local fixtures and a stubbed GitHub remote.
