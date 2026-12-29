import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-'))
process.env.DATA_DIR = tmp
const origin = path.join(tmp, 'origin.git')
const repo = path.join(tmp, 'repo')
// Someone else's clone, pushing to origin behind the checkout's back.
const other = path.join(tmp, 'other')

const gitIn = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const git = (...args: string[]) => gitIn(repo, ...args)
const commit = (cwd: string, file: string, msg: string) => {
  fs.writeFileSync(path.join(cwd, file), `${msg}\n`)
  gitIn(cwd, 'add', file)
  gitIn(cwd, 'commit', '-q', '-m', msg)
}

/**
 * origin (bare) and a checkout of it with:
 * - feat/pushed: pushed as is
 * - feat/ahead: pushed, then 2 more commits here
 * - feat/local: never pushed (1 commit)
 * - feat/remote: pushed, then the local branch deleted
 * - feat/behind: pushed 2 commits, then reset back one here
 * - feat/merged: pushed, merged into main (pushed), then deleted on origin as GitHub does
 * - feat/fresh: cut from main before that merge, never committed to nor pushed
 */
beforeAll(() => {
  fs.mkdirSync(origin)
  gitIn(origin, 'init', '-q', '--bare', '-b', 'main')
  fs.mkdirSync(repo)
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 't')
  git('remote', 'add', 'origin', origin)
  commit(repo, 'base.txt', 'base')
  git('push', '-q', 'origin', 'main')

  git('checkout', '-q', '-b', 'feat/pushed')
  commit(repo, 'pushed.txt', 'pushed')
  git('push', '-q', 'origin', 'feat/pushed')

  git('checkout', '-q', '-b', 'feat/ahead', 'main')
  commit(repo, 'ahead.txt', 'ahead 1')
  git('push', '-q', 'origin', 'feat/ahead')
  commit(repo, 'ahead.txt', 'ahead 2')
  commit(repo, 'ahead.txt', 'ahead 3')

  git('checkout', '-q', '-b', 'feat/local', 'main')
  commit(repo, 'local.txt', 'local')

  git('checkout', '-q', '-b', 'feat/remote', 'main')
  commit(repo, 'remote.txt', 'remote')
  git('push', '-q', 'origin', 'feat/remote')

  git('checkout', '-q', '-b', 'feat/behind', 'main')
  commit(repo, 'behind.txt', 'behind 1')
  commit(repo, 'behind.txt', 'behind 2')
  git('push', '-q', 'origin', 'feat/behind')
  git('reset', '-q', '--hard', 'HEAD~1')

  git('checkout', '-q', 'main')
  git('branch', '-q', '-D', 'feat/remote')

  git('checkout', '-q', '-b', 'feat/merged', 'main')
  commit(repo, 'merged.txt', 'merged')
  git('push', '-q', 'origin', 'feat/merged')
  git('branch', '-q', 'feat/fresh', 'main')
  git('checkout', '-q', 'main')
  git('merge', '-q', '--no-ff', '-m', 'merge feat/merged', 'feat/merged')
  git('push', '-q', 'origin', 'main')
  git('push', '-q', 'origin', '--delete', 'feat/merged')

  execFileSync('git', ['clone', '-q', origin, other], { stdio: 'ignore' })
  gitIn(other, 'config', 'user.email', 'o@o')
  gitIn(other, 'config', 'user.name', 'o')
  // A few dozen git processes: slow on Windows, more so beside the other suites.
}, 60_000)

afterEach(() => {
  vi.useRealTimers()
})

describe('pushStates', () => {
  it('tells pushed, ahead, local-only, remote-only, behind and missing branches apart', async () => {
    const { fetchRepo, pushStates } = await import('./push')
    await fetchRepo(repo, { force: true })
    const states = await pushStates(repo, [
      'feat/pushed',
      'feat/ahead',
      'feat/local',
      'feat/remote',
      'feat/behind',
      'feat/nowhere',
      '',
    ])
    const checkedAt = states.get('feat/pushed')!.checkedAt
    expect(checkedAt).toEqual(expect.any(String))
    expect(Date.now() - new Date(checkedAt!).getTime()).toBeLessThan(60_000)
    expect(states.get('feat/pushed')).toMatchObject({ state: 'pushed', ahead: 0, behind: 0 })
    expect(states.get('feat/ahead')).toMatchObject({ state: 'ahead', ahead: 2, behind: 0 })
    expect(states.get('feat/local')).toMatchObject({ state: 'local-only', ahead: 1, behind: 0 })
    expect(states.get('feat/remote')).toMatchObject({ state: 'remote-only', ahead: 0, behind: 0 })
    expect(states.get('feat/behind')).toMatchObject({ state: 'pushed', ahead: 0, behind: 1 })
    expect(states.get('feat/nowhere')).toMatchObject({ state: 'none' })
    expect(states.get('')).toEqual({ state: 'none', ahead: 0, behind: 0, checkedAt: null })
  })

  it('tells a branch merged into its base and gone from origin from one never pushed', async () => {
    const { fetchRepo, pushStates } = await import('./push')
    await fetchRepo(repo, { force: true })
    const bases = new Map([
      ['feat/merged', 'main'],
      ['feat/fresh', 'main'],
      ['feat/local', 'main'],
    ])
    const states = await pushStates(repo, ['feat/merged', 'feat/fresh', 'feat/local'], bases)
    expect(states.get('feat/merged')).toMatchObject({ state: 'merged', ahead: 0, behind: 0, into: 'main' })
    // In main too, but on its own line: cut from it, not merged into it.
    expect(states.get('feat/fresh')).toMatchObject({ state: 'local-only', ahead: 0 })
    expect(states.get('feat/local')).toMatchObject({ state: 'local-only', ahead: 1 })
    // Without its base it cannot be told apart.
    expect((await pushStates(repo, ['feat/merged'])).get('feat/merged')?.state).toBe('local-only')
  })

  it('reads a checkout that is not there as none', async () => {
    const { pushStates } = await import('./push')
    const states = await pushStates(path.join(tmp, 'gone'), ['feat/pushed'])
    expect(states.get('feat/pushed')?.state).toBe('none')
  })
})

describe('unpushed', () => {
  it('is true only for commits on this machine: a fresh branch with none has nothing to lose', async () => {
    const { fetchRepo, pushStates, unpushed } = await import('./push')
    await fetchRepo(repo, { force: true })
    const states = await pushStates(repo, ['feat/fresh', 'feat/local', 'feat/ahead'])
    expect(states.get('feat/fresh')).toMatchObject({ state: 'local-only', ahead: 0 })
    expect(unpushed(states.get('feat/fresh')!)).toBe(false)
    expect(unpushed(states.get('feat/local')!)).toBe(true)
    expect(unpushed(states.get('feat/ahead')!)).toBe(true)
  })
})

describe('fetchRepo', () => {
  it('fetches origin at most every few minutes, unless forced', async () => {
    const { FETCH_EVERY, fetchRepo, fetchStatus, pushStates } = await import('./push')
    await fetchRepo(repo, { force: true })
    const state = async (b: string) => (await pushStates(repo, [b])).get(b)!.state

    // Someone pushes a branch: the checkout does not know until it fetches.
    gitIn(other, 'checkout', '-q', '-b', 'feat/theirs')
    commit(other, 'theirs.txt', 'theirs')
    gitIn(other, 'push', '-q', 'origin', 'feat/theirs')
    expect(fetchRepo(repo)).toBeNull()
    expect(await state('feat/theirs')).toBe('none')

    // A few minutes on, the next read starts a fetch in the background.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + FETCH_EVERY + 1000)
    const fetching = fetchRepo(repo)
    expect(fetching).not.toBeNull()
    expect(fetchStatus(repo).fetching).toBe(true)
    // A second ask joins it rather than starting another.
    expect(fetchRepo(repo)).toBe(fetching)
    await fetching
    expect(fetchStatus(repo)).toMatchObject({ fetching: false, error: null })
    expect(await state('feat/theirs')).toBe('remote-only')
    expect(fetchRepo(repo)).toBeNull()

    // A forced fetch goes at once; --prune drops what origin deleted.
    gitIn(other, 'push', '-q', 'origin', '--delete', 'feat/theirs')
    await fetchRepo(repo, { force: true })
    expect(await state('feat/theirs')).toBe('none')
  })

  it('counts only a fetch of origin as origin being checked, not another remote’s', async () => {
    const { fetchRepo, fetchStatus } = await import('./push')
    const upstream = path.join(tmp, 'upstream.git')
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', upstream], { stdio: 'ignore' })
    git('remote', 'add', 'upstream', upstream)
    git('push', '-q', 'upstream', 'main')
    await fetchRepo(repo, { force: true })
    const checked = fetchStatus(repo).checkedAt
    expect(checked).toEqual(expect.any(String))
    // Another remote is fetched by hand: origin was not, so its check time stays.
    await new Promise((resolve) => setTimeout(resolve, 20))
    git('fetch', '-q', 'upstream')
    expect(fetchStatus(repo).checkedAt).toBe(checked)
    // A fetch of origin by hand is one.
    await new Promise((resolve) => setTimeout(resolve, 20))
    git('fetch', '-q', 'origin')
    expect(Date.parse(fetchStatus(repo).checkedAt!)).toBeGreaterThan(Date.parse(checked!))
  })

  it('reads a fetch of origin by hand as origin being checked when origin is an ssh address', async () => {
    const { fetchRepo, fetchStatus } = await import('./push')
    // A stand-in for ssh: it runs the command it is given in tmp, where origin is.
    const fakeSsh = path.join(tmp, 'fake-ssh')
    fs.writeFileSync(fakeSsh, `#!/bin/sh\nfor last; do :; done\ncd '${tmp}' && exec sh -c "$last"\n`, {
      mode: 0o755,
    })
    const before = process.env.GIT_SSH_COMMAND
    process.env.GIT_SSH_COMMAND = fakeSsh
    try {
      // git writes an ssh origin without its user: `host:path`, or `ssh://host/path`.
      for (const [dir, url] of [
        ['scp', 'git@example.test:origin.git'],
        ['ssh-url', `ssh://git@example.test${origin}`],
      ] as const) {
        const checkout = path.join(tmp, dir)
        execFileSync('git', ['clone', '-q', origin, checkout], { stdio: 'ignore' })
        gitIn(checkout, 'remote', 'set-url', 'origin', url)
        await fetchRepo(checkout, { force: true })
        const checked = fetchStatus(checkout).checkedAt
        expect(checked).toEqual(expect.any(String))
        await new Promise((resolve) => setTimeout(resolve, 20))
        gitIn(checkout, 'fetch', '-q', 'origin')
        expect(Date.parse(fetchStatus(checkout).checkedAt!)).toBeGreaterThan(Date.parse(checked!))
      }
    } finally {
      if (before === undefined) delete process.env.GIT_SSH_COMMAND
      else process.env.GIT_SSH_COMMAND = before
    }
  }, 60_000)

  it('keeps a failed fetch as the error, without throwing', async () => {
    const { fetchRepo, fetchStatus } = await import('./push')
    const lonely = path.join(tmp, 'lonely')
    fs.mkdirSync(lonely)
    gitIn(lonely, 'init', '-q')
    await fetchRepo(lonely, { force: true })
    expect(fetchStatus(lonely)).toMatchObject({ fetching: false, checkedAt: null })
    expect(fetchStatus(lonely).error).toEqual(expect.any(String))
  })
})

describe('the board', () => {
  it('serves every ticket in work with its push state, and the ticket views carry it', async () => {
    const { db, schema } = await import('#/db')
    const features = await import('./features')
    const { api } = await import('./api')
    const projectId = db.insert(schema.projects).values({ name: 'p' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId, name: 'repo', repoPath: repo, baseBranch: 'main' })
      .returning()
      .get().id
    const ticket = (title: string, branch: string, status = 'in_progress', parentId?: number) =>
      features.createTicket(projectId, { title, branch, status, parentId }, 'claude')
    const ahead = ticket('ahead', 'feat/ahead')
    const lane = ticket('lane', 'feat/pushed', 'review', ahead.id)
    ticket('done', 'feat/local', 'done')
    ticket('no branch', '')
    const archived = ticket('archived', 'feat/remote', 'done')
    features.archiveTicket(archived.id, 'human')
    features.addWorkspace(ahead.id, { name: 'wt', branch: 'feat/local' }, 'claude')

    const res = await api.handle(new Request(`http://board/api/projects/${projectId}/push`), 'claude')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.repos).toEqual([
      { id: repoId, projectId, name: 'repo', checkedAt: expect.any(String), fetching: false, error: null },
    ])
    expect(body.tickets).toHaveLength(2)
    expect(body.tickets).toEqual(
      expect.arrayContaining([
        {
          id: ahead.id,
          projectId,
          repoId,
          branch: 'feat/ahead',
          push: { state: 'ahead', ahead: 2, behind: 0, checkedAt: expect.any(String) },
        },
        {
          id: lane.id,
          projectId,
          repoId,
          branch: 'feat/pushed',
          push: { state: 'pushed', ahead: 0, behind: 0, checkedAt: expect.any(String) },
        },
      ]),
    )

    const refreshed = await api.handle(
      new Request(`http://board/api/projects/${projectId}/push/refresh`, { method: 'POST' }),
      'claude',
    )
    expect((await refreshed.json()).tickets).toHaveLength(2)

    const full = await features.getTicketWithPush(ahead.id)
    expect(full.push).toMatchObject({ state: 'ahead', ahead: 2 })
    expect(full.workspaces[0]!.push).toMatchObject({ state: 'local-only', ahead: 1 })
    const g = await features.ticketGit(ahead.id)
    expect(g.info.push).toMatchObject({ state: 'ahead', ahead: 2 })
    expect(g.workspaces[0]!.info.push.state).toBe('local-only')

    // A ticket whose PR was merged: its branch is gone from origin, and that is fine.
    const merged = ticket('merged', 'feat/merged', 'review')
    expect((await features.getTicketWithPush(merged.id)).push).toMatchObject({
      state: 'merged',
      into: 'main',
    })
    expect((await features.ticketGit(merged.id)).info.push.state).toBe('merged')
    const all = await (
      await api.handle(new Request(`http://board/api/projects/${projectId}/push`), 'claude')
    ).json()
    expect(all.tickets.find((t: { id: number }) => t.id === merged.id).push.state).toBe('merged')
  })

  it('reads a ticket on a branch shared with a lane against its own base, on the poll as on its page', async () => {
    const { db, schema } = await import('#/db')
    const features = await import('./features')
    const { fetchRepo, projectPush } = await import('./push')
    const projectId = db.insert(schema.projects).values({ name: 'shared branch' }).returning().get().id
    db.insert(schema.repos).values({ projectId, name: 'repo', repoPath: repo, baseBranch: 'main' }).run()
    // Merged into main and gone from origin (feat/merged, see the fixture); a lane on the same branch, whose
    // base is that branch, the default for a lane.
    const merged = features.createTicket(
      projectId,
      { title: 'merged', branch: 'feat/merged', status: 'in_progress', baseBranch: 'main' },
      'claude',
    )
    const lane = features.createTicket(
      projectId,
      { title: 'lane', parentId: merged.id, branch: 'feat/merged', status: 'in_progress' },
      'claude',
    )
    expect(lane.baseBranch).toBe('feat/merged')
    await fetchRepo(repo, { force: true })
    const polled = await projectPush(projectId)
    expect(polled.tickets.find((t) => t.id === merged.id)!.push).toMatchObject({
      state: 'merged',
      into: 'main',
    })
    expect(polled.tickets.find((t) => t.id === lane.id)!.push).toMatchObject({ state: 'local-only' })
    expect((await features.getTicketWithPush(merged.id)).push).toMatchObject({
      state: 'merged',
      into: 'main',
    })
  })
})
