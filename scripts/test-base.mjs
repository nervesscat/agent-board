#!/usr/bin/env node
// Runs one test file at a base commit, so "pre-existing" can be shown instead of said:
//
//   pnpm test:base <sha> <test> [vitest args...]
//
// The commit is checked out in a temporary detached worktree beside this one, this checkout's
// node_modules is hardlinked into it, the one test runs there, and the worktree is removed again.

import { spawnSync } from 'node:child_process'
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

/** This checkout's node_modules, hardlinked into the worktree when the platform's cp can. */
function linkNodeModules(from, to) {
  const copied = spawnSync('cp', ['-al', from, to], { stdio: 'ignore' })
  if (copied.status === 0) return
  fs.rmSync(to, { recursive: true, force: true })
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true })
}

/** Runs the same `tsr generate` that `pnpm generate-routes` runs, in the base worktree. */
function generateRoutes(cwd) {
  const tsr = path.join(repoRoot, 'node_modules', '@tanstack', 'router-cli', 'bin', 'tsr.cjs')
  const result = spawnSync(process.execPath, [tsr, 'generate'], { cwd, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`tsr generate failed (exit ${result.status ?? 1})`)
}

/** Runs the test at `sha` and returns its exit code. */
export function runTestBase({ sha, test, extra }) {
  const commit = git(['rev-parse', '--verify', `${sha}^{commit}`]).stdout.trim()
  if (git(['diff', '--quiet', commit, 'HEAD', '--', 'pnpm-lock.yaml'], { allowFail: true }).status !== 0)
    console.warn(
      "test:base: pnpm-lock.yaml differs from HEAD; the test runs with this checkout's node_modules",
    )
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-base-'))
  const worktree = path.join(tmp, 'worktree')
  let added = false
  try {
    git(['worktree', 'add', '--detach', worktree, commit])
    added = true
    linkNodeModules(path.join(repoRoot, 'node_modules'), path.join(worktree, 'node_modules'))
    if (!fs.existsSync(path.join(worktree, 'src', 'routeTree.gen.ts'))) generateRoutes(worktree)
    console.log(`test:base: ${test} at ${commit.slice(0, 12)} (${sha})`)
    const result = spawnSync(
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
    if (result.error) throw result.error
    return result.status ?? 1
  } finally {
    if (added) git(['worktree', 'remove', '--force', worktree], { allowFail: true })
    fs.rmSync(tmp, { recursive: true, force: true })
    git(['worktree', 'prune'], { allowFail: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = runTestBase(parseTestBaseArgs(process.argv.slice(2)))
  } catch (err) {
    console.error(`test:base: ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 2
  }
}
