# Minions Follow-up Implementation Plan

**Goal** Fix the four verified correctness gaps in existing Daylight runs.

**Architecture** Retain the current pipeline, verification stages and state files. Bind the run to its starting commit, persist issue intake, bind review coverage to the candidate, and record CI repair decisions by commit.

**Tech stack** TypeScript, Node 24+, Git, existing GitHub CLI adapter and stubbed pipeline fixtures.

**Spec** [Daylight and Stripe Minions](../../analysis/daylight-vs-stripe-minions.md)

## Steps

- [x] Pin `runPipeline` to the requested base commit and check Git transitions. Make state replacement atomic and acquire the checkout lock exclusively. Restore the recorded base when resuming. Verify a side-branch start, a non-default base and a moved base in pipeline fixtures.
- [x] Route GitHub issue input through `normalize` before PRD preparation. Persist the normalized issue with its source and use a stable Markdown input for design. Verify resume uses the same snapshot with the GitHub stub offline and that ambiguous inputs stop during triage.
- [x] Record the head covered by both reviews. Repeat full review for candidate changes outside factory-reviewed fix ranges, including manual commits during escalation. Use one parser for capture and Gate 2. Cover a hand-authored commit, malformed output, and a normal factory fix.
- [x] Count distinct red CI heads and persist the chosen repair per head. Resume an interrupted repair on the same head without counting another CI submission, and preserve the limit across older checkpoints. Cover red-to-green, interrupted repair, and red at the cap.
- [x] Run the focused tests, typecheck and the offline suite. Document supported issue inputs and resume behavior.

The review-ready terminal workflow and isolated runner pilot build on these fixes.
