import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { asksNoMore, cardsOf, githubItem, itemKey, ticketItem } from '#/lib/cleanupCards'
import type { DeleteItem } from './cleanupActions'

// The board reads its mode once: a preview's is put in its place for the test that needs it.
const mode = vi.hoisted(() => ({ preview: false }))
vi.mock('./config', async (original) => {
  const config = await original<typeof import('./config')>()
  const preview = config.readAuthMode({ BOARD_ENV: 'development' })
  return { ...config, authMode: () => (mode.preview ? preview : config.authMode()) }
})

// A throwaway board on throwaway repositories: origin is a bare folder beside the checkout, and `gh` is a
// script of the test's own, first on PATH, that answers from a file and writes down each call.
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-stage-')))
process.env.DATA_DIR = path.join(tmp, 'data')
process.env.BOARD_ENV = 'test'
const bin = path.join(tmp, 'bin')
const ghFile = path.join(tmp, 'gh.json')
const ghCalls = path.join(tmp, 'gh.log')
fs.mkdirSync(bin)
fs.writeFileSync(
  path.join(bin, 'gh'),
  `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(ghCalls)}, args.join(' ') + '\\n')
const state = JSON.parse(fs.readFileSync(${JSON.stringify(ghFile)}, 'utf8'))
if (state.down) { console.error('error connecting to api.github.com'); process.exit(1) }
if (args[0] === 'api') {
  const branch = decodeURIComponent(args[1].split('/branches/')[1] ?? '')
  console.log(JSON.stringify(state.protected.includes(branch)))
} else if (args[1] === 'list') {
  // The PR queue's own listing names no branch: nothing there.
  const [, side, name] = /^--(head|base)=(.*)$/.exec(args.find((a) => /^--(head|base)=/.test(a)) ?? '') ?? []
  console.log(JSON.stringify(state.prs.filter((p) => p[side + 'RefName'] === name)))
} else if (args[1] === 'close') {
  if (state.closeFails) { console.error('GraphQL: not allowed'); process.exit(1) }
  state.prs = state.prs.filter((p) => String(p.number) !== args[2])
  fs.writeFileSync(${JSON.stringify(ghFile)}, JSON.stringify(state))
} else { console.error('unexpected: ' + args.join(' ')); process.exit(2) }
`,
  { mode: 0o755 },
)
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`

type GhState = { prs: Record<string, unknown>[]; protected: string[]; down?: boolean; closeFails?: boolean }
const github = (state: Partial<GhState> = {}) =>
  fs.writeFileSync(ghFile, JSON.stringify({ prs: [], protected: [], ...state }))
const ghPr = (number: number, headRefName: string, more: Record<string, unknown> = {}) => ({
  number,
  url: `https://example.invalid/pull/${number}`,
  headRefName,
  baseRefName: 'main',
  isCrossRepository: false,
  headRepositoryOwner: { login: 'acme' },
  ...more,
})
const calls = (what: string) =>
  (fs.existsSync(ghCalls) ? fs.readFileSync(ghCalls, 'utf8') : '').split('\n').filter((l) => l.includes(what))

const gitIn =
  (cwd: string) =>
  (...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

let dbm: typeof import('#/db')
let features: typeof import('./features')
let cleanup: typeof import('./cleanup')
let actions: typeof import('./cleanupActions')

beforeAll(async () => {
  dbm = await import('#/db')
  features = await import('./features')
  cleanup = await import('./cleanup')
  actions = await import('./cleanupActions')
}, 60_000)

let n = 0
let root: string
let repo: string
let origin: string
let git: ReturnType<typeof gitIn>
let projectId: number
let repoId: number

/** A checkout with a bare origin, `main` pushed, and a repo row on GitHub by its name there. */
function newRepo(name: string, project: number, baseBranch = 'main') {
  const dir = path.join(root, name)
  const bare = path.join(root, `${name}.git`)
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare])
  fs.mkdirSync(dir)
  const run = gitIn(dir)
  run('init', '-q', '-b', 'main')
  run('config', 'user.email', 't@t')
  run('config', 'user.name', 't')
  run('remote', 'add', 'origin', bare)
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules\n')
  run('add', '.')
  run('commit', '-q', '-m', 'base')
  run('push', '-q', 'origin', 'main')
  const id = dbm.db
    .insert(dbm.schema.repos)
    .values({ projectId: project, name, repoPath: dir, baseBranch, githubRepo: `acme/${name}` })
    .returning()
    .get().id
  return { dir, bare, git: run, id }
}

beforeEach(() => {
  root = path.join(tmp, `case-${++n}`)
  fs.mkdirSync(root)
  projectId = dbm.db
    .insert(dbm.schema.projects)
    .values({ name: `p${n}` })
    .returning()
    .get().id
  const made = newRepo('app', projectId)
  repo = made.dir
  origin = made.bare
  git = made.git
  repoId = made.id
  github()
  fs.rmSync(ghCalls, { force: true })
})
afterEach(() => {
  mode.preview = false
})

/** A branch with a commit of its own, `landed` in main or not, `pushed` or not. */
function branch(name: string, opts: { landed?: boolean; pushed?: boolean; onlyPushed?: boolean } = {}) {
  // A file of its own: a commit that changes nothing would lose nothing.
  const at = path.join(root, 'file')
  fs.writeFileSync(at, name)
  const entry = `100644 blob ${git('hash-object', '-w', at)}\t${name.replace(/\W/g, '-')}.txt`
  const tree = execFileSync('git', ['mktree'], {
    cwd: repo,
    encoding: 'utf8',
    input: `${git('ls-tree', 'main')}\n${entry}\n`,
  }).trim()
  const sha = git('commit-tree', tree, '-p', 'main', '-m', `${name} work`)
  git('update-ref', `refs/heads/${name}`, sha)
  if (opts.landed) {
    git('merge', '-q', '--no-ff', '--no-edit', name)
    git('push', '-q', 'origin', 'main')
  }
  if (opts.pushed || opts.onlyPushed) git('push', '-q', 'origin', name)
  if (opts.onlyPushed) git('update-ref', '-d', `refs/heads/${name}`)
  return sha
}
const has = (name: string, dir = repo) => {
  try {
    gitIn(dir)('show-ref', '--verify', '--quiet', `refs/heads/${name}`)
    return true
  } catch {
    return false
  }
}
const ticket = (status: string, name: string, more: Record<string, unknown> = {}) =>
  features.createTicket(projectId, { title: name || 'no branch', branch: name, status, ...more }, 'claude')
const worktree = (ticketId: number, name: string) => {
  const at = path.join(root, `wt-${name.replace(/\W/g, '-')}`)
  git('worktree', 'add', '-q', at, name)
  features.addWorkspace(ticketId, { name: `wt ${name}`, branch: name, path: at }, 'claude')
  return at
}
const cards = async (pid = projectId) => cardsOf(await cleanup.cleanupReport(pid))
const rowOf = async (ticketId: number) => (await cards()).pending.find((r) => r.ticket.id === ticketId)!
const del = (items: DeleteItem[]) => actions.deleteLeftovers(projectId, items, 'enrique')
const press = async (ticketId: number) => (await del([ticketItem(await rowOf(ticketId))]))[0]!
const kept = async () => (await cards()).kept.map((r) => [r.name, r.why.key])

describe('the three cards', () => {
  it('put a ticket’s worktree, branch and old entries in one row, and a branch only on GitHub in the second card', async () => {
    branch('feat/a', { pushed: true })
    branch('feat/b', { onlyPushed: true })
    const a = ticket('cancelled', 'feat/a')
    worktree(a.id, 'feat/a')
    features.addWorkspace(a.id, { name: 'old', branch: 'feat/a', path: path.join(root, 'gone') }, 'claude')
    const b = ticket('done', 'feat/b')
    const open = ticket('in_progress', 'feat/open')

    const { pending, github: there, kept: stays } = await cards()
    expect(pending.map((r) => r.ticket.id)).toEqual([a.id])
    expect(pending[0]!.branches.map((x) => x.name)).toEqual(['feat/a'])
    expect(pending[0]!.worktrees).toHaveLength(1)
    expect(pending[0]!.entries.map((e) => e.name)).toEqual(['old'])
    expect(there.map((r) => [r.ticket.id, r.branch.name])).toEqual([[b.id, 'feat/b']])
    expect(stays).toEqual([])
    expect(JSON.stringify(pending)).not.toContain(`"id":${open.id},`)
    // Never in both: what is here is in the first alone.
    const here = pending.flatMap((r) => r.branches.map((x) => x.name))
    expect(there.filter((r) => here.includes(r.branch.name))).toEqual([])
  })

  it('warn of work never merged on a done ticket, and not on a cancelled one or a merged one', async () => {
    branch('feat/lost')
    branch('feat/dropped')
    branch('feat/in', { landed: true })
    const lost = ticket('done', 'feat/lost')
    const dropped = ticket('cancelled', 'feat/dropped')
    const merged = ticket('done', 'feat/in')
    expect((await rowOf(lost.id)).warnings).toEqual(['unmerged'])
    expect((await rowOf(lost.id)).branches[0]!.unmerged).toEqual({ commits: 1 })
    expect((await rowOf(dropped.id)).warnings).toEqual([])
    expect((await rowOf(merged.id)).warnings).toEqual([])
  })

  it('take a branch a merged PR took as merged, also one squashed, and a copy here behind the PR’s head', async () => {
    const first = branch('feat/squashed')
    const last = git('commit-tree', 'main^{tree}', '-p', first, '-m', 'more')
    const now = new Date().toISOString()
    dbm.db
      .insert(dbm.schema.prs)
      .values({
        projectId,
        repoId,
        number: 7,
        title: 'squashed',
        url: 'https://example.invalid/pull/7',
        author: 'enrique',
        headRef: 'feat/squashed',
        baseRef: 'main',
        headSha: last,
        updatedAt: now,
        fetchedAt: now,
        open: false,
        mergedAt: now,
      })
      .run()
    const t = ticket('done', 'feat/squashed')
    expect((await rowOf(t.id)).warnings).toEqual([])
  })

  it('warn of changes never committed, also on a cancelled ticket', async () => {
    branch('feat/dirty')
    const t = ticket('cancelled', 'feat/dirty')
    const at = worktree(t.id, 'feat/dirty')
    fs.mkdirSync(path.join(at, 'notes'))
    fs.writeFileSync(path.join(at, 'notes', 'a.txt'), 'a')
    fs.writeFileSync(path.join(at, 'notes', 'b.txt'), 'b')
    const row = await rowOf(t.id)
    expect(row.warnings).toEqual(['uncommitted'])
    expect(row.worktrees[0]!.changes).toMatchObject({ count: 2, files: ['notes/a.txt', 'notes/b.txt'] })
  })
})

describe('what always stays', () => {
  it('a base branch, by what it is: a closed ticket’s own branch others were based on, and origin’s default', async () => {
    // Neither is the repo's base branch nor in use by a ticket in work: `trunk` is what the others start from.
    branch('trunk', { pushed: true })
    branch('feat/x')
    const names = ticket('done', 'trunk')
    ticket('done', 'feat/x', { baseBranch: 'trunk' })
    expect(await kept()).toEqual([['trunk', 'baseOf']])
    expect((await cards()).pending.map((r) => r.ticket.id)).not.toContain(names.id)

    // Asked for all the same, it is refused and nothing goes.
    const sha = git('rev-parse', 'trunk')
    const [r] = await del([
      {
        ticketId: names.id,
        branch: 'trunk',
        kind: 'ticket',
        sha: null,
        seen: {
          branches: [{ repoId, path: repo, name: 'trunk', local: sha, remote: sha }],
          worktrees: [],
          entries: [],
          prs: [],
        },
        accept: ['unmerged'],
      },
    ])
    expect(r).toMatchObject({ outcome: 'refused', why: { key: 'baseOf' } })
    expect(has('trunk')).toBe(true)
    expect(has('trunk', origin)).toBe(true)
  })

  it('a lane’s base is its parent’s own work, not a base branch, once both are closed', async () => {
    branch('feat/parent')
    branch('feat/lane')
    const parent = ticket('cancelled', 'feat/parent')
    ticket('cancelled', 'feat/lane', { baseBranch: 'feat/parent', parentId: parent.id })
    expect(await kept()).toEqual([])
    expect(await press(parent.id)).toMatchObject({ outcome: 'deleted' })
    expect(has('feat/parent')).toBe(false)
  })

  it('origin’s default branch as origin says it now, also when the checkout heard of another', async () => {
    branch('next', { pushed: true })
    const t = ticket('cancelled', 'next')
    gitIn(origin)('symbolic-ref', 'HEAD', 'refs/heads/next')
    expect(await press(t.id)).toMatchObject({ outcome: 'refused', why: { key: 'default' } })
    expect(has('next')).toBe(true)
    expect(has('next', origin)).toBe(true)
  })

  it('in every repo of the project: each one’s own base, by its own name', async () => {
    const back = newRepo('back', projectId, 'develop')
    back.git('branch', 'develop')
    // `develop` is a base there and plain work here.
    branch('develop')
    const t = ticket('cancelled', '', {
      repos: [
        { repoId, branch: 'develop' },
        { repoId: back.id, branch: 'develop' },
      ],
    })
    const all = await cards()
    expect(all.kept.map((r) => [r.repo, r.name, r.why.key])).toEqual([['back', 'develop', 'base']])
    expect(all.pending[0]!.branches.map((b) => b.repo!.id)).toEqual([repoId])
    expect(await press(t.id)).toMatchObject({ outcome: 'deleted' })
    expect(has('develop')).toBe(false)
    expect(has('develop', back.dir)).toBe(true)
  })

  it('a branch GitHub protects, and one an open PR goes into: refused before its own PR is closed', async () => {
    branch('feat/guarded', { pushed: true })
    branch('feat/target', { pushed: true })
    const guarded = ticket('cancelled', 'feat/guarded')
    const target = ticket('cancelled', 'feat/target')
    github({
      protected: ['feat/guarded'],
      prs: [ghPr(3, 'feat/guarded'), ghPr(4, 'someone', { baseRefName: 'feat/target' })],
    })
    expect(await press(guarded.id)).toMatchObject({ outcome: 'refused', why: { key: 'protected' } })
    expect(await press(target.id)).toMatchObject({ outcome: 'refused', why: { key: 'prBase' } })
    expect(calls('pr close')).toEqual([])
    expect([has('feat/guarded', origin), has('feat/target', origin)]).toEqual([true, true])
  })

  it('the main checkout, its branch, and a folder an open ticket uses', async () => {
    branch('feat/main-here')
    git('checkout', '-q', 'feat/main-here')
    branch('feat/shared')
    ticket('done', 'feat/main-here')
    // Registered at the main checkout for a branch that is somewhere else.
    const there = ticket('done', 'feat/gone')
    features.addWorkspace(there.id, { name: 'main one', branch: 'feat/gone', path: repo }, 'claude')
    const old = ticket('cancelled', 'feat/shared')
    const at = worktree(old.id, 'feat/shared')
    const open = ticket('in_progress', '')
    features.addWorkspace(open.id, { name: 'mine', branch: '', path: at }, 'claude')
    const stays = await kept()
    expect(stays).toContainEqual(['feat/main-here', 'mainBranch'])
    expect(stays).toContainEqual(['main one', 'mainCheckout'])
    expect(stays).toContainEqual(['feat/shared', 'inUse'])
    expect((await cards()).pending).toEqual([])
  })
})

describe('deleting a row', () => {
  it('closes the PR, then deletes on GitHub, the worktree, the branch and the old entry, and says how to undo it', async () => {
    const sha = branch('feat/all', { pushed: true })
    const t = ticket('cancelled', 'feat/all')
    const at = worktree(t.id, 'feat/all')
    features.addWorkspace(t.id, { name: 'old', branch: '', path: path.join(root, 'gone') }, 'claude')
    github({
      prs: [
        ghPr(12, 'feat/all'),
        ghPr(13, 'feat/all', { headRepositoryOwner: { login: 'fork' }, isCrossRepository: true }),
      ],
    })
    const item = ticketItem(await rowOf(t.id))
    item.seen!.prs = [{ repoId, number: 12 }]
    const [r] = await del([item])
    expect(r).toMatchObject({ ok: true, outcome: 'deleted', removed: [at] })
    expect(r!.restore).toEqual([
      `git branch feat/all ${sha}`,
      `git worktree add ${at} feat/all`,
      `git push origin ${sha}:refs/heads/feat/all`,
      'gh pr reopen 12 --repo acme/app',
    ])
    // A fork's PR from a branch of the same name is not this one's.
    expect(calls('pr close')).toEqual(['pr close 12 --repo acme/app'])
    expect([has('feat/all'), has('feat/all', origin), fs.existsSync(at)]).toEqual([false, false, false])
    expect(
      dbm.db.select().from(dbm.schema.workspaces).where(eq(dbm.schema.workspaces.ticketId, t.id)).all(),
    ).toEqual([])
    expect(await cards()).toEqual({ pending: [], github: [], kept: [] })
    // The commands do bring it back.
    for (const c of r!.restore.slice(0, 3)) git(...c.split(' ').slice(1))
    expect(git('rev-parse', 'feat/all')).toBe(sha)
    expect(has('feat/all', origin)).toBe(true)
  })

  it('removes the entries whose folder is gone, for many tickets, and leaves one whose folder is back', async () => {
    const made = [1, 2, 3].map((i) => {
      const t = ticket('done', '')
      const at = path.join(root, `old-${i}`)
      features.addWorkspace(t.id, { name: `old ${i}`, branch: '', path: at }, 'claude')
      return { t, at }
    })
    const items = (await cards()).pending.map(ticketItem)
    expect(items).toHaveLength(3)
    fs.mkdirSync(made[2]!.at)
    const results = await del(items)
    expect(results.map((r) => r.outcome)).toEqual(['deleted', 'deleted', 'gone'])
    expect(await kept()).toEqual([['old 3', 'plainFolder']])
    expect(fs.existsSync(made[2]!.at)).toBe(true)
  })

  it('takes a branch and worktree two tickets name once, and calls the second’s gone', async () => {
    branch('feat/two')
    const one = ticket('cancelled', 'feat/two')
    const two = ticket('cancelled', 'feat/two')
    const at = worktree(one.id, 'feat/two')
    features.addWorkspace(two.id, { name: 'same', branch: 'feat/two', path: at }, 'claude')
    const items = (await cards()).pending.map(ticketItem)
    expect((await del(items)).map((r) => r.outcome)).toEqual(['deleted', 'gone'])
    expect(await cards()).toEqual({ pending: [], github: [], kept: [] })
  })

  it('drops a worktree whose folder is gone from git, with its branch', async () => {
    branch('feat/ghost')
    const t = ticket('cancelled', 'feat/ghost')
    const at = worktree(t.id, 'feat/ghost')
    fs.rmSync(at, { recursive: true })
    expect(await press(t.id)).toMatchObject({ outcome: 'deleted' })
    expect(git('worktree', 'list', '--porcelain')).not.toContain(at)
    expect(has('feat/ghost')).toBe(false)
  })

  it('takes uncommitted changes only when the human went on with them, as they were shown', async () => {
    branch('feat/wip')
    const t = ticket('cancelled', 'feat/wip')
    const at = worktree(t.id, 'feat/wip')
    const clean = ticketItem(await rowOf(t.id))
    // Written after the page was read.
    fs.writeFileSync(path.join(at, 'only-copy.txt'), 'one')
    expect((await del([clean]))[0]).toMatchObject({ outcome: 'refused', why: { key: 'uncommitted' } })
    const seen = ticketItem(await rowOf(t.id))
    expect((await del([{ ...seen, accept: [] }]))[0]).toMatchObject({ why: { key: 'uncommitted' } })
    // Edited again since it was shown.
    fs.writeFileSync(path.join(at, 'only-copy.txt'), 'two, longer')
    expect((await del([seen]))[0]).toMatchObject({ outcome: 'refused', why: { key: 'changed' } })
    expect(fs.readFileSync(path.join(at, 'only-copy.txt'), 'utf8')).toBe('two, longer')
    expect(has('feat/wip')).toBe(true)
    expect(await press(t.id)).toMatchObject({ outcome: 'deleted' })
    expect(fs.existsSync(at)).toBe(false)
  })

  it('refuses work never merged of a done ticket until the human went on with it', async () => {
    branch('feat/forgot')
    const t = ticket('done', 'feat/forgot')
    const item = ticketItem(await rowOf(t.id))
    expect((await del([{ ...item, accept: [] }]))[0]).toMatchObject({ why: { key: 'unmerged' } })
    expect(has('feat/forgot')).toBe(true)
    expect((await del([item]))[0]).toMatchObject({ outcome: 'deleted' })
  })

  it.each([
    ['reopened', 'reopened', (id: number) => features.updateTicket(id, { status: 'in_progress' }, 'enrique')],
    ['taken up by an open ticket', 'inUse', () => ticket('in_progress', 'feat/late')],
    [
      'made a base by an open ticket',
      'baseOf',
      () => ticket('todo', 'feat/other', { baseBranch: 'feat/late' }),
    ],
    [
      'moved',
      'moved',
      () =>
        git(
          'update-ref',
          'refs/heads/feat/late',
          git('commit-tree', 'main^{tree}', '-p', 'feat/late', '-m', 'x'),
        ),
    ],
  ])('refuses a row %s since the page was read, and touches nothing', async (_, key, change) => {
    branch('feat/late', { pushed: true })
    const t = ticket('cancelled', 'feat/late')
    const item = ticketItem(await rowOf(t.id))
    change(t.id)
    expect((await del([item]))[0]).toMatchObject({ outcome: 'refused', why: { key } })
    expect([has('feat/late'), has('feat/late', origin)]).toEqual([true, true])
  })

  it('refuses one pushed to on GitHub, or with a worktree, since the page was read', async () => {
    branch('feat/pushed', { pushed: true })
    const t = ticket('cancelled', 'feat/pushed')
    const item = ticketItem(await rowOf(t.id))
    const other = path.join(root, 'other')
    execFileSync('git', ['clone', '-q', '-b', 'feat/pushed', origin, other])
    gitIn(other)('-c', 'user.name=o', '-c', 'user.email=o@o', 'commit', '-q', '--allow-empty', '-m', 'theirs')
    gitIn(other)('push', '-q', 'origin', 'feat/pushed')
    expect((await del([item]))[0]).toMatchObject({ outcome: 'refused', why: { key: 'moved' } })
    const again = ticketItem(await rowOf(t.id))
    const at = worktree(t.id, 'feat/pushed')
    expect((await del([again]))[0]).toMatchObject({ outcome: 'refused', why: { key: 'appeared' } })
    expect(fs.existsSync(at)).toBe(true)
  })

  it('refuses a PR the page did not name, and an unreachable GitHub, with nothing touched', async () => {
    branch('feat/pr', { pushed: true })
    const t = ticket('cancelled', 'feat/pr')
    github({ prs: [ghPr(20, 'feat/pr')] })
    expect(await press(t.id)).toMatchObject({
      outcome: 'refused',
      why: { key: 'prAppeared', with: { number: 20 } },
    })
    github({ down: true })
    expect(await press(t.id)).toMatchObject({ outcome: 'refused', why: { key: 'offline' } })
    expect(calls('pr close')).toEqual([])
    expect([has('feat/pr'), has('feat/pr', origin)]).toEqual([true, true])
  })

  it('stops at the step that fails with the rest kept, and the same delete goes on from there', async () => {
    branch('feat/half', { pushed: true })
    const t = ticket('cancelled', 'feat/half')
    const at = worktree(t.id, 'feat/half')
    github({ prs: [ghPr(30, 'feat/half')] })
    const item = ticketItem(await rowOf(t.id))
    item.seen!.prs = [{ repoId, number: 30 }]
    // GitHub refuses the push: the PR is closed by then, and nothing here went.
    const hook = path.join(origin, 'hooks', 'pre-receive')
    fs.writeFileSync(hook, '#!/bin/sh\necho no >&2\nexit 1\n', { mode: 0o755 })
    const [first] = await del([item])
    expect(first).toMatchObject({
      ok: false,
      outcome: 'failed',
      removed: [],
      restore: ['gh pr reopen 30 --repo acme/app'],
    })
    expect([has('feat/half'), has('feat/half', origin), fs.existsSync(at)]).toEqual([true, true, true])
    fs.rmSync(hook)
    // What is left asks for no more than was confirmed.
    expect(asksNoMore(first!, ticketItem(await rowOf(t.id)))).toBe(true)
    const [second] = await del([item])
    expect(second).toMatchObject({ outcome: 'deleted' })
    expect(calls('pr close')).toHaveLength(1)
    expect([has('feat/half'), has('feat/half', origin), fs.existsSync(at)]).toEqual([false, false, false])
  })

  it('stops when the ticket is reopened while GitHub is being asked', async () => {
    branch('feat/race', { pushed: true })
    const t = ticket('cancelled', 'feat/race')
    const at = worktree(t.id, 'feat/race')
    const item = ticketItem(await rowOf(t.id))
    // The push is held open on origin's side, and the ticket reopened meanwhile.
    const flag = path.join(root, 'pushing')
    fs.writeFileSync(
      path.join(origin, 'hooks', 'pre-receive'),
      `#!/bin/sh\ntouch ${flag}\nwhile [ -e ${flag} ]; do sleep 0.05; done\n`,
      { mode: 0o755 },
    )
    const running = del([item])
    await expect.poll(() => fs.existsSync(flag), { timeout: 20_000 }).toBe(true)
    features.updateTicket(t.id, { status: 'in_progress' }, 'enrique')
    fs.rmSync(flag)
    const [r] = await running
    expect(r).toMatchObject({ outcome: 'failed', why: { key: 'reopened' } })
    expect(r!.restore).toHaveLength(1)
    expect([has('feat/race'), fs.existsSync(at)]).toEqual([true, true])
  })
})

describe('deleting a branch left on GitHub', () => {
  const row = async () => (await cards()).github[0]!
  it('closes its PR and deletes it there, and answers how to put it back', async () => {
    const sha = branch('feat/there', { onlyPushed: true })
    ticket('cancelled', 'feat/there')
    github({ prs: [ghPr(40, 'feat/there')] })
    const item = githubItem(await row())
    expect((await del([item]))[0]).toMatchObject({ why: { key: 'prAppeared' } })
    item.seen!.prs = [{ repoId, number: 40 }]
    const [r] = await del([item])
    expect(r).toMatchObject({ outcome: 'deleted' })
    expect(r!.restore).toEqual([
      `git push origin ${sha}:refs/heads/feat/there`,
      'gh pr reopen 40 --repo acme/app',
    ])
    expect(has('feat/there', origin)).toBe(false)
  })

  it('refuses it once it is here again, was pushed to, or was never merged and that not accepted', async () => {
    const sha = branch('feat/there', { onlyPushed: true })
    const t = ticket('done', 'feat/there')
    const item = githubItem(await row())
    expect(item.accept).toEqual(['unmerged'])
    expect((await del([{ ...item, accept: [] }]))[0]).toMatchObject({ why: { key: 'unmerged' } })
    expect((await del([{ ...item, sha: git('rev-parse', 'main') }]))[0]).toMatchObject({
      why: { key: 'moved' },
    })
    git('update-ref', 'refs/heads/feat/there', sha)
    expect((await del([item]))[0]).toMatchObject({ why: { key: 'appeared' } })
    expect(has('feat/there', origin)).toBe(true)
    expect(itemKey(item)).toBe(`github:${t.id}:${repoId}:feat/there`)
  })
})

describe('work of several tickets, repos and clones', () => {
  it('warns on a cancelled row whose branch a done ticket names too, or whose lane sits on it', async () => {
    branch('feat/both')
    ticket('done', 'feat/both')
    const gaveUp = ticket('cancelled', 'feat/both')
    expect((await rowOf(gaveUp.id)).warnings).toEqual(['unmerged'])
    branch('feat/parent')
    const parent = ticket('done', 'feat/parent')
    const lane = ticket('cancelled', '', { parentId: parent.id, baseBranch: 'feat/parent' })
    features.addWorkspace(lane.id, { name: 'on it', branch: 'feat/parent', path: '' }, 'claude')
    expect((await rowOf(lane.id)).warnings).toEqual(['unmerged'])
    const item = ticketItem(await rowOf(lane.id))
    expect((await del([{ ...item, accept: [] }]))[0]).toMatchObject({ why: { key: 'unmerged' } })
    expect(has('feat/parent')).toBe(true)
  })

  it('keeps a detached worktree committed in since the page was read, or while GitHub is being asked', async () => {
    const sha = branch('feat/review', { pushed: true })
    const t = ticket('cancelled', 'feat/review')
    const at = path.join(root, 'wt-detached')
    git('worktree', 'add', '-q', '--detach', at, sha)
    features.addWorkspace(t.id, { name: 'review', branch: 'feat/review', path: at }, 'claude')
    const commit = () => gitIn(at)('commit', '-q', '--allow-empty', '-m', 'only here')
    const old = ticketItem(await rowOf(t.id))
    commit()
    expect((await del([old]))[0]).toMatchObject({ outcome: 'refused', why: { key: 'moved' } })

    const item = ticketItem(await rowOf(t.id))
    const flag = path.join(root, 'pushing')
    fs.writeFileSync(
      path.join(origin, 'hooks', 'pre-receive'),
      `#!/bin/sh\ntouch ${flag}\nwhile [ -e ${flag} ]; do sleep 0.05; done\n`,
      { mode: 0o755 },
    )
    const running = del([item])
    await expect.poll(() => fs.existsSync(flag), { timeout: 20_000 }).toBe(true)
    commit()
    fs.rmSync(flag)
    expect((await running)[0]).toMatchObject({ outcome: 'failed', removed: [] })
    expect(fs.existsSync(at)).toBe(true)
    expect(has('feat/review')).toBe(true)
  })

  it('keeps a folder an open ticket registered, though its workspace is filed under another repo', async () => {
    const back = newRepo('back', projectId)
    branch('feat/borrowed')
    const t = ticket('cancelled', 'feat/borrowed', { repoId })
    const at = worktree(t.id, 'feat/borrowed')
    const item = ticketItem(await rowOf(t.id))
    const open = ticket('in_progress', '', { repoId: back.id })
    features.addWorkspace(open.id, { name: 'borrowed', branch: '', path: at }, 'claude')
    expect(await kept()).toEqual([['feat/borrowed', 'inUse']])
    expect((await del([item]))[0]).toMatchObject({ outcome: 'refused', why: { key: 'inUse' } })
    expect(fs.existsSync(at)).toBe(true)
  })

  it('counts an edit git leaves out of its list beside the others, and sees it edited again', async () => {
    branch('feat/hidden')
    const t = ticket('cancelled', 'feat/hidden')
    const at = worktree(t.id, 'feat/hidden')
    gitIn(at)('update-index', '--skip-worktree', '.gitignore')
    fs.writeFileSync(path.join(at, '.gitignore'), 'mine\n')
    fs.writeFileSync(path.join(at, 'x.txt'), 'x')
    const row = await rowOf(t.id)
    expect(row.worktrees[0]!.changes).toMatchObject({ count: 2, files: ['x.txt', '.gitignore'] })
    fs.writeFileSync(path.join(at, '.gitignore'), 'mine, longer\n')
    expect((await del([ticketItem(row)]))[0]).toMatchObject({ why: { key: 'changed' } })
    expect(fs.existsSync(at)).toBe(true)
  })

  it('deletes here a branch another clone of the origin uses, and keeps it on GitHub', async () => {
    branch('feat/cloned', { pushed: true })
    const t = ticket('cancelled', 'feat/cloned')
    const clone = path.join(root, 'clone')
    execFileSync('git', ['clone', '-q', origin, clone])
    const cloneId = dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId, name: 'clone', repoPath: clone, baseBranch: 'main' })
      .returning()
      .get().id
    ticket('in_progress', 'feat/cloned', { repoId: cloneId })
    const own = features.updateTicket(t.id, { repoId }, 'enrique')
    expect(await kept()).toEqual([['feat/cloned', 'clone']])
    expect(await press(own.id)).toMatchObject({ outcome: 'deleted' })
    expect([has('feat/cloned'), has('feat/cloned', origin)]).toEqual([false, true])
  })

  it('judges a name in its own repo: plain work here, though a base in the ticket’s other repo', async () => {
    const back = newRepo('back', projectId, 'develop')
    back.git('branch', 'develop')
    back.git('branch', 'feat/x')
    branch('develop')
    const t = ticket('cancelled', '', {
      repos: [
        { repoId, branch: 'develop' },
        { repoId: back.id, branch: 'feat/x', baseBranch: 'develop' },
      ],
    })
    expect(await press(t.id)).toMatchObject({ outcome: 'deleted' })
    expect([has('develop'), has('develop', back.dir), has('feat/x', back.dir)]).toEqual([false, true, false])
  })

  it('names a PR by its repo: one of the same number in the other repo was not shown', async () => {
    const back = newRepo('back', projectId)
    branch('feat/pr', { pushed: true })
    back.git('push', '-q', 'origin', 'main:refs/heads/feat/pr')
    back.git('fetch', '-q')
    back.git('branch', 'feat/pr', 'main')
    const t = ticket('cancelled', '', {
      repos: [
        { repoId, branch: 'feat/pr' },
        { repoId: back.id, branch: 'feat/pr' },
      ],
    })
    github({ prs: [ghPr(12, 'feat/pr')] })
    const item = ticketItem(await rowOf(t.id))
    item.seen!.prs = [{ repoId, number: 12 }]
    expect((await del([item]))[0]).toMatchObject({ why: { key: 'prAppeared', with: { repoId: back.id } } })
    expect(calls('pr close')).toEqual([])
  })

  it('offers a branch left on GitHub alone though its old folder holds other work now', async () => {
    branch('feat/old', { onlyPushed: true })
    const t = ticket('cancelled', 'feat/old')
    branch('feat/new')
    const at = path.join(root, 'reused')
    git('worktree', 'add', '-q', at, 'feat/new')
    features.addWorkspace(t.id, { name: 'reused', branch: 'feat/old', path: at }, 'claude')
    const all = await cards()
    expect(all.github.map((r) => r.branch.name)).toEqual(['feat/old'])
    expect(all.kept.map((r) => r.why.key)).toEqual(['otherBranch'])
    expect((await del([githubItem(all.github[0]!)]))[0]).toMatchObject({ outcome: 'deleted' })
    expect([fs.existsSync(at), has('feat/new')]).toEqual([true, true])
  })

  /** Another clone of the origin on this machine, that no repo of the board names, with a worktree in it. */
  function cloneWithTree(name: string, ticketId: number) {
    const main = path.join(root, 'ideas')
    execFileSync('git', ['clone', '-q', origin, main])
    const run = gitIn(main)
    run('config', 'user.email', 't@t')
    run('config', 'user.name', 't')
    const at = path.join(root, `idea-${name}`)
    run('worktree', 'add', '-q', '-b', name, at)
    fs.writeFileSync(path.join(at, 'idea.txt'), name)
    gitIn(at)('add', '.')
    gitIn(at)('commit', '-q', '-m', 'an idea')
    features.addWorkspace(ticketId, { name, branch: name, path: at }, 'claude')
    return { main, at, git: run, sha: gitIn(at)('rev-parse', 'HEAD') }
  }

  it('takes a worktree the ticket has in another clone of the repo, with its branch there', async () => {
    const t = ticket('cancelled', '')
    const idea = cloneWithTree('idea', t.id)
    idea.git('push', '-q', 'origin', 'idea')
    git('fetch', '-q')
    // The branch is on GitHub too: in the first card alone, with what is here.
    const all = await cards()
    expect([all.pending.length, all.github.length, all.kept.length]).toEqual([1, 0, 0])
    expect(all.pending[0]!.worktrees.map((w) => w.path)).toEqual([idea.at])
    const r = await press(t.id)
    expect(r).toMatchObject({ outcome: 'deleted', removed: [idea.at] })
    expect(r.restore).toEqual([
      `git -C ${idea.main} branch idea ${idea.sha}`,
      `git -C ${idea.main} worktree add ${idea.at} idea`,
      `git -C ${idea.main} push origin ${idea.sha}:refs/heads/idea`,
    ])
    expect([fs.existsSync(idea.at), has('idea', idea.main), has('idea', origin)]).toEqual([
      false,
      false,
      false,
    ])
    expect(fs.existsSync(path.join(idea.main, '.git'))).toBe(true)
    expect(await cards()).toEqual({ pending: [], github: [], kept: [] })
  })

  it('keeps in that clone what it keeps everywhere, and lets no agent near it', async () => {
    const t = ticket('done', '')
    const idea = cloneWithTree('idea', t.id)
    expect((await rowOf(t.id)).warnings).toEqual(['unmerged'])
    const item: DeleteItem = { ticketId: t.id, branch: 'idea', kind: 'local', sha: idea.sha, repoId }
    const asAgent = async () =>
      (await actions.deleteLeftovers(projectId, [item], 'codex', { agent: true }))[0]!.outcome
    expect(await asAgent()).not.toBe('deleted')
    // Landed and held by no worktree: what an agent may delete in the board's own checkout.
    idea.git('merge', '-q', '--no-ff', '--no-edit', 'idea')
    idea.git('push', '-q', 'origin', 'main')
    gitIn(idea.at)('checkout', '-q', '--detach')
    expect(await asAgent()).not.toBe('deleted')
    expect(has('idea', idea.main)).toBe(true)
    const report = await cleanup.cleanupReport(projectId)
    const b = report.tickets[0]!.branches.find((x) => x.elsewhere)!
    expect([b.can.local.ok, b.can.remote.ok, b.can.worktrees.ok]).toEqual([false, false, false])
    // Taken up by a ticket in work, by its folder.
    const seen = ticketItem(await rowOf(t.id))
    const open = ticket('in_progress', '')
    features.addWorkspace(open.id, { name: 'mine', branch: '', path: idea.at }, 'claude')
    expect((await del([seen]))[0]).toMatchObject({ outcome: 'refused', why: { key: 'inUse' } })
    expect(fs.existsSync(idea.at)).toBe(true)
  })

  /**
   * The board as another user than the one whose folders these are: a `git` first on PATH that refuses, as git
   * does, to find a repository by itself in a folder that is not among the trusted ones. One named by GIT_DIR
   * is taken as asked for, as git takes it. (Git's own switch for its tests is not in every version.)
   */
  async function asAnotherUser<T>(trusted: string[], work: () => Promise<T>): Promise<T> {
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
    const dir = fs.mkdtempSync(path.join(root, 'git-'))
    fs.writeFileSync(path.join(dir, 'trusted'), trusted.map((at) => `${at}\n`).join(''))
    fs.writeFileSync(
      path.join(dir, 'git'),
      `#!/bin/sh
if [ -z "$GIT_DIR" ]; then
  top=$('${real}' rev-parse --show-toplevel 2>/dev/null)
  if [ -n "$top" ] && ! grep -qxF "$top" '${dir}/trusted'; then
    echo "fatal: detected dubious ownership in repository at '$top'" >&2
    exit 128
  fi
fi
exec '${real}' "$@"
`,
      { mode: 0o755 },
    )
    const before = process.env.PATH
    process.env.PATH = `${dir}${path.delimiter}${before}`
    try {
      return await work()
    } finally {
      process.env.PATH = before
    }
  }

  it.each([true, false])(
    'reads and removes a worktree another user owns, with changes: %s',
    async (dirty) => {
      branch('feat/theirs')
      const t = ticket('cancelled', 'feat/theirs')
      const at = worktree(t.id, 'feat/theirs')
      if (dirty) fs.writeFileSync(path.join(at, 'notes.txt'), 'x')
      await asAnotherUser([repo], async () => {
        // Git itself refuses that folder here.
        expect(() => gitIn(at)('status')).toThrow(/dubious ownership/)
        const row = await rowOf(t.id)
        expect(row.worktrees[0]!.changes?.files ?? []).toEqual(dirty ? ['notes.txt'] : [])
        const [r] = await del([ticketItem(row)])
        expect(r).toMatchObject({ reason: null, outcome: 'deleted', removed: [at] })
      })
      expect([fs.existsSync(at), has('feat/theirs')]).toEqual([false, false])
    },
  )

  it('leaves a clone git does not trust, and says so, until the human lets git read it', async () => {
    const t = ticket('cancelled', '')
    const idea = cloneWithTree('idea', t.id)
    await asAnotherUser([repo], async () => {
      const { pending, kept: stays } = await cards()
      expect(pending).toEqual([])
      expect(stays.map((r) => r.why)).toEqual([{ key: 'owner', with: { path: idea.main } }])
    })
    await asAnotherUser([repo, idea.main], async () => {
      expect(await press(t.id)).toMatchObject({ outcome: 'deleted', removed: [idea.at] })
    })
    expect(fs.existsSync(idea.at)).toBe(false)
  })

  it('leaves a clone by itself, a worktree of another repository, a folder in a checkout and a plain one', async () => {
    const t = ticket('cancelled', '')
    const alone = path.join(root, 'alone')
    execFileSync('git', ['clone', '-q', origin, alone])
    const foreign = path.join(root, 'foreign')
    fs.mkdirSync(foreign)
    const run = gitIn(foreign)
    run('init', '-q', '-b', 'main')
    run('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x')
    const tree = path.join(root, 'foreign-tree')
    run('worktree', 'add', '-q', '-b', 'x', tree)
    const plain = path.join(root, 'plain')
    const inside = path.join(alone, 'inside')
    for (const at of [plain, inside]) fs.mkdirSync(at)
    for (const at of [alone, tree, plain, inside])
      features.addWorkspace(t.id, { name: path.basename(at), branch: 'x', path: at }, 'claude')
    const all = await cards()
    expect(all.pending).toEqual([])
    expect(all.kept.map((r) => r.why.key)).toEqual(Array.from({ length: 4 }, () => 'plainFolder'))
  })

  it('warns of a done ticket’s work also when that ticket is in another clone of the origin', async () => {
    branch('feat/far', { onlyPushed: true })
    const gaveUp = ticket('cancelled', 'feat/far')
    const clone = path.join(root, 'clone')
    execFileSync('git', ['clone', '-q', origin, clone])
    const cloneId = dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId, name: 'clone', repoPath: clone, baseBranch: 'main' })
      .returning()
      .get().id
    features.updateTicket(gaveUp.id, { repoId }, 'enrique')
    ticket('done', 'feat/far', { repoId: cloneId })
    const rows = (await cards()).github
    expect(rows.find((r) => r.ticket.id === gaveUp.id)!.warnings).toEqual(['unmerged'])
  })

  it('keeps the commands of a half-done delete whose ticket was reopened', async () => {
    const sha = branch('feat/taken', { pushed: true })
    const t = ticket('cancelled', 'feat/taken')
    const item = ticketItem(await rowOf(t.id))
    const flag = path.join(root, 'pushing')
    fs.writeFileSync(
      path.join(origin, 'hooks', 'pre-receive'),
      `#!/bin/sh\ntouch ${flag}\nwhile [ -e ${flag} ]; do sleep 0.05; done\n`,
      { mode: 0o755 },
    )
    const running = del([item])
    await expect.poll(() => fs.existsSync(flag), { timeout: 20_000 }).toBe(true)
    features.updateTicket(t.id, { status: 'in_progress' }, 'enrique')
    fs.rmSync(flag)
    expect((await running)[0]).toMatchObject({ outcome: 'failed', why: { key: 'reopened' } })
    const { stopped, tickets } = await cleanup.cleanupReport(projectId)
    expect(tickets).toEqual([])
    expect(stopped.map((r) => r.restore)).toEqual([[`git push origin ${sha}:refs/heads/feat/taken`]])
  })

  it('offers the newest commit first when a branch was brought back and deleted again', async () => {
    const { noteAnswer } = await import('./cleanupStops')
    const answer = (restore: string[], ok: boolean) =>
      noteAnswer(projectId, {
        ticketId: 1,
        branch: 'one',
        kind: 'ticket',
        sha: null,
        ok,
        outcome: ok ? 'deleted' : 'failed',
        reason: null,
        removed: [],
        unlinked: [],
        restore,
      })
    const push = "git -C '/a branch b' push origin old:refs/heads/one"
    answer(['git branch one old', push], false)
    expect(answer(['git branch one new'], true).restore).toEqual([
      'git branch one new',
      'git branch one old',
      push,
    ])
  })

  it('takes a lane before its parent, so that Delete all takes both', async () => {
    const parentSha = branch('feat/p')
    git('update-ref', 'refs/heads/feat/l', parentSha)
    const parent = ticket('cancelled', 'feat/p')
    ticket('done', 'feat/l', { parentId: parent.id, baseBranch: 'feat/p' })
    const { pending } = await cards()
    expect(pending.map((r) => r.warnings)).toEqual([[], []])
    expect((await del(pending.map(ticketItem))).map((r) => r.outcome)).toEqual(['deleted', 'deleted'])
  })

  it('the same when both are only on GitHub, or the lane is in one more repo', async () => {
    const at = branch('feat/p', { pushed: true })
    git('push', '-q', 'origin', `${at}:refs/heads/feat/l`)
    git('fetch', '-q')
    git('update-ref', '-d', 'refs/heads/feat/p')
    const parent = ticket('cancelled', 'feat/p')
    ticket('done', 'feat/l', { parentId: parent.id, baseBranch: 'feat/p' })
    const { github: there } = await cards()
    expect(there.map((r) => r.warnings)).toEqual([[], []])
    expect((await del(there.map(githubItem))).map((r) => r.outcome)).toEqual(['deleted', 'deleted'])

    const back = newRepo('back', projectId)
    back.git('branch', 'feat/l2')
    git('update-ref', 'refs/heads/feat/p2', at)
    git('update-ref', 'refs/heads/feat/l2', at)
    const above = ticket('cancelled', 'feat/p2', { repoId })
    ticket('done', '', {
      parentId: above.id,
      repos: [
        { repoId, branch: 'feat/l2', baseBranch: 'feat/p2' },
        { repoId: back.id, branch: 'feat/l2' },
      ],
    })
    const { pending } = await cards()
    expect(pending.map((r) => r.warnings)).toEqual([[], []])
    expect((await del(pending.map(ticketItem))).map((r) => r.outcome)).toEqual(['deleted', 'deleted'])
  })

  it('keeps why a row stopped, and what brings back the part that went, until it goes', async () => {
    const sha = branch('feat/stop', { pushed: true })
    const t = ticket('cancelled', 'feat/stop')
    const at = worktree(t.id, 'feat/stop')
    // Git refuses to delete the branch itself, the last step.
    const item = ticketItem(await rowOf(t.id))
    const hook = path.join(repo, '.git', 'hooks', 'reference-transaction')
    fs.mkdirSync(path.dirname(hook), { recursive: true })
    fs.writeFileSync(
      hook,
      '#!/bin/sh\n[ "$1" = prepared ] || exit 0\ngrep -q " 0000000000000000000000000000000000000000 refs/heads/feat/stop$" && exit 1\nexit 0\n',
      { mode: 0o755 },
    )
    expect((await del([item]))[0]).toMatchObject({ outcome: 'failed' })
    const { stopped } = await cleanup.cleanupReport(projectId)
    expect(stopped).toHaveLength(1)
    expect(stopped[0]!.restore).toEqual([
      `git worktree add ${at} feat/stop`,
      `git push origin ${sha}:refs/heads/feat/stop`,
    ])
    fs.rmSync(hook)
    const [r] = await del([item])
    expect(r!.restore).toEqual([`git branch feat/stop ${sha}`, ...stopped[0]!.restore])
    expect((await cleanup.cleanupReport(projectId)).stopped).toEqual([])
  })
})

describe('who may', () => {
  it('an agent gets neither: refused whole, with a landed local branch beside it too', async () => {
    const sha = branch('feat/landed', { landed: true })
    branch('feat/left', { onlyPushed: true })
    const t = ticket('done', 'feat/landed')
    ticket('cancelled', 'feat/left')
    const whole = ticketItem(await rowOf(t.id))
    const there = githubItem((await cards()).github[0]!)
    const local: DeleteItem = { ticketId: t.id, branch: 'feat/landed', kind: 'local', sha }
    for (const items of [[whole], [there], [local, whole], [there, local]])
      await expect(actions.deleteLeftovers(projectId, items, 'codex', { agent: true })).rejects.toMatchObject(
        { status: 403 },
      )
    expect([has('feat/landed'), has('feat/left', origin)]).toEqual([true, true])
    // Its tool takes neither kind, and only what it took before.
    expect(actions.AGENT_DELETE_KINDS).toEqual(['local'])
    for (const item of [whole, there]) expect(actions.AgentDeleteItems.safeParse([item]).success).toBe(false)
  })

  it('an agent may still not delete what the stage alone frees for the human', async () => {
    const asAgent = async (ticketId: number, name: string) =>
      (
        await actions.deleteLeftovers(
          projectId,
          [{ ticketId, branch: name, kind: 'local', sha: git('rev-parse', name) }],
          'codex',
          { agent: true },
        )
      )[0]!
    // Work given up, a landed branch with an open PR, and one others were based on.
    branch('feat/given-up')
    const gaveUp = ticket('cancelled', 'feat/given-up')
    expect((await rowOf(gaveUp.id)).warnings).toEqual([])
    expect(await asAgent(gaveUp.id, 'feat/given-up')).toMatchObject({ outcome: 'refused' })
    const head = branch('feat/with-pr', { landed: true })
    const now = new Date().toISOString()
    dbm.db
      .insert(dbm.schema.prs)
      .values({
        projectId,
        repoId,
        number: 50,
        title: 'open',
        url: 'https://example.invalid/pull/50',
        author: 'enrique',
        headRef: 'feat/with-pr',
        baseRef: 'main',
        headSha: head,
        updatedAt: now,
        fetchedAt: now,
      })
      .run()
    const withPr = ticket('done', 'feat/with-pr')
    expect(await rowOf(withPr.id)).toBeTruthy()
    expect(await asAgent(withPr.id, 'feat/with-pr')).toMatchObject({ reason: 'the head of open PR #50' })
    branch('trunk', { landed: true })
    const trunk = ticket('done', 'trunk')
    ticket('done', 'feat/z', { baseBranch: 'trunk' })
    expect(await asAgent(trunk.id, 'trunk')).toMatchObject({ outcome: 'refused' })
    expect([has('feat/given-up'), has('feat/with-pr'), has('trunk')]).toEqual([true, true, true])
  })

  it('a board on a copy of the live data deletes neither, though its page lists them', async () => {
    branch('feat/copy')
    branch('feat/copy-there', { onlyPushed: true })
    const t = ticket('cancelled', 'feat/copy')
    ticket('cancelled', 'feat/copy-there')
    features.addWorkspace(t.id, { name: 'old', branch: '', path: path.join(root, 'gone') }, 'claude')
    const items = [ticketItem(await rowOf(t.id)), githubItem((await cards()).github[0]!)]
    mode.preview = true
    const results = await del(items)
    expect(results.map((r) => [r.outcome, r.why?.key])).toEqual([
      ['refused', 'off'],
      ['refused', 'off'],
    ])
    const listed = await cards()
    expect([listed.pending.length, listed.github.length]).toEqual([1, 1])
    expect((await cleanup.cleanupReport(projectId)).deleteOff).toMatch(/preview/)
    expect([has('feat/copy'), has('feat/copy-there', origin)]).toEqual([true, true])
    expect(
      dbm.db.select().from(dbm.schema.workspaces).where(eq(dbm.schema.workspaces.ticketId, t.id)).all(),
    ).toHaveLength(1)
  })
})
