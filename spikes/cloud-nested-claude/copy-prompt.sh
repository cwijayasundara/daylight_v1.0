#!/bin/sh
# Copy a ready-to-paste prompt (instructions + probe.sh) to the macOS clipboard.
cd "$(dirname "$0")" || exit 1
{
  echo 'Save the script below verbatim as /tmp/probe.sh and run `bash /tmp/probe.sh` once with a 10-minute timeout.'
  echo 'Do not edit the script, fix failures, or retry. Reply with its complete output in a code block.'
  echo
  echo '```bash'
  cat probe.sh
  echo '```'
} | pbcopy && echo "Prompt copied. Paste it into a new session at https://claude.ai/code"
