# Spike: nested `claude -p` in a Claude Code cloud session

**Question:** Daylight spawns `claude -p` for every generator, evaluator, judge and review call. Does that work inside a cloud session? It is not documented.

**Run:** `sh spikes/cloud-nested-claude/copy-prompt.sh`, then paste into a new session at https://claude.ai/code (a throwaway repo is enough).

**Reading the result**

| Check | If it fails |
|---|---|
| 1. plain call | Nested auth does not work: move Daylight to GitHub Actions or a VPS |
| 2. plugin + agent | Daylight's role agents cannot load in the nested session |
| 3. file write | The generator cannot edit code headlessly |
| 4. hooks | Guards and the audit log would be silently absent |

The environment block is information for test 2 (Node version, Docker daemon). A pass covers only these checks, not a full Daylight run, long runtimes, or the outer session's plugin hooks.

Defaults to `claude-haiku-5-5` to keep it cheap; override with `PROBE_MODEL`.

## Result

Not yet run in a cloud session. Local baseline on macOS, Claude Code 2.1.332 (2026-11-29): all 4 checks pass. With a stub `claude` that fails, the script reports FAIL, exits 1 and redacts the token in the error.
