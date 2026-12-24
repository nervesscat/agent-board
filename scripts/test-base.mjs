#!/usr/bin/env node
// Runs one test file at a base commit, so "pre-existing" can be shown instead of said:
//
//   pnpm test:base <sha> <test> [vitest args...]
//
// The commit is checked out in a temporary detached worktree beside this one, this checkout's
// node_modules is hardlinked into it, the one test runs there, and the worktree is removed again.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** `sha`, the test file and the extra vitest arguments after them. */
export function parseTestBaseArgs(args) {
  const [sha, test, ...extra] = args
  if (!sha || !test) throw new Error('usage: pnpm test:base <sha> <test> [vitest args...]')
  return { sha, test, extra }
}

function git(args, { allowFail = false } = {}) {
  const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status !== 0 && !allowFail)
    throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || '').trim()}`)
  return result
}

/**
 * Runs a command and resolves with how it ended. It waits without blocking the event loop, so a stop signal that
 * arrives meanwhile is handled at once (a synchronous wait would hold it until the command was done).
 */
function runCommand(file, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(file, args, { stdio: 'ignore', ...options })
    child.on('error', (error) => resolve({ status: null, signal: null, error }))
    child.on('exit', (status, signal) => resolve({ status, signal, error: null }))
  })
}

/**
 * This checkout's node_modules, hardlinked into the worktree when the platform's cp can. A cp that a stop signal
 * ended is a stop: nothing is copied then.
 */
async function linkNodeModules(from, to) {
  const copied = await runCommand('cp', ['-al', from, to])
  if (copied.status === 0 || copied.signal) return copied
  fs.rmSync(to, { recursive: true, force: true })
  await fs.promises.cp(from, to, { recursive: true, verbatimSymlinks: true })
  return copied
}

/** Runs the same `tsr generate` that `pnpm generate-routes` runs, in the base worktree. */
function generateRoutes(cwd) {
  const tsr = path.join(repoRoot, 'node_modules', '@tanstack', 'router-cli', 'bin', 'tsr.cjs')
  return runCommand(process.execPath, [tsr, 'generate'], { cwd, stdio: 'inherit' })
}

const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']

/**
 * Runs the test at `sha` and returns its exit code. A stop signal (Ctrl+C, a kill by id) goes on to the test, and
 * the worktree is removed once it has ended, as on every other path.
 */
export async function runTestBase({ sha, test, extra }) {
  const commit = git(['rev-parse', '--verify', `${sha}^{commit}`]).stdout.trim()
  if (git(['diff', '--quiet', commit, 'HEAD', '--', 'pnpm-lock.yaml'], { allowFail: true }).status !== 0)
    console.warn(
      "test:base: pnpm-lock.yaml differs from HEAD; the test runs with this checkout's node_modules",
    )
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-base-'))
  const worktree = path.join(tmp, 'worktree')
  let added = false
  let running = null
  let stopped = null
  // Installed before the worktree is made: a stop must not end this process before the clean-up below runs.
  const stops = STOP_SIGNALS.map((signal) => [
    signal,
    () => {
      stopped ??= signal
      running?.kill(signal)
    },
  ])
  for (const [signal, stop] of stops) process.on(signal, stop)
  // The exit code of a run a stop ended: the signal's, as a shell reports it.
  const endedBy = (signal) => 128 + os.constants.signals[signal]
  try {
    // A stop during the set-up ends it where it is: each step is checked before the next one starts.
    const made = git(['worktree', 'add', '--detach', worktree, commit], { allowFail: true })
    if (made.signal) return endedBy(made.signal)
    if (made.status !== 0) throw new Error(`git worktree add failed: ${(made.stderr || '').trim()}`)
    added = true
    const linked = await linkNodeModules(
      path.join(repoRoot, 'node_modules'),
      path.join(worktree, 'node_modules'),
    )
    if (stopped || linked.signal) return endedBy(stopped ?? linked.signal)
    if (!fs.existsSync(path.join(worktree, 'src', 'routeTree.gen.ts'))) {
      const generated = await generateRoutes(worktree)
      if (stopped || generated.signal) return endedBy(stopped ?? generated.signal)
      if (generated.error) throw generated.error
      if (generated.status !== 0) throw new Error(`tsr generate failed (exit ${generated.status ?? 1})`)
    }
    if (stopped) return endedBy(stopped)
    console.log(`test:base: ${test} at ${commit.slice(0, 12)} (${sha})`)
    return await new Promise((resolve, reject) => {
      running = spawn(
        process.execPath,
        [
          path.join(worktree, 'node_modules', 'vitest', 'vitest.mjs'),
          'run',
          test,
          '--testTimeout=30000',
          ...extra,
        ],
        { cwd: worktree, stdio: 'inherit' },
      )
      running.on('error', reject)
      running.on('exit', (code, signal) =>
        resolve(code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1)),
      )
    })
  } finally {
    for (const [signal, stop] of stops) process.off(signal, stop)
    if (added) git(['worktree', 'remove', '--force', worktree], { allowFail: true })
    fs.rmSync(tmp, { recursive: true, force: true })
    git(['worktree', 'prune'], { allowFail: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await runTestBase(parseTestBaseArgs(process.argv.slice(2)))
  } catch (err) {
    console.error(`test:base: ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 2
  }
}
