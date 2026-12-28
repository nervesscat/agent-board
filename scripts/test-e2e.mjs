#!/usr/bin/env node
// Runs Playwright with the files and options given to `pnpm test:e2e`, including the leading `--` that
// pnpm forwards for `pnpm test:e2e -- <files>`. Playwright reads that `--` as a file and, finding no
// such test, runs the whole suite: drop it here and pass everything else through unchanged.

import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** The arguments after `test:e2e`, without the `--` separators pnpm may leave in front. */
export function normalizeE2eArgs(args) {
  let start = 0
  while (start < args.length && args[start] === '--') start++
  return args.slice(start)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cli = path.join(repoRoot, 'node_modules', '@playwright', 'test', 'cli.js')
  const result = spawnSync(process.execPath, [cli, 'test', ...normalizeE2eArgs(process.argv.slice(2))], {
    cwd: repoRoot,
    stdio: 'inherit',
  })
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
}
