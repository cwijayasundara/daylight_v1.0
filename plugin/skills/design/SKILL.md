---
name: design
description: Outer loop. Turn a PRD (with NFRs) into intent.md, spec.md and architecture.md, lint them, and open Gate 1. Use at the start of /daylight:run after triage and (for brownfield) ingest.
---
Follows the shape of brainstorming and to-spec. The steps below are complete on their own (a headless session loads no other skills); this skill fixes the outputs and the gate.

1. `daylight prd check <prd>` (refuse if the NFR section is missing).
2. Read the wiki/conventions if brownfield. Settle open questions yourself: compare two or three approaches and record the choice as an ADR. Ask the human only for decisions the PRD cannot answer; with no human in the session, state the assumption in that ADR.
3. Write to the design dir (`daylight config --resolved`.design_dir): `intent.md` (## Why, ## Success criteria with numbers), `spec.md` (one `- **AC-n** [test|run|sensor:<name>] <observable condition>` per criterion, unique ids; [run] = proven by building and running the container/smoke script, [sensor:x] = proven by a sensor; one artefact and one mode per AC), `architecture.md` (`## System Architecture` with a Mermaid component/data-flow diagram, `## External Interfaces` covering any external APIs/LLMs/schedules and their deterministic mock/dry-run smoke path, ADRs with Status/Context/Decision/Consequences, and an `NFR mapping` table with a row `| NFR-n | mechanism |` per PRD NFR).
4. Run `daylight design lint --prd <prd>`; fix every error.
5. `daylight gate request design`, then present with `daylight gate present design`.
6. Approver: human -> ask and record `daylight gate decide design --decision approve|reject|edit --source human [--feedback ...]`; agent -> `daylight gate agent design`.
7. On reject: `daylight gate context design` gives the feedback; revise, `daylight design stamp`, repeat. After the retry cap the gate needs a human.
Never start the inner loop until `daylight inner-start` exits 0.
