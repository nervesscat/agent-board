import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { MyGhPr } from './git'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-send-back-stats-'))
process.env.DATA_DIR = tmp

// gh answers from a fixture: nothing in the queue, so a ticket's own moves are all the stats see.
vi.mock('./git', async (original) => ({
  ...(await original<typeof import('./git')>()),
  listMyPrs: async () => [] as MyGhPr[],
  currentGithubLogin: async () => 'enrique',
  prMerged: async () => false,
  prStateOf: async () => null,
}))

const HUMAN = 'enrique'
const AGENT = 'claude'

let dbm: typeof import('#/db')
let features: typeof import('./features')
let stats: (typeof import('./sendBackStats'))['sendBackStats']
let handle: (request: Request) => Promise<Response>
beforeAll(async () => {
  dbm = await import('#/db')
  features = await import('./features')
  ;(await import('./actors')).noteActor(HUMAN, 'human')
  stats = (await import('./sendBackStats')).sendBackStats
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  const guarded = guard(({ request }: { request: Request }) =>
    api.handle(request, request.headers.has('authorization') ? AGENT : HUMAN),
  )
  handle = (request) => guarded({ request })
})

async function call(method: string, pathname: string, body?: unknown, as: 'human' | 'agent' = 'human') {
  const res = await handle(
    new Request(`http://localhost${pathname}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(as === 'agent' ? { authorization: 'Bearer gate_test' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return { status: res.status, body: (await res.json()) as any }
}

let projects = 0
function newProject(name = `stats-${++projects}`) {
  const id = dbm.db.insert(dbm.schema.projects).values({ name }).returning().get().id
  dbm.db
    .insert(dbm.schema.repos)
    .values({ projectId: id, name: 'app', repoPath: `/r/${name}`, githubRepo: 'acme/app' })
    .run()
  return id
}

const stageEvents = (ticketId: number) =>
  dbm.db
    .select()
    .from(dbm.schema.ticketEvents)
    .where(eq(dbm.schema.ticketEvents.ticketId, ticketId))
    .all()
    .filter((e) => e.kind === 'stage')

/** A ticket handed off to review, its move to review stamped at `at`. */
function handedOff(projectId: number, title: string, at: string) {
  const t = features.createTicket(projectId, { title, status: 'review' }, AGENT)
  const [created] = stageEvents(t.id)
  dbm.db.update(dbm.schema.ticketEvents).set({ at }).where(eq(dbm.schema.ticketEvents.id, created!.id)).run()
  return t
}

/** Send the ticket back to work with `reason` (none left out), stamped at `at`; answers its row. */
async function sentBack(t: { id: number }, at: string, reason?: 'defect' | 'misread' | 'new-ask') {
  const res = await call(
    'PATCH',
    `/api/tickets/${t.id}`,
    reason ? { status: 'in_progress', sendBackReason: reason } : { status: 'in_progress' },
  )
  expect(res.status).toBe(200)
  const move = stageEvents(t.id).at(-1)!
  dbm.db.update(dbm.schema.ticketEvents).set({ at }).where(eq(dbm.schema.ticketEvents.id, move.id)).run()
  const back = dbm.db
    .select()
    .from(dbm.schema.ticketSendBacks)
    .where(eq(dbm.schema.ticketSendBacks.ticketId, t.id))
    .all()
    .at(-1)!
  dbm.db
    .update(dbm.schema.ticketSendBacks)
    .set({ at })
    .where(eq(dbm.schema.ticketSendBacks.id, back.id))
    .run()
  return back
}

/** A closed span of work on the ticket, with no round; heartbeats keep its agent's lease live to the end. */
function span(projectId: number, ticketId: number, start: string, end: string, round: number | null = null) {
  const opened = dbm.db
    .insert(dbm.schema.ticketEvents)
    .values({
      ticketId,
      projectId,
      kind: 'span_start',
      agent: 'builder',
      by: 'builder',
      phase: 'build',
      round,
      at: start,
    })
    .returning()
    .get()
  for (let t = Date.parse(start) + 5 * 60_000; t < Date.parse(end); t += 5 * 60_000)
    dbm.db
      .insert(dbm.schema.ticketEvents)
      .values({
        ticketId,
        projectId,
        kind: 'heartbeat',
        agent: 'builder',
        by: 'builder',
        at: new Date(t).toISOString(),
      })
      .run()
  dbm.db
    .insert(dbm.schema.ticketEvents)
    .values({
      ticketId,
      projectId,
      kind: 'span_end',
      agent: 'builder',
      by: 'builder',
      phase: 'build',
      refId: opened.id,
      at: end,
    })
    .run()
}

function report(projectId: number, ticketId: number, round: number, cycle: number | null = null) {
  dbm.db
    .insert(dbm.schema.runReports)
    .values({ projectId, ticketId, agent: 'verify', round, reviewCycle: cycle, author: 'builder' })
    .run()
}

describe('the send-back panel by week', () => {
  it('buckets hand-offs and send-backs by UTC week, with the flagged share, rounds and hours', async () => {
    const pid = newProject()
    const now = new Date('2026-12-16T12:00:00Z')
    // Two weeks ago: one hand-off, sent back as a defect the intent check had flagged, in 2 hours of work.
    const a = handedOff(pid, 'flagged defect', '2026-12-08T09:00:00Z')
    const aBack = await sentBack(a, '2026-12-09T09:00:00Z', 'defect')
    dbm.db
      .update(dbm.schema.ticketSendBacks)
      .set({ intentCheck: 'flagged', intentRef: 'review run 4, finding 2', reviewCheck: 'not-flagged' })
      .where(eq(dbm.schema.ticketSendBacks.id, aBack.id))
      .run()
    report(pid, a.id, 3, 1)
    report(pid, a.id, 1, 2)
    span(pid, a.id, '2026-12-08T06:00:00Z', '2026-12-08T08:00:00Z')

    // This week: five more hand-offs, one send-back per reason and one with none.
    const b = handedOff(pid, 'misread, checks not recorded', '2026-12-15T08:00:00Z')
    await sentBack(b, '2026-12-15T09:00:00Z', 'misread')
    report(pid, b.id, 1)
    span(pid, b.id, '2026-12-15T07:00:00Z', '2026-12-15T08:00:00Z')

    const c = handedOff(pid, 'new ask', '2026-12-15T08:00:00Z')
    await sentBack(c, '2026-12-15T09:00:00Z', 'new-ask')
    report(pid, c.id, 1)

    const d = handedOff(pid, 'still in review', '2026-12-15T08:00:00Z')
    report(pid, d.id, 4)

    const e = handedOff(pid, 'no reason', '2026-12-15T08:00:00Z')
    await sentBack(e, '2026-12-15T09:00:00Z')
    span(pid, e.id, '2026-12-15T06:00:00Z', '2026-12-15T06:00:00Z', 3)

    const f = handedOff(pid, 'defect, neither flagged', '2026-12-15T08:00:00Z')
    const fBack = await sentBack(f, '2026-12-15T09:00:00Z', 'defect')
    dbm.db
      .update(dbm.schema.ticketSendBacks)
      .set({ intentCheck: 'not-flagged', reviewCheck: 'not-flagged' })
      .where(eq(dbm.schema.ticketSendBacks.id, fBack.id))
      .run()

    const g = handedOff(pid, 'defect, review flagged', '2026-12-15T08:00:00Z')
    const gBack = await sentBack(g, '2026-12-15T09:00:00Z', 'defect')
    dbm.db
      .update(dbm.schema.ticketSendBacks)
      .set({ intentCheck: 'not-flagged', reviewCheck: 'flagged', reviewRef: 'finding 7' })
      .where(eq(dbm.schema.ticketSendBacks.id, gBack.id))
      .run()

    const { weeks } = stats(pid, { weeks: 4, now })
    expect(weeks.map((w) => w.week)).toEqual(['2026-12-14', '2026-12-07', '2026-11-30', '2026-11-23'])
    const [thisWeek, last, empty] = weeks
    // The defect's latest review cycle is 2, whose highest round is 1; 2 hours of work are 2 hours.
    expect(last).toMatchObject({
      handedOff: 1,
      sentBack: { total: 1, defect: 1, misread: 0, 'new-ask': 0, none: 0 },
      flagged: { recorded: 1, flagged: 1, share: 1 },
      roundsPerTicket: 1,
      hoursPerTicket: 2,
    })
    expect(thisWeek).toMatchObject({
      handedOff: 6,
      sentBack: { total: 5, defect: 2, misread: 1, 'new-ask': 1, none: 1 },
      // Only the two defects carry recorded checks: one flagged, one not.
      flagged: { recorded: 2, flagged: 1, share: 0.5 },
      // Rounds 1, 1, 4, 3 (a span's), 0, 0: 9 over 6 tickets.
      roundsPerTicket: 1.5,
      // An hour of work over the 6 tickets.
      hoursPerTicket: 0.2,
    })
    expect(empty).toMatchObject({
      handedOff: 0,
      sentBack: { total: 0, defect: 0, misread: 0, 'new-ask': 0, none: 0 },
      flagged: { recorded: 0, flagged: 0, share: null },
      roundsPerTicket: null,
      hoursPerTicket: null,
    })
  })

  it("leaves out the PR queue's tickets: a PR of someone else that reads reviewed is not a hand-off", async () => {
    const pid = newProject()
    const now = new Date('2026-12-16T12:00:00Z')
    const a = handedOff(pid, 'handed off', '2026-12-08T09:00:00Z')
    span(pid, a.id, '2026-12-08T06:00:00Z', '2026-12-08T07:00:00Z', 2)
    // Three PRs of others: the board keeps a ticket for each, which moves into review when its PR reads reviewed.
    const prs = [1, 2, 3].map((n) => {
      const row = dbm.db
        .insert(dbm.schema.prs)
        .values({
          projectId: pid,
          number: 900 + n,
          title: `their PR ${n}`,
          url: `https://example.test/pr/${900 + n}`,
          author: 'someone',
          headRef: `their-${n}`,
          baseRef: 'main',
          headSha: `sha${n}`,
          updatedAt: '2026-12-14T09:00:00Z',
          fetchedAt: '2026-12-14T09:00:00Z',
        })
        .returning()
        .get()
      const pr = handedOff(pid, `their PR ${n}`, '2026-12-14T09:00:00Z')
      dbm.db.update(dbm.schema.tickets).set({ prId: row.id }).where(eq(dbm.schema.tickets.id, pr.id)).run()
      return pr
    })
    // Sending one of them back is no send-back of a hand-off either.
    await sentBack(prs[0]!, '2026-12-15T09:00:00Z', 'defect')

    const { weeks } = stats(pid, { weeks: 2, now })
    const [thisWeek, last] = weeks
    expect(thisWeek).toMatchObject({
      handedOff: 0,
      sentBack: { total: 0, defect: 0, misread: 0, 'new-ask': 0, none: 0 },
      roundsPerTicket: null,
      hoursPerTicket: null,
    })
    expect(last).toMatchObject({ handedOff: 1, roundsPerTicket: 2, hoursPerTicket: 1 })
  })

  it('answers the REST route, refusing a week count out of range and an unknown project', async () => {
    const pid = newProject()
    const ok = await call('GET', `/api/projects/${pid}/send-back-stats?weeks=2`)
    expect(ok.status).toBe(200)
    expect(ok.body.weeks).toHaveLength(2)
    expect(ok.body.weeks[0].week).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect((await call('GET', `/api/projects/${pid}/send-back-stats?weeks=0`)).status).toBe(400)
    expect((await call('GET', `/api/projects/${pid}/send-back-stats?weeks=27`)).status).toBe(400)
    expect((await call('GET', '/api/projects/999999/send-back-stats')).status).toBe(404)
  })
})
