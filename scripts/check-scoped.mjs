#!/usr/bin/env node
// The checks a change needs, against everything it changed since a base commit:
//
//   pnpm check:scoped              # since origin/dev
//   pnpm check:scoped <base>       # a branch or commit
//
// Whole-project typecheck, oxlint on the changed source files, prettier on the changed files it covers
// (`.prettierignore`, drizzle snapshots and lockfiles are left out), and the unit tests related to the
// changed files. Stops at the first failure with its exit code.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** The extensions vitest can relate to the tests that import them. */
const CODE = /\.(?:[cm]?[jt]sx?)$/
/** Paths oxlint is configured to leave alone. */
const LINT_IGNORED = ['src/routeTree.gen.ts', 'src/components/ui/', 'desktop/.stage/', 'desktop/dist/']

function git(args, { allowFail = false } = {}) {
  const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status !== 0 && !allowFail) {
    throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || '').trim()}`)
  }
  return result
}

/** Files changed since the merge-base of `base` and HEAD, plus untracked files, sorted and unique. */
export function changedFiles(base) {
  const mergeBase = git(['merge-base', base, 'HEAD']).stdout.trim()
  if (!mergeBase) throw new Error(`no merge-base between ${base} and HEAD`)
  const changed = git(['diff', '--name-only', '--diff-filter=ACMR', mergeBase])
    .stdout.split('\n')
    .filter(Boolean)
  const untracked = git(['ls-files', '--others', '--exclude-standard']).stdout.split('\n').filter(Boolean)
  return [...new Set([...changed, ...untracked])].sort()
}

/** The changed files oxlint should check: source under src/ or desktop/, not a generated or ignored one. */
export function lintFiles(files) {
  return files.filter(
    (f) =>
      (f.startsWith('src/') || f.startsWith('desktop/')) &&
      CODE.test(f) &&
      !LINT_IGNORED.some((ignored) => (ignored.endsWith('/') ? f.startsWith(ignored) : f === ignored)),
  )
}

/** The patterns in .prettierignore, without comments and blank lines. */
function prettierIgnorePatterns() {
  const text = fs.readFileSync(path.join(repoRoot, '.prettierignore'), 'utf8')
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
}

/** Whether a changed file is one prettier covers: not ignored, not a shell script or data snapshot. */
export function prettierCovers(file) {
  if (file === 'pnpm-lock.yaml' || file.startsWith('drizzle/')) return false
  if (/\.(?:sql|sh)$/.test(file)) return false
  return !prettierIgnorePatterns().some((pattern) => matches(file, pattern))
}

function matches(file, pattern) {
  const glob = pattern.endsWith('/') ? `${pattern}**` : pattern
  if (!/[*?[\]]/.test(glob)) return file === glob || file.startsWith(`${glob}/`)
  return path.matchesGlob(file, glob)
}

/** The changed files vitest can relate to tests: source and tests, not docs, data or config at the root. */
export function unitTestInputs(files) {
  return files.filter(
    (f) => (f.startsWith('src/') || f.startsWith('scripts/') || f.startsWith('desktop/')) && CODE.test(f),
  )
}

/** Runs a node script from this checkout's node_modules, with this process's node. */
function runNode(script, args, cwd = repoRoot) {
  const result = spawnSync(process.execPath, [path.join(repoRoot, 'node_modules', script), ...args], {
    cwd,
    stdio: 'inherit',
  })
  if (result.error) throw result.error
  return result.status ?? 1
}

function step(label, status) {
  if (status === 0) return true
  console.error(`check:scoped: ${label} failed (exit ${status})`)
  return false
}

/** Runs every check; returns the first failing step's exit code, or 0. */
export function main(argv = []) {
  const base = argv[0] ?? 'origin/dev'
  const files = changedFiles(base)
  if (!files.length) {
    console.log(`check:scoped: nothing changed since ${base}`)
    return 0
  }
  console.log(`check:scoped: ${files.length} file(s) changed since ${base}`)

  // The package's typecheck script: the app with tsc --noEmit, then the desktop app's tsconfig.
  const appCheck = runNode('typescript/bin/tsc', ['--noEmit'])
  if (!step('typecheck', appCheck)) return appCheck
  const desktopCheck = runNode('typescript/bin/tsc', ['-p', 'desktop'])
  if (!step('typecheck (desktop)', desktopCheck)) return desktopCheck

  const linted = lintFiles(files)
  if (linted.length) {
    const lint = runNode('oxlint/bin/oxlint', linted)
    if (!step('lint', lint)) return lint
  } else console.log('check:scoped: no changed source files for oxlint')

  const formatted = files.filter(prettierCovers)
  if (formatted.length) {
    const prettier = runNode('prettier/bin/prettier.cjs', [
      '--check',
      '--end-of-line',
      'auto',
      '--ignore-unknown',
      ...formatted,
    ])
    if (!step('prettier', prettier)) return prettier
  } else console.log('check:scoped: no changed files for prettier')

  const inputs = unitTestInputs(files)
  if (inputs.length) {
    const related = runNode('vitest/vitest.mjs', [
      'related',
      ...inputs,
      // One test file at a time: a busy machine makes the suite's own short time-based checks flaky.
      '--maxWorkers=1',
      '--run',
      '--testTimeout=30000',
      '--passWithNoTests',
    ])
    if (!step('related unit tests', related)) return related
  } else console.log('check:scoped: no changed files for vitest')

  console.log(`check:scoped: all checks passed for the ${files.length} changed file(s)`)
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (err) {
    console.error(`check:scoped: ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 2
  }
}
