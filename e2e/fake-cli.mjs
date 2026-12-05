// Stands in for the `codex` and `opencode` CLIs in the tests: the board runs it as `node e2e/fake-cli.mjs
// --version` when it checks that the CLI starts on the machine (CODEX_BIN and OPENCODE_BIN with CODEX_ARGS and
// OPENCODE_ARGS, set in playwright.config.ts). Every answer is a clean exit: the CLI is there. The MCP entry
// and the skills are written by the board itself, into the run's own HOME and XDG_CONFIG_HOME.
process.exit(0)
