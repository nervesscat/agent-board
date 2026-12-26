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
// Before `push` opens the database.
process.env.DATA_DIR = path.join(tmp, 'data')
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

/** The processes started while `work` runs, but for the background fetch of origin, which comes when it comes. */
async function spawned<T>(work: () => Promise<T>): Promise<{ value: T; count: number }> {
  const spawn = processes.spawn
  let count = 0
  processes.spawn = function (this: ChildProcess, options) {
    if (!(options as { args: string[] }).args.includes('fetch')) count++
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

/** A repo without origin: `history` commits on main (a merge every tenth) and `n` branches with one of their own. */
function neverPushed(name: string, history: number, n: number) {
  const dir = path.join(tmp, name)
  execFileSync('git', ['init', '-q', '-b', 'main', dir])
  const lines: string[] = []
  const add = (ref: string, from: string, merge = '') =>
    lines.push(
      `commit ${ref}`,
      `mark :${++mark}`,
      `committer t <t@t> ${clock + mark} +0000`,
      'data 1',
      'x',
      from,
      merge,
    )
  let mark = 0
  for (let i = 0; i < history; i++)
    add('refs/heads/main', mark ? `from :${mark}` : '', i % 10 === 9 ? `merge :${mark - 5}` : '')
  const top = mark
  for (let i = 0; i < n; i++) add(`refs/heads/b${i}`, `from :${top - i}`)
  execFileSync('git', ['fast-import', '--quiet'], {
    cwd: dir,
    input: lines.filter(Boolean).join('\n') + '\n',
  })
  // The next repo's commits are others: a count is kept by the commit's id.
  clock += mark
  return dir
}
const names = (n: number) => Array.from({ length: n }, (_, i) => `b${i}`)

describe('odd repos', () => {
  it('keeps a branch name git cannot have from shifting the dates of the others', async () => {
    for (const odd of ['own\n', '\nown', 'a\0b']) {
      const names = [odd, 'merged', 'own', 'orphan']
      const dates = await git.lastCommitDates(repo, names)
      expect(names.map((b) => dates.get(b) ?? null)).toEqual([
        null,
        ...(await Promise.all(names.slice(1).map((b) => git.lastCommitAt(repo, b)))),
      ])
    }
  })

  it('asks as little about many branches as about a few when a long history is not on origin', async () => {
    const { pushStates } = await import('./push')
    const costs = []
    for (const n of [8, 60]) {
      const dir = neverPushed(`long-${n}`, 3000, n)
      const { value, count } = await spawned(() => pushStates(dir, names(n)))
      costs.push(count)
      const last = value.get(`b${n - 1}`)!
      expect(last).toMatchObject({ state: 'local-only', ahead: await git.notOnOrigin(dir, `b${n - 1}`) })
      expect(last.ahead).toBeGreaterThan(2900)
    }
    expect(costs[1]).toBe(costs[0])
  })

  it('says nothing of branches whose commit is missing, and asks no more for the others', async () => {
    const { pushStates } = await import('./push')
    const costs = []
    for (const n of [8, 40]) {
      const dir = neverPushed(`damaged-${n}`, 100, n)
      const lost = names(n).filter((_, i) => i % 4 === 0)
      for (const [i, b] of lost.entries())
        fs.writeFileSync(path.join(dir, '.git', 'refs', 'heads', b), `${String(i + 1).padStart(40, '1')}\n`)
      const first = await spawned(() => pushStates(dir, names(n)))
      const again = await spawned(() => pushStates(dir, names(n)))
      costs.push([first.count, again.count])
      for (const { value } of [first, again])
        for (const b of names(n)) {
          if (lost.includes(b)) expect(value.get(b)).toMatchObject({ state: 'none', unknown: true })
          else
            expect(value.get(b)).toMatchObject({ ahead: await git.notOnOrigin(dir, b), state: 'local-only' })
        }
    }
    expect(costs[1]).toEqual(costs[0])
  })
})

describe('a damaged checkout', () => {
  /** A repo with branches c0 to c5, each a commit of its own on main, and what damages the commit at a ref's tip. */
  function sixBranches(name: string) {
    const dir = path.join(tmp, name)
    const at = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: dir,
        env: { ...process.env, GIT_COMMITTER_DATE: `${clock++} +0200`, GIT_AUTHOR_DATE: `${clock} +0200` },
      })
        .toString()
        .trim()
    fs.mkdirSync(dir)
    at('init', '-q', '-b', 'main')
    const save = (message: string) =>
      at('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', message)
    save('main')
    for (let i = 0; i < 6; i++) {
      at('checkout', '-q', '-b', `c${i}`, 'main')
      save(`c${i}`)
    }
    at('checkout', '-q', 'main')
    const damage = (ref: string, how: 'zeroed' | 'cut early' | 'cut late') => {
      const sha = at('rev-parse', ref)
      const file = path.join(dir, '.git', 'objects', sha.slice(0, 2), sha.slice(2))
      const bytes = fs.readFileSync(file)
      fs.chmodSync(file, 0o644)
      fs.writeFileSync(
        file,
        how === 'zeroed'
          ? Buffer.alloc(bytes.length)
          : bytes.subarray(0, how === 'cut early' ? 12 : bytes.length - 6),
      )
    }
    return { dir, at, damage }
  }
  const six = Array.from({ length: 6 }, (_, i) => `c${i}`)

  it.each([
    ['zeroed', ['c0']],
    ['zeroed', ['c3']],
    ['zeroed', ['c5']],
    ['cut early', ['c2']],
    ['cut late', ['c2']],
    ['cut late', ['c1', 'c2', 'c5']],
  ] as const)('a commit %s costs only its own branch its date: %j', async (how, bad) => {
    const { dir, damage } = sixBranches(`corrupt-${how.replace(' ', '-')}-${bad.join('')}`)
    for (const b of bad) damage(b, how)
    const { value: dates, count } = await spawned(() => git.lastCommitDates(dir, six))
    for (const b of six) expect(dates.get(b) ?? null).toBe(await git.lastCommitAt(dir, b))
    expect([...dates.keys()]).toEqual(six.filter((b) => !(bad as readonly string[]).includes(b)))
    expect(count).toBeLessThanOrEqual(1 + bad.length)
  })

  it('dates a branch from origin when only its local commit is corrupt', async () => {
    const { dir, at, damage } = sixBranches('corrupt-local')
    at('update-ref', 'refs/remotes/origin/c3', 'c1')
    damage('c3', 'zeroed')
    const dates = await git.lastCommitDates(dir, six)
    expect(dates.get('c3')).toBe(dates.get('c1'))
    expect(dates.get('c3')).toBe(await git.lastCommitAt(dir, 'c3'))
  })

  it('answers nothing where git cannot read at all', async () => {
    const dir = path.join(tmp, 'no-repo')
    fs.mkdirSync(dir)
    await expect(git.lastCommitDates(dir, six)).rejects.toThrow()
  })

  it('asks no more for many branches than for a few when a branch of origin is broken', async () => {
    const { pushStates } = await import('./push')
    const costs = []
    for (const n of [8, 40]) {
      const dir = neverPushed(`broken-origin-${n}`, 100, n)
      const ref = path.join(dir, '.git', 'refs', 'remotes', 'origin', 'x')
      fs.mkdirSync(path.dirname(ref), { recursive: true })
      fs.writeFileSync(ref, `${'1'.repeat(40)}\n`)
      const first = await spawned(() => pushStates(dir, names(n)))
      const again = await spawned(() => pushStates(dir, names(n)))
      costs.push([first.count, again.count])
      for (const { value } of [first, again])
        for (const b of names(n)) expect(value.get(b)).toMatchObject({ state: 'none', unknown: true })
      // Nothing of it is kept: repaired, each branch has its count again.
      fs.rmSync(ref)
      const { value } = await spawned(() => pushStates(dir, names(n)))
      for (const b of names(n))
        expect(value.get(b)).toMatchObject({ state: 'local-only', ahead: await git.notOnOrigin(dir, b) })
    }
    expect(costs[1]).toEqual(costs[0])
  })

  it('shares one read between calls that overlap', async () => {
    const { pushStates } = await import('./push')
    const costs = []
    for (const callers of [1, 5]) {
      const dir = neverPushed(`shared-${callers}`, 50, 40)
      const { value, count } = await spawned(() =>
        Promise.all(Array.from({ length: callers }, () => pushStates(dir, names(40)))),
      )
      costs.push(count)
      for (const states of value) expect(states).toEqual(value[0])
      expect(value[0]!.get('b0')).toMatchObject({
        state: 'local-only',
        ahead: await git.notOnOrigin(dir, 'b0'),
      })
    }
    expect(costs[1]).toBe(costs[0])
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
