import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AlertCandidate, AlertContext, AlertType } from './registry'

// The alerts live in SQLite: point the db at a throwaway directory before anything loads it.
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-work-alerts-')))
process.env.DATA_DIR = path.join(tmp, 'data')
process.env.BOARD_ENV = 'test'

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const MIN = 60_000

let db: typeof import('#/db').db
let schema: typeof import('#/db').schema
let projects: typeof import('../projects')
let features: typeof import('../features')
let workTimeline: typeof import('../workTimeline')
let actions: typeof import('./actions')
let evaluate: typeof import('./evaluate')
let work: typeof import('./work')
let push: typeof import('../push')
let prs: typeof import('../prs')
let actors: typeof import('../actors')

beforeAll(async () => {
  ;({ db, schema } = await import('#/db'))
  projects = await import('../projects')
  features = await import('../features')
  workTimeline = await import('../workTimeline')
  actions = await import('./actions')
  evaluate = await import('./evaluate')
  work = await import('./work')
  push = await import('../push')
  prs = await import('../prs')
  actors = await import('../actors')
}, 60_000)

beforeEach(() => work.clearSummaries())

let count = 0
/** A project with one repo, as a ticket needs. */
function newProject() {
  const id = projects.createProject({ name: `work ${++count}` }, 'human').id
  db.insert(schema.repos)
    .values({ projectId: id, name: 'app', repoPath: `/r/app-${id}`, baseBranch: 'main' })
    .run()
  return id
}

/** The check's context, the clock `offset` after now. */
function ctxOf(projectId: number, offset = 0): AlertContext {
  const at = Date.now() + offset
  return {
    projectId,
    now: () => at,
    projects: { list: () => projects.listProjects(), get: (id) => projects.getProject(id) },
  }
}

const typeOf = (id: string): AlertType => {
  const found = work.alertTypes.find((t) => t.type === id)
  if (!found) throw new Error(`no work alert type ${id}`)
  return found
}
// Each call is its own evaluation: the kept summary is dropped, so a change made between two calls shows.
const check = async (type: string, projectId: number, offset = 0): Promise<AlertCandidate[]> => {
  work.clearSummaries()
  return typeOf(type).check(ctxOf(projectId, offset))
}

const ticket = (projectId: number, over: Partial<Parameters<typeof features.createTicket>[1]> = {}) =>
  features.createTicket(projectId, { title: `Ticket ${++count}`, status: 'in_progress', ...over }, 'claude')

/** The project's repo, or a new one at `repoPath` (a ticket then names it). */
const repoOf = (projectId: number, repoPath?: string) =>
  repoPath
    ? db
        .insert(schema.repos)
        .values({ projectId, name: 'other', repoPath, baseBranch: 'main' })
        .returning()
        .get()
    : db.select().from(schema.repos).where(eq(schema.repos.projectId, projectId)).get()!

let prNumbers = 100
/** A PR of the queue as the last refresh stored it: open, clean and green unless `over` says otherwise. */
function prRow(projectId: number, repoId: number, over: Partial<typeof schema.prs.$inferInsert> = {}) {
  const number = ++prNumbers
  const at = new Date().toISOString()
  return db
    .insert(schema.prs)
    .values({
      projectId,
      repoId,
      number,
      title: `Change ${number}`,
      url: `https://example.test/pull/${number}`,
      author: 'sam',
      headRef: `branch-${number}`,
      baseRef: 'main',
      headSha: 'abc123',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      checks: [{ name: 'ci', state: 'pass', url: null }],
      updatedAt: at,
      fetchedAt: at,
      ...over,
    })
    .returning()
    .get()
}

/** A ticket whose PR is `number` in the project's repo. */
const withPr = (projectId: number, repoId: number, number: number, status: string) =>
  ticket(projectId, { status, repoId, branch: `branch-${number}`, prNumber: number })

/** Runs the type through the evaluator, then presses a button of the alert it raised, as the human. */
async function press(type: string, projectId: number, buttonId: string, offset = 0) {
  const now = () => Date.now() + offset
  const out = await evaluate.evaluateAlerts({ projectId, type, now })
  const started = out.started[0]
  if (!started) throw new Error(`${type} raised nothing`)
  return actions.runAlertAction({ agent: false }, started.id, buttonId, now)
}

const ids = (found: AlertCandidate[]) => found.map((c) => c.subject)

describe('the work alert types', () => {
  it('registers each idea once, in the work group, per project', () => {
    expect(work.alertTypes.map((t) => t.idea).sort((a, b) => a - b)).toEqual([
      6, 7, 8, 9, 24, 25, 26, 27, 28, 29, 33,
    ])
    expect(new Set(work.alertTypes.map((t) => t.type)).size).toBe(work.alertTypes.length)
    for (const t of work.alertTypes) {
      expect(t.group).toBe('work')
      expect(t.scope).toBe('project')
    }
  })
})

describe('the shared summary', () => {
  it('is built once for the checks of one run and again after the TTL or a clock that went back', async () => {
    const pid = newProject()
    const real = work.summarySource.build
    let builds = 0
    work.summarySource.build = (...args) => {
      builds++
      return real(...args)
    }
    try {
      const base = Date.now()
      const at = (ms: number): AlertContext => ({ ...ctxOf(pid), now: () => base + ms })
      for (const type of ['decision-waiting', 'ticket-stalled', 'task-waits-on-you', 'ready-for-you'])
        await typeOf(type).check(at(1_000))
      await typeOf('needs-you-digest').check(at(5_000))
      expect(builds).toBe(1)
      await typeOf('ticket-stalled').check(at(work.SUMMARY_TTL_MS + 1_000))
      expect(builds).toBe(2)
      await typeOf('ticket-stalled').check(at(work.SUMMARY_TTL_MS))
      expect(builds).toBe(3)
    } finally {
      work.summarySource.build = real
    }
  })

  it('is shared while it is still being built, and one that failed is built again', async () => {
    const pid = newProject()
    const real = work.summarySource.build
    let builds = 0
    work.summarySource.build = async (...args) => {
      if (++builds === 1) throw new Error('busy')
      await new Promise((resolve) => setImmediate(resolve))
      return real(...args)
    }
    try {
      const ctx = { ...ctxOf(pid), now: () => 1_790_000_000_000 }
      const types = ['decision-waiting', 'ticket-stalled', 'task-waits-on-you']
      const failed = await Promise.allSettled(types.map(async (type) => typeOf(type).check(ctx)))
      expect(failed.map((r) => r.status)).toEqual(['rejected', 'rejected', 'rejected'])
      expect(builds).toBe(1)
      await Promise.all(types.map((type) => typeOf(type).check(ctx)))
      expect(builds).toBe(2)
    } finally {
      work.summarySource.build = real
    }
  })
})

describe('6: a decision waiting', () => {
  it('is raised for a card unanswered past the wait, and not before or once answered', async () => {
    const pid = newProject()
    const t = ticket(pid)
    const post = features.askDecision(
      t.id,
      { body: 'Which database?', options: [{ label: 'SQLite' }, { label: 'Postgres' }], block: false },
      'claude',
    )
    expect(await check('decision-waiting', pid, 1 * HOUR)).toEqual([])
    const found = await check('decision-waiting', pid, work.DECISION_WAIT_HOURS * HOUR + MIN)
    expect(found).toMatchObject([
      {
        subject: String(post.id),
        severity: 'warning',
        title: expect.stringContaining(`#${t.id} ${t.title}`),
        body: 'Which database?',
        buttons: [{ kind: 'link', href: `/projects/${pid}/features/${t.id}` }],
      },
    ])
    features.decide(post.id, 0, '', 'enrique')
    expect(await check('decision-waiting', pid, 2 * work.DECISION_WAIT_HOURS * HOUR)).toEqual([])
  })

  it('leaves an archive request to its own alert', async () => {
    const pid = newProject()
    const done = ticket(pid, { status: 'done' })
    features.requestArchive([done.id], {}, 'claude')
    expect(await check('decision-waiting', pid, 3 * DAY)).toEqual([])
  })
})

describe('7: a ticket stalled', () => {
  it('is raised for an active ticket silent past the stall time, not before', async () => {
    const pid = newProject()
    const t = ticket(pid)
    expect(await check('ticket-stalled', pid, 5 * MIN)).toEqual([])
    const found = await check('ticket-stalled', pid, 90 * MIN)
    expect(found).toMatchObject([
      { subject: String(t.id), severity: 'warning', title: `#${t.id} ${t.title} is stalled` },
    ])
  })

  it('is raised as lost contact when the agent died with a step open, and not while its lease is live', async () => {
    const pid = newProject()
    const t = ticket(pid)
    workTimeline.startSpan(pid, t.id, { phase: 'build', agent: 'builder' }, 'claude')
    expect(await check('ticket-stalled', pid, 2 * MIN)).toEqual([])
    const found = await check('ticket-stalled', pid, 40 * MIN)
    expect(found).toMatchObject([
      {
        subject: String(t.id),
        severity: 'problem',
        title: expect.stringContaining('Lost contact'),
        body: expect.stringContaining('(build)'),
      },
    ])
  })

  it('reads a lost-contact step with markup in its phase as written in the body', async () => {
    const { plainText } = await import('#/lib/markdownPlain')
    const pid = newProject()
    const t = ticket(pid)
    workTimeline.startSpan(pid, t.id, { phase: '*deploy* _x_ [go]', agent: 'builder' }, 'claude')
    const [found] = await check('ticket-stalled', pid, 40 * MIN)
    expect(plainText(found!.body!)).toContain('(*deploy* _x_ [go])')
  })

  it('is not raised for a ticket in review', async () => {
    const pid = newProject()
    ticket(pid, { status: 'review' })
    expect(await check('ticket-stalled', pid, 5 * HOUR)).toEqual([])
  })
})

describe('8: approved but not merged', () => {
  it('is raised when the PR of an Approved ticket conflicts or fails, and not when it can merge', async () => {
    const pid = newProject()
    const repo = repoOf(pid)
    const conflicting = prRow(pid, repo.id, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' })
    const failing = prRow(pid, repo.id, { checks: [{ name: 'unit', state: 'fail', url: null }] })
    const fine = prRow(pid, repo.id)
    const a = withPr(pid, repo.id, conflicting.number, 'approved')
    const b = withPr(pid, repo.id, failing.number, 'approved')
    withPr(pid, repo.id, fine.number, 'approved')
    const found = await check('approved-not-merged', pid)
    expect(ids(found).sort()).toEqual([String(a.id), String(b.id)].sort())
    expect(found.every((c) => c.severity === 'problem')).toBe(true)
    expect(found.find((c) => c.subject === String(b.id))!.details).toEqual(['Failed check: unit'])
  })

  it('goes by the stage kind: an approved-kind stage with another key counts, and the PR check alert leaves it out', async () => {
    const pid = newProject()
    const repo = repoOf(pid)
    const { createStage } = await import('../stages')
    const go = createStage(pid, { name: 'Go ahead', kind: 'approved' }, 'human')
    expect(go.key).not.toBe('approved')
    const pr = prRow(pid, repo.id, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' })
    const t = withPr(pid, repo.id, pr.number, go.key)
    expect(ids(await check('approved-not-merged', pid))).toEqual([String(t.id)])
    expect(await check('pr-checks-failed', pid)).toEqual([])
  })

  it('is not raised for a ticket still in review with a conflicting PR', async () => {
    const pid = newProject()
    const repo = repoOf(pid)
    const pr = prRow(pid, repo.id, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' })
    withPr(pid, repo.id, pr.number, 'review')
    expect(await check('approved-not-merged', pid)).toEqual([])
  })
})

describe('a local green run counts as green', () => {
  const failing = [{ name: 'e2e', state: 'fail' as const, url: null }]

  it('raises neither 8 nor 9 for a PR whose failing check a "CI run locally: green" comment on its head overrides', async () => {
    const pid = newProject()
    const repo = repoOf(pid)
    const review = prRow(pid, repo.id, { checks: failing, localCiSha: 'abc123' })
    const approved = prRow(pid, repo.id, { checks: failing, localCiSha: 'abc123' })
    withPr(pid, repo.id, review.number, 'review')
    withPr(pid, repo.id, approved.number, 'approved')
    expect(await check('pr-checks-failed', pid)).toEqual([])
    expect(await check('approved-not-merged', pid)).toEqual([])
    // A comment naming an older head does not.
    db.update(schema.prs).set({ localCiSha: 'old999' }).where(eq(schema.prs.id, review.id)).run()
    db.update(schema.prs).set({ localCiSha: 'old999' }).where(eq(schema.prs.id, approved.id)).run()
    expect(await check('pr-checks-failed', pid)).toHaveLength(1)
    expect(await check('approved-not-merged', pid)).toHaveLength(1)
  })
})

describe('9: PR checks failed, behind or conflicting', () => {
  it('is raised for each trouble of a ticket in review, and not for a clean PR or an Approved ticket', async () => {
    const pid = newProject()
    const repo = repoOf(pid)
    const failing = prRow(pid, repo.id, { checks: [{ name: 'e2e', state: 'fail', url: null }] })
    const behind = prRow(pid, repo.id, { mergeStateStatus: 'BEHIND' })
    const conflicts = prRow(pid, repo.id, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' })
    const clean = prRow(pid, repo.id)
    const approved = prRow(pid, repo.id, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' })
    const f = withPr(pid, repo.id, failing.number, 'review')
    const b = withPr(pid, repo.id, behind.number, 'review')
    const c = withPr(pid, repo.id, conflicts.number, 'review')
    withPr(pid, repo.id, clean.number, 'review')
    withPr(pid, repo.id, approved.number, 'approved')
    const found = await check('pr-checks-failed', pid)
    const by = (id: number) => found.find((x) => x.subject === String(id))!
    expect(found).toHaveLength(3)
    expect(by(f.id)).toMatchObject({ severity: 'problem', details: ['Failed check: e2e'] })
    expect(by(f.id).body).toContain('its checks failed')
    expect(by(b.id)).toMatchObject({ severity: 'warning' })
    expect(by(b.id).body).toContain('behind')
    expect(by(c.id)).toMatchObject({ severity: 'problem' })
    expect(by(c.id).body).toContain('conflicts')
  })

  it('stops when the PR is fixed', async () => {
    const pid = newProject()
    const repo = repoOf(pid)
    const pr = prRow(pid, repo.id, { checks: [{ name: 'e2e', state: 'fail', url: null }] })
    withPr(pid, repo.id, pr.number, 'review')
    expect(await check('pr-checks-failed', pid)).toHaveLength(1)
    db.update(schema.prs)
      .set({ checks: [{ name: 'e2e', state: 'pass', url: null }] })
      .where(eq(schema.prs.id, pr.id))
      .run()
    expect(await check('pr-checks-failed', pid)).toEqual([])
  })
})

describe('24: a task waits on you', () => {
  it('is raised once the task has been blocked past the wait, and not before or once cleared', async () => {
    const pid = newProject()
    const t = ticket(pid, { tasks: ['Write the code'] })
    const [task] = features.getTicketFull(t.id).tasks
    features.updateTask(task!.id, { blocked: true, blockedReason: 'Paste the API key' }, 'claude')
    expect(await check('task-waits-on-you', pid, 1 * HOUR)).toEqual([])
    const found = await check('task-waits-on-you', pid, work.BLOCKED_TASK_HOURS * HOUR + 5 * MIN)
    expect(found).toMatchObject([
      {
        subject: String(task!.id),
        severity: 'warning',
        title: expect.stringContaining(`#${t.id} ${t.title} is blocked on you`),
        body: 'Paste the API key',
        buttons: [{ kind: 'link', label: 'Open the ticket', href: `/projects/${pid}/features/${t.id}` }],
      },
    ])
    expect(typeOf('task-waits-on-you').snoozeOptions).toContain(DAY)
    features.updateTask(task!.id, { blocked: false }, 'claude')
    expect(await check('task-waits-on-you', pid, 2 * DAY)).toEqual([])
  })

  it('keeps a blocked task reason as markdown in its alert body: its marks and link are kept', async () => {
    const { plainText } = await import('#/lib/markdownPlain')
    const pid = newProject()
    const t = ticket(pid, { tasks: ['Get the key'] })
    const [task] = features.getTicketFull(t.id).tasks
    const reason = '**wait** on [x](https://x.example)'
    features.updateTask(task!.id, { blocked: true, blockedReason: reason }, 'claude')
    const [found] = await check('task-waits-on-you', pid, work.BLOCKED_TASK_HOURS * HOUR + 5 * MIN)
    // The reason is markdown the reader renders: its marks and link stay for the card to show.
    expect(found!.body).toBe(reason)
    expect(plainText(found!.body!)).toBe('wait on x')
  })

  it('shows a blocked task text as written: its marks read back, with or without a reason', async () => {
    const { plainText } = await import('#/lib/markdownPlain')
    const pid = newProject()
    const t = ticket(pid, { tasks: ['Run `pnpm test` *now*'] })
    const [task] = features.getTicketFull(t.id).tasks
    features.updateTask(task!.id, { blocked: true }, 'claude')
    const found = await check('task-waits-on-you', pid, work.BLOCKED_TASK_HOURS * HOUR + 5 * MIN)
    expect(found).toHaveLength(1)
    expect(plainText(found[0]!.body!)).toBe('Run `pnpm test` *now*')
    expect(plainText(found[0]!.details![0]!)).toBe('Task: Run `pnpm test` *now*')
  })

  /** The task's wait began `ago` ago: the stored time moved back, as time passing would. */
  const blockedFor = (taskId: number, ago: number) =>
    db
      .update(schema.tasks)
      .set({ blockedAt: new Date(Date.now() - ago).toISOString() })
      .where(eq(schema.tasks.id, taskId))
      .run()
  const blockedAtOf = (taskId: number) =>
    db.select().from(schema.tasks).where(eq(schema.tasks.id, taskId)).get()!.blockedAt
  const firstTask = (ticketId: number) => features.getTicketFull(ticketId).tasks[0]!

  it('stores the time the tag went on, and nothing on a task that is not blocked', () => {
    const pid = newProject()
    const t = ticket(pid, { tasks: ['Plain', 'Other'] })
    const [plain, other] = features.getTicketFull(t.id).tasks
    expect(blockedAtOf(plain!.id)).toBeNull()
    const before = Date.now()
    features.updateTask(other!.id, { blocked: true, blockedReason: 'Sign' }, 'claude')
    expect(Date.parse(blockedAtOf(other!.id)!)).toBeGreaterThanOrEqual(before)
    expect(blockedAtOf(plain!.id)).toBeNull()
  })

  it('keeps the clock when the task is reworded or only its reason is', async () => {
    const pid = newProject()
    const t = ticket(pid, { tasks: ['Write the code'] })
    const task = firstTask(t.id)
    features.updateTask(task.id, { blocked: true, blockedReason: 'Paste the key' }, 'claude')
    blockedFor(task.id, 6 * HOUR)
    features.updateTask(task.id, { text: 'Write the whole code' }, 'claude')
    expect(await check('task-waits-on-you', pid)).toHaveLength(1)
    features.updateTask(task.id, { blockedReason: 'Paste the production key' }, 'claude')
    expect(await check('task-waits-on-you', pid)).toMatchObject([{ body: 'Paste the production key' }])
  })

  it('keeps the clock of a task added already blocked when its reason is reworded', async () => {
    const pid = newProject()
    const t = ticket(pid)
    features.addTasks(t.id, [{ text: 'Sign the form', blocked: true, blockedReason: 'Sign' }], 'claude')
    const task = firstTask(t.id)
    expect(blockedAtOf(task.id)).not.toBeNull()
    blockedFor(task.id, 6 * HOUR)
    features.updateTask(task.id, { blockedReason: 'Sign and return' }, 'claude')
    expect(await check('task-waits-on-you', pid)).toMatchObject([{ body: 'Sign and return' }])
  })

  it('gives each task its own clock', async () => {
    const pid = newProject()
    const older = ticket(pid)
    const newer = ticket(pid)
    for (const t of [older, newer])
      features.addTasks(t.id, [{ text: 'Step', blocked: true, blockedReason: 'Do it' }], 'claude')
    blockedFor(firstTask(older.id).id, 6 * HOUR)
    blockedFor(firstTask(newer.id).id, 1 * HOUR)
    expect(ids(await check('task-waits-on-you', pid))).toEqual([String(firstTask(older.id).id)])
    expect((await check('task-waits-on-you', pid, 3.5 * HOUR)).map((c) => c.subject).sort()).toEqual(
      [firstTask(older.id).id, firstTask(newer.id).id].map(String).sort(),
    )
  })

  it('starts the count again when the tag is cleared and put back', async () => {
    const pid = newProject()
    const t = ticket(pid, { tasks: ['Write the code'] })
    const task = firstTask(t.id)
    features.updateTask(task.id, { blocked: true, blockedReason: 'Paste the key' }, 'claude')
    blockedFor(task.id, 6 * HOUR)
    expect(await check('task-waits-on-you', pid)).toHaveLength(1)
    features.updateTask(task.id, { blocked: false }, 'claude')
    expect(blockedAtOf(task.id)).toBeNull()
    features.updateTask(task.id, { blocked: true, blockedReason: 'Again' }, 'claude')
    expect(await check('task-waits-on-you', pid)).toEqual([])
  })

  it('starts the count again for a subtask whose flag a tick of its parent cleared silently', async () => {
    const pid = newProject()
    const t = ticket(pid, { tasks: [{ text: 'Parent', subtasks: ['Child'] }] })
    const [parent, child] = features.getTicketFull(t.id).tasks
    features.updateTask(child!.id, { blocked: true, blockedReason: 'Call them' }, 'claude')
    blockedFor(child!.id, 6 * HOUR)
    features.updateTask(parent!.id, { done: true }, 'claude')
    expect(blockedAtOf(child!.id)).toBeNull()
    features.updateTask(parent!.id, { done: false }, 'claude')
    features.updateTask(child!.id, { blocked: true, blockedReason: 'Call them again' }, 'claude')
    expect(await check('task-waits-on-you', pid)).toEqual([])
  })

  it('counts a task a later step waits behind as not blocking, as Needs you does', async () => {
    const pid = newProject()
    const t = ticket(pid, { tasks: ['First', 'Second'] })
    const tasks = features.getTicketFull(t.id).tasks
    features.updateTask(tasks[1]!.id, { blocked: true, blockedReason: 'Later' }, 'claude')
    expect(await check('task-waits-on-you', pid, 2 * DAY)).toEqual([])
  })
})

describe('25: ready for you', () => {
  it('is raised for a green PR in review with no verdict past the wait, a warning after a week', async () => {
    const pid = newProject()
    const repo = repoOf(pid)
    const pr = prRow(pid, repo.id)
    const t = withPr(pid, repo.id, pr.number, 'review')
    expect(await check('ready-for-you', pid, 1 * DAY)).toEqual([])
    expect(await check('ready-for-you', pid, work.READY_WAIT_DAYS * DAY + HOUR)).toMatchObject([
      { subject: String(t.id), severity: 'info', buttons: [{ label: 'Open the PR page' }] },
    ])
    expect(await check('ready-for-you', pid, work.READY_WARNING_DAYS * DAY + HOUR)).toMatchObject([
      { subject: String(t.id), severity: 'warning' },
    ])
  })

  it('is not raised when checks fail, the branch is behind, the PR is a draft or the human gave a verdict', async () => {
    const pid = newProject()
    const repo = repoOf(pid)
    for (const over of [
      { checks: [{ name: 'ci', state: 'fail' as const, url: null }] },
      { mergeStateStatus: 'BEHIND' },
      { isDraft: true },
    ]) {
      const pr = prRow(pid, repo.id, over)
      withPr(pid, repo.id, pr.number, 'review')
    }
    const verdict = prRow(pid, repo.id)
    const approved = withPr(pid, repo.id, verdict.number, 'review')
    features.setVerdict(approved.id, 'approved', 'enrique')
    expect(await check('ready-for-you', pid, 10 * DAY)).toEqual([])
  })
})

describe('26: an agent asked to archive a ticket', () => {
  it('is raised for an open request; Archive archives the ticket as the human would', async () => {
    const pid = newProject()
    const done = ticket(pid, { status: 'done' })
    const post = features.requestArchive([done.id], {}, 'claude')
    const found = await check('archive-requested', pid)
    expect(found).toMatchObject([
      {
        subject: String(post.id),
        severity: 'info',
        title: `claude asks to archive #${done.id} ${done.title}`,
        buttons: [
          { id: 'archive', kind: 'action', label: 'Archive' },
          { id: 'keep', kind: 'action', label: 'Keep it' },
          { kind: 'link', href: `/projects/${pid}/features/${done.id}` },
        ],
      },
    ])

    const result = await press('archive-requested', pid, 'archive')
    expect(result).toMatchObject({ ok: true, resolved: true })
    expect(features.getTicket(done.id).archivedAt).not.toBeNull()
    expect(features.getPost(post.id)).toMatchObject({ decidedOption: 0 })
    expect(await check('archive-requested', pid)).toEqual([])
  })

  it('Keep it declines the request and leaves the ticket where it is', async () => {
    const pid = newProject()
    const done = ticket(pid, { status: 'done' })
    const post = features.requestArchive([done.id], {}, 'claude')
    const result = await press('archive-requested', pid, 'keep')
    expect(result).toMatchObject({ ok: true, resolved: true })
    expect(features.getTicket(done.id).archivedAt).toBeNull()
    expect(features.getPost(post.id)).toMatchObject({ decidedOption: 1 })
    expect(await check('archive-requested', pid)).toEqual([])
  })

  it('is not raised once the tickets are archived by the human meanwhile', async () => {
    const pid = newProject()
    const done = ticket(pid, { status: 'done' })
    features.requestArchive([done.id], {}, 'claude')
    features.archiveTicket(done.id, 'enrique')
    expect(await check('archive-requested', pid)).toEqual([])
  })
})

describe('27: the Needs-you digest', () => {
  // Wednesday 18 November 2026: a workday; the project's shift starts at 09:00 local.
  const at = (day: number, hour: number) => new Date(2026, 10, day, hour, 0).getTime() - Date.now()

  function waiting(pid: number, decisions: number, blocked = 0) {
    const t = ticket(pid, { tasks: Array.from({ length: blocked }, (_, i) => `Step ${i}`) })
    for (let i = 0; i < decisions; i++)
      features.askDecision(
        t.id,
        { body: `Question ${i}`, options: [{ label: 'Yes' }, { label: 'No' }], block: false },
        'claude',
      )
    return t
  }

  it('counts a ticket in review and its newest post as one thing, as the list does', async () => {
    const pid = newProject()
    const t = ticket(pid, { status: 'review' })
    features.setSummary(t.id, { body: 'Ready for a look.' }, 'claude')
    const [card] = await check('needs-you-digest', pid, at(18, 10))
    // The title says it all.
    expect(card!.title).toBe('Waiting on you: 1 review')
    expect(card!.body).toBeUndefined()
  })

  it('is one card once the workday has started, counting what waits', async () => {
    const pid = newProject()
    const t = waiting(pid, 2, 1)
    const [task] = features.getTicketFull(t.id).tasks
    features.updateTask(task!.id, { blocked: true, blockedReason: 'Sign the form' }, 'claude')
    const done = ticket(pid, { status: 'done' })
    features.requestArchive([done.id], {}, 'claude')

    const found = await check('needs-you-digest', pid, at(18, 10))
    expect(found).toMatchObject([
      {
        subject: '2026-11-18',
        severity: 'info',
        title: 'Waiting on you: 2 decisions, 1 archive request, 1 blocked task',
        buttons: [{ kind: 'link', label: 'Open Needs you', href: `/projects/${pid}` }],
      },
    ])
    // The same card all day; tomorrow another one.
    expect(ids(await check('needs-you-digest', pid, at(18, 16)))).toEqual(['2026-11-18'])
    expect(ids(await check('needs-you-digest', pid, at(19, 10)))).toEqual(['2026-11-19'])
  })

  it('waits for the workday: not before the shift, not on a weekend, and not with nothing waiting', async () => {
    const pid = newProject()
    waiting(pid, 2)
    expect(await check('needs-you-digest', pid, at(18, 7))).toEqual([])
    expect(await check('needs-you-digest', pid, at(21, 10))).toEqual([])
    expect(await check('needs-you-digest', pid, at(18, 10))).toHaveLength(1)
    expect(await check('needs-you-digest', newProject(), at(18, 10))).toEqual([])
  })

  it('comes early when the list is longer than the limit', async () => {
    const pid = newProject()
    waiting(pid, work.DIGEST_ITEMS)
    expect(await check('needs-you-digest', pid, at(21, 7))).toEqual([])
    waiting(pid, 1)
    const found = await check('needs-you-digest', pid, at(21, 7))
    expect(found).toMatchObject([{ title: `Waiting on you: ${work.DIGEST_ITEMS + 1} decisions` }])
  })
})

describe('the PR queue hidden in the layout', () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
  const hide = (projectId: number, ...pages: string[]) =>
    projects.updateProject(
      projectId,
      { layout: pages.length ? pages.map((id) => ({ id, area: 'nav', hidden: true })) : null },
      'human',
    )

  it("keeps a PR ticket's decision card waiting on the human while the queue is hidden, and out of the summary", async () => {
    const { openPrTickets } = await import('../prTickets')
    const { getSummary } = await import('../summary')
    const pid = newProject()
    prRow(pid, repoOf(pid).id)
    openPrTickets(pid, () => 'pending')
    const prTicket = db.select().from(schema.tickets).where(eq(schema.tickets.projectId, pid)).all()[0]!
    // A PR's ticket asks the human once it is worked on (a pending one waits for no one).
    db.update(schema.tickets)
      .set({ status: 'in_progress', startedAt: new Date().toISOString() })
      .where(eq(schema.tickets.id, prTicket.id))
      .run()
    const card = features.askDecision(
      prTicket.id,
      { body: 'Ship the PR?', options: [{ label: 'Yes' }, { label: 'No' }], block: false },
      'claude',
    )
    const waited = work.DECISION_WAIT_HOURS * HOUR + MIN
    const raised = async () => (await check('decision-waiting', pid, waited)).map((c) => c.subject)

    expect(await raised()).toEqual([String(card.id)])
    // Hidden: the reminder still raises, but the summary's Needs you lists no PR row, nor any output.
    hide(pid, 'nav.prs')
    expect(await raised()).toEqual([String(card.id)])
    expect(getSummary(pid).projects[0]!.needsYou.decisions).toEqual([])
    expect(JSON.stringify(getSummary(pid))).not.toContain('Ship the PR?')
    // Shown again: the same reminder.
    hide(pid)
    expect(await raised()).toEqual([String(card.id)])
    expect(getSummary(pid).projects[0]!.needsYou.decisions.map((d) => d.postId)).toEqual([card.id])
  })

  it('raises no PR alert of the queue while it is hidden, and raises it as new when shown', async () => {
    const feed = await import('./feed')
    const pid = newProject()
    const repo = repoOf(pid)
    const waiting = prRow(pid, repo.id, { updatedAt: ago(work.PR_WAIT_HOURS * HOUR + 10 * MIN) })
    const now = () => Date.now()
    const [first] = (await evaluate.evaluateAlerts({ projectId: pid, type: 'pr-waiting-on-you', now }))
      .started
    expect(first).toBeDefined()
    const titles = () => feed.notificationFeed(pid, {}, now()).map((i) => i.type)

    hide(pid, 'nav.prs')
    expect(titles()).not.toContain('pr-waiting-on-you')
    expect(
      (await evaluate.evaluateAlerts({ projectId: pid, type: 'pr-waiting-on-you', now })).resolved,
    ).toEqual([expect.objectContaining({ id: first!.id })])

    hide(pid)
    expect(titles()).not.toContain('pr-waiting-on-you')
    const back = await evaluate.evaluateAlerts({ projectId: pid, type: 'pr-waiting-on-you', now })
    expect(back.started.map((r) => r.id)).toEqual([first!.id])
    expect(feed.notificationFeed(pid, {}, now()).find((i) => i.type === 'pr-waiting-on-you')).toMatchObject({
      isNew: true,
      title: `PR #${waiting.number} ${waiting.title} is waiting on you`,
    })
  })

  it('raises none of the PR checks, ready or approved alerts while the queue is hidden, and raises them as new when shown', async () => {
    const feed = await import('./feed')
    const pid = newProject()
    const repo = repoOf(pid)
    // A PR in review with a failing check, a green one and one conflicting in Approved: each is its type's row.
    const failing = prRow(pid, repo.id, { checks: [{ name: 'e2e', state: 'fail', url: null }] })
    const ready = prRow(pid, repo.id)
    const conflicting = prRow(pid, repo.id, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' })
    withPr(pid, repo.id, failing.number, 'review')
    withPr(pid, repo.id, ready.number, 'review')
    withPr(pid, repo.id, conflicting.number, 'approved')
    // Past the ready-for-you wait, so that type raises too.
    const now = () => Date.now() + work.READY_WAIT_DAYS * DAY + HOUR
    const types = ['pr-checks-failed', 'ready-for-you', 'approved-not-merged'] as const
    const evaluateAll = async () => {
      const out = new Map<string, { started: number; resolved: number }>()
      for (const type of types) {
        const r = await evaluate.evaluateAlerts({ projectId: pid, type, now })
        out.set(type, { started: r.started.length, resolved: r.resolved.length })
      }
      return out
    }
    const feedTypes = () => feed.notificationFeed(pid, {}, now()).map((i) => i.type)

    const shown = await evaluateAll()
    for (const type of types) expect(shown.get(type)).toMatchObject({ started: 1 })
    expect(feedTypes()).toEqual(expect.arrayContaining([...types]))

    hide(pid, 'nav.prs')
    const hidden = await evaluateAll()
    for (const type of types) expect(hidden.get(type)).toMatchObject({ started: 0, resolved: 1 })
    for (const type of types) expect(feedTypes()).not.toContain(type)

    hide(pid)
    const back = await evaluateAll()
    for (const type of types) expect(back.get(type)).toMatchObject({ started: 1, resolved: 0 })
    for (const type of types) {
      expect(feed.notificationFeed(pid, {}, now()).find((i) => i.type === type)).toMatchObject({
        isNew: true,
      })
    }
  })

  it('counts no PR in the Needs-you digest while the queue is hidden', async () => {
    const pid = newProject()
    const repo = repoOf(pid)
    prRow(pid, repo.id, { involvesMe: true, waitingOn: 'me', reviewStage: 'pending', hold: false })
    features.askDecision(
      ticket(pid).id,
      { body: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }], block: false },
      'claude',
    )
    const day = new Date(2026, 10, 18, 10, 0).getTime() - Date.now()
    expect((await check('needs-you-digest', pid, day))[0]!.title).toBe(
      'Waiting on you: 1 decision, 1 PR to review',
    )
    hide(pid, 'nav.prs')
    expect((await check('needs-you-digest', pid, day))[0]!.title).toBe('Waiting on you: 1 decision')
  })

  it('a layout save that hides the PR queue drops the summary kept before it: the save evaluates without the PR', async () => {
    const { api } = await import('../api')
    const { api: guard } = await import('../http')
    const guarded = guard(({ request }: { request: Request }) => api.handle(request, 'enrique'))
    const pid = newProject()
    const repo = repoOf(pid)
    prRow(pid, repo.id, { involvesMe: true, waitingOn: 'me', reviewStage: 'pending', hold: false })
    features.askDecision(
      ticket(pid).id,
      { body: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }], block: false },
      'claude',
    )
    // The digest's workday, on a fake clock, so the save's own evaluation and the check share one clock.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(2026, 10, 18, 10, 0))
      // Kept by an earlier check: it counts the PR.
      expect((await typeOf('needs-you-digest').check(ctxOf(pid)))[0]!.title).toBe(
        'Waiting on you: 1 decision, 1 PR to review',
      )
      const saved = await guarded({
        request: new Request(`http://localhost/api/projects/${pid}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ layout: [{ id: 'nav.prs', area: 'nav', hidden: true }] }),
        }),
      })
      expect(saved.status).toBe(200)
      // The evaluation right after the save: no summary from before it.
      expect((await typeOf('needs-you-digest').check(ctxOf(pid)))[0]!.title).toBe(
        'Waiting on you: 1 decision',
      )
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('28: a PR waiting on you in the PR queue', () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

  it('is raised when a PR waits on the human and nothing happened for the wait, and not otherwise', async () => {
    const pid = newProject()
    const repo = repoOf(pid)
    const quiet = prRow(pid, repo.id, { updatedAt: ago(work.PR_WAIT_HOURS * HOUR + 10 * MIN) })
    prRow(pid, repo.id, { updatedAt: ago(1 * HOUR) })
    prRow(pid, repo.id, { updatedAt: ago(10 * HOUR), waitingOn: 'others' })
    prRow(pid, repo.id, { updatedAt: ago(10 * HOUR), isDraft: true })
    prRow(pid, repo.id, { updatedAt: ago(10 * HOUR), reviewStage: 'reviewed' })
    prRow(pid, repo.id, { updatedAt: ago(10 * HOUR), open: false })
    const found = await check('pr-waiting-on-you', pid)
    expect(found).toMatchObject([
      {
        subject: String(quiet.id),
        severity: 'info',
        title: `PR #${quiet.number} ${quiet.title} is waiting on you`,
        buttons: [{ kind: 'link', label: 'Open the PR review', href: `/projects/${pid}/prs` }],
      },
    ])
    // Not on hold: nothing to release.
    expect(found[0]!.buttons!.some((b) => b.kind === 'action')).toBe(false)
  })

  it('is not raised for a PR that only shows under All PRs: no other reader counts it, however quiet', async () => {
    const pid = newProject()
    const repo = repoOf(pid)
    const mine = prRow(pid, repo.id, { updatedAt: ago(10 * HOUR) })
    // A stranger's PR the queue found by its plain open list: stored as waiting on me, but not involving me.
    prRow(pid, repo.id, { updatedAt: ago(10 * HOUR), author: 'ana', waitingOn: 'me', involvesMe: false })
    const found = await check('pr-waiting-on-you', pid)
    expect(ids(found)).toEqual([String(mine.id)])
  })

  it('is not raised for a PR I asked for changes on: the author has not pushed, so it is their turn', async () => {
    const pid = newProject()
    const repo = repoOf(pid)
    const mine = prRow(pid, repo.id, { updatedAt: ago(10 * HOUR), reviewStage: 'reviewed' })
    // My own standing request for changes puts it on hold in the queue, though no hold is set on the board.
    prRow(pid, repo.id, { updatedAt: ago(10 * HOUR), reviewStage: 'on_hold', myReview: 'changes_requested' })
    const found = await check('pr-waiting-on-you', pid)
    expect(ids(found)).toEqual([])
    expect(mine.id).toBeGreaterThan(0)
  })

  it('offers Release the hold on a held PR, and the button releases it', async () => {
    const pid = newProject()
    const repo = repoOf(pid)
    const held = prRow(pid, repo.id, {
      updatedAt: ago(9 * HOUR),
      hold: true,
      holdNote: 'Waiting on the schema change',
      reviewStage: 'on_hold',
    })
    const found = await check('pr-waiting-on-you', pid)
    expect(found[0]!.buttons).toContainEqual({
      id: 'release',
      label: 'Release the hold',
      kind: 'action',
      primary: true,
    })
    expect(found[0]!.details).toContain('Hold: Waiting on the schema change')

    const result = await press('pr-waiting-on-you', pid, 'release')
    expect(result).toMatchObject({ ok: true, resolved: true })
    expect(prs.getPr(held.id).hold).toBe(false)
  })
})

describe('29: no agent has called in while work waits', () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

  // The first of these runs before any agent signs in: the board has never heard from one.
  it('is raised when tickets wait in To do and no agent ever called in, and not with nothing waiting', async () => {
    const empty = newProject()
    expect(await check('no-agent-calling', empty)).toEqual([])
    const pid = newProject()
    ticket(pid, { status: 'todo' })
    expect(await check('no-agent-calling', pid)).toMatchObject([
      {
        severity: 'info',
        title: 'No agent has contacted the board yet',
        buttons: [{ kind: 'link', label: 'Open Connect an agent', href: '/agents' }],
      },
    ])
  })

  it('does not count the tickets the board opens for the PRs of the queue', async () => {
    const pid = newProject()
    const repo = repoOf(pid)
    prRow(pid, repo.id)
    const { openPrTickets } = await import('../prTickets')
    openPrTickets(pid, () => 'pending')
    const own = db.select().from(schema.tickets).where(eq(schema.tickets.projectId, pid)).all()
    expect(own).toHaveLength(1)
    expect(own[0]!.prId).not.toBeNull()
    expect(await check('no-agent-calling', pid)).toEqual([])
  })

  it('goes by the last call of any agent and the wait', async () => {
    const pid = newProject()
    ticket(pid, { status: 'todo' })
    ticket(pid, { status: 'todo' })
    ticket(pid, { status: 'in_progress' })
    db.insert(schema.actors)
      .values({ name: 'builder-a', kind: 'agent', lastSeenAt: ago(work.NO_AGENT_HOURS * HOUR + 30 * MIN) })
      .onConflictDoUpdate({
        target: schema.actors.name,
        set: { lastSeenAt: ago(work.NO_AGENT_HOURS * HOUR + 30 * MIN) },
      })
      .run()
    const found = await check('no-agent-calling', pid)
    expect(found).toHaveLength(1)
    expect(found[0]!.title).toBe('No agent has contacted the board for 6 hours')
    expect(found[0]!.body).toContain('2 tickets are in To do')
    expect(typeOf('no-agent-calling').snoozeOptions).toContain(4 * HOUR)

    // The agent calls in again (every request notes its caller).
    actors.noteActor('builder-b', 'agent')
    expect(await check('no-agent-calling', pid)).toEqual([])
  })
})

describe('33: work only on this machine', () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

  /** A bare origin and a checkout of it, with `main` pushed. */
  function checkout() {
    const dir = fs.mkdtempSync(path.join(tmp, 'git-'))
    const origin = path.join(dir, 'origin.git')
    const repo = path.join(dir, 'repo')
    fs.mkdirSync(origin)
    git(origin, 'init', '-q', '--bare', '-b', 'main')
    fs.mkdirSync(repo)
    git(repo, 'init', '-q', '-b', 'main')
    git(repo, 'config', 'user.email', 't@t')
    git(repo, 'config', 'user.name', 't')
    git(repo, 'remote', 'add', 'origin', origin)
    fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'base')
    git(repo, 'push', '-q', 'origin', 'main')
    return repo
  }

  function branchWithCommit(repo: string, branch: string) {
    git(repo, 'checkout', '-q', '-b', branch, 'main')
    fs.writeFileSync(path.join(repo, `${branch.replace('/', '-')}.txt`), 'work\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', `work on ${branch}`)
    git(repo, 'checkout', '-q', 'main')
  }

  it('is raised once a branch in review has been only here for the wait, and stops when it is pushed', async () => {
    const repoPath = checkout()
    branchWithCommit(repoPath, 'feat/local')
    const pid = newProject()
    const repo = repoOf(pid, repoPath)
    const t = ticket(pid, { status: 'review', repoId: repo.id, branch: 'feat/local', baseBranch: 'main' })

    // First seen unpushed now: the wait counts from here.
    expect(await check('work-only-here', pid)).toEqual([])
    push.dropListings(repoPath)
    expect(await check('work-only-here', pid, 1 * HOUR)).toEqual([])
    push.dropListings(repoPath)
    const found = await check('work-only-here', pid, work.UNPUSHED_HOURS * HOUR + 5 * MIN)
    expect(found).toMatchObject([
      {
        subject: String(t.id),
        severity: 'warning',
        title: `#${t.id} ${t.title} has 1 commit only on this machine`,
        buttons: [
          { kind: 'link', href: `/projects/${pid}/features/${t.id}` },
          { id: 'ask-push', kind: 'action', label: 'Ask the agent to push' },
        ],
      },
    ])

    git(repoPath, 'push', '-q', 'origin', 'feat/local')
    push.dropListings(repoPath)
    expect(await check('work-only-here', pid, 6 * HOUR)).toEqual([])
  })

  it('judges a merged ticket against its own base when another ticket on another base shares its branch', async () => {
    const repoPath = checkout()
    branchWithCommit(repoPath, 'feat/shared')
    git(repoPath, 'push', '-q', 'origin', 'feat/shared')
    git(repoPath, 'merge', '-q', '--no-ff', '-m', 'merge feat/shared', 'feat/shared')
    git(repoPath, 'push', '-q', 'origin', 'main')
    git(repoPath, 'push', '-q', 'origin', '--delete', 'feat/shared')
    const pid = newProject()
    const repo = repoOf(pid, repoPath)
    // Merged into main and gone from origin; a lane on the same branch, on a base that is not there (the
    // later ticket, so its base was the one the map kept).
    const merged = ticket(pid, {
      status: 'review',
      repoId: repo.id,
      branch: 'feat/shared',
      baseBranch: 'main',
    })
    ticket(pid, { status: 'review', repoId: repo.id, branch: 'feat/shared', baseBranch: 'release' })

    expect(await check('work-only-here', pid)).toEqual([])
    push.dropListings(repoPath)
    const found = await check('work-only-here', pid, work.UNPUSHED_HOURS * HOUR + 5 * MIN)
    expect(found.map((a) => a.subject)).not.toContain(String(merged.id))
  })

  it('is not raised for a branch with no commit of its own yet: nothing is only here', async () => {
    const repoPath = checkout()
    git(repoPath, 'branch', 'feat/fresh', 'main')
    const pid = newProject()
    const repo = repoOf(pid, repoPath)
    ticket(pid, { status: 'blocked', repoId: repo.id, branch: 'feat/fresh', baseBranch: 'main' })
    expect(await check('work-only-here', pid)).toEqual([])
    push.dropListings(repoPath)
    expect(await check('work-only-here', pid, work.UNPUSHED_HOURS * HOUR + 5 * MIN)).toEqual([])
  })

  it('keeps the original start through a read git could not answer', async () => {
    const repoPath = checkout()
    branchWithCommit(repoPath, 'feat/flaky')
    const pid = newProject()
    const repo = repoOf(pid, repoPath)
    const t = ticket(pid, { status: 'review', repoId: repo.id, branch: 'feat/flaky', baseBranch: 'main' })
    const later = work.UNPUSHED_HOURS * HOUR + 5 * MIN
    expect(await check('work-only-here', pid)).toEqual([])
    push.dropListings(repoPath)
    expect(await check('work-only-here', pid, later)).toHaveLength(1)

    // The checkout cannot be read for a moment: no information, so the alert stays and the clock too.
    const away = `${repoPath}-away`
    fs.renameSync(repoPath, away)
    push.dropListings(repoPath)
    const unknown = await check('work-only-here', pid, later + 10 * MIN)
    expect(unknown).toMatchObject([{ subject: String(t.id), title: expect.stringContaining('1 commit') }])
    fs.renameSync(away, repoPath)
    push.dropListings(repoPath)

    // Known again, still ahead: raised from the first sighting, not from the failed read.
    const again = await check('work-only-here', pid, later + 20 * MIN)
    expect(again).toHaveLength(1)
    expect(again[0]!.body).toContain('4 hours')
  })

  it('is not raised for a ticket still being worked, or one already pushed', async () => {
    const repoPath = checkout()
    branchWithCommit(repoPath, 'feat/active')
    branchWithCommit(repoPath, 'feat/pushed')
    git(repoPath, 'push', '-q', 'origin', 'feat/pushed')
    const pid = newProject()
    const repo = repoOf(pid, repoPath)
    ticket(pid, { status: 'in_progress', repoId: repo.id, branch: 'feat/active', baseBranch: 'main' })
    ticket(pid, { status: 'review', repoId: repo.id, branch: 'feat/pushed', baseBranch: 'main' })
    expect(await check('work-only-here', pid)).toEqual([])
    push.dropListings(repoPath)
    expect(await check('work-only-here', pid, 10 * HOUR)).toEqual([])
  })

  it('Ask the agent to push posts a message on the ticket as the human', async () => {
    const repoPath = checkout()
    branchWithCommit(repoPath, 'feat/ask')
    const pid = newProject()
    const repo = repoOf(pid, repoPath)
    const t = ticket(pid, { status: 'blocked', repoId: repo.id, branch: 'feat/ask', baseBranch: 'main' })
    await evaluate.evaluateAlerts({ projectId: pid, type: 'work-only-here' })
    push.dropListings(repoPath)
    const later = 5 * HOUR
    const result = await press('work-only-here', pid, 'ask-push', later)
    expect(result).toMatchObject({ ok: true, resolved: false, message: 'Asked the agent to push' })
    const posts = db.select().from(schema.updates).where(eq(schema.updates.ticketId, t.id)).all()
    expect(posts).toHaveLength(1)
    expect(posts[0]!.body).toContain('feat/ask')
    expect(posts[0]!.body).toContain('push')
    expect(posts[0]!.progress).toBe(false)
    expect(posts[0]!.tab).toBe('main')
  })
})
