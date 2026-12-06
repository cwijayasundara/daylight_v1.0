// Reuses: RegExp only. Glue: recognises a test-runner invocation in a shell command, so generator suite runs can be counted from hook events.
// The runner must sit in command position: at the start, after a shell separator, or after a launcher such as "uv run".
const RUNNER = /(?:^|[;&|(]\s*|\b(?:uv run|poetry run|python3? -m|npx|pnpm|yarn)\s+)(?:pytest|node\s+--test|npm\s+(?:run\s+)?test|vitest|jest|cargo\s+test|go\s+test)\b/;
export const isTestCommand = (cmd: string): boolean => RUNNER.test(cmd.replace(/^\s+/, ''));
