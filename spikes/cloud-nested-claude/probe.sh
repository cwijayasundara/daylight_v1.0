#!/usr/bin/env bash
# Spike (test 1): can a Claude Code cloud session run nested `claude -p` the way Daylight does?
# Self-contained: builds a throwaway plugin in a temp dir. Prints env var NAMES only, never values.
# Exit 0 = every check passed, 1 = at least one failed.
set -u
CLAUDE="${PROBE_CLAUDE:-claude}"
MODEL="${PROBE_MODEL:-claude-haiku-5-5}"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
FAILED=0
LIMIT=""; command -v timeout >/dev/null 2>&1 && LIMIT="timeout 120"

redact() { sed -E 's/(sk-ant-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]+/[redacted]/g'; }
ver() { command -v "$1" >/dev/null 2>&1 && "$1" --version 2>&1 | head -1 || echo missing; }

echo "== environment (information only) =="
echo "remote:  CLAUDE_CODE_REMOTE=${CLAUDE_CODE_REMOTE:-unset}"
echo "os:      $(uname -sm)"
echo "claude:  $(ver "$CLAUDE")"
echo "node:    $(ver node)"
echo "git:     $(ver git)"
echo "docker:  $(ver docker); daemon $(docker info >/dev/null 2>&1 && echo up || echo down)"
echo "auth-related env names: $(env | cut -d= -f1 | grep -E '^(ANTHROPIC|CLAUDE)' | sort | tr '\n' ' ')"

# throwaway plugin: one agent, one PreToolUse hook that leaves a mark
P="$T/plugin"; W="$T/work"; MARK="$T/hook-fired"
mkdir -p "$P/.claude-plugin" "$P/agents" "$P/hooks" "$W"
echo '{"name":"probe","version":"0.0.1"}' > "$P/.claude-plugin/plugin.json"
printf -- '---\nname: echo\ndescription: probe agent\n---\nDo exactly what the user asks, nothing more.\n' > "$P/agents/echo.md"
echo '{"hooks":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"touch \"$PROBE_MARK\""}]}]}}' > "$P/hooks/hooks.json"

# run <name> <claude args...>: output in $T/<name>.out
run() {
  name="$1"; shift
  ( cd "$W" && PROBE_MARK="$MARK" $LIMIT "$CLAUDE" "$@" --model "$MODEL" </dev/null >"$T/$name.out" 2>"$T/$name.err" )
  echo $? > "$T/$name.code"
}
# verdict <name> <label> <ok:0|1>
verdict() {
  if [ "$3" = 0 ]; then echo "PASS  $2"; return; fi
  FAILED=1
  echo "FAIL  $2 (exit $(cat "$T/$1.code"))"
  { tail -c 600 "$T/$1.err"; tail -c 900 "$T/$1.out"; } | redact | sed 's/^/      /'
  echo
}
# the final result event must be a success that contains the expected word
said() { [ "$(cat "$T/$1.code")" = 0 ] && grep -q '"is_error":false' "$T/$1.out" && grep -Eq "\"result\":\"[^\"]*$2" "$T/$1.out"; }

echo
echo "== nested claude -p (model $MODEL) =="

run plain -p "Reply with the single word PROBEOK" --output-format stream-json --verbose
said plain PROBEOK; verdict plain "1. plain claude -p answers" $?
echo "      apiKeySource: $(grep -o '"apiKeySource":"[^"]*"' "$T/plain.out" | head -1 | cut -d'"' -f4)"

run plugin -p "Reply with the single word PROBEOK" --plugin-dir "$P" --agent probe:echo --output-format json
said plugin PROBEOK; verdict plugin "2. claude -p with --plugin-dir and --agent answers" $?

run tools -p "Use the Write tool to create the file probe.txt containing PROBEFILE, then reply DONE" \
  --plugin-dir "$P" --allowedTools Read,Write,Edit,Bash --output-format json
grep -q PROBEFILE "$W/probe.txt" 2>/dev/null; verdict tools "3. nested session can write files (allowed tools, no prompt)" $?
[ -f "$MARK" ]; verdict tools "4. plugin hooks fire inside the nested session" $?
echo "      reported cost of call 3 (USD): $(grep -o '"total_cost_usd":[0-9.e-]*' "$T/tools.out" | head -1 | cut -d: -f2)"

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: PASS"; else echo "RESULT: FAIL"; fi
exit "$FAILED"
