import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'

import { and, eq } from 'drizzle-orm'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { GhCheck, MyGhPr } from './git'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-'))
process.env.DATA_DIR = tmp

// gh answers from fixtures: the refresh reads whatever `found` holds, or what `foundIn` holds for a
// repo's checkout; a checkout in `failing` has its searches fail. `states` is GitHub's state of a PR
// when a refresh asks for it (a PR that left the searches).
let found: MyGhPr[] = []
let foundIn: Record<string, MyGhPr[]> = {}
let failing = new Set<string>()
// gh is not on the PATH: every search fails the way Node's spawn does.
let ghMissing = false
let states: Record<number, 'OPEN' | 'CLOSED' | 'MERGED'> = {}
// The GitHub name each checkout's `gh repo view` answers; a checkout not here cannot be seen (gh signed out).
let githubNames: Record<string, string> = {}
// What GitHub calls a repo now, by the name it had: null when it has none such; a name not here is unchanged.
let renamedTo: Record<string, string | null> = {}
// gh is signed out: it says no repo's name, and no search answers.
let signedOut = false
/** A git checkout in a new folder, with its origin when one is given. */
function gitCheckout(origin?: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-checkout-'))
  execFileSync('git', ['init', '-q', dir])
  if (origin) execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', origin])
  return dir
}

// The merge time GitHub gives a PR a refresh asks about (a PR that left the lists).
let mergedAts: Record<number, string> = {}
// A checkout whose next search waits for its promise, once: a test holds one refresh's read while another runs.
let holdNext = new Map<string, Promise<void>>()
// How many searches each checkout has had.
let searches = new Map<string, number>()
// Checkouts searched with the real gh, as the board runs it.
let realGh = new Set<string>()
// Checkouts whose GitHub login read fails, as the real one answers when gh cannot say who signed in.
let loginFailing = new Set<string>()
// A promise GitHub's answers about PRs that left the queue wait for, while a test holds them.
let stateHold: Promise<void> | null = null
vi.mock('./git', async (original) => {
  const real = await original<typeof import('./git')>()
  return {
    ...real,
    listMyPrs: async (repoPath: string, opts: { mergedSince: string }) => {
      if (realGh.has(repoPath)) return real.listMyPrs(repoPath, opts)
      searches.set(repoPath, (searches.get(repoPath) ?? 0) + 1)
      const hold = holdNext.get(repoPath)
      holdNext.delete(repoPath)
      if (hold) await hold
      if (ghMissing)
        throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT', syscall: 'spawn gh', path: 'gh' })
      if (signedOut) throw new Error('To get started with GitHub CLI, please run:  gh auth login')
      if (failing.has(repoPath)) throw new Error(`gh pr list failed in ${repoPath}`)
      return foundIn[repoPath] ?? found
    },
    currentGithubLogin: async (repoPath: string) => (loginFailing.has(repoPath) ? null : 'enrique'),
    repoNameWithOwner: async (repoPath: string) => (signedOut ? null : (githubNames[repoPath] ?? null)),
    githubRepoNow: async (_repoPath: string, _host: string, slug: string) => {
      if (signedOut) throw new Error('To get started with GitHub CLI, please run:  gh auth login')
      return slug in renamedTo ? renamedTo[slug]! : slug
    },
    prMerged: async () => false,
    prStateOf: async (_repoPath: string, number: number) => {
      // GitHub's answer about a PR that left the queue: held back while a test says so.
      if (stateHold) await stateHold
      return states[number] ? { state: states[number]!, mergedAt: mergedAts[number] ?? null } : null
    },
  }
})

afterEach(() => {
  found = []
  foundIn = {}
  failing = new Set()
  ghMissing = false
  holdNext = new Map()
  searches = new Map()
  realGh = new Set()
  loginFailing = new Set()
  stateHold = null
  states = {}
  githubNames = {}
  renamedTo = {}
  signedOut = false
  mergedAts = {}
  vi.useRealTimers()
})

let prs: typeof import('./prs')
beforeAll(async () => {
  prs = await import('./prs')
})

const HEAD = 'a1b2c3d4e5f6'

const ghPr = (number: number, over: Partial<MyGhPr> = {}): MyGhPr => ({
  number,
  title: `pr ${number}`,
  url: `https://github.com/acme/app/pull/${number}`,
  author: { login: 'enrique' },
  headRefName: `feat/${number}`,
  baseRefName: 'main',
  headRefOid: HEAD,
  isDraft: false,
  reviewDecision: '',
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  statusCheckRollup: [],
  updatedAt: '2026-10-01T10:00:00Z',
  mergedAt: null,
  reviews: [],
  reviewRequests: [],
  comments: [],
  requested: false,
  assigned: false,
  involvesMe: true,
  ...over,
})

const review = (login: string, oid: string, submittedAt = '2026-10-01T09:00:00Z', state = 'COMMENTED') => ({
  author: { login },
  state,
  submittedAt,
  commit: { oid },
})

/** Someone else's PR, for me to review. */
const theirs = (number: number, over: Partial<MyGhPr> = {}) =>
  ghPr(number, { author: { login: 'ana' }, ...over })

const run = (
  name: string,
  status: string,
  conclusion: string,
  startedAt = '2026-10-01T09:00:00Z',
): GhCheck => ({
  __typename: 'CheckRun',
  name,
  workflowName: 'CI',
  status,
  conclusion,
  detailsUrl: `https://github.com/acme/app/actions/runs/1/job/${name}`,
  startedAt,
})

describe('prWaitingOn', () => {
  it("puts someone else's PR in To review, whatever search found it", () => {
    expect(prs.prWaitingOn(theirs(1, { requested: true }), 'enrique')).toBe('me')
    expect(prs.prWaitingOn(theirs(1, { assigned: true }), 'enrique')).toBe('me')
    // Found only because I reviewed it before.
    expect(prs.prWaitingOn(theirs(1), 'enrique')).toBe('me')
  })

  it("puts a PR I authored in Waiting on others, an agent's assigned to me included", () => {
    expect(prs.prWaitingOn(ghPr(1), 'enrique')).toBe('others')
    expect(prs.prWaitingOn(ghPr(1, { assigned: true }), 'enrique')).toBe('others')
    expect(prs.prWaitingOn(ghPr(1, { requested: true }), 'enrique')).toBe('others')
  })

  it('reads every PR as to review when my login is unknown', () => {
    expect(prs.prWaitingOn(ghPr(1), null)).toBe('me')
  })
})

describe('standingVerdicts', () => {
  it("keeps each reviewer's latest verdict; a comment after an approval leaves the approval", () => {
    const v = prs.standingVerdicts([
      review('ana', 'a', '2026-10-01T09:00:00Z', 'APPROVED'),
      review('ana', 'b', '2026-10-01T10:00:00Z', 'COMMENTED'),
      review('bo', 'a', '2026-10-01T09:00:00Z', 'APPROVED'),
      review('bo', 'b', '2026-10-01T10:00:00Z', 'CHANGES_REQUESTED'),
      review('cy', 'a', '2026-10-01T11:00:00Z', 'CHANGES_REQUESTED'),
      review('cy', 'b', '2026-10-01T12:00:00Z', 'COMMENTED'),
    ])
    expect(v.get('ana')).toMatchObject({ state: 'APPROVED', commit: { oid: 'a' } })
    expect(v.get('bo')).toMatchObject({ state: 'CHANGES_REQUESTED' })
    expect(v.get('cy')).toMatchObject({ state: 'COMMENTED', commit: { oid: 'b' } })
  })

  it('ignores unsent and dismissed reviews, in whatever order GitHub lists them', () => {
    const v = prs.standingVerdicts([
      review('ana', 'b', '2026-10-01T12:00:00Z', 'DISMISSED'),
      review('ana', 'a', '2026-10-01T09:00:00Z', 'APPROVED'),
      review('bo', 'a', '2026-10-01T09:00:00Z', 'PENDING'),
    ])
    expect(v.get('ana')).toMatchObject({ state: 'APPROVED' })
    expect(v.has('bo')).toBe(false)
  })
})

describe('reviewStage, to review (by my reviews alone)', () => {
  const stage = (over: Partial<MyGhPr>) => prs.reviewStage(theirs(1, over), 'enrique')

  it('is pending while I have no review, or only dismissed or unsent ones', () => {
    expect(stage({})).toBe('pending')
    expect(stage({ reviews: [review('enrique', HEAD, undefined, 'DISMISSED')] })).toBe('pending')
    expect(stage({ reviews: [review('enrique', HEAD, undefined, 'PENDING')] })).toBe('pending')
  })

  it('is reviewed once I approved, even after the head moved', () => {
    expect(stage({ reviews: [review('enrique', HEAD, undefined, 'APPROVED')] })).toBe('reviewed')
    expect(stage({ reviews: [review('enrique', 'older', undefined, 'APPROVED')] })).toBe('reviewed')
    // A reply in a thread after approving leaves it approved.
    expect(
      stage({
        reviews: [
          review('enrique', HEAD, '2026-10-01T09:00:00Z', 'APPROVED'),
          review('enrique', HEAD, '2026-10-01T10:00:00Z', 'COMMENTED'),
        ],
      }),
    ).toBe('reviewed')
  })

  it('is on hold while my comments or requested changes stand at the head', () => {
    expect(stage({ reviews: [review('enrique', HEAD)] })).toBe('on_hold')
    expect(stage({ reviews: [review('enrique', HEAD, undefined, 'CHANGES_REQUESTED')] })).toBe('on_hold')
  })

  it('goes back to pending once they are addressed: a push past them, or my review asked again', () => {
    expect(stage({ reviews: [review('enrique', 'older', undefined, 'CHANGES_REQUESTED')] })).toBe('pending')
    expect(stage({ reviews: [review('enrique', 'older')] })).toBe('pending')
    expect(
      stage({
        reviews: [review('enrique', HEAD)],
        reviewRequests: [{ __typename: 'User', login: 'enrique' }],
      }),
    ).toBe('pending')
    // Someone else asked for again is not me.
    expect(
      stage({ reviews: [review('enrique', HEAD)], reviewRequests: [{ __typename: 'User', login: 'bo' }] }),
    ).toBe('on_hold')
  })

  it("does not move on other people's reviews", () => {
    expect(stage({ reviews: [review('bo', HEAD, undefined, 'APPROVED')], reviewDecision: 'APPROVED' })).toBe(
      'pending',
    )
    expect(stage({ reviews: [review('bo', HEAD, undefined, 'CHANGES_REQUESTED')] })).toBe('pending')
  })
})

describe("reviewStage, my PRs (by everyone else's reviews)", () => {
  const stage = (over: Partial<MyGhPr>) => prs.reviewStage(ghPr(1, over), 'enrique')
  const approved = (login: string, oid = HEAD) => review(login, oid, '2026-10-01T09:00:00Z', 'APPROVED')

  it('is pending with no reviews, or while not every reviewer approved', () => {
    expect(stage({})).toBe('pending')
    // An addressed comment is not an approval.
    expect(stage({ reviews: [approved('ana'), review('bo', 'older')] })).toBe('pending')
  })

  it('never holds on my own replies', () => {
    expect(stage({ reviews: [review('enrique', HEAD)] })).toBe('pending')
    expect(stage({ reviews: [approved('ana'), review('enrique', HEAD)] })).toBe('reviewed')
  })

  it('is reviewed when every reviewer approved and no review is still asked for, or GitHub approves', () => {
    expect(stage({ reviews: [approved('ana'), approved('bo', 'older')] })).toBe('reviewed')
    expect(
      stage({
        reviews: [approved('ana')],
        reviewDecision: 'APPROVED',
        reviewRequests: [{ __typename: 'User', login: 'bo' }],
      }),
    ).toBe('reviewed')
  })

  it('is pending with one approval while another requested reviewer has not reviewed', () => {
    expect(
      stage({
        reviews: [approved('ana')],
        reviewDecision: 'REVIEW_REQUIRED',
        reviewRequests: [{ __typename: 'User', login: 'bo' }],
      }),
    ).toBe('pending')
    expect(
      stage({ reviews: [approved('ana')], reviewRequests: [{ __typename: 'Team', slug: 'core' }] }),
    ).toBe('pending')
  })

  it('is on hold while anyone else has comments or requested changes at the head, approvals or not', () => {
    expect(stage({ reviews: [review('ana', HEAD)] })).toBe('on_hold')
    expect(stage({ reviews: [approved('ana'), review('bo', HEAD, undefined, 'CHANGES_REQUESTED')] })).toBe(
      'on_hold',
    )
    expect(stage({ reviews: [approved('ana'), review('bo', HEAD)], reviewDecision: 'APPROVED' })).toBe(
      'on_hold',
    )
  })

  it('leaves hold once the comments are addressed', () => {
    expect(stage({ reviews: [review('ana', 'older')] })).toBe('pending')
    expect(stage({ reviews: [approved('ana'), review('bo', 'older', undefined, 'CHANGES_REQUESTED')] })).toBe(
      'pending',
    )
    expect(
      stage({
        reviews: [approved('ana'), review('bo', 'older', undefined, 'CHANGES_REQUESTED')],
        reviewDecision: 'APPROVED',
      }),
    ).toBe('reviewed')
    expect(
      stage({ reviews: [review('bo', HEAD)], reviewRequests: [{ __typename: 'User', login: 'bo' }] }),
    ).toBe('pending')
  })
})

describe('mergeState', () => {
  it("reads GitHub's mergeable and merge state status", () => {
    const m = (mergeable: string, mergeStateStatus: string) => prs.mergeState({ mergeable, mergeStateStatus })
    expect(m('MERGEABLE', 'CLEAN')).toBe('clean')
    expect(m('MERGEABLE', 'UNSTABLE')).toBe('clean')
    expect(m('MERGEABLE', 'DRAFT')).toBe('clean')
    expect(m('CONFLICTING', 'DIRTY')).toBe('conflicts')
    expect(m('CONFLICTING', 'UNKNOWN')).toBe('conflicts')
    expect(m('MERGEABLE', 'BEHIND')).toBe('behind')
    expect(m('MERGEABLE', 'BLOCKED')).toBe('blocked')
    // Right after a push GitHub has not worked it out yet.
    expect(m('UNKNOWN', 'UNKNOWN')).toBe('checking')
    expect(m('MERGEABLE', 'UNKNOWN')).toBe('checking')
  })
})

describe('prChecks and ciState', () => {
  it('sorts check runs and commit statuses into pass, fail, pending and skipped', () => {
    const checks = prs.prChecks([
      run('build', 'COMPLETED', 'SUCCESS'),
      run('lint', 'COMPLETED', 'FAILURE'),
      run('e2e', 'IN_PROGRESS', ''),
      run('deploy', 'COMPLETED', 'SKIPPED'),
      run('flaky', 'COMPLETED', 'TIMED_OUT'),
      { __typename: 'StatusContext', context: 'ci/legacy', state: 'ERROR', targetUrl: '', startedAt: '' },
      {
        __typename: 'StatusContext',
        context: 'coverage',
        state: 'PENDING',
        targetUrl: 'https://c.io/1',
        startedAt: '',
      },
    ])
    expect(checks).toEqual([
      { name: 'build', state: 'pass', url: 'https://github.com/acme/app/actions/runs/1/job/build' },
      { name: 'lint', state: 'fail', url: 'https://github.com/acme/app/actions/runs/1/job/lint' },
      { name: 'e2e', state: 'pending', url: 'https://github.com/acme/app/actions/runs/1/job/e2e' },
      { name: 'deploy', state: 'skipped', url: 'https://github.com/acme/app/actions/runs/1/job/deploy' },
      { name: 'flaky', state: 'fail', url: 'https://github.com/acme/app/actions/runs/1/job/flaky' },
      { name: 'ci/legacy', state: 'fail', url: null },
      { name: 'coverage', state: 'pending', url: 'https://c.io/1' },
    ])
    expect(prs.ciState(checks)).toBe('failing')
  })

  it('keeps the latest run of a re-run check', () => {
    const checks = prs.prChecks([
      run('test', 'COMPLETED', 'SUCCESS', '2026-10-01T10:00:00Z'),
      run('test', 'COMPLETED', 'FAILURE', '2026-10-01T09:00:00Z'),
    ])
    expect(checks.map((c) => c.state)).toEqual(['pass'])
  })

  it('fails on any failure, then pends on anything running, else passes; none without checks', () => {
    expect(prs.ciState(prs.prChecks([run('a', 'COMPLETED', 'SUCCESS'), run('b', 'QUEUED', '')]))).toBe(
      'pending',
    )
    expect(
      prs.ciState(prs.prChecks([run('a', 'COMPLETED', 'SUCCESS'), run('b', 'COMPLETED', 'NEUTRAL')])),
    ).toBe('passing')
    expect(prs.ciState(prs.prChecks([run('a', 'COMPLETED', 'SKIPPED')]))).toBe('none')
    expect(prs.ciState(prs.prChecks(null))).toBe('none')
  })
})

describe('the queue', () => {
  it('stores which side each PR is on, its stage, and where it stands on GitHub', async () => {
    const { db, schema } = await import('#/db')
    const projectId = db.insert(schema.projects).values({ name: 'q' }).returning().get().id
    db.insert(schema.repos)
      .values({ projectId, name: 'app', repoPath: '/r/app', baseBranch: 'main', githubRepo: 'acme/app' })
      .run()
    found = [
      // An agent's PR, opened with my account and assigned to me, failing CI and in conflict.
      ghPr(1, {
        assigned: true,
        mergeable: 'CONFLICTING',
        mergeStateStatus: 'DIRTY',
        statusCheckRollup: [run('lint', 'COMPLETED', 'FAILURE')],
      }),
      // Someone else's PR I requested changes on at its head: on hold until they are addressed.
      ghPr(2, {
        author: { login: 'ana' },
        reviewDecision: 'CHANGES_REQUESTED',
        reviews: [{ ...review('enrique', HEAD), state: 'CHANGES_REQUESTED' }],
        mergeable: 'UNKNOWN',
        mergeStateStatus: 'UNKNOWN',
      }),
      // Someone else's, found by each search on its own.
      theirs(3, { requested: true }),
      theirs(4, { assigned: true }),
      theirs(5, { reviews: [review('enrique', 'older', undefined, 'APPROVED')] }),
      // Mine, found only by the author search: nobody asked me for anything.
      ghPr(6),
    ]
    const queue = await prs.listPrs(projectId, { refresh: true })
    const byNumber = (n: number) => queue.find((p) => p.number === n)
    expect(byNumber(1)).toMatchObject({
      waitingOn: 'others',
      status: 'pending',
      merge: 'conflicts',
      ci: 'failing',
      checks: [{ name: 'lint', state: 'fail' }],
    })
    expect(byNumber(2)).toMatchObject({
      waitingOn: 'me',
      status: 'on_hold',
      myReview: 'changes_requested',
      reviewDecision: 'CHANGES_REQUESTED',
      merge: 'checking',
      ci: 'none',
      open: true,
      mergedAt: null,
    })
    expect(byNumber(3)).toMatchObject({ waitingOn: 'me', status: 'pending' })
    expect(byNumber(4)).toMatchObject({ waitingOn: 'me', status: 'pending' })
    expect(byNumber(5)).toMatchObject({ waitingOn: 'me', status: 'reviewed', myReview: 'approved' })
    expect(byNumber(6)).toMatchObject({ waitingOn: 'others', status: 'pending', myReview: 'none' })
  })

  it('stores whether GitHub still asks me to review a PR, and keeps it when GitHub cannot answer', async () => {
    const { db, schema } = await import('#/db')
    const projectId = db.insert(schema.projects).values({ name: 'requested' }).returning().get().id
    db.insert(schema.repos)
      .values({
        projectId,
        name: 'app',
        repoPath: '/r/requested',
        baseBranch: 'main',
        githubRepo: 'acme/app',
      })
      .run()
    const flags = (q: { number: number; requested: boolean }[]) =>
      q.map((p) => `${p.number}:${p.requested}`).sort()
    found = [theirs(1, { requested: true }), theirs(2)]
    const first = await prs.listPrs(projectId, { refresh: true })
    // Served by the queue's rows: the switch's Just me as reviewer reads `requested` off them.
    expect(flags(first)).toEqual(['1:true', '2:false'])
    // The review given: GitHub's search no longer asks for it, and the refresh flips the flag.
    found = [theirs(1), theirs(2, { requested: true })]
    expect(flags(await prs.listPrs(projectId, { refresh: true }))).toEqual(['1:false', '2:true'])
    // GitHub out of reach: the stored values still answer.
    failing = new Set(['/r/requested'])
    expect(flags(await prs.listPrs(projectId))).toEqual(['1:false', '2:true'])
  })

  it('a hold set while a refresh reads GitHub about another repo keeps the PR ticket in Blocked', async () => {
    const { db, schema } = await import('#/db')
    const projectId = db.insert(schema.projects).values({ name: 'hold-in-refresh' }).returning().get().id
    const [web, api] = ['web', 'api'].map((name) =>
      db
        .insert(schema.repos)
        .values({
          projectId,
          name,
          repoPath: `/r/hold-${name}`,
          baseBranch: 'main',
          githubRepo: `acme/${name}`,
        })
        .returning()
        .get(),
    )
    const rowOf = (repoId: number, number: number) =>
      db
        .select()
        .from(schema.prs)
        .all()
        .find((p) => p.repoId === repoId && p.number === number)!
    const ticketOf = (prId: number) =>
      db
        .select()
        .from(schema.tickets)
        .all()
        .find((t) => t.prId === prId)!
    // Open: web#1 waiting on me, api#9 open.
    foundIn = { [web.repoPath]: [theirs(1)], [api.repoPath]: [theirs(9)] }
    await prs.listPrs(projectId, { refresh: true })
    expect(ticketOf(rowOf(web.id, 1).id).status).toBe('todo')
    // Next: I approve web#1, and api#9 has left the queue, so GitHub is asked about it; that answer waits.
    foundIn = {
      [web.repoPath]: [theirs(1, { reviews: [review('enrique', HEAD, undefined, 'APPROVED')] })],
      [api.repoPath]: [],
    }
    let release = () => {}
    stateHold = new Promise<void>((resolve) => (release = resolve))
    const refreshing = prs.refreshPrs(projectId, { explicit: true })
    await vi.waitFor(() => expect(rowOf(web.id, 1).reviewStage).toBe('reviewed'))
    // The PR is put on hold while the refresh still waits: its ticket goes to Blocked.
    prs.setPrHold(rowOf(web.id, 1).id, true, 'wait', 'enrique')
    expect(ticketOf(rowOf(web.id, 1).id).status).toBe('blocked')
    release()
    stateHold = null
    await refreshing
    expect(rowOf(web.id, 1).hold).toBe(true)
    expect(ticketOf(rowOf(web.id, 1).id).status).toBe('blocked')
    // Another refresh changes nothing about it.
    await prs.listPrs(projectId, { refresh: true })
    expect(ticketOf(rowOf(web.id, 1).id).status).toBe('blocked')
  })

  it('a repo moved to another project while its PRs refresh stores nothing in the project it left', async () => {
    const { db, schema } = await import('#/db')
    const repos = await import('./repos')
    const from = db.insert(schema.projects).values({ name: 'move-from' }).returning().get().id
    const to = db.insert(schema.projects).values({ name: 'move-to' }).returning().get().id
    const repo = db
      .insert(schema.repos)
      .values({
        projectId: from,
        name: 'app',
        repoPath: '/r/moving',
        baseBranch: 'main',
        githubRepo: 'acme/app',
      })
      .returning()
      .get()
    found = [theirs(1)]
    // The refresh of the old project waits on GitHub's search; the repo moves meanwhile.
    let release = () => {}
    holdNext.set('/r/moving', new Promise<void>((resolve) => (release = resolve)))
    const refreshing = prs.refreshPrs(from, { explicit: true })
    await vi.waitFor(() => expect(searches.get('/r/moving')).toBe(1))
    await repos.updateRepo(repo.id, { projectId: to }, 'enrique')
    release()
    await refreshing
    const prsIn = (projectId: number) =>
      db
        .select()
        .from(schema.prs)
        .all()
        .filter((p) => p.projectId === projectId)
        .map((p) => p.number)
    const ticketsIn = (projectId: number) =>
      db
        .select()
        .from(schema.tickets)
        .all()
        .filter((t) => t.projectId === projectId && t.prId !== null).length
    expect(prsIn(from)).toEqual([])
    expect(ticketsIn(from)).toBe(0)
    // The project the repo is in now stores its PRs, with their tickets, and the old one still has none.
    await prs.refreshPrs(to, { explicit: true })
    expect(prsIn(to)).toEqual([1])
    expect(ticketsIn(to)).toBe(1)
    expect(prsIn(from)).toEqual([])
    expect(ticketsIn(from)).toBe(0)
  })

  it('a refresh that cannot read my GitHub login fails and keeps the stored rows as they were', async () => {
    const { db, schema } = await import('#/db')
    const projectId = db.insert(schema.projects).values({ name: 'login-read' }).returning().get().id
    db.insert(schema.repos)
      .values({ projectId, name: 'app', repoPath: '/r/login', baseBranch: 'main', githubRepo: 'acme/app' })
      .run()
    // #1 is ana's PR I approved; #2 is mine.
    found = [theirs(1, { reviews: [review('enrique', HEAD, undefined, 'APPROVED')] }), ghPr(2)]
    await prs.listPrs(projectId, { refresh: true })
    const stored = () =>
      db
        .select()
        .from(schema.prs)
        .all()
        .filter((p) => p.projectId === projectId)
        .map((p) => `${p.number} ${p.waitingOn} ${p.reviewStage} ${p.myReview}`)
        .sort()
    const before = stored()
    expect(before).toEqual(['1 me reviewed approved', '2 others pending none'])
    // gh api user fails once while the PR lists answer: the refresh says so, and nothing it cannot know is written.
    loginFailing.add('/r/login')
    await expect(prs.refreshPrs(projectId, { explicit: true })).rejects.toThrow()
    expect(stored()).toEqual(before)
  })

  it('answers from the stored rows without a refresh: the stages survive with GitHub out of reach', async () => {
    const { db, schema } = await import('#/db')
    const projectId = db.insert(schema.projects).values({ name: 'stored' }).returning().get().id
    db.insert(schema.repos)
      .values({ projectId, name: 'app', repoPath: '/r/stored', baseBranch: 'main', githubRepo: 'acme/app' })
      .run()
    found = [
      theirs(1, { reviews: [review('enrique', HEAD)] }),
      theirs(2, { reviews: [review('enrique', HEAD, undefined, 'APPROVED')] }),
      ghPr(3, { mergedAt: new Date().toISOString() }),
      ghPr(4),
    ]
    const status = (q: { number: number; status: string; waitingOn: string }[]) =>
      q.map((p) => `${p.number}:${p.waitingOn}:${p.status}`).sort()
    const first = await prs.listPrs(projectId, { refresh: true })
    expect(status(first)).toEqual(['1:me:on_hold', '2:me:reviewed', '3:others:done', '4:others:pending'])
    // Nothing reaches GitHub now: a refresh would fail.
    failing = new Set(['/r/stored'])
    expect(status(await prs.listPrs(projectId))).toEqual(status(first))
  })

  it('keeps merged PRs under done in their filter, drops closed ones, and leaves them out of the open readers', async () => {
    const { db, schema } = await import('#/db')
    const features = await import('./features')
    const needs = await import('./needs')
    const summary = await import('./summary')
    const projectId = db.insert(schema.projects).values({ name: 'merged' }).returning().get().id
    db.insert(schema.repos)
      .values({ projectId, name: 'app', repoPath: '/r/merged', baseBranch: 'main', githubRepo: 'acme/app' })
      .run()
    found = [theirs(20), ghPr(21), theirs(22), ghPr(23)]
    await prs.refreshPrs(projectId)
    // 20 and 21 land, 22 is closed without merging; 24 was merged long ago, out of the window.
    const mergedAt = new Date().toISOString()
    const longAgo = new Date(Date.now() - 30 * 86_400_000).toISOString()
    found = [
      theirs(20, { mergedAt, reviews: [review('enrique', HEAD, undefined, 'APPROVED')] }),
      ghPr(21, { mergedAt }),
      ghPr(23),
      ghPr(24, { mergedAt: longAgo }),
    ]
    const queue = await prs.listPrs(projectId, { refresh: true })
    const byNumber = (n: number) => queue.find((p) => p.number === n)
    expect(byNumber(20)).toMatchObject({ waitingOn: 'me', status: 'done', open: false, mergedAt })
    expect(byNumber(21)).toMatchObject({ waitingOn: 'others', status: 'done', open: false, mergedAt })
    expect(byNumber(22)).toBeUndefined()
    expect(byNumber(24)).toBeUndefined()
    expect(byNumber(23)).toMatchObject({ status: 'pending', open: true })

    // The open-only readers do not see them: the summary's PRs to review, merge order, branch links.
    expect(summary.getSummary(projectId, { humans: [] }).projects[0]!.needsYou.prs).toEqual([])
    const base = features.createTicket(projectId, { title: 'base', branch: 'feat/21' }, 'claude')
    const top = features.createTicket(projectId, { title: 'top', branch: 'feat/23' }, 'claude')
    await needs.changeTicket(top.id, { needs: [base.id] }, 'claude', { agent: true })
    expect((await prs.listPrs(projectId)).find((p) => p.number === 23)!.mergeAfter).toEqual([])
    expect(features.getTicketFull(base.id).pr).toBeNull()
    // Named by its number, the ticket still finds it, done.
    const named = features.createTicket(projectId, { title: 'named', prNumber: 21 }, 'claude')
    expect(features.getTicketFull(named.id).pr).toMatchObject({ queue: { open: false, status: 'done' } })
  })

  it('holds an open PR in either filter, releases it to its stage, and keeps the hold when it merges', async () => {
    const { db, schema } = await import('#/db')
    const projectId = db.insert(schema.projects).values({ name: 'hold' }).returning().get().id
    db.insert(schema.repos)
      .values({ projectId, name: 'app', repoPath: '/r/hold', baseBranch: 'main', githubRepo: 'acme/app' })
      .run()
    found = [theirs(30, { reviews: [review('enrique', HEAD, undefined, 'APPROVED')] }), ghPr(31)]
    const queue = await prs.listPrs(projectId, { refresh: true })
    const id = (n: number) => queue.find((p) => p.number === n)!.id
    expect(prs.setPrHold(id(30), true, 'wait for the release', 'enrique').status).toBe('on_hold')
    expect(prs.setPrHold(id(31), true, 'mine waits too', 'enrique').status).toBe('on_hold')
    expect(prs.setPrHold(id(30), false, '', 'enrique').status).toBe('reviewed')
    // Held through a refresh that finds it merged: the hold stays, and merged wins.
    found = [theirs(30), ghPr(31, { mergedAt: new Date().toISOString() })]
    const after = await prs.listPrs(projectId, { refresh: true })
    expect(after.find((p) => p.number === 31)).toMatchObject({
      hold: true,
      holdNote: 'mine waits too',
      status: 'done',
    })
    expect(prs.setPrHold(id(31), true, 'still', 'enrique').status).toBe('done')
    expect(after.find((p) => p.number === 30)).toMatchObject({ hold: false, status: 'pending' })
  })

  it("lists a merged PR in the summary's done on the day it left the queue, not again on later days", async () => {
    const { db, schema } = await import('#/db')
    const summary = await import('./summary')
    const projectId = db.insert(schema.projects).values({ name: 'done days' }).returning().get().id
    db.insert(schema.repos)
      .values({ projectId, name: 'app', repoPath: '/r/days', baseBranch: 'main', githubRepo: 'acme/app' })
      .run()
    // Local times, so each is on the calendar day it says whatever the machine's time zone.
    const at = (day: number, hour: number) => new Date(2026, 9, day, hour)
    const done = (day: number) =>
      summary
        .getSummary(projectId, { now: at(day, 18), humans: [] })
        .projects[0]!.doneToday.prs.map((p) => ({ number: p.number, closedAt: p.closedAt }))
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(at(1, 10))
    found = [ghPr(40), ghPr(41)]
    await prs.refreshPrs(projectId)
    vi.setSystemTime(at(2, 10))
    // 40 merged; 42 was merged the day before and never in the queue open.
    found = [
      ghPr(40, { mergedAt: at(2, 9).toISOString() }),
      ghPr(41),
      ghPr(42, { mergedAt: at(1, 9).toISOString() }),
    ]
    await prs.refreshPrs(projectId)
    vi.setSystemTime(at(3, 10))
    // Fetched merged again, and 41 leaves the queue some other way.
    found = [ghPr(40, { mergedAt: at(2, 9).toISOString() }), ghPr(42, { mergedAt: at(1, 9).toISOString() })]
    await prs.refreshPrs(projectId)
    vi.setSystemTime(at(4, 10))
    await prs.refreshPrs(projectId)
    expect(done(1)).toEqual([{ number: 42, closedAt: at(1, 9).toISOString() }])
    expect(done(2)).toEqual([{ number: 40, closedAt: at(2, 10).toISOString() }])
    expect(done(3)).toEqual([{ number: 41, closedAt: at(3, 10).toISOString() }])
    expect(done(4)).toEqual([])
  })

  it('lists the other repos when one repo fails, the merged searches included, and throws only when all do', async () => {
    const { db, schema } = await import('#/db')
    const projectId = db.insert(schema.projects).values({ name: 'two repos' }).returning().get().id
    db.insert(schema.repos)
      .values([
        { projectId, name: 'app', repoPath: '/r/ok', baseBranch: 'main', githubRepo: 'acme/app' },
        { projectId, name: 'api', repoPath: '/r/broken', baseBranch: 'main', githubRepo: 'acme/api' },
      ])
      .run()
    foundIn = { '/r/ok': [ghPr(50), ghPr(51, { mergedAt: new Date().toISOString() })] }
    failing = new Set(['/r/broken'])
    const queue = await prs.listPrs(projectId, { refresh: true })
    expect(queue.map((p) => `${p.number}:${p.status}`).sort()).toEqual(['50:pending', '51:done'])
    failing = new Set(['/r/ok', '/r/broken'])
    await expect(prs.listPrs(projectId, { refresh: true })).rejects.toThrow('gh pr list failed')
  })
  it('finds the GitHub name of a repo added while gh was signed out, at the refresh after signing in', async () => {
    const { db, schema } = await import('#/db')
    const projectId = db.insert(schema.projects).values({ name: 'added signed out' }).returning().get().id
    db.insert(schema.repos)
      .values({
        projectId,
        name: 'app',
        repoPath: '/r/added-signed-out',
        baseBranch: 'main',
        githubRepo: null,
      })
      .run()
    foundIn = { '/r/added-signed-out': [ghPr(1)] }
    expect(await prs.listPrs(projectId, { refresh: true })).toEqual([])
    githubNames = { '/r/added-signed-out': 'acme/app' }
    const queue = await prs.listPrs(projectId, { refresh: true })
    expect(queue.map((p) => p.number)).toEqual([1])
    expect(
      db.select().from(schema.repos).where(eq(schema.repos.projectId, projectId)).get()!.githubRepo,
    ).toBe('acme/app')
  })

  it("keeps a repo's GitHub name when its path is changed while gh cannot reach GitHub", async () => {
    const { db, schema } = await import('#/db')
    const repos = await import('./repos')
    const projectId = db.insert(schema.projects).values({ name: 'path edit signed out' }).returning().get().id
    const repo = db
      .insert(schema.repos)
      .values({
        projectId,
        name: 'shop',
        repoPath: '/r/shop-old',
        baseBranch: 'main',
        githubRepo: 'acme/shop',
      })
      .returning()
      .get()
    // A checkout of the same GitHub repo at the new path, with no answer from gh (it is out of reach): its origin says.
    const moved = gitCheckout('https://github.com/acme/shop.git')
    githubNames = {}
    const updated = await repos.updateRepo(repo.id, { repoPath: moved }, 'enrique')
    expect(updated).toMatchObject({ repoPath: moved, githubRepo: 'acme/shop' })
  })

  it("takes the new checkout's GitHub name when its path is changed while gh cannot reach GitHub, not the old one's", async () => {
    const { db, schema } = await import('#/db')
    const repos = await import('./repos')
    const projectId = db.insert(schema.projects).values({ name: 'path edit other repo' }).returning().get().id
    const repo = db
      .insert(schema.repos)
      .values({
        projectId,
        name: 'wrong',
        repoPath: '/r/wrong-old',
        baseBranch: 'main',
        githubRepo: 'acme/wrong',
      })
      .returning()
      .get()
    githubNames = {}
    const updated = await repos.updateRepo(
      repo.id,
      { repoPath: gitCheckout('https://github.com/acme/right.git') },
      'enrique',
    )
    expect(updated.githubRepo).toBe('acme/right')
  })

  it('leaves a repo without a GitHub name when its new checkout has no GitHub remote, and the refresh still answers', async () => {
    const { db, schema } = await import('#/db')
    const repos = await import('./repos')
    const projectId = db.insert(schema.projects).values({ name: 'path edit no remote' }).returning().get().id
    const repo = db
      .insert(schema.repos)
      .values({
        projectId,
        name: 'cold',
        repoPath: '/r/cold-old',
        baseBranch: 'main',
        githubRepo: 'acme/cold',
      })
      .returning()
      .get()
    githubNames = {}
    const updated = await repos.updateRepo(repo.id, { repoPath: gitCheckout() }, 'enrique')
    expect(updated.githubRepo).toBeNull()
    expect(await prs.listPrs(projectId, { refresh: true })).toEqual([])
  })

  it('does not fail the refresh of a project when a repo with no name is removed while its name is looked up', async () => {
    const { db, schema } = await import('#/db')
    const projectId = db
      .insert(schema.projects)
      .values({ name: 'removed while looked up' })
      .returning()
      .get().id
    const gone = db
      .insert(schema.repos)
      .values({ projectId, name: 'gone', repoPath: '/r/removed-while-looked-up', baseBranch: 'main' })
      .returning()
      .get()
    db.insert(schema.repos)
      .values({
        projectId,
        name: 'kept',
        repoPath: '/r/kept-while-looked-up',
        baseBranch: 'main',
        githubRepo: 'acme/kept',
      })
      .run()
    foundIn = { '/r/kept-while-looked-up': [ghPr(1)] }
    githubNames = {}
    // The repo is removed by the time its name comes back from gh.
    Object.defineProperty(githubNames, '/r/removed-while-looked-up', {
      enumerable: true,
      get: () => {
        db.delete(schema.repos).where(eq(schema.repos.id, gone.id)).run()
        return 'acme/gone'
      },
    })
    const queue = await prs.listPrs(projectId, { refresh: true })
    expect(queue.map((p) => p.number)).toEqual([1])
  })

  it('records the merge of a PR that left the queue unseen on its ticket timeline, once, as the merges seen in the lists', async () => {
    const features = await import('./features')
    const workTimeline = await import('./workTimeline')
    const { projectId } = await queueProject('merge-event-left-queue')
    const mine = features.createTicket(projectId, { title: 'mine', prNumber: 1 }, 'claude')
    const ana = features.createTicket(projectId, { title: "ana's", prNumber: 2 }, 'claude')
    const closed = features.createTicket(projectId, { title: 'closed', prNumber: 3 }, 'claude')
    found = [ghPr(1), theirs(2), ghPr(3)]
    await prs.refreshPrs(projectId)
    // Two merged and one closed, and no search lists them any more: GitHub's state for each is all the refresh learns.
    found = []
    const mergedAt = new Date().toISOString()
    states = { 1: 'MERGED', 2: 'MERGED', 3: 'CLOSED' }
    mergedAts = { 1: mergedAt, 2: mergedAt }
    await prs.refreshPrs(projectId)
    await prs.refreshPrs(projectId)
    const merges = (ticketId: number) =>
      workTimeline
        .ticketTimeline(ticketId)
        .events.filter((e) => e.kind === 'merge')
        .map((e) => e.note)
    expect(merges(mine.id)).toEqual(['PR #1 merged'])
    expect(merges(ana.id)).toEqual(['PR #2 merged'])
    expect(merges(closed.id)).toEqual([])
  })

  it('reads a review posted with a short SHA as of the current head, and one of another commit as older', async () => {
    const reviews = await import('./reviews')
    const { projectId } = await queueProject('short-sha-review')
    found = [ghPr(1), ghPr(2)]
    await prs.refreshPrs(projectId)
    reviews.postResult(
      projectId,
      { prNumber: 1, sha: HEAD.slice(0, 7), verdict: 'SHIP', summaryMd: '' },
      'claude',
    )
    reviews.postResult(projectId, { prNumber: 2, sha: 'ffffff0', verdict: 'SHIP', summaryMd: '' }, 'claude')
    const queue = await prs.listPrs(projectId)
    expect(queue.find((p) => p.number === 1)!.latestReview).toMatchObject({ sha: 'a1b2c3d', fresh: true })
    expect(queue.find((p) => p.number === 2)!.latestReview).toMatchObject({ sha: 'ffffff0', fresh: false })
  })

  it('drops the PRs of a repo whose path now points at another GitHub repo, and keeps them when it is another checkout of the same one', async () => {
    const { db, schema } = await import('#/db')
    const repos = await import('./repos')
    const { projectId } = await queueProject('repointed-repo')
    const repo = db.select().from(schema.repos).where(eq(schema.repos.projectId, projectId)).get()!
    found = [ghPr(1), ghPr(2)]
    await prs.refreshPrs(projectId)
    await prs.setPrHold((await storedPr(projectId, 1)).row.id, true, 'wait for legal', 'enrique')
    // A second checkout of the same GitHub repo: its PRs are the same, and so are the rows.
    const same = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-same-'))
    fs.mkdirSync(path.join(same, '.git'))
    githubNames = { [same]: 'acme/app' }
    await repos.updateRepo(repo.id, { repoPath: same }, 'enrique')
    expect((await storedPr(projectId, 1)).row.holdNote).toBe('wait for legal')
    // Renamed on GitHub, same checkout: the same PRs, still its own.
    await repos.updateRepo(repo.id, { githubRepo: 'acme/app-renamed' }, 'enrique')
    expect((await storedPr(projectId, 1)).row.holdNote).toBe('wait for legal')
    // Another GitHub repo: the old PRs are not its, and its own come in at the refresh.
    const right = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-right-'))
    fs.mkdirSync(path.join(right, '.git'))
    githubNames = { [right]: 'acme/right' }
    foundIn = {
      [right]: [
        ghPr(1, { title: 'right one' }),
        ghPr(2, { title: 'right two', mergedAt: new Date().toISOString() }),
      ],
    }
    await repos.updateRepo(repo.id, { repoPath: right }, 'enrique')
    const queue = await prs.listPrs(projectId, { refresh: true })
    expect(queue.map((p) => `${p.number}:${p.title}:${p.status}`).sort()).toEqual([
      '1:right one:pending',
      '2:right two:done',
    ])
    expect(queue.find((p) => p.number === 1)!.holdNote).toBe('')
  })

  it('says a repo folder that is gone is gone, not that gh is missing', async () => {
    const { db, schema } = await import('#/db')
    const host = await import('./hostTools')
    const gone = path.join(tmp, 'moved-away')
    const projectId = db.insert(schema.projects).values({ name: 'folder gone' }).returning().get().id
    db.insert(schema.repos)
      .values({ projectId, name: 'app', repoPath: gone, baseBranch: 'main', githubRepo: 'acme/app' })
      .run()
    // gh is found and signed in; the repo's checkout was moved or deleted after it was added.
    realGh = new Set([gone])
    host.setHostTools(host.hostToolsWith({}))
    try {
      const refresh = prs.listPrs(projectId, { refresh: true })
      await expect(refresh).rejects.toThrow(`${gone} does not exist: the repo's folder was moved or deleted`)
      await expect(refresh).rejects.toMatchObject({ status: 409 })
      await expect(refresh).rejects.not.toThrow(/not found|install|ENOENT/)
      // Before any check ran, the same.
      host.setHostTools(null)
      await expect(prs.listPrs(projectId, { refresh: true })).rejects.toThrow(`${gone} does not exist`)
    } finally {
      host.setHostTools(null)
    }
  })
  it('says a file at the repo path is not a folder, not that gh is missing', async () => {
    const { db, schema } = await import('#/db')
    const file = path.join(tmp, 'a-file-not-a-checkout')
    fs.writeFileSync(file, '')
    const projectId = db.insert(schema.projects).values({ name: 'file repo' }).returning().get().id
    db.insert(schema.repos)
      .values({ projectId, name: 'app', repoPath: file, baseBranch: 'main', githubRepo: 'acme/app' })
      .run()
    // The spawn cannot start in a file: Windows reports it as gh's own ENOENT, before any check ran.
    realGh = new Set([file])
    const refresh = prs.listPrs(projectId, { refresh: true })
    await expect(refresh).rejects.toThrow(`${file} is not a folder`)
    await expect(refresh).rejects.toMatchObject({ status: 409 })
    await expect(refresh).rejects.not.toThrow(/not found|install|ENOENT/)
  })
  it('says gh is missing or signed out, and the fix, instead of what the spawn said', async () => {
    const { db, schema } = await import('#/db')
    const host = await import('./hostTools')
    const projectId = db.insert(schema.projects).values({ name: 'no gh' }).returning().get().id
    db.insert(schema.repos)
      .values({ projectId, name: 'app', repoPath: '/r/no-gh', baseBranch: 'main', githubRepo: 'acme/app' })
      .run()
    // Missing, before any check ran: the spawn's ENOENT says so.
    ghMissing = true
    const missing = prs.listPrs(projectId, { refresh: true })
    await expect(missing).rejects.toMatchObject({ status: 502 })
    await expect(missing).rejects.toThrow(
      /gh was not found on the board's PATH: install the GitHub CLI \(https:\/\/cli\.github\.com\)/,
    )
    await expect(missing).rejects.not.toThrow(/ENOENT/)
    // The same over REST, as the PR page shows it.
    const { api } = await import('./api')
    const { api: guard } = await import('./http')
    const handle = guard(({ request, actor }: { request: Request; actor: string }) =>
      api.handle(request, actor),
    )
    const res = await handle({
      request: new Request(`http://localhost/api/projects/${projectId}/prs?refresh=1`),
      actor: 'enrique',
    })
    expect(res.status).toBe(502)
    expect(((await res.json()) as { error: string }).error).toMatch(/^gh was not found.*gh auth login/)
    // Signed out, as the last check found: the searches fail with gh's own words, the error says sign in.
    ghMissing = false
    failing = new Set(['/r/no-gh'])
    host.setHostTools(host.hostToolsWith({ gh: { path: '/usr/bin/gh', version: '2.0.0', signedIn: false } }))
    try {
      await expect(prs.listPrs(projectId, { refresh: true })).rejects.toThrow(
        'gh is not signed in: run gh auth login on this machine, then Check again',
      )
    } finally {
      host.setHostTools(null)
    }
  })
  it('says which PR to merge first when the ticket of a PR needs another ticket with an open PR', async () => {
    const { db, schema } = await import('#/db')
    const features = await import('./features')
    const needs = await import('./needs')
    const projectId = db.insert(schema.projects).values({ name: 'stacked' }).returning().get().id
    db.insert(schema.repos)
      .values({ projectId, name: 'app', repoPath: '/r/app', baseBranch: 'main', githubRepo: 'acme/app' })
      .run()
    found = [ghPr(10, { assigned: true }), ghPr(11, { assigned: true }), ghPr(12, { assigned: true })]
    const base = features.createTicket(projectId, { title: 'base', branch: 'feat/10' }, 'claude')
    const top = features.createTicket(projectId, { title: 'top', branch: 'feat/11', prNumber: 11 }, 'claude')
    // A need whose PR is outside the queue still counts while its ticket is open; once done, not.
    const outside = features.createTicket(projectId, { title: 'outside', prNumber: 99 }, 'claude')
    const other = features.createTicket(projectId, { title: 'other', branch: 'feat/12' }, 'claude')
    await needs.changeTicket(top.id, { needs: [base.id, outside.id] }, 'claude', { agent: true })
    await needs.changeTicket(other.id, { needs: [outside.id] }, 'claude', { agent: true })
    features.updateTicket(outside.id, { status: 'done' }, 'me')
    const queue = await prs.listPrs(projectId, { refresh: true })
    const byNumber = (n: number) => queue.find((p) => p.number === n)!
    expect(byNumber(11).mergeAfter).toEqual([
      {
        ticketId: base.id,
        title: 'base',
        repoId: byNumber(10).repoId,
        number: 10,
        url: 'https://github.com/acme/app/pull/10',
      },
    ])
    expect(byNumber(10).mergeAfter).toEqual([])
    expect(byNumber(12).mergeAfter).toEqual([])
    features.updateTicket(outside.id, { status: 'review' }, 'me')
    expect((await prs.listPrs(projectId)).find((p) => p.number === 12)!.mergeAfter).toMatchObject([
      { ticketId: outside.id, number: 99, url: 'https://github.com/acme/app/pull/99' },
    ])
  })
})

/** A project with one GitHub repo, which the refreshes in these tests read from `found`. */
async function queueProject(name: string) {
  const { db, schema } = await import('#/db')
  const projectId = db.insert(schema.projects).values({ name }).returning().get().id
  const repoId = db
    .insert(schema.repos)
    .values({ projectId, name: 'app', repoPath: `/r/${name}`, baseBranch: 'main', githubRepo: 'acme/app' })
    .returning()
    .get().id
  return { projectId, repoId }
}

/** Lets every refresh that can run without a held search run to its end: the searches here answer at once. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

/** PR `number` as stored, with the PR ticket its row holds (undefined when it has none). */
async function storedPr(projectId: number, number: number) {
  const { db, schema } = await import('#/db')
  const row = db
    .select()
    .from(schema.prs)
    .where(and(eq(schema.prs.projectId, projectId), eq(schema.prs.number, number)))
    .get()!
  const ticket = db.select().from(schema.tickets).where(eq(schema.tickets.prId, row.id)).get()
  return { row, ticket }
}

describe('PR tickets', () => {
  it('opens one for each open PR of the queue, in the stage its status has, and never a second', async () => {
    const { db, schema } = await import('#/db')
    const { projectId, repoId } = await queueProject('pr-tickets-open')
    found = [
      ghPr(1),
      theirs(2, { reviews: [review('enrique', HEAD, undefined, 'APPROVED')] }),
      ghPr(3, { isDraft: true }),
      ghPr(4, { mergedAt: new Date().toISOString() }),
    ]
    await prs.refreshPrs(projectId)
    // Two refreshes at once: each checks and inserts in one synchronous step, so neither opens a second.
    await Promise.all([prs.refreshPrs(projectId), prs.refreshPrs(projectId)])
    const own = db
      .select()
      .from(schema.tickets)
      .all()
      .filter((t) => t.projectId === projectId && t.prId !== null)
    expect(own.map((t) => t.prNumber).sort()).toEqual([1, 2, 3])
    const one = (await storedPr(projectId, 1)).ticket!
    expect(one).toMatchObject({
      title: 'PR #1: pr 1',
      status: 'todo',
      repoId,
      prNumber: 1,
      createdBy: 'board',
      branch: '',
      body: 'https://github.com/acme/app/pull/1',
      archivedAt: null,
    })
    expect((await storedPr(projectId, 2)).ticket).toMatchObject({ title: 'PR #2: pr 2', status: 'review' })
    expect((await storedPr(projectId, 3)).ticket).toMatchObject({ status: 'todo' })
    // First seen merged: no ticket.
    expect((await storedPr(projectId, 4)).ticket).toBeUndefined()
    const queue = await prs.listPrs(projectId)
    expect(queue.find((p) => p.number === 1)!.ticket).toEqual({
      id: one.id,
      title: 'PR #1: pr 1',
      status: 'todo',
    })
    expect(queue.find((p) => p.number === 4)!.ticket).toBeNull()
  })

  it('opens its ticket while another connection holds the write lock, waiting for it instead of failing', async () => {
    const { db, schema } = await import('#/db')
    // A stored open PR without a ticket, in a project with no GitHub repo: the refresh only opens its ticket.
    const projectId = db.insert(schema.projects).values({ name: 'pr-tickets-locked' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId, name: 'app', repoPath: '/r/pr-tickets-locked', baseBranch: 'main' })
      .returning()
      .get().id
    const now = new Date().toISOString()
    db.insert(schema.prs)
      .values({
        projectId,
        repoId,
        number: 9002,
        title: 'Locked PR',
        url: 'https://example.invalid/pr/9002',
        author: 'someone',
        headRef: 'locked-branch',
        baseRef: 'main',
        headSha: 'abcdef1234567',
        waitingOn: 'me',
        updatedAt: now,
        fetchedAt: now,
      })
      .run()
    // Another connection, on a thread of its own (this one blocks while it waits for the lock), takes
    // the write lock, writes, and commits 300 ms later.
    const locker = new Worker(
      `const { parentPort, workerData } = require('node:worker_threads')
      const Database = require(workerData.driver)
      const other = new Database(workerData.file)
      other.prepare('BEGIN IMMEDIATE').run()
      other.prepare('INSERT INTO projects (name) VALUES (?)').run('pr-tickets-locker')
      parentPort.postMessage('locked')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300)
      other.prepare('COMMIT').run()
      other.close()`,
      {
        eval: true,
        workerData: {
          driver: createRequire(import.meta.url).resolve('better-sqlite3'),
          file: path.join(tmp, 'board.db'),
        },
      },
    )
    const done = new Promise<void>((resolve, reject) => {
      locker.once('error', reject)
      locker.once('exit', () => resolve())
    })
    await new Promise<void>((resolve, reject) => {
      locker.once('message', () => resolve())
      locker.once('error', reject)
    })
    try {
      await prs.refreshPrs(projectId)
    } finally {
      await done
    }
    expect((await storedPr(projectId, 9002)).ticket).toMatchObject({
      title: 'PR #9002: Locked PR',
      status: 'todo',
    })
    expect(
      db.select().from(schema.projects).where(eq(schema.projects.name, 'pr-tickets-locker')).get(),
    ).toBeDefined()
  })

  it('opens one for a stored open PR of a project with no GitHub repo, at the next refresh', async () => {
    const { db, schema } = await import('#/db')
    const projectId = db.insert(schema.projects).values({ name: 'pr-tickets-seeded' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId, name: 'app', repoPath: '/r/pr-tickets-seeded', baseBranch: 'main' })
      .returning()
      .get().id
    const now = new Date().toISOString()
    db.insert(schema.prs)
      .values({
        projectId,
        repoId,
        number: 9001,
        title: 'Seeded PR',
        url: 'https://example.invalid/pr/9001',
        author: 'someone',
        headRef: 'seed-branch',
        baseRef: 'main',
        headSha: 'abcdef1234567',
        waitingOn: 'me',
        updatedAt: now,
        fetchedAt: now,
      })
      .run()
    await prs.refreshPrs(projectId)
    expect((await storedPr(projectId, 9001)).ticket).toMatchObject({
      title: 'PR #9001: Seeded PR',
      status: 'todo',
    })
  })

  it("titles it with its number and the PR's whole title, and says where one is too long for a ticket", async () => {
    const { projectId } = await queueProject('pr-tickets-title')
    found = [ghPr(5, { title: 'x'.repeat(120) }), ghPr(6, { title: 'y'.repeat(250) })]
    await prs.refreshPrs(projectId)
    expect((await storedPr(projectId, 5)).ticket!.title).toBe(`PR #5: ${'x'.repeat(120)}`)
    const cut = (await storedPr(projectId, 6)).ticket!.title
    expect(cut).toHaveLength(200)
    expect(cut).toMatch(/^PR #6: y+…$/)
  })

  it('gives no ticket to a PR a feature ticket names, by number or by branch, but opens one for a PR a feature names by another number', async () => {
    const features = await import('./features')
    const { projectId } = await queueProject('pr-tickets-feature')
    const seven = features.createTicket(projectId, { title: 'seven', prNumber: 7 }, 'claude')
    const eight = features.createTicket(projectId, { title: 'eight', branch: 'feat/8' }, 'claude')
    // Its branch is PR 9's, but it names PR 99: it claims no PR by its branch.
    features.createTicket(projectId, { title: 'other', branch: 'feat/9', prNumber: 99 }, 'claude')
    found = [ghPr(7), ghPr(8), ghPr(9)]
    const queue = await prs.listPrs(projectId, { refresh: true })
    const byNumber = (n: number) => queue.find((p) => p.number === n)!
    expect((await storedPr(projectId, 7)).ticket).toBeUndefined()
    expect((await storedPr(projectId, 8)).ticket).toBeUndefined()
    expect((await storedPr(projectId, 9)).ticket).toMatchObject({ title: 'PR #9: pr 9' })
    // The card opens the feature ticket that names the PR; `tickets` lists only those.
    expect(byNumber(7).ticket).toEqual({ id: seven.id, title: 'seven', status: 'todo' })
    expect(byNumber(8).ticket).toEqual({ id: eight.id, title: 'eight', status: 'todo' })
    expect(byNumber(7).tickets.map((t) => t.id)).toEqual([seven.id])
    expect(byNumber(9).ticket).toMatchObject({ title: 'PR #9: pr 9' })
    expect(byNumber(9).tickets).toEqual([])
  })

  it('is live again at the next refresh once no feature ticket names its PR, and a ticket cancelled by hand stays cancelled', async () => {
    const features = await import('./features')
    const { projectId } = await queueProject('pr-ticket-live-again')
    found = [ghPr(1), ghPr(2), ghPr(3), ghPr(4)]
    await prs.refreshPrs(projectId)
    // PR 1 is named, then renumbered to PR 2; PR 3 is named, then its feature ticket is deleted.
    const renumbered = features.createTicket(projectId, { title: 'renumbered', prNumber: 1 }, 'claude')
    features.updateTicket(renumbered.id, { prNumber: 2 }, 'claude', { agent: true })
    const deleted = features.createTicket(projectId, { title: 'deleted', prNumber: 3 }, 'claude')
    await features.deleteTicket(deleted.id, 'enrique')
    // PR 4's own ticket is cancelled by hand: no feature ticket names it, and it stays cancelled.
    features.updateTicket((await storedPr(projectId, 4)).ticket!.id, { status: 'cancelled' }, 'enrique')
    await prs.refreshPrs(projectId)
    expect((await storedPr(projectId, 1)).ticket).toMatchObject({ status: 'todo' })
    expect((await storedPr(projectId, 3)).ticket).toMatchObject({ status: 'todo' })
    expect((await storedPr(projectId, 2)).ticket).toMatchObject({ status: 'cancelled' })
    expect((await storedPr(projectId, 4)).ticket).toMatchObject({ status: 'cancelled' })
  })

  it('stays cancelled when a person deletes the stage it was cancelled in, and stays archived when its feature ticket lets go', async () => {
    const features = await import('./features')
    const stages = await import('./stages')
    const { projectId } = await queueProject('pr-ticket-person-cancelled')
    found = [ghPr(1), ghPr(2)]
    await prs.refreshPrs(projectId)
    // PR 1's own ticket is cancelled by hand in a stage of its own, which is then deleted into another cancelled stage.
    const wontDo = stages.createStage(projectId, { name: 'Wont do', kind: 'cancelled' }, 'enrique')
    features.updateTicket((await storedPr(projectId, 1)).ticket!.id, { status: wontDo.key }, 'enrique')
    const cancelled = stages.listStages(projectId).find((s) => s.kind === 'cancelled' && s.id !== wontDo.id)!
    stages.deleteStage(projectId, wontDo.id, { moveTo: cancelled.key }, 'enrique')
    await prs.refreshPrs(projectId)
    expect((await storedPr(projectId, 1)).ticket).toMatchObject({ status: cancelled.key })
    // PR 2's own ticket is taken over by a feature ticket, then archived by the human; the feature ticket lets go.
    const took = features.createTicket(projectId, { title: 'took', prNumber: 2 }, 'claude')
    const own = (await storedPr(projectId, 2)).ticket!
    features.archiveTicket(own.id, 'enrique')
    features.updateTicket(took.id, { prNumber: null }, 'claude', { agent: true })
    await prs.refreshPrs(projectId)
    const { db, schema } = await import('#/db')
    const stored = db.select().from(schema.tickets).where(eq(schema.tickets.id, own.id)).get()!
    expect(stored).toMatchObject({ status: 'cancelled' })
    expect(stored.archivedAt).not.toBeNull()
  })

  it("gives no ticket to a PR a feature ticket names in another of its repos, and posts that PR's reviews on it", async () => {
    const { db, schema } = await import('#/db')
    const features = await import('./features')
    const reviews = await import('./reviews')
    const { projectId, repoId } = await queueProject('pr-tickets-other-repo')
    const webId = db
      .insert(schema.repos)
      .values({
        projectId,
        name: 'web',
        repoPath: '/r/pr-tickets-other-repo-web',
        baseBranch: 'main',
        githubRepo: 'acme/web',
      })
      .returning()
      .get().id
    const spans = features.createTicket(
      projectId,
      {
        title: 'spans both',
        repos: [
          { repoId, branch: 'feat/1', prNumber: 1 },
          { repoId: webId, branch: 'feat/2', prNumber: 2 },
        ],
      },
      'claude',
    )
    foundIn = { '/r/pr-tickets-other-repo': [ghPr(1)], '/r/pr-tickets-other-repo-web': [ghPr(2)] }
    const queue = await prs.listPrs(projectId, { refresh: true })
    expect((await storedPr(projectId, 1)).ticket).toBeUndefined()
    expect((await storedPr(projectId, 2)).ticket).toBeUndefined()
    expect(queue.find((p) => p.number === 1)!.ticket).toEqual({
      id: spans.id,
      title: 'spans both',
      status: 'todo',
    })
    expect(queue.find((p) => p.number === 2)!.ticket).toEqual({
      id: spans.id,
      title: 'spans both',
      status: 'todo',
    })
    expect(queue.find((p) => p.number === 2)!.tickets.map((t) => t.id)).toEqual([spans.id])
    reviews.postResult(
      projectId,
      { prNumber: 2, repoId: webId, sha: HEAD, verdict: 'FIX FIRST', summaryMd: 'Two findings.' },
      'claude',
    )
    expect(features.getTicketFull(spans.id).updates.map((u) => u.body)).toEqual([
      'Review of PR #2 at a1b2c3d: FIX FIRST\n\nTwo findings.',
    ])
  })

  it("does not take a stranger's PR from a fork for a ticket with the same branch name, and keeps a PR from my own fork or named by number", async () => {
    const { db, schema } = await import('#/db')
    const features = await import('./features')
    const { projectId } = await queueProject('pr-tickets-fork-head')
    const byBranch = features.createTicket(projectId, { title: 'by branch', branch: 'dev' }, 'claude')
    const mine = features.createTicket(projectId, { title: 'mine', branch: 'mine' }, 'claude')
    const byNumber = features.createTicket(projectId, { title: 'by number', prNumber: 9 }, 'claude')
    // A fork's PR is opened by the fork's owner, unless the test says otherwise.
    const fork = (number: number, headRefName: string, owner: string, over: Partial<MyGhPr> = {}) =>
      ghPr(number, {
        headRefName,
        author: { login: owner },
        isCrossRepository: true,
        headRepositoryOwner: { login: owner },
        ...over,
      })
    found = [fork(7, 'dev', 'ana'), fork(8, 'mine', 'enrique'), fork(9, 'other', 'ana')]
    let queue = await prs.listPrs(projectId, { refresh: true })
    const row = (n: number) => queue.find((p) => p.number === n)!
    // A stranger's fork is another branch: PR 7 gets its own ticket, and the ticket with its branch name none.
    expect((await storedPr(projectId, 7)).ticket).toMatchObject({ title: 'PR #7: pr 7', status: 'todo' })
    expect(row(7).ticket).toMatchObject({ title: 'PR #7: pr 7' })
    expect(row(7).tickets).toEqual([])
    // My own fork's PR still names the ticket on its branch, and a PR named by number still links.
    expect(row(8).ticket).toEqual({ id: mine.id, title: 'mine', status: 'todo' })
    expect(row(9).ticket).toEqual({ id: byNumber.id, title: 'by number', status: 'todo' })
    expect(row(9).tickets.map((t) => t.id)).toEqual([byNumber.id])
    // Merged: the stranger's merge stamps no ticket by branch; the one named by number is stamped.
    const mergedAt = new Date().toISOString()
    found = [
      fork(7, 'dev', 'ana', { mergedAt }),
      fork(8, 'mine', 'enrique', { mergedAt }),
      fork(9, 'other', 'ana', { mergedAt }),
    ]
    queue = await prs.listPrs(projectId, { refresh: true })
    const stored = (id: number) => db.select().from(schema.tickets).where(eq(schema.tickets.id, id)).get()!
    expect(stored(byBranch.id).mergedAt).toBeNull()
    expect(stored(mine.id).mergedAt).toBe(mergedAt)
    expect(stored(byNumber.id).mergedAt).toBe(mergedAt)
  })

  it("takes no fork PR by branch name when GitHub names no owner for its fork, and links my own PR from an organisation's fork", async () => {
    const { db, schema } = await import('#/db')
    const features = await import('./features')
    const { projectId } = await queueProject('pr-tickets-fork-owner')
    const deleted = features.createTicket(projectId, { title: 'deleted fork', branch: 'dev' }, 'claude')
    const org = features.createTicket(projectId, { title: 'org fork', branch: 'org' }, 'claude')
    // PR 7 is a stranger's from a fork GitHub names no owner for (deleted): its author still says whose it is.
    // PR 8 is mine, from an organisation's fork: it is my work on that branch, so it links.
    const strangers = ghPr(7, {
      headRefName: 'dev',
      author: { login: 'stranger' },
      isCrossRepository: true,
      headRepositoryOwner: null,
    })
    const mine = ghPr(8, {
      headRefName: 'org',
      isCrossRepository: true,
      headRepositoryOwner: { login: 'myorg' },
    })
    found = [strangers, mine]
    let queue = await prs.listPrs(projectId, { refresh: true })
    const row = (n: number) => queue.find((p) => p.number === n)!
    expect(row(7).ticket).toMatchObject({ title: 'PR #7: pr 7', status: 'todo' })
    expect(row(7).tickets).toEqual([])
    expect(row(8).ticket).toEqual({ id: org.id, title: 'org fork', status: 'todo' })
    const mergedAt = new Date().toISOString()
    found = [
      { ...strangers, mergedAt },
      { ...mine, mergedAt },
    ]
    queue = await prs.listPrs(projectId, { refresh: true })
    const stored = (id: number) => db.select().from(schema.tickets).where(eq(schema.tickets.id, id)).get()!
    expect(stored(deleted.id).mergedAt).toBeNull()
    expect(stored(org.id).mergedAt).toBe(mergedAt)
  })

  it("drops the old repo's PR tickets when the repo is pointed at another GitHub repo, so the new PR of the same number gets its own", async () => {
    const { db, schema } = await import('#/db')
    const repos = await import('./repos')
    const { projectId, repoId } = await queueProject('repoint-own-tickets')
    found = [ghPr(1, { title: 'wrong one' })]
    await prs.refreshPrs(projectId)
    expect((await storedPr(projectId, 1)).ticket).toMatchObject({ title: 'PR #1: wrong one' })
    found = [ghPr(1, { title: 'right one', url: 'https://github.com/acme/right/pull/1' })]
    githubNames = {}
    await repos.updateRepo(repoId, { repoPath: gitCheckout('https://github.com/acme/right.git') }, 'enrique')
    await prs.refreshPrs(projectId)
    expect((await storedPr(projectId, 1)).ticket).toMatchObject({ title: 'PR #1: right one', status: 'todo' })
    expect(
      db.select().from(schema.tickets).where(eq(schema.tickets.title, 'PR #1: wrong one')).all(),
    ).toEqual([])
  })

  describe("a repo's folder moved, its old one gone", () => {
    /** A project whose PR #1 is on hold, with a post on its own ticket; its URL is in `slug`. */
    async function heldPr(name: string, slug: string, stored: string | null = slug) {
      const { db, schema } = await import('#/db')
      const features = await import('./features')
      const { projectId, repoId } = await queueProject(name)
      db.update(schema.repos).set({ githubRepo: stored }).where(eq(schema.repos.id, repoId)).run()
      const url = `https://github.com/${slug}/pull/1`
      foundIn = { [`/r/${name}`]: [ghPr(1, { url })] }
      githubNames = { [`/r/${name}`]: slug }
      await prs.refreshPrs(projectId)
      const { row, ticket } = await storedPr(projectId, 1)
      await prs.setPrHold(row.id, true, 'wait for legal', 'enrique')
      features.postUpdate(ticket!.id, 'ask Ana first', [], 'enrique')
      const move = async (to: string) => {
        const repos = await import('./repos')
        return repos.updateRepo(repoId, { repoPath: to }, 'enrique')
      }
      const kept = async () => {
        const now = await storedPr(projectId, 1)
        expect(now.row).toMatchObject({ id: row.id, hold: true, holdNote: 'wait for legal' })
        expect(now.ticket?.id).toBe(ticket!.id)
        expect(
          db.select().from(schema.updates).where(eq(schema.updates.ticketId, ticket!.id)).all(),
        ).toContainEqual(expect.objectContaining({ body: 'ask Ana first' }))
      }
      return { projectId, repoId, ticketId: ticket!.id, move, kept }
    }
    /** `dir` is the checkout of `slug` for gh, with its PR #1. */
    const ghSees = (dir: string, slug: string) => {
      githubNames = { [dir]: slug }
      foundIn = { [dir]: [ghPr(1, { url: `https://github.com/${slug}/pull/1` })] }
    }

    it.each([
      ['its origin still has the old name', 'https://github.com/acme/b.git', {}],
      ['its origin has the old name behind an SSH alias', 'git@github-work:acme/b.git', {}],
      ['its origin has the new name', 'https://github.com/acme/b-new.git', { 'acme/b': 'acme/b-new' }],
      [
        'its origin has the new name behind an SSH alias',
        'git@github-work:acme/b-new.git',
        { 'acme/b': 'acme/b-new' },
      ],
    ])('keeps the PRs and their tickets of a repo renamed on GitHub: %s', async (what, origin, renames) => {
      const f = await heldPr(`renamed, ${what}`, 'acme/b')
      const dir = gitCheckout(origin)
      ghSees(dir, 'acme/b-new')
      renamedTo = renames
      expect(await f.move(dir)).toMatchObject({ githubRepo: 'acme/b-new' })
      await f.kept()
      await prs.refreshPrs(f.projectId)
      await f.kept()
    })

    it.each([
      ['an SSH alias', 'git@github-work:acme/c.git', 'acme/c', {}],
      ['a renamed repo', 'https://github.com/acme/c-new.git', 'acme/c-new', { 'acme/c': 'acme/c-new' }],
      [
        'a fork, whose PRs gh reads from the repo it is a fork of',
        'https://github.com/me/c.git',
        'acme/c',
        {},
      ],
    ])('keeps them when it moves while gh is signed out: %s', async (what, origin, slug, renames) => {
      const f = await heldPr(`signed out, ${what}`, 'acme/c')
      const dir = gitCheckout(origin)
      ghSees(dir, slug)
      renamedTo = renames
      signedOut = true
      await f.move(dir)
      await f.kept()
      await prs.refreshPrs(f.projectId).catch(() => undefined)
      await f.kept()
      signedOut = false
      await prs.refreshPrs(f.projectId)
      await f.kept()
    })

    it('keeps them when the stored name is in another casing', async () => {
      const f = await heldPr('casing', 'acme/e', 'Acme/E')
      const dir = gitCheckout('https://github.com/Acme/E.git')
      ghSees(dir, 'acme/e')
      await f.move(dir)
      await f.kept()
      await prs.refreshPrs(f.projectId)
      await f.kept()
    })

    it.each([
      ['a GitHub origin', 'https://github.com/acme/right.git'],
      ['an SSH alias', 'git@github-work:acme/right.git'],
    ])(
      'drops them at the first refresh GitHub answers when it moved to another repo while gh was signed out: %s',
      async (what, origin) => {
        const { db, schema } = await import('#/db')
        const f = await heldPr(`other repo signed out, ${what}`, 'acme/wrong')
        const dir = gitCheckout(origin)
        ghSees(dir, 'acme/right')
        // GitHub has the old repo no more, or not for this login.
        renamedTo = { 'acme/wrong': null }
        signedOut = true
        await f.move(dir)
        await f.kept()
        signedOut = false
        await prs.refreshPrs(f.projectId)
        const { row, ticket } = await storedPr(f.projectId, 1)
        expect(row).toMatchObject({ hold: false, holdNote: '', url: 'https://github.com/acme/right/pull/1' })
        expect(ticket!.id).not.toBe(f.ticketId)
        expect(db.select().from(schema.tickets).where(eq(schema.tickets.id, f.ticketId)).all()).toEqual([])
      },
    )

    it.each([
      ['when the path is changed', false],
      ['at the refresh that tells', true],
    ])('drops the replies on their tickets and every file with them: %s', async (what, later) => {
      const { db, schema } = await import('#/db')
      const features = await import('./features')
      const uploads = await import('./uploads')
      const { fileStore } = await import('./storage')
      const f = await heldPr(`other repo, ${what}`, 'acme/wrong')
      const files = await Promise.all(
        ['spec.md', 'reply.txt'].map((name) =>
          uploads.saveBase64(name, Buffer.from(name).toString('base64'), 'enrique'),
        ),
      )
      features.attachToTicket(f.ticketId, [files[0]!.id], 'enrique')
      const post = db.select().from(schema.updates).where(eq(schema.updates.ticketId, f.ticketId)).get()!
      const reply = features.addComment(
        { parentType: 'update', parentId: post.id, body: 'she said yes', attachmentIds: [files[1]!.id] },
        'enrique',
      )
      const onDisk = () => files.map((x) => fs.existsSync(fileStore.localPath(x.storedAs)))
      expect(onDisk()).toEqual([true, true])
      const dir = gitCheckout('https://github.com/acme/right.git')
      ghSees(dir, 'acme/right')
      renamedTo = { 'acme/wrong': null }
      signedOut = later
      await f.move(dir)
      if (later) {
        expect(onDisk()).toEqual([true, true])
        signedOut = false
        await prs.refreshPrs(f.projectId)
      }
      expect(db.select().from(schema.tickets).where(eq(schema.tickets.id, f.ticketId)).all()).toEqual([])
      expect(db.select().from(schema.comments).where(eq(schema.comments.id, reply.id)).all()).toEqual([])
      expect(onDisk()).toEqual([false, false])
    })

    it("does not ask the new repo about the old one's PRs when it lists none of its own", async () => {
      const { db, schema } = await import('#/db')
      const f = await heldPr('other repo, no PRs', 'acme/wrong')
      const dir = gitCheckout('https://github.com/acme/right.git')
      signedOut = true
      await f.move(dir)
      signedOut = false
      githubNames = { [dir]: 'acme/right' }
      foundIn = { [dir]: [] }
      states = { 1: 'MERGED' }
      await prs.refreshPrs(f.projectId)
      expect(db.select().from(schema.prs).where(eq(schema.prs.repoId, f.repoId)).all()).toEqual([])
      expect(db.select().from(schema.tickets).where(eq(schema.tickets.id, f.ticketId)).all()).toEqual([])
    })
  })

  it('follows its PR: a refresh, a hold and its release, merged to done, closed to cancelled, and a PR that only leaves the searches keeps its stage', async () => {
    const features = await import('./features')
    const { projectId } = await queueProject('pr-tickets-stages')
    const status = async (n: number) => (await storedPr(projectId, n)).ticket!.status
    found = [ghPr(20), ghPr(21), ghPr(22), ghPr(23)]
    await prs.refreshPrs(projectId)
    expect(await status(20)).toBe('todo')
    // A person's move holds through a refresh that finds no change of status.
    features.updateTicket((await storedPr(projectId, 20)).ticket!.id, { status: 'in_progress' }, 'enrique')
    await prs.refreshPrs(projectId)
    expect(await status(20)).toBe('in_progress')
    // Approved by the human: its reviews are reviewed, so it is in review.
    const approved = theirs(20, { reviews: [review('enrique', HEAD, undefined, 'APPROVED')] })
    found = [approved, ghPr(21), ghPr(22), ghPr(23)]
    await prs.refreshPrs(projectId)
    expect(await status(20)).toBe('review')
    // Held: blocked; released: back to its status.
    const held = prs.setPrHold((await storedPr(projectId, 20)).row.id, true, 'wait', 'enrique')
    expect(await status(20)).toBe('blocked')
    prs.setPrHold(held.id, false, '', 'enrique')
    expect(await status(20)).toBe('review')
    // Merged: done in the refresh that finds it. Closed without merging: cancelled. Only gone from the searches
    // (GitHub says it is still open): keeps its stage.
    states = { 22: 'CLOSED', 23: 'OPEN' }
    found = [approved, ghPr(21, { mergedAt: new Date().toISOString() })]
    await prs.refreshPrs(projectId)
    expect(await status(21)).toBe('done')
    expect(await status(22)).toBe('cancelled')
    expect(await status(23)).toBe('todo')
    // The board archives none of them: that stays the human's.
    for (const n of [20, 21, 22, 23]) expect((await storedPr(projectId, n)).ticket!.archivedAt).toBeNull()
  })

  it('leaves no ticket to a PR stored before the change that is merged or closed, nor to one first seen merged', async () => {
    const { db, schema } = await import('#/db')
    const { projectId, repoId } = await queueProject('pr-tickets-old')
    const now = new Date().toISOString()
    const stored = (number: number, values: { open: boolean; mergedAt?: string; closedAt: string }) =>
      db
        .insert(schema.prs)
        .values({
          projectId,
          repoId,
          number,
          title: `pr ${number}`,
          url: `https://github.com/acme/app/pull/${number}`,
          author: 'enrique',
          headRef: `feat/${number}`,
          baseRef: 'main',
          headSha: HEAD,
          updatedAt: now,
          fetchedAt: now,
          ...values,
        })
        .run()
    stored(88, { open: false, mergedAt: now, closedAt: now })
    stored(89, { open: false, closedAt: now })
    found = [ghPr(90, { mergedAt: now })]
    await prs.refreshPrs(projectId)
    expect(
      db
        .select()
        .from(schema.tickets)
        .all()
        .filter((t) => t.projectId === projectId),
    ).toEqual([])
  })

  it('takes posts and tasks like any ticket, shows its PR with the latest review, and gets the reviews of its PR posted', async () => {
    const features = await import('./features')
    const reviews = await import('./reviews')
    const { projectId } = await queueProject('pr-tickets-review')
    found = [ghPr(30)]
    await prs.refreshPrs(projectId)
    const ticket = (await storedPr(projectId, 30)).ticket!
    features.postUpdate(ticket.id, 'Checked the diff.', [], 'claude')
    features.addTasks(ticket.id, ['Read the change'], 'claude')
    reviews.postResult(
      projectId,
      { prNumber: 30, sha: HEAD, verdict: 'SHIP', summaryMd: 'Looks right.' },
      'claude',
    )
    const full = features.getTicketFull(ticket.id)
    expect(full.updates.map((u) => u.body)).toEqual([
      'Review of PR #30 at a1b2c3d: SHIP\n\nLooks right.',
      'Checked the diff.',
    ])
    expect(full.updates[0]).toMatchObject({ author: 'claude', progress: true })
    expect(full.tasks.map((t) => t.text)).toEqual(['Read the change'])
    expect(full.pr).toMatchObject({
      number: 30,
      queue: { status: 'pending' },
      latestReview: { verdict: 'SHIP', fresh: true },
    })
  })

  it('posts a review on the ticket of its PR, the feature ticket that names it first, and on no ticket for a PR nobody has one for', async () => {
    const { db, schema } = await import('#/db')
    const features = await import('./features')
    const reviews = await import('./reviews')
    const { projectId } = await queueProject('pr-tickets-posts')
    const named = features.createTicket(projectId, { title: 'named', prNumber: 41 }, 'claude')
    found = [ghPr(40), ghPr(41)]
    await prs.refreshPrs(projectId)
    reviews.postResult(
      projectId,
      { prNumber: 40, sha: HEAD, verdict: 'FIX FIRST', summaryMd: 'Two findings.' },
      'claude',
    )
    reviews.postResult(projectId, { prNumber: 41, sha: HEAD, verdict: 'SHIP', summaryMd: '' }, 'claude')
    reviews.postResult(
      projectId,
      { prNumber: 42, sha: HEAD, verdict: 'SHIP', summaryMd: 'Not in the queue.' },
      'claude',
    )
    const bodies = (ticketId: number) => features.getTicketFull(ticketId).updates.map((u) => u.body)
    expect(bodies((await storedPr(projectId, 40)).ticket!.id)).toEqual([
      'Review of PR #40 at a1b2c3d: FIX FIRST\n\nTwo findings.',
    ])
    expect(bodies(named.id)).toEqual(['Review of PR #41 at a1b2c3d: SHIP'])
    // Each is one line of the day, which names the ticket where there is one.
    const day = db.select().from(schema.activity).where(eq(schema.activity.projectId, projectId)).all()
    const own = (await storedPr(projectId, 40)).ticket!
    expect(
      day.filter((a) => /review|update on/i.test(a.text)).map((a) => a.text.replaceAll('\\', '')),
    ).toEqual([
      `posted a review on #${own.id} ${own.title}: FIX FIRST`,
      `posted a review of PR #41 on #${named.id} named: SHIP`,
      'posted a review of PR #42: SHIP',
    ])
    expect((await storedPr(projectId, 41)).ticket).toBeUndefined()
    expect(reviews.listResults(projectId, 20, { prNumber: 42 })).toHaveLength(1)
    expect(
      db
        .select()
        .from(schema.updates)
        .all()
        .some((u) => u.body.includes('Not in the queue.')),
    ).toBe(false)
  })

  it('runs overlapping refreshes of a project one after the other, so an older read cannot move a ticket last', async () => {
    const { db, schema } = await import('#/db')
    const projectId = db.insert(schema.projects).values({ name: 'pr-refresh-overlap' }).returning().get().id
    const [one, two] = ['one', 'two'].map((name) =>
      db
        .insert(schema.repos)
        .values({
          projectId,
          name,
          repoPath: `/r/overlap-${name}`,
          baseBranch: 'main',
          githubRepo: `acme/${name}`,
        })
        .returning()
        .get(),
    )
    // Someone else's PR in repo one, waiting on my review: pending, with its ticket in To do.
    foundIn = { [one.repoPath]: [theirs(40)], [two.repoPath]: [] }
    await prs.refreshPrs(projectId)
    expect((await storedPr(projectId, 40)).ticket).toMatchObject({ status: 'todo' })

    // Refresh A reads repo one with my approval, then waits on repo two's search.
    foundIn[one.repoPath] = [theirs(40, { reviews: [review('enrique', HEAD, undefined, 'APPROVED')] })]
    let release = () => {}
    holdNext.set(two.repoPath, new Promise<void>((resolve) => (release = () => resolve())))
    const a = prs.refreshPrs(projectId)
    await settle()
    // Then I request changes, and refresh B reads that while A still waits.
    foundIn[one.repoPath] = [
      theirs(40, { reviews: [review('enrique', HEAD, undefined, 'CHANGES_REQUESTED')] }),
    ]
    const b = prs.refreshPrs(projectId)
    await settle()
    release()
    await Promise.all([a, b])

    // The row and its ticket agree: on hold, in Blocked. A's older read must not put the ticket back in review.
    const stored = await storedPr(projectId, 40)
    expect(stored.row.reviewStage).toBe('on_hold')
    expect(stored.ticket).toMatchObject({ status: 'blocked' })
  })

  it('keeps at most one refresh of a project waiting behind the running one, which later requests join', async () => {
    const { db, schema } = await import('#/db')
    const projectId = db.insert(schema.projects).values({ name: 'pr-refresh-coalesce' }).returning().get().id
    const repo = db
      .insert(schema.repos)
      .values({
        projectId,
        name: 'two',
        repoPath: '/r/coalesce-two',
        baseBranch: 'main',
        githubRepo: 'acme/two',
      })
      .returning()
      .get()
    foundIn = { [repo.repoPath]: [] }
    let release = () => {}
    holdNext.set(repo.repoPath, new Promise<void>((resolve) => (release = () => resolve())))
    const a = prs.refreshPrs(projectId)
    await settle()
    const waiting = [prs.refreshPrs(projectId), prs.refreshPrs(projectId), prs.refreshPrs(projectId)]
    await settle()
    release()
    await expect(Promise.all([a, ...waiting])).resolves.toHaveLength(4)

    // A's search and one more for the three that waited together.
    expect(searches.get(repo.repoPath)).toBe(2)
  })

  it('runs the next refresh of a project after one that failed', async () => {
    const { projectId } = await queueProject('pr-refresh-after-failure')
    failing = new Set(['/r/pr-refresh-after-failure'])
    await expect(prs.refreshPrs(projectId)).rejects.toThrow('gh pr list failed')
    failing = new Set()
    found = [theirs(41)]
    await prs.refreshPrs(projectId)
    expect((await storedPr(projectId, 41)).ticket).toMatchObject({ status: 'todo' })
  })
})

describe('PRs that involve me not (All PRs)', () => {
  const stranger = (number: number, over: Partial<MyGhPr> = {}) =>
    theirs(number, { requested: false, assigned: false, involvesMe: false, ...over })

  it("stores every open PR, a stranger's as to review and not involving me, and flips the flag both ways", async () => {
    const { projectId } = await queueProject('all-prs-flag')
    found = [theirs(1, { requested: true }), stranger(2)]
    const first = await prs.listPrs(projectId, { refresh: true })
    expect(first.map((p) => [p.number, p.involvesMe]).sort()).toEqual([
      [1, true],
      [2, false],
    ])
    expect((await storedPr(projectId, 2)).row).toMatchObject({
      open: true,
      involvesMe: false,
      waitingOn: 'me',
      requested: false,
      reviewStage: 'pending',
    })
    expect(first.find((p) => p.number === 2)).toMatchObject({ status: 'pending', waitingOn: 'me' })
    // Unrequested and not authored: still open, no longer involving me; the other is found again.
    found = [theirs(1, { involvesMe: false }), theirs(2, { requested: true })]
    await prs.refreshPrs(projectId)
    expect((await storedPr(projectId, 1)).row).toMatchObject({ open: true, involvesMe: false })
    expect((await storedPr(projectId, 2)).row).toMatchObject({ open: true, involvesMe: true })
  })

  it('lists open PRs of every kind and the merged ones, never a closed one, and takes a gone one as before', async () => {
    const { projectId } = await queueProject('all-prs-list')
    const mergedAt = new Date().toISOString()
    found = [theirs(1), stranger(2), stranger(3), ghPr(4, { mergedAt })]
    await prs.refreshPrs(projectId)
    states = { 3: 'CLOSED' }
    // 3 is in no list any more (closed); 2 is still open but in no search; 1 and 4 as before.
    found = [theirs(1), stranger(2), ghPr(4, { mergedAt })]
    const queue = await prs.listPrs(projectId, { refresh: true })
    expect(queue.map((p) => p.number).sort()).toEqual([1, 2, 4])
    expect(queue.find((p) => p.number === 2)).toMatchObject({ open: true, involvesMe: false })
    expect((await storedPr(projectId, 3)).row).toMatchObject({ open: false, leftAs: 'CLOSED' })
    // A PR that stops involving me but stays open is not closed.
    found = [stranger(1), stranger(2)]
    await prs.refreshPrs(projectId)
    expect((await storedPr(projectId, 1)).row).toMatchObject({ open: true, involvesMe: false, leftAs: null })
  })

  it("narrows to the PRs that involve me for a reader that acts on the queue (an agent's list_prs)", async () => {
    const { projectId } = await queueProject('all-prs-involving')
    found = [theirs(1), stranger(2), ghPr(3)]
    const everyone = await prs.listPrs(projectId, { refresh: true })
    expect(everyone.map((p) => p.number).sort()).toEqual([1, 2, 3])
    const mine = await prs.listPrs(projectId, { involvingMe: true })
    expect(mine.map((p) => p.number).sort()).toEqual([1, 3])
  })

  it('keeps the readers on the PRs that involve me: the summary, the project count, the PR tickets', async () => {
    const { db, schema } = await import('#/db')
    const summary = await import('./summary')
    const projects = await import('./projects')
    const { projectId } = await queueProject('all-prs-readers')
    found = [theirs(1), stranger(2)]
    await prs.refreshPrs(projectId)
    expect(summary.getSummary(projectId, { humans: [] }).projects[0]!.needsYou.prs).toHaveLength(1)
    expect(projects.listProjects().find((p) => p.id === projectId)!.counts.openPrs).toBe(1)
    const own = db
      .select()
      .from(schema.tickets)
      .all()
      .filter((t) => t.projectId === projectId && t.prId !== null)
    expect(own.map((t) => t.prNumber)).toEqual([1])
    expect((await storedPr(projectId, 2)).ticket).toBeUndefined()
    // The stranger's PR closes: it is no closed PR of mine in the summary's day.
    found = [theirs(1)]
    states = { 2: 'CLOSED' }
    await prs.refreshPrs(projectId)
    expect((await storedPr(projectId, 2)).row).toMatchObject({ open: false })
    expect(summary.getSummary(projectId, { humans: [] }).projects[0]!.doneToday.prs).toEqual([])
    // One of mine closing is listed, which proves the list is read at all.
    found = []
    states = { 1: 'MERGED' }
    await prs.refreshPrs(projectId)
    expect(
      summary.getSummary(projectId, { humans: [] }).projects[0]!.doneToday.prs.map((p) => p.number),
    ).toEqual([1])
  })

  it('counts no open PR while the PR queue is hidden, the rows stay, and the count is back when shown', async () => {
    const projects = await import('./projects')
    const { projectId } = await queueProject('all-prs-hidden-count')
    found = [theirs(1), stranger(2)]
    await prs.refreshPrs(projectId)
    const count = () => projects.listProjects().find((p) => p.id === projectId)!.counts.openPrs
    expect(count()).toBe(1)

    projects.updateProject(projectId, { layout: [{ id: 'nav.prs', area: 'nav', hidden: true }] }, 'human')
    expect(count()).toBe(0)
    expect((await storedPr(projectId, 1)).row).toMatchObject({ open: true, involvesMe: true })

    projects.updateProject(projectId, { layout: null }, 'human')
    expect(count()).toBe(1)
  })
})

describe('PR tickets over the API', () => {
  let handle: (request: Request) => Promise<Response>
  beforeAll(async () => {
    const { api } = await import('./api')
    const { api: guard } = await import('./http')
    // As the server answers: a bearer token is an agent (`claude`), anyone else is the human.
    const guarded = guard(({ request }: { request: Request }) =>
      api.handle(request, request.headers.has('authorization') ? 'claude' : 'enrique'),
    )
    handle = (request) => guarded({ request })
  })

  async function call(method: string, pathname: string, body?: unknown, as: 'human' | 'agent' = 'human') {
    const res = await handle(
      new Request(`http://localhost${pathname}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(as === 'agent' ? { authorization: 'Bearer token-of-test' } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    )
    return { status: res.status, body: (await res.json()) as any }
  }

  it("gives each queue row its ticket, keeps it off the features board, and refuses an agent's archive and PR threads", async () => {
    const { projectId } = await queueProject('pr-tickets-api')
    found = [ghPr(60)]
    const rows = await call('GET', `/api/projects/${projectId}/prs?refresh=1`)
    expect(rows.status).toBe(200)
    const ticket = rows.body.find((p: { number: number }) => p.number === 60).ticket
    expect(ticket).toMatchObject({ title: 'PR #60: pr 60', status: 'todo' })
    expect((await call('GET', `/api/projects/${projectId}/tickets`)).body).toEqual([])
    expect((await call('GET', `/api/tickets/${ticket.id}`)).body).toMatchObject({
      id: ticket.id,
      prNumber: 60,
    })
    expect((await call('POST', `/api/tickets/${ticket.id}/archive`, undefined, 'agent')).status).toBe(403)
    expect(
      (await call('POST', '/api/comments', { parentType: 'pr', parentId: ticket.id, body: 'hi' })).status,
    ).toBe(400)
    expect((await call('GET', `/api/comments?parentType=pr&parentId=${ticket.id}`)).status).toBe(400)
  })

  it('tell agents the same over MCP: the instructions and the tools name a PR ticket, and no PR thread', async () => {
    const { handleMcp } = await import('./mcp')
    let rpcId = 0
    const rpc = async (method: string, params: Record<string, unknown> = {}) => {
      const res = await handleMcp(
        new Request('http://localhost/api/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
        }),
        'claude',
      )
      return ((await res.json()) as { result: any }).result
    }
    const init = await rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    })
    expect(init.instructions).toContain('list_prs names it as ticket')
    expect(init.instructions).toContain('this ticket takes the PR over')
    expect(init.instructions).not.toContain('PR thread')
    const tools = (await rpc('tools/list')).tools as {
      name: string
      description: string
      inputSchema: unknown
    }[]
    const told = (name: string) => {
      const tool = tools.find((t) => t.name === name)!
      return `${tool.description} ${JSON.stringify(tool.inputSchema)}`
    }
    expect(told('list_prs')).toContain('ticket is the ticket its card opens')
    expect(told('post_review_result')).toContain('list_prs ticket')
    expect(told('list_tickets')).toContain("a PR's own ticket")
    expect(told('get_summary')).toContain('prTicket true')
    expect(told('create_ticket')).toContain('takes the PR over')
    expect(told('update_ticket')).toContain('takes the PR over')
    for (const name of ['comment', 'list_comments'])
      expect(told(name)).not.toMatch(/under a PR|a PR or a review/)
  })
})

describe('the PR queues of several projects as one', () => {
  const picked = async (...ids: number[]) => {
    const { pickProjects } = await import('./scope')
    const { scopeOf } = await import('#/lib/scope')
    return pickProjects(scopeOf(ids)!, 'nav.prs')
  }
  const updated = (day: number) => ({ updatedAt: `2026-10-0${day}T00:00:00Z` })

  it('answers at once from what is stored, and reads GitHub behind it, three projects at a time', async () => {
    prs.resetPrRefreshes()
    const names = ['many-1', 'many-2', 'many-3', 'many-4', 'many-5']
    const projects: number[] = []
    const releases: (() => void)[] = []
    for (const [i, name] of names.entries()) {
      projects.push((await queueProject(name)).projectId)
      foundIn[`/r/${name}`] = [ghPr(7, { title: name, ...updated(i + 1) })]
      holdNext.set(`/r/${name}`, new Promise<void>((resolve) => releases.push(resolve)))
    }
    const scope = await picked(...projects)
    // GitHub has not answered one of them: the read does not wait for it.
    const first = await prs.combinedPrs(scope)
    expect(first).toMatchObject({ items: [], errors: [], leftOut: [], refreshing: projects })
    await settle()
    expect([...searches.keys()]).toEqual(['/r/many-1', '/r/many-2', '/r/many-3'])
    releases[1]!()
    await vi.waitFor(() => expect([...searches.keys()]).toContain('/r/many-4'))
    expect(searches.has('/r/many-5')).toBe(false)
    for (const release of releases) release()
    await vi.waitFor(async () => expect((await prs.combinedPrs(scope)).refreshing).toEqual([]))

    // Each is there with its project, last updated first, and nobody asked GitHub twice.
    const { items } = await prs.combinedPrs(scope)
    expect(items.map((p) => [p.projectId, p.title])).toEqual(
      projects.map((id, i) => [id, names[i]]).reverse(),
    )
    expect([...searches.values()]).toEqual([1, 1, 1, 1, 1])
    // And each row is the one its project's own queue has.
    for (const id of projects) expect(items.filter((p) => p.projectId === id)).toEqual(await prs.listPrs(id))
  })

  it('names a project GitHub fails for, with why, and keeps its rows and the others', async () => {
    prs.resetPrRefreshes()
    const good = await queueProject('mixed-good')
    const bad = await queueProject('mixed-bad')
    foundIn = { '/r/mixed-good': [ghPr(1, updated(1))], '/r/mixed-bad': [ghPr(2, updated(2))] }
    const scope = await picked(good.projectId, bad.projectId)
    expect((await prs.combinedPrs(scope, { refresh: true })).errors).toEqual([])

    failing.add('/r/mixed-bad')
    foundIn['/r/mixed-good'] = [ghPr(1, updated(1)), ghPr(3, updated(3))]
    const read = await prs.combinedPrs(scope, { refresh: true })
    const error = {
      projectId: bad.projectId,
      project: 'mixed-bad',
      error: 'gh pr list failed in /r/mixed-bad',
    }
    expect(read.errors).toEqual([error])
    expect(read.items.map((p) => p.number)).toEqual([3, 2, 1])
    // A later read still says so, and leaves GitHub alone until the queue is due again.
    const asked = searches.get('/r/mixed-bad')
    const later = await prs.combinedPrs(scope)
    expect(later).toMatchObject({ errors: [error], refreshing: [] })
    expect(searches.get('/r/mixed-bad')).toBe(asked)

    failing.clear()
    expect((await prs.combinedPrs(scope, { refresh: true })).errors).toEqual([])
  })

  it('keeps a PR and a branch to their own project, though another has the same ones', async () => {
    prs.resetPrRefreshes()
    const { createTicket } = await import('./features')
    const [one, two] = [await queueProject('same-1'), await queueProject('same-2')]
    const pr = ghPr(5, { headRefName: 'work' })
    foundIn = { '/r/same-1': [pr], '/r/same-2': [pr] }
    const tickets = [one, two].map(({ projectId }) =>
      createTicket(projectId, { title: `of ${projectId}`, branch: 'work' }, 'claude'),
    )
    const { items } = await prs.combinedPrs(await picked(one.projectId, two.projectId), { refresh: true })
    expect(items).toHaveLength(2)
    for (const [i, { projectId }] of [one, two].entries())
      expect(items.find((p) => p.projectId === projectId)!.tickets.map((t) => t.id)).toEqual([tickets[i]!.id])
  })

  it('leaves out a project that hides the queue, and drops one deleted while GitHub answered', async () => {
    prs.resetPrRefreshes()
    const { db, schema } = await import('#/db')
    const { defaultLayout } = await import('#/lib/layout')
    const [shown, hides, gone] = [
      await queueProject('left-shown'),
      await queueProject('left-hides'),
      await queueProject('left-gone'),
    ]
    const layout = defaultLayout().map((it) => ({ ...it, hidden: it.id === 'nav.prs' }))
    db.update(schema.projects).set({ layout }).where(eq(schema.projects.id, hides.projectId)).run()
    const scope = await picked(shown.projectId, hides.projectId, gone.projectId)
    let release = () => {}
    holdNext.set('/r/left-gone', new Promise<void>((resolve) => (release = resolve)))
    const reading = prs.combinedPrs(scope, { refresh: true })
    await settle()
    db.delete(schema.projects).where(eq(schema.projects.id, gone.projectId)).run()
    release()
    const read = await reading
    expect(read.projects.map((p) => p.id)).toEqual([shown.projectId])
    expect(read.leftOut).toEqual([{ id: hides.projectId, name: 'left-hides' }])
    expect(searches.has('/r/left-hides')).toBe(false)
  })
})
