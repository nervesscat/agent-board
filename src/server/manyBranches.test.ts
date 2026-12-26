import { ChildProcess, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import * as git from './git'

/**
 * What the board asks git about many branches at once, on a real repo: the same answers as asking about
 * each branch alone, from a number of processes that does not grow with the branches.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-many-branches-'))
const repo = path.join(tmp, 'repo')
const run = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_COMMITTER_DATE: `${(clock += 60)} +0530` },
  }).trim()
let clock = 1_790_000_000
const commit = (message: string) => run('commit', '-q', '--allow-empty', '-m', message)
/** A branch from `from` with `n` commits of its own. */
function branch(name: string, from: string, n = 1) {
  run('checkout', '-q', '-b', name, from)
  for (let i = 0; i < n; i++) commit(`${name} ${i}`)
}

/** What every way to start a process ends in; its types leave it out. */
const processes = ChildProcess.prototype as unknown as { spawn: (options: unknown) => boolean }

const BRANCHES = ['merged', 'forwarded', 'fresh', 'old', 'own', 'stacked', 'orphan', 'both']
const sha = (ref: string) => run('rev-parse', ref)

/** The processes started while `work` runs. */
async function spawned<T>(work: () => Promise<T>): Promise<{ value: T; count: number }> {
  const spawn = processes.spawn
  let count = 0
  processes.spawn = function (this: ChildProcess, options) {
    count++
    return spawn.call(this, options)
  }
  try {
    return { value: await work(), count }
  } finally {
    processes.spawn = spawn
  }
}

beforeAll(() => {
  fs.mkdirSync(repo)
  execFileSync('git', ['init', '-q', '--bare', path.join(tmp, 'origin.git')])
  run('init', '-q', '-b', 'main')
  run('config', 'user.email', 't@t')
  run('config', 'user.name', 'Ünï <t> 1 +0000')
  run('remote', 'add', 'origin', path.join(tmp, 'origin.git'))
  commit('base')
  // Cut from the base and never committed to, then left behind by it.
  run('branch', 'old')
  branch('merged', 'main', 2)
  run('checkout', '-q', 'main')
  run('merge', '-q', '--no-ff', '-m', 'Merge merged', 'merged')
  branch('forwarded', 'main', 2)
  run('checkout', '-q', 'main')
  run('merge', '-q', '--ff-only', 'forwarded')
  commit('after')
  run('branch', 'fresh')
  branch('own', 'main', 3)
  branch('stacked', 'own', 2)
  run('checkout', '-q', '--orphan', 'orphan')
  commit('unrelated')
  commit('committer Fake <f@f> 1 +0000\n\ncommitter Fake <f@f> 2 +0000')
  branch('both', 'main', 1)
  run('push', '-q', 'origin', 'main', 'both')
  // Its local copy goes on: the local one is the one that counts.
  commit('both, not pushed')
  // Only origin has it, as after a cleanup.
  branch('gone-here', 'main', 1)
  run('push', '-q', 'origin', 'gone-here')
  run('checkout', '-q', 'main')
  run('branch', '-q', '-D', 'gone-here')
}, 60_000)
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('many branches from one read of git', () => {
  it('counts the commits on no origin branch as each branch alone does', async () => {
    const shas = BRANCHES.map(sha)
    const { value, count } = await spawned(() => git.notOnOriginOf(repo, shas))
    expect(count).toBe(1)
    const alone = await Promise.all(shas.map((s) => git.notOnOrigin(repo, s)))
    expect(shas.map((s) => value.get(s))).toEqual(alone)
    // The repo has every case: all on origin, commits of its own, stacked ones, no history in common.
    expect(alone).toEqual([0, 0, 0, 0, 3, 5, 2, 1])
  })

  it('tells what was merged into a base as each branch alone does', async () => {
    const shas = BRANCHES.map(sha)
    const { value, count } = await spawned(() => git.mergedIntoOf(repo, shas, sha('main')))
    expect(count).toBe(2)
    const alone = await Promise.all(shas.map((s) => git.mergedInto(repo, s, 'main')))
    expect(shas.map((s) => value.get(s))).toEqual(alone)
    // A fast-forward and a branch without commits sit on the base's own line: not merged into it.
    expect(alone).toEqual([true, false, false, false, false, false, false, false])
  })

  it('dates the last commits as each branch alone does, local first, else origin', async () => {
    const names = [...BRANCHES, 'gone-here', 'never-was']
    const { value, count } = await spawned(() => git.lastCommitDates(repo, names))
    expect(count).toBe(1)
    const alone = await Promise.all(names.map((b) => git.lastCommitAt(repo, b)))
    expect(names.map((b) => value.get(b) ?? null)).toEqual(alone)
    expect(alone.at(-1)).toBeNull()
    expect(alone.slice(0, -1).every(Boolean)).toBe(true)
  })

  it('leaves out only the branch git cannot read', async () => {
    const broken = path.join(repo, '.git', 'refs', 'heads', 'broken')
    fs.writeFileSync(broken, `${'1'.repeat(40)}\n`)
    try {
      const dates = await git.lastCommitDates(repo, ['broken', 'own'])
      expect([...dates.keys()]).toEqual(['own'])
      expect(await git.lastCommitAt(repo, 'broken')).toBeNull()
    } finally {
      fs.rmSync(broken)
    }
  })
})

describe('a burst of git reads', () => {
  it('starts at most one process per turn of the event loop, and a few at a time', async () => {
    const spawn = processes.spawn
    let turn = 0
    let counting = true
    const tick = () => void (turn++, counting && setImmediate(tick))
    setImmediate(tick)
    const turns: number[] = []
    let running = 0
    let most = 0
    processes.spawn = function (this: ChildProcess, options) {
      turns.push(turn)
      most = Math.max(most, ++running)
      this.once('exit', () => running--)
      return spawn.call(this, options)
    }
    try {
      await Promise.all(Array.from({ length: 40 }, () => git.headSha(repo)))
    } finally {
      processes.spawn = spawn
      counting = false
    }
    expect(turns).toHaveLength(40)
    expect(new Set(turns).size).toBe(40)
    expect(most).toBeLessThanOrEqual(6)
  })

  it('lets a read asked later go before the rest of a big batch', async () => {
    let done = 0
    const batch = Array.from({ length: 60 }, () => git.headSha(repo).then(() => done++))
    // The batch is under way when the other one asks.
    await Promise.race(batch)
    await git.headSha(repo)
    expect(done).toBeLessThan(30)
    await Promise.all(batch)
    expect(done).toBe(60)
  })
})
