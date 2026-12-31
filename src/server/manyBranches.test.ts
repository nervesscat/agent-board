import { ChildProcess, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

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

  it('counts how far pairs of commits are apart as each pair alone does', async () => {
    const tips = [
      ...BRANCHES,
      'main',
      'main~1',
      'main~3',
      'merged~1',
      'own~2',
      'stacked~1',
      'origin/both',
    ].map(sha)
    const pairs = tips.flatMap((a) => tips.filter((b) => b !== a).map((b): [string, string] => [a, b]))
    const { value, count } = await spawned(() => git.aheadBehindOf(repo, pairs))
    // The history they share, and the rest: with an unrelated branch among them they share none.
    expect(count).toBe(2)
    const related = pairs.filter((pair) => !pair.includes(sha('orphan')))
    const near = await git.aheadBehindOf(repo, related)
    for (const [a, b] of pairs) {
      const alone = await git.aheadBehind(repo, a, b)
      expect(value.get(`${a}...${b}`)).toEqual(alone)
      if (near.has(`${a}...${b}`)) expect(near.get(`${a}...${b}`)).toEqual(alone)
    }
    expect(near.size).toBeGreaterThan(50)
  })

  it('asks as little about many branches that differ from origin as about a few, and shares the read', async () => {
    const push = await import('./push')
    const { pushStates } = push
    const costs = []
    for (const [n, callers] of [
      [8, 1],
      [40, 1],
      [40, 5],
    ] as const) {
      const dir = path.join(tmp, `differs-${n}-${callers}`)
      execFileSync('git', ['clone', '-q', path.join(tmp, 'origin.git'), dir])
      // A fetch would drop the branches made up below: origin cannot be reached.
      execFileSync('git', ['remote', 'set-url', 'origin', path.join(tmp, 'away.git')], { cwd: dir })
      const tree = sha('main^{tree}')
      const lines = Array.from({ length: n }, (_, i) => {
        // Ahead, behind or both, by a few commits.
        const made = (from: string, count: number, of: string) => {
          for (let k = 0; k < count; k++)
            from = execFileSync(
              'git',
              [
                '-c',
                'user.name=t',
                '-c',
                'user.email=t@t',
                'commit-tree',
                tree,
                '-p',
                from,
                '-m',
                // Commits of this clone alone: made in the same second as another's they would be the same
                // commits, and the counts kept for those would answer without a read.
                `${of} ${k} of ${n} for ${callers}`,
              ],
              { cwd: dir, encoding: 'utf8' },
            ).trim()
          return from
        }
        const from = sha('origin/main')
        return [
          `create refs/heads/d${i} ${made(from, i % 3 === 1 ? 0 : 1 + (i % 4), `here ${i}`)}`,
          `create refs/remotes/origin/d${i} ${made(from, i % 3 === 0 ? 0 : 1 + (i % 2), `there ${i}`)}`,
        ].join('\n')
      })
      execFileSync('git', ['update-ref', '--stdin'], { cwd: dir, input: `${lines.join('\n')}\n` })
      const branches = Array.from({ length: n }, (_, i) => `d${i}`)
      const { value, count } = await spawned(() =>
        Promise.all(Array.from({ length: callers }, () => pushStates(dir, branches))),
      )
      costs.push(count)
      for (const b of branches) {
        const [ahead, behind] = await git.aheadBehind(dir, `refs/heads/${b}`, `refs/remotes/origin/${b}`)
        for (const states of value)
          expect(states.get(b)).toMatchObject({ state: ahead ? 'ahead' : 'pushed', ahead, behind })
      }
      // Kept: the next call only lists the branches again.
      push.dropListings(dir)
      expect((await spawned(() => pushStates(dir, branches))).count).toBe(1)
    }
    expect(costs[1]).toBe(costs[0])
    expect(costs[2]).toBe(costs[0])
  }, 60_000)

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

/**
 * Where the one read fails, the answers are those of asking about each branch alone, whatever the damage:
 * the bad branch is not known, the others are.
 */
describe('the counts kept', () => {
  /** A repo whose branches, by full ref name, each hold one commit of their own. */
  function lone(name: string, refs: string[]) {
    const dir = path.join(tmp, name)
    execFileSync('git', ['init', '-q', '-b', 'main', dir])
    const lines = refs.map(
      (ref, i) => `commit ${ref}\ncommitter t <t@t> ${clock + i} +0000\ndata ${name} ${i}`,
    )
    execFileSync('git', ['fast-import', '--quiet'], {
      cwd: dir,
      input: lines.map((l) => l.replace(/data (.*)$/, (_, m: string) => `data ${m.length}\n${m}\n`)).join(''),
    })
    return dir
  }

  it('are not all dropped at their limit: a read of many branches under way there is still shared', async () => {
    const costs = []
    for (const kept of [0, 4970]) {
      // A module of its own, so nothing but what is asked here is kept.
      vi.resetModules()
      const { pushStates } = await import('./push')
      const names = (of: string, n: number) => Array.from({ length: n }, (_, i) => `${of}${i}`)
      const full = names('full', kept)
      if (kept)
        await pushStates(
          lone(
            'kept',
            full.map((b) => `refs/heads/${b}`),
          ),
          full,
        )
      const branches = [...names('differs', 40), ...names('here', 40)]
      const dir = lone(`limit-${kept}`, [
        ...branches.map((b) => `refs/heads/${b}`),
        ...names('differs', 40).map((b) => `refs/remotes/origin/${b}`),
      ])
      const { value, count } = await spawned(() => pushStates(dir, branches))
      costs.push(count)
      for (const b of branches)
        expect(value.get(b)).toMatchObject(
          b.startsWith('here') ? { state: 'local-only', ahead: 1 } : { state: 'ahead', ahead: 1, behind: 1 },
        )
    }
    expect(costs[1]).toBe(costs[0])
  })

  it('at their limit lose what is no longer asked for, not the branches every read still asks for', async () => {
    const costs = []
    for (const n of [8, 40]) {
      vi.resetModules()
      const { dropListings, pushStates } = await import('./push')
      const live = Array.from({ length: n }, (_, i) => `live${i}`)
      const dir = lone(
        `live-${n}`,
        live.map((b) => `refs/heads/${b}`),
      )
      const old = Array.from({ length: 5001 - n }, (_, i) => `old${i}`)
      await pushStates(dir, live)
      await pushStates(
        lone(
          `old-${n}`,
          old.map((b) => `refs/heads/${b}`),
        ),
        old,
      )
      const passes = []
      for (const pass of [0, 1, 2, 3]) {
        // The last branch gets a commit: its new count needs a place, and the first branch's is the oldest.
        if (pass === 1) {
          const last = live.at(-1)!
          const own = ['-c', 'user.name=t', '-c', 'user.email=t@t']
          const more = [...own, 'commit-tree', '-m', 'more', '-p', last, `${last}^{tree}`]
          const sha = execFileSync('git', more, { cwd: dir }).toString().trim()
          execFileSync('git', ['update-ref', `refs/heads/${last}`, sha], { cwd: dir })
        }
        dropListings(dir)
        passes.push((await spawned(() => pushStates(dir, live))).count)
      }
      costs.push(passes)
    }
    expect(costs[1]).toEqual(costs[0])
  })
})

describe('a damaged checkout', () => {
  const NAMES = ['one', 'two', 'three', 'forked', 'landed', 'origin-too', 'origin-only']

  /**
   * A repo with an origin main, branches of their own commits off it, one merged into it, one that origin
   * has at another commit and one only origin has; and what does the damage.
   */
  function damageable(name: string) {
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
    at('config', 'user.name', 't')
    at('config', 'user.email', 't@t')
    const save = (message: string) => at('commit', '-q', '--allow-empty', '-m', message)
    const cut = (b: string, from: string, n: number) => {
      at('checkout', '-q', '-b', b, from)
      for (let i = 0; i < n; i++) save(`${b} ${i}`)
    }
    save('root')
    save('main')
    cut('landed', 'main', 2)
    at('checkout', '-q', 'main')
    at('merge', '-q', '--no-ff', '-m', 'Merge landed', 'landed')
    cut('one', 'main', 1)
    cut('two', 'main', 2)
    cut('three', 'main', 3)
    cut('forked', 'three', 1)
    at('merge', '-q', '--no-ff', '-m', 'Merge two', 'two')
    cut('origin-too', 'main', 1)
    at('update-ref', 'refs/remotes/origin/origin-too', 'origin-too')
    save('origin-too, not pushed')
    cut('origin-only', 'main', 1)
    at('update-ref', 'refs/remotes/origin/origin-only', 'origin-only')
    at('checkout', '-q', 'main')
    at('branch', '-q', '-D', 'origin-only')
    at('update-ref', 'refs/remotes/origin/main', 'main')
    const object = (rev: string) => {
      const sha = at('rev-parse', rev)
      return path.join(dir, '.git', 'objects', sha.slice(0, 2), sha.slice(2))
    }
    return {
      lose: (rev: string) => fs.rmSync(object(rev), { force: true }),
      spoil: (rev: string, how: 'zeroed' | 'cut early' | 'cut late') => {
        const file = object(rev)
        const bytes = fs.readFileSync(file)
        fs.chmodSync(file, 0o644)
        fs.writeFileSync(
          file,
          how === 'zeroed'
            ? Buffer.alloc(bytes.length)
            : bytes.subarray(0, how === 'cut early' ? 12 : bytes.length - 6),
        )
      },
      point: (ref: string, sha: string) => fs.writeFileSync(path.join(dir, '.git', ref), `${sha}\n`),
      /** The branch's last commit made again with another date, as another tool might have written it. */
      redate: (b: string, when: string) => {
        const text = at('cat-file', 'commit', b).replace(/^(committer .*>) .*$/m, `$1 ${when}`)
        const sha = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin', '--literally'], {
          cwd: dir,
          input: `${text}\n`,
        })
        at('update-ref', `refs/heads/${b}`, sha.toString().trim())
      },
      dir,
    }
  }
  type Damageable = ReturnType<typeof damageable>

  /** What the push state of a branch origin lacks is, from git asked about it alone. */
  async function pushAlone(dir: string, branch: string) {
    const sha = fs.readFileSync(path.join(dir, '.git', 'refs', 'heads', branch), 'utf8').trim()
    try {
      const ahead = await git.notOnOrigin(dir, sha)
      return !ahead && (await git.mergedInto(dir, sha, 'refs/remotes/origin/main'))
        ? { state: 'merged', ahead }
        : { state: 'local-only', ahead }
    } catch {
      return { state: 'none', unknown: true }
    }
  }

  const cases: [string, (r: Damageable) => void][] = [
    ['nothing', () => {}],
    ['a missing tip', (r) => r.lose('one')],
    ['a branch at a commit that never was', (r) => r.point('refs/heads/one', '1'.repeat(40))],
    ['a zeroed tip', (r) => r.spoil('two', 'zeroed')],
    ['a tip cut early', (r) => r.spoil('one', 'cut early')],
    ['a tip cut late', (r) => r.spoil('one', 'cut late')],
    ['a missing parent', (r) => r.lose('three~1')],
    ['a zeroed parent', (r) => r.spoil('three~1', 'zeroed')],
    ['a missing second parent', (r) => r.lose('forked^2')],
    ['a missing root', (r) => r.lose('main~2')],
    ['a merged branch with a missing commit', (r) => r.lose('landed~1')],
    ['a broken branch of origin', (r) => r.point('refs/remotes/origin/x', '1'.repeat(40))],
    ['a corrupt branch of origin', (r) => r.spoil('refs/remotes/origin/origin-only', 'zeroed')],
    ['a local tip missing that origin has older', (r) => r.lose('origin-too')],
    ['a missing tip and a missing parent on origin', (r) => (r.lose('one'), r.lose('origin-too~2'))],
    ['two corrupt tips', (r) => (r.spoil('one', 'zeroed'), r.spoil('forked', 'cut late'))],
    ['a time in microseconds', (r) => r.redate('one', '1790000000000000 +0000')],
    ['a time in milliseconds', (r) => r.redate('one', '1790000000000 +0000')],
    ['a time before 1970', (r) => r.redate('one', '-5 +0000')],
    ['midnight of 1970 west of UTC', (r) => r.redate('one', '0 -0500')],
    ['an hour past it, west of UTC', (r) => r.redate('one', '3600 -0500')],
    ['midnight of 1970 in UTC', (r) => r.redate('one', '0 +0000')],
    ['a date of 1973', (r) => r.redate('one', '100000000 -0500')],
    ['an impossible time zone', (r) => r.redate('origin-too', '1790000000 +9960')],
  ]
  it.each(cases)('with %s, answers as each branch alone does', async (what, damage) => {
    const { pushStates } = await import('./push')
    const r = damageable(`damage ${what}`)
    damage(r)
    const dates = await git.lastCommitDates(r.dir, NAMES)
    const alone = await Promise.all(NAMES.map((b) => git.lastCommitAt(r.dir, b).catch(() => null)))
    expect(NAMES.map((b) => dates.get(b) ?? null)).toEqual(alone)
    // Never the whole repo for one bad commit.
    expect(alone.filter(Boolean).length).toBeGreaterThanOrEqual(4)

    const local = ['one', 'two', 'three', 'forked', 'landed']
    const states = await pushStates(r.dir, local, new Map(local.map((b) => [b, 'main'])))
    for (const b of local) expect(states.get(b), b).toMatchObject(await pushAlone(r.dir, b))
  })

  it('keeps nothing of a read that failed: repaired, each branch has its count', async () => {
    const { pushStates } = await import('./push')
    const r = damageable('repaired')
    const ref = path.join(r.dir, '.git', 'refs', 'remotes', 'origin', 'x')
    fs.writeFileSync(ref, `${'1'.repeat(40)}\n`)
    const broken = await pushStates(r.dir, ['one', 'two'])
    expect([...broken.values()].map((p) => p.unknown)).toEqual([true, true])
    fs.rmSync(ref)
    const { dropListings } = await import('./push')
    dropListings(r.dir)
    const states = await pushStates(r.dir, ['one', 'two'])
    expect([...states.values()].map((p) => p.ahead)).toEqual([1, 2])
  })

  it('has no date where git cannot read at all, and asks no more for many branches', async () => {
    const dir = path.join(tmp, 'no-repo')
    fs.mkdirSync(dir)
    for (const at of [dir, path.join(tmp, 'gone')]) {
      const costs = []
      for (const n of [8, 40]) {
        const { value, count } = await spawned(() => git.lastCommitDates(at, names(n)))
        expect(value).toEqual(new Map())
        costs.push(count)
      }
      expect(costs[1]).toBe(costs[0])
    }
  })
})

describe('a shallow checkout', () => {
  /** A clone with the last `depth` commits of each of `n` branches. */
  function shallow(depth: number, n: number) {
    const from = neverPushed(`shallow-from-${depth}-${n}`, 100, n)
    const dir = path.join(tmp, `shallow-${depth}-${n}`)
    execFileSync('git', ['clone', '-q', '--no-single-branch', `--depth=${depth}`, `file://${from}`, dir])
    return dir
  }

  it.each([1, 2])('at depth %i dates many branches from as few reads as a few', async (depth) => {
    const costs = []
    for (const n of [8, 40]) {
      const dir = shallow(depth, n)
      const { value, count } = await spawned(() => git.lastCommitDates(dir, names(n)))
      costs.push(count)
      const alone = await Promise.all(names(n).map((b) => git.lastCommitAt(dir, b)))
      expect(alone.every(Boolean)).toBe(true)
      expect(names(n).map((b) => value.get(b) ?? null)).toEqual(alone)
    }
    expect(costs[1]).toBe(costs[0])
  })

  it('still finds no date for a branch whose parent is missing and not cut off', async () => {
    const dir = shallow(2, 9)
    // Loose objects, so that one of them can go.
    const packs = path.join(dir, '.git', 'objects', 'pack')
    const pack = path.join(packs, fs.readdirSync(packs).find((f) => f.endsWith('.pack'))!)
    const input = fs.readFileSync(pack)
    const parent = execFileSync('git', ['rev-parse', 'origin/b1^1'], { cwd: dir, encoding: 'utf8' }).trim()
    fs.rmSync(packs, { recursive: true })
    execFileSync('git', ['unpack-objects', '-q'], { cwd: dir, input })
    fs.rmSync(path.join(dir, '.git', 'objects', parent.slice(0, 2), parent.slice(2)))
    const dates = await git.lastCommitDates(dir, names(9))
    const alone = await Promise.all(names(9).map((b) => git.lastCommitAt(dir, b)))
    expect(names(9).map((b) => dates.get(b) ?? null)).toEqual(alone)
    expect(alone[1]).toBeNull()
    expect(alone.filter(Boolean).length).toBeGreaterThan(5)
  })
})

describe("tickets on each other's branches", () => {
  /** A repo with origin's main: `n` tickets' branches, half of them merged into it, each with a lane's branch on it. */
  async function lanes(n: number) {
    const dir = path.join(tmp, `lanes-${n}`)
    const at = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, stdio: 'pipe' })
    execFileSync('git', ['init', '-q', '-b', 'main', dir])
    const commit = (m: string) => at('commit', '-q', '--allow-empty', '-m', m)
    commit('start')
    const tickets: { id: number; branch: string; baseBranch: string }[] = []
    for (let i = 0; i < n; i++) {
      at('checkout', '-q', '-b', `top${i}`, 'main')
      commit(`top ${i}`)
      at('checkout', '-q', '-b', `lane${i}`)
      commit(`lane ${i}`)
      at('checkout', '-q', 'main')
      if (i % 2) at('merge', '-q', '--no-ff', '-m', `merge ${i}`, `top${i}`)
      const add = (branch: string, baseBranch: string) =>
        tickets.push({ id: tickets.length + 1, branch, baseBranch })
      add(`top${i}`, 'main')
      add(`lane${i}`, `top${i}`)
      // The same branch, judged against another base.
      add(`top${i}`, `lane${i}`)
    }
    at('update-ref', 'refs/remotes/origin/main', 'main')
    return { dir, tickets }
  }

  it('are read in one go however many bases there are, each against its own', async () => {
    const { pushStates, ticketPushes } = await import('./push')
    const costs = []
    for (const n of [8, 40]) {
      const { dir, tickets } = await lanes(n)
      const { value, count } = await spawned(() => ticketPushes(dir, tickets))
      costs.push(count)
      expect(value.get(1)).toMatchObject({ state: 'local-only', ahead: 1 })
      expect(value.get(2)).toMatchObject({ state: 'local-only', ahead: 2 })
      expect(value.get(4)).toMatchObject({ state: 'merged', into: 'main' })
      expect(value.get(6)).toMatchObject({ state: 'local-only', ahead: 0 })
      for (const t of tickets)
        expect(value.get(t.id)).toEqual(
          (await pushStates(dir, [t.branch], new Map([[t.branch, t.baseBranch]]))).get(t.branch),
        )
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
