import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Where this e2e run's board lives. Worked out once, in the runner, and handed to the workers (and to
 * a second load of the config) through the environment: a loopback port above 47140 that nothing
 * holds, and a throwaway folder for the board's data and the git repo it reads.
 */
export function e2eEnv() {
  process.env.E2E_PORT ||= freePort()
  if (!process.env.E2E_ENV_PORT) {
    let other = freePort()
    while (other === process.env.E2E_PORT) other = freePort()
    process.env.E2E_ENV_PORT = other
  }
  process.env.E2E_ROOT ||= fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-e2e-'))
  const root = process.env.E2E_ROOT
  /** The board's home: its own folder, so a skill installed under it never reaches the real home. */
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  return {
    port: Number(process.env.E2E_PORT),
    baseURL: `http://127.0.0.1:${process.env.E2E_PORT}`,
    root,
    dataDir: path.join(root, 'data'),
    repoPath: path.join(root, 'repo'),
    /** The repo's origin: a bare repo, so branches can be pushed or not. */
    originPath: path.join(root, 'origin.git'),
    seedFile: path.join(root, 'seed.json'),
    /** The board's home (HOME, USERPROFILE): the board skill installs under it, never under the real one. */
    home,
    /** The board's user-wide .claude folder (CLAUDE_HOME): never the real ~/.claude. Not there at first. */
    claudeHome: path.join(root, 'claude-home', '.claude'),
    /** The opencode global config folder (XDG_CONFIG_HOME): this run's own, never the machine's. */
    opencodeConfigHome: path.join(root, 'home', '.config'),
    opencodeConfigDir: path.join(root, 'home', '.config', 'opencode'),
    /** A second board, its PUBLIC_ORIGIN set in the environment (the Settings state "set by env"). */
    envPort: Number(process.env.E2E_ENV_PORT),
    envBaseURL: `http://127.0.0.1:${process.env.E2E_ENV_PORT}`,
    envDataDir: path.join(root, 'env-data'),
    /** The resume stand-in's log of its arguments and prompt (CLAUDE_STUB_LOG), written by e2e/resume-bin/claude. */
    claudeStubLog: path.join(root, 'claude-stub.log'),
    /** Each `claude mcp` run the first board's fake claude answers (FAKE_CLAUDE_MCP_LOG), one JSON line each. */
    fakeClaudeMcpLog: path.join(root, 'fake-claude-mcp.log'),
    /** The folder with the resume stand-in, first on the first board's PATH (POSIX only). */
    resumeBin: path.resolve('e2e/resume-bin'),
    /** The Tailscale CLI the boards read: a link named tailscale.mjs to e2e/fake-tailscale.mjs (absent: not installed). */
    tailscaleBin: path.join(root, 'tailscale', 'tailscale.mjs'),
    /** The fake's answers, written by the tests (tailnet-entrance.spec.ts). */
    tailscaleState: path.join(root, 'tailscale', 'state.json'),
  }
}

/**
 * The file that ends a never-ending build of a test's worktree (`buildingWorktree` in previews.spec.ts)
 * once it is written there; the teardown writes it in every worktree of the run.
 */
export const END_BUILD = 'end-build'

/** The human the browser is (no X-Test-Actor header) and the API calls name. */
export const HUMAN = 'enrique'
export const AGENT = 'claude'

// Synchronous, since the config is: a child process tries each port in turn and prints the first free one.
function freePort(): string {
  const probe = `
    const net = require('node:net')
    const tryPort = (p) => {
      if (p > 47199) process.exit(1)
      const s = net.createServer()
      s.once('error', () => tryPort(p + 1))
      s.listen(p, '127.0.0.1', () => s.close(() => console.log(p)))
    }
    tryPort(47141 + Math.floor(Math.random() * 40))`
  const out = spawnSync(process.execPath, ['-e', probe], { encoding: 'utf8' })
  const port = out.stdout.trim()
  if (out.status !== 0 || !port) throw new Error('no free port between 47141 and 47199 for the e2e board')
  return port
}

/** Runs git in the run's repo (as a fixed author), and answers what it printed. */
export function git(...args: string[]): string {
  return gitWith('', args)
}

function gitWith(input: string, args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], {
    cwd: e2eEnv().repoPath,
    encoding: 'utf8',
    input,
  })
}

/**
 * A commit on top of `parent` whose tree is one file, made without touching the repo's working tree
 * (tests run side by side in it); answers its sha.
 */
export function commitFile(parent: string, file: string, content: string, message: string): string {
  const blob = gitWith(content, ['hash-object', '-w', '--stdin']).trim()
  const tree = gitWith(`100644 blob ${blob}\t${file}\n`, ['mktree']).trim()
  return git('commit-tree', tree, '-p', parent, '-m', message).trim()
}

/**
 * A commit on top of `parents` (none for a root) whose tree is exactly `files`, made without touching
 * the repo's working tree; answers its sha. Two commits with the same added files over parents with the
 * same other files carry the same change, whatever their parents are: a copy of one another.
 */
export function commitFiles(parents: string[], files: Record<string, string>, message: string): string {
  const entries = Object.entries(files).map(([file, content]) => {
    const blob = gitWith(content, ['hash-object', '-w', '--stdin']).trim()
    return `100644 blob ${blob}\t${file}\n`
  })
  const tree = gitWith(entries.join(''), ['mktree']).trim()
  return git('commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', message).trim()
}
