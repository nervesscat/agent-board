import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { defineConfig, devices } from '@playwright/test'

import { HUMAN, e2eEnv } from './e2e/env'

/**
 * The e2e suite drives a built board in test mode (README: "Test mode"): sign-in off, on a free
 * loopback port above 47140, with its data in a throwaway folder. The build goes to .output-e2e, never
 * .output, so running this in the main checkout leaves the live board's build alone. E2E_SKIP_BUILD=1
 * reuses the last .output-e2e (CI builds it first, once for every part).
 */
const env = e2eEnv()
const build = process.env.E2E_SKIP_BUILD ? '' : 'pnpm build --logLevel error && '
const tailscaleEnv = { TAILSCALE_BIN: env.tailscaleBin, FAKE_TAILSCALE_STATE: env.tailscaleState }

/**
 * The quarantined tests (e2e/quarantine.json, see docs/flaky-tests.md). Playwright matches grep against
 * a test's grep string: the project, the file (its suite title, the path from the test folder, e2e/),
 * the describe titles and the test title, each separated by a space, then the tags. An entry names one
 * test by its file and its whole title, so its regex starts at the file and ends at the end of the title
 * (or of the tags after it), and allows the tags a describe or the test carries between those parts. With
 * an empty list it matches nothing, so the projects below are unchanged.
 */
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const TAGS = '(?: @\\S+)*'
const quarantined: { file: string; title: string }[] = JSON.parse(
  fs.readFileSync(fileURLToPath(new URL('e2e/quarantine.json', import.meta.url)), 'utf8'),
)
const grepOf = (e: { file: string; title: string }) =>
  [path.posix.relative('e2e', e.file), ...e.title.split(' › ')].map(escapeRegExp).join(`${TAGS} `)
// The grep string starts with the project's name, so the alternation is anchored after it: an entry's file must be
// the file of the test, never a title that another test happens to carry.
const quarantineGrep = quarantined.length
  ? new RegExp(`^\\S+ (?:${quarantined.map(grepOf).join('|')})${TAGS}$`)
  : /(?!)/

/** What a test-mode board runs with: its port, its data, the fake claude; never the shell's own settings. */
const boardEnv = (port: number, baseURL: string, dataDir: string) => ({
  BOARD_BUILD_DIR: '.output-e2e',
  BOARD_ENV: 'test',
  TEST_HUMAN: HUMAN,
  HOST: '127.0.0.1',
  PORT: String(port),
  // Nitro reads these before HOST and PORT: never inherit them from the shell.
  NITRO_HOST: '127.0.0.1',
  NITRO_PORT: String(port),
  BOARD_URL: baseURL,
  DATA_DIR: dataDir,
  // The board's own home, so the board skill's install lands in the run's folder, never the real home.
  HOME: env.home,
  USERPROFILE: env.home,
  CLAUDE_HOME: env.claudeHome,
  // OpenCode's config sources this run controls: its global folder, and no $OPENCODE_CONFIG of the shell.
  XDG_CONFIG_HOME: env.opencodeConfigHome,
  // Codex's config folder follows CODEX_HOME: none of the shell's, so the run's home is the one it writes.
  CODEX_HOME: '',
  OPENCODE_CONFIG: '',
  STORAGE: 'local',
  // What agents left running on this machine never shows on a test's page: no process is this old.
  LEFTOVER_HOURS: '1000000',
  // claude is a stand-in that reads the prompt from stdin and answers with a report.
  CLAUDE_BIN: process.execPath,
  CLAUDE_ARGS: JSON.stringify([path.resolve('e2e/fake-claude.mjs')]),
  // codex and opencode stand-ins: they start (for the Connect an agent page's check), and the board writes their setup itself.
  CODEX_BIN: process.execPath,
  CODEX_ARGS: JSON.stringify([path.resolve('e2e/fake-cli.mjs')]),
  OPENCODE_BIN: process.execPath,
  OPENCODE_ARGS: JSON.stringify([path.resolve('e2e/fake-cli.mjs')]),
  // Where the fake logs the `claude mcp` runs of Connect (Automatic mode on the Connect an agent page).
  FAKE_CLAUDE_MCP_LOG: env.fakeClaudeMcpLog,
})

/**
 * The resume stand-in (e2e/resume.spec.ts), for the first board only: a `claude` of e2e/resume-bin first on its PATH and
 * the stand-in's log. Its resume template runs that `claude`; its session records are read from the board's home
 * (HOME, the test's own), not from a Claude config folder of its own (setting one changed the settings page's render).
 * POSIX only (the stand-in is a shell script); the rest of the board's environment is the same as before.
 */
const resumeStubEnv: Record<string, string> =
  process.platform === 'win32'
    ? {}
    : {
        PATH: [env.resumeBin, process.env.PATH ?? ''].join(path.delimiter),
        CLAUDE_STUB_LOG: env.claudeStubLog,
      }

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // CI retries a failing test once: a test that fails, then passes, is reported as flaky in
  // test-results/results.json, and scripts/flake-ledger.mjs reads that (docs/flaky-tests.md).
  retries: process.env.CI ? 1 : 0,
  // On CI, 2 workers, not one per core: with 4 on the hosted runner the boards answered slowly under
  // load, and UI steps that wait 10 s or 30 s missed their budgets on some runs. Locally the suite keeps
  // 4 workers. CI runs the suite in parts, each on a machine of its own (--shard, .github/workflows/ci.yml).
  workers: process.env.CI ? 2 : 4,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }], ['json', { outputFile: 'test-results/results.json' }]],
  globalSetup: './e2e/global-setup.ts',
  globalTeardown: './e2e/global-teardown.ts',
  // Every run the board runs counts against one board-wide preview limit, which some tests change: the
  // tests that start runs or change it (tagged BOARD_RUNS) run one at a time, beside the rest.
  // Quarantined tests (e2e/quarantine.json) run only in the quarantine project, which exists only when
  // E2E_QUARANTINE is set: CI's e2e-quarantine job sets it, so a quarantined test cannot fail `check`.
  projects: [
    { name: 'e2e', grepInvert: [/@board-runs/, quarantineGrep] },
    { name: 'board-runs', grep: /@board-runs/, grepInvert: quarantineGrep, workers: 1 },
    ...(process.env.E2E_QUARANTINE ? [{ name: 'quarantine', grep: quarantineGrep, workers: 1 }] : []),
  ],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: env.baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // Two test-mode boards: the second one has PUBLIC_ORIGIN in its environment (Settings shows it set by env).
  // Both read the fake Tailscale CLI (e2e/fake-tailscale.mjs), never the real one.
  webServer: [
    {
      command: `${build}node .output-e2e/server/index.mjs`,
      url: `${env.baseURL}/api/me`,
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: 'ignore',
      stderr: 'pipe',
      env: {
        ...boardEnv(env.port, env.baseURL, env.dataDir),
        ...tailscaleEnv,
        ...resumeStubEnv,
      },
    },
    {
      command: 'node .output-e2e/server/index.mjs',
      url: `${env.envBaseURL}/api/me`,
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: 'ignore',
      stderr: 'pipe',
      env: {
        ...boardEnv(env.envPort, env.envBaseURL, env.envDataDir),
        PUBLIC_ORIGIN: 'https://envbox.example-tailnet.ts.net',
        ...tailscaleEnv,
      },
    },
  ],
})
