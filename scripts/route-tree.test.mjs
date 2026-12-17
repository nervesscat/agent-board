import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/** The checkout these tests run in. */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** src/routeTree.gen.ts, as a route generator or a build leaves it. */
const ROUTE_TREE = 'src/routeTree.gen.ts'

/**
 * What `vite build` and `vite dev` append to the generated route tree: the start plugin's module
 * registration. It is not what the generator writes, and the file is generated and ignored now, so it
 * never reaches a commit at all.
 */
const BUILD_TAIL = ["declare module '@tanstack/react-start'", 'interface Register']

/** The tail's markers that `text` carries, in BUILD_TAIL's order. */
const tailIn = (text) => BUILD_TAIL.filter((marker) => text.includes(marker))

/** Runs the same `tsr generate` that `pnpm generate-routes` runs, without pnpm's own startup work. */
function generateRoutes() {
  const tsr = path.join(repoRoot, 'node_modules', '@tanstack', 'router-cli', 'bin', 'tsr.cjs')
  const result = spawnSync(process.execPath, [tsr, 'generate'], { cwd: repoRoot, encoding: 'utf8' })
  if (result.status !== 0)
    throw new Error(`tsr generate failed:\n${result.stdout ?? ''}\n${result.stderr ?? ''}`)
}

/** The checkout's git status, as `git status --porcelain` prints it. */
function status() {
  return execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot, encoding: 'utf8' })
}

describe('the generated route tree', () => {
  it('is not tracked, and is ignored', () => {
    let tracked = true
    try {
      execFileSync('git', ['ls-files', '--error-unmatch', ROUTE_TREE], { cwd: repoRoot, stdio: 'pipe' })
    } catch {
      tracked = false
    }
    expect(tracked, `${ROUTE_TREE} is generated; keep it out of git`).toBe(false)
    expect(() => execFileSync('git', ['check-ignore', '-q', ROUTE_TREE], { cwd: repoRoot })).not.toThrow()
  })

  it(
    'is what pnpm generate-routes writes, without a build tail, and leaves git status alone',
    { timeout: 60_000 },
    () => {
      const before = status()
      generateRoutes()
      const text = fs.readFileSync(path.join(repoRoot, ROUTE_TREE), 'utf8')
      expect(tailIn(text)).toEqual([])
      // Ignored, its regeneration never shows as a change.
      expect(status()).toBe(before)
    },
  )
})
