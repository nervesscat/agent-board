import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import Database from 'better-sqlite3'
import { and, count, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { RUN_REPORT_COUNTS } from '#/lib/runReports'
import { REVIEW_ROUND_RECORDS, WORKFLOW_PRESET_DEFS } from '#/lib/workflow'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-run-reports-'))

const HUMAN = 'enrique'
const AGENT = 'claude'
const MIN = 60_000
const AGENTS = ['spec', 'builder', 'runner', 'env', 'verify', 'hunt', 'refute', 'merge', 'intent'] as const
const SHA40 = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'

let dbm: typeof import('#/db')
let features: typeof import('./features')
let needs: typeof import('./needs')
let missingReviewPhases: typeof import('./runReports').missingReviewPhases
let missingReports: typeof import('./runReports').missingReports
let stages: typeof import('./stages')
let work: typeof import('./workTimeline')
let agentsModule: typeof import('./agents')
let projectAgents: typeof import('./projectAgents')
let defaultAgents: typeof import('./defaultAgents')
let handle: (request: Request) => Promise<Response>
beforeAll(async () => {
  dbm = await import('#/db')
  features = await import('./features')
  needs = await import('./needs')
  ;({ missingReports, missingReviewPhases } = await import('./runReports'))
  stages = await import('./stages')
  work = await import('./workTimeline')
  agentsModule = await import('./agents')
  projectAgents = await import('./projectAgents')
  defaultAgents = await import('./defaultAgents')
  ;(await import('./actors')).noteActor(HUMAN, 'human')
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  const guarded = guard(({ request }: { request: Request }) =>
    api.handle(request, request.headers.has('authorization') ? AGENT : HUMAN),
  )
  handle = (request) => guarded({ request })
})

let projects = 0
/** A project with one repo: the ticket's branch checks have a path to look at (it need not exist). */
function newProject(name = `p${++projects}`) {
  const id = dbm.db.insert(dbm.schema.projects).values({ name }).returning().get().id
  dbm.db
    .insert(dbm.schema.repos)
    .values({ projectId: id, name: 'app', repoPath: `/r/${name}`, githubRepo: 'acme/app' })
    .run()
  return id
}

function newTicket(projectId: number, title = 'work', status = 'in_progress') {
  return features.createTicket(projectId, { title, status }, HUMAN)
}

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

let rpcId = 0
async function rpc(method: string, params: Record<string, unknown> = {}) {
  const { handleMcp } = await import('./mcp')
  const res = await handleMcp(
    new Request('http://localhost/api/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer gate_test',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    }),
    AGENT,
  )
  return ((await res.json()) as { result: any }).result
}
/** The counts a default agent's report must carry: every key its schema names, 0 each (a test not about counts). */
function countsFor(agent: string): Record<string, number> | undefined {
  const seg = agent.toLowerCase().split('/').at(-1) ?? ''
  // Light's one reviewer is a hunt, as the run kinds read it.
  const kind = seg === 'reviewer' ? 'hunt' : seg in RUN_REPORT_COUNTS ? seg : seg.replace(/-\d+$/, '')
  if (!(kind in RUN_REPORT_COUNTS)) return undefined
  return Object.fromEntries(RUN_REPORT_COUNTS[kind as keyof typeof RUN_REPORT_COUNTS].map((k) => [k, 0]))
}

/** A tool call's answer: its parsed result, or `{error}` with the message of a refused call. */
async function tool(name: string, rawArgs: Record<string, unknown>) {
  let args = rawArgs
  // A report needs a section and a default agent's counts: fill both when the test is not about them (the
  // tests of the refusal and of the counts call the raw path instead).
  if (name === 'write_run_report') {
    if (args.counts === undefined && typeof args.agent === 'string')
      args = { ...args, counts: countsFor(args.agent) }
    if (args.sections === undefined) args = { ...args, sections: { brief: 'Test run.' } }
  }
  const result = (await rpc('tools/call', { name, arguments: args })) as {
    isError?: boolean
    content: { text: string }[]
  }
  return result.isError ? { error: result.content[0]!.text } : JSON.parse(result.content[0]!.text)
}

const reportCount = () => dbm.db.select({ n: count() }).from(dbm.schema.runReports).get()!.n

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * MIN).toISOString()

/** An event time `seconds` ago, as the timeline reads it. */
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString()

/** A closed span of about `seconds` for `agent` in `round`: the start moved back, then the span ended. */
function closedSpan(
  projectId: number,
  ticketId: number,
  agent: string,
  round: number | null,
  seconds: number,
) {
  const started = work.startSpan(projectId, ticketId, { phase: 'review', round, agent }, AGENT)
  dbm.db
    .update(dbm.schema.ticketEvents)
    .set({ at: ago(seconds) })
    .where(eq(dbm.schema.ticketEvents.id, started.spanId))
    .run()
  return work.endSpan(projectId, ticketId, { spanId: started.spanId, agent }, AGENT)
}

/** A closed span that ran from `startAgo` to `endAgo` seconds back: two runs of one agent, at their own times. */
function timedSpan(
  projectId: number,
  ticketId: number,
  agent: string,
  round: number | null,
  startAgo: number,
  endAgo: number,
) {
  return spanBetween(projectId, ticketId, agent, round, ago(startAgo), ago(endAgo))
}

/**
 * A closed span between two exact moments, so two runs can share one interval to the millisecond. With `briefedBy`,
 * the span is started with that hand-off's runId: the span of that run.
 */
function spanBetween(
  projectId: number,
  ticketId: number,
  agent: string,
  round: number | null,
  start: string,
  end: string,
  briefedBy?: number,
) {
  const started = work.startSpan(
    projectId,
    ticketId,
    { phase: 'review', round, agent, runId: briefedBy },
    AGENT,
  )
  dbm.db
    .update(dbm.schema.ticketEvents)
    .set({ at: start })
    .where(eq(dbm.schema.ticketEvents.id, started.spanId))
    .run()
  const ended = work.endSpan(projectId, ticketId, { spanId: started.spanId, agent }, AGENT)
  dbm.db
    .update(dbm.schema.ticketEvents)
    .set({ at: end })
    .where(eq(dbm.schema.ticketEvents.id, ended.event.id))
    .run()
  return started.spanId
}

/** A hand-off to `agent` at a chosen moment, so a test decides which run it briefs. */
function handoffAt(projectId: number, ticketId: number, agent: string, at: string) {
  const { event } = work.handoff(projectId, ticketId, { to: agent }, AGENT)
  dbm.db.update(dbm.schema.ticketEvents).set({ at }).where(eq(dbm.schema.ticketEvents.id, event.id)).run()
  return event
}

/** Move a report's written time back, so "written after the hand-off" is decided by the test, not the clock. */
function reportWrittenAt(reportId: number, at: string) {
  dbm.db
    .update(dbm.schema.runReports)
    .set({ createdAt: at })
    .where(eq(dbm.schema.runReports.id, reportId))
    .run()
}

describe('storing a run report', () => {
  it('writes one through the MCP tool and reads it by id and by ticket', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const written = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'hunt',
      round: 2,
      branch: 'feat/import',
      headSha: SHA40,
      briefedBy: 'orch',
      startedAt: hoursAgo(2),
      endedAt: hoursAgo(1),
      difficulty: 4,
      unverified: ['the flaky test was not rerun'],
      steps: [{ name: 'read the diff', done: true, note: '' }],
      counts: {
        candidates: 3,
        dropped: 0,
        kept: 3,
        patchesWritten: 3,
        patchNone: 0,
        reproduced: 2,
        traced: 1,
        browserProbesDone: 0,
        browserProbesNotDone: 0,
      },
      sections: { brief: 'The brief had the spec but no runbook.', problems: 'one flaky test' },
    })
    expect(written.id).toEqual(expect.any(Number))
    expect(written).toMatchObject({
      projectId: pid,
      ticketId: t.id,
      agent: 'hunt',
      round: 2,
      branch: 'feat/import',
      headSha: SHA40,
      difficulty: 4,
      confidence: null,
      unverified: ['the flaky test was not rerun'],
      counts: {
        candidates: 3,
        dropped: 0,
        kept: 3,
        patchesWritten: 3,
        patchNone: 0,
        reproduced: 2,
        traced: 1,
        browserProbesDone: 0,
        browserProbesNotDone: 0,
      },
      model: '',
      effort: '',
      reviewCycle: 1,
      author: AGENT,
    })
    // It reads back by id with the same fields, and by ticket through the ticket view.
    const byId = await tool('get_run_report', { projectId: pid, reportId: written.id })
    expect(byId).toEqual(written)
    const ticket = await call('GET', `/api/tickets/${t.id}`)
    expect(ticket.body.runReports.map((r: { id: number }) => r.id)).toEqual([written.id])
    expect(ticket.body.runReports[0].sections.brief).toBe('The brief had the spec but no runbook.')
    const listed = await tool('list_run_reports', { projectId: pid, ticketId: t.id })
    expect(listed.map((r: { id: number }) => r.id)).toEqual([written.id])
  })

  it('keeps one report per run: rounds are rows of their own, a repeat is a new row, none is empty', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    for (const round of [1, 2, 3])
      await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt', round })
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt', round: 2 })
    const rows = await tool('list_run_reports', { projectId: pid, ticketId: t.id, agent: 'hunt' })
    expect(rows).toHaveLength(4)
    expect(rows.map((r: { round: number }) => r.round).sort()).toEqual([1, 2, 2, 3])
    for (const round of [1, 2, 3])
      expect(
        (
          await tool('get_run_report', {
            projectId: pid,
            reportId: rows.find((r: { round: number }) => r.round === round)!.id,
          })
        ).round,
      ).toBe(round)
    const empty = newTicket(pid, 'nothing reported')
    expect(await tool('list_run_reports', { projectId: pid, ticketId: empty.id })).toEqual([])
    expect((await call('GET', `/api/tickets/${empty.id}`)).body.runReports).toEqual([])
  })

  it('is scoped to the project and its tickets: another project sees none and writes none', async () => {
    const a = newProject('a')
    const b = newProject('b')
    const ticket = newTicket(a)
    const mine = await tool('write_run_report', { projectId: a, ticketId: ticket.id, agent: 'verify' })
    expect((await tool('list_run_reports', { projectId: b })).map((r: { id: number }) => r.id)).not.toContain(
      mine.id,
    )
    const before = reportCount()
    expect(await tool('write_run_report', { projectId: b, ticketId: ticket.id, agent: 'verify' })).toEqual({
      error: expect.stringMatching(/not a ticket of this project/),
    })
    expect(reportCount()).toBe(before)
    // Reading it by id under the wrong project is not found, and so is a report that is not there.
    expect(await tool('get_run_report', { projectId: b, reportId: mine.id })).toEqual({
      error: expect.stringMatching(/run report not found/),
    })
    expect(await tool('get_run_report', { projectId: a, reportId: mine.id })).toMatchObject({ id: mine.id })
    expect((await call('GET', `/api/projects/${b}/run-reports/${mine.id}`)).status).toBe(404)
    expect((await call('GET', `/api/projects/${a}/run-reports/${mine.id}`)).body.id).toBe(mine.id)
  })

  it('stores a report without a runId whose own start is after its end: the times are dropped, the duration as given', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const before = reportCount()
    const stored = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'hunt',
      round: 2,
      startedAt: hoursAgo(1),
      endedAt: hoursAgo(2),
      durationMs: 40 * MIN,
    })
    expect(stored).toMatchObject({
      durationSource: 'unknown',
      durationMs: 0,
      reportedDurationMs: 40 * MIN,
      startedAt: null,
      endedAt: null,
    })
    expect(reportCount()).toBe(before + 1)
    // A zero-length window is a real 0-minute run, but without a runId the duration stays unknown.
    const at = hoursAgo(1)
    const zero = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'hunt',
      startedAt: at,
      endedAt: at,
    })
    expect(zero.durationSource).toBe('unknown')
    expect(zero.durationMs).toBe(0)
    expect(zero.reportedDurationMs).toBe(0)
  })

  it('refuses a report with a runId that ends before it starts, and stores nothing', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const span = spanBetween(pid, t.id, 'hunt', 2, ago(300), ago(200))
    const before = reportCount()
    const refused = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: span,
      agent: 'hunt',
      round: 2,
      startedAt: hoursAgo(1),
      endedAt: hoursAgo(2),
      durationMs: 40 * MIN,
    })
    expect(refused).toEqual({ error: expect.stringMatching(/endedAt is before startedAt/) })
    expect(reportCount()).toBe(before)
    // The REST path refuses it the same way.
    const rest = await call(
      'POST',
      `/api/projects/${pid}/run-reports`,
      {
        ticketId: t.id,
        runId: span,
        agent: 'hunt',
        startedAt: hoursAgo(1),
        endedAt: hoursAgo(2),
        sections: { brief: 'Test run.' },
      },
      'agent',
    )
    expect(rest.status).toBe(400)
    expect(rest.body.error).toMatch(/endedAt is before startedAt/)
    expect(reportCount()).toBe(before)
  })

  it('keeps the numbers structured: times, duration, ratings, a boolean per step, counts', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const row = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'builder',
      durationMs: 90 * MIN,
      startedAt: hoursAgo(2),
      endedAt: hoursAgo(1),
      time: { readingMs: 10 * MIN, runningMs: 30 * MIN, writingMs: 20 * MIN, waitingMs: 5 * MIN },
      difficulty: 5,
      unverified: ['the e2e spec was not run'],
      steps: [
        { name: 'read the code around the change', done: true, note: '' },
        { name: 'write the e2e spec', done: false, note: 'no page to drive' },
      ],
      counts: {
        criteria: 14,
        findingsFixed: 0,
        tests: 6,
        appliedAsProposed: 0,
        adapted: 0,
        writtenAnew: 0,
        discarded: 0,
      },
      sections: { brief: 'Enough.', problems: 'none' },
    })
    expect(row.time).toEqual({
      readingMs: 10 * MIN,
      runningMs: 30 * MIN,
      writingMs: 20 * MIN,
      waitingMs: 5 * MIN,
      otherMs: 0,
    })
    expect(row.durationMs).toBe(0)
    expect(row.durationSource).toBe('unknown')
    expect(row.reportedDurationMs).toBe(90 * MIN)
    expect(row.difficulty).toBe(5)
    expect(row.confidence).toBeNull()
    expect(row.unverified).toEqual(['the e2e spec was not run'])
    expect(row.steps).toEqual([
      { name: 'read the code around the change', done: true, note: '' },
      { name: 'write the e2e spec', done: false, note: 'no page to drive' },
    ])
    // A kind of run's numbers are summed over rows, with no prose parsed.
    const rows = await tool('list_run_reports', { projectId: pid, agent: 'builder' })
    expect(rows.reduce((n: number, r: { counts: Record<string, number> }) => n + r.counts.tests, 0)).toBe(6)
    expect(rows.every((r: { sections: Record<string, string> }) => 'problems' in r.sections)).toBe(true)
  })
})

describe('the hand-off opens the run, and the report closes it', () => {
  it('a hand-off with model and effort answers a runId, and write_run_report closes it with a measured duration, no span', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'briefed, no span')
    const handed = await tool('handoff', {
      projectId: pid,
      ticketId: t.id,
      to: 'hunt-2',
      model: 'haiku',
      effort: 'high',
      agent: 'orch',
      note: 'briefing the hunt',
    })
    expect(handed.runId).toEqual(expect.any(Number))
    const at = ago(600)
    dbm.db
      .update(dbm.schema.ticketEvents)
      .set({ at })
      .where(eq(dbm.schema.ticketEvents.id, handed.runId))
      .run()
    const report = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: handed.runId,
      agent: 'hunt',
      round: 7,
      briefedBy: 'orch/hunt-2',
    })
    // The run's agent is the hand-off's `to`; its model, effort, round and measured time come from the hand-off.
    expect(report).toMatchObject({
      agent: 'hunt-2',
      round: 7,
      model: 'haiku',
      effort: 'high',
      runRef: handed.runId,
      durationSource: 'measured',
      startedAt: at,
    })
    expect(Math.abs(report.durationMs - 600_000)).toBeLessThan(5_000)
    expect(report.endedAt).toEqual(expect.any(String))
    // The phase agent started no span of its own.
    const spans = dbm.db
      .select({ n: count() })
      .from(dbm.schema.ticketEvents)
      .where(and(eq(dbm.schema.ticketEvents.ticketId, t.id), eq(dbm.schema.ticketEvents.kind, 'span_start')))
      .get()!.n
    expect(spans).toBe(0)
  })

  it('a handoff to a runner-role name accepts a runner report with a measured duration', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'runner handoff')
    for (const to of ['review-queue/runner-1', 'runner-1']) {
      const handed = await tool('handoff', {
        projectId: pid,
        ticketId: t.id,
        to,
        model: 'sonnet',
        effort: 'medium',
      })
      expect(handed.runId).toEqual(expect.any(Number))
      const report = await tool('write_run_report', {
        projectId: pid,
        ticketId: t.id,
        runId: handed.runId,
        agent: 'runner',
        round: 2,
      })
      // The run's subject is the handoff's `to`, read as the runner kind by its last segment.
      expect(report).toMatchObject({
        agent: to,
        runRef: handed.runId,
        round: 2,
        model: 'sonnet',
        effort: 'medium',
        durationSource: 'measured',
      })
    }
    const listed = await tool('list_run_reports', { projectId: pid, ticketId: t.id, agent: 'runner' })
    expect(listed).toHaveLength(2)
  })

  it('takes a hand-back up to the runner as no run of its own, and a new brief to it as one', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'hand back')
    work.handoff(pid, t.id, { to: 'claude/runner-1' }, 'claude')
    work.handoff(pid, t.id, { to: 'claude/runner-1/hunt-1' }, 'claude/runner-1')
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt-1', round: null })
    // The hunt hands back to the runner, which records it: no run of its own.
    work.handoff(pid, t.id, { to: 'claude/runner-1' }, 'claude/runner-1/hunt-1')
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'runner', round: null })
    expect(missingReports(t.id)).toEqual([])
    // A brief to the runner from the orchestrator is a run of its own: two runs, one report, so it is flagged.
    work.handoff(pid, t.id, { to: 'claude/runner-1' }, 'claude')
    expect(missingReports(t.id)).toEqual([expect.objectContaining({ agent: 'runner', runs: 2, reports: 1 })])
  })

  it('takes a hand-back to the runner that briefed a sibling helper as no run of its own', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'sibling hand back')
    work.handoff(pid, t.id, { to: 'claude/runner-1' }, 'claude')
    // The runner briefs its hunt by a sibling name: the hunt is not a sub-agent of the runner.
    work.handoff(pid, t.id, { to: 'claude/hunt-1' }, 'claude/runner-1')
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt-1', round: null })
    // The hunt hands back to the runner, which records it: no run of its own.
    work.handoff(pid, t.id, { to: 'claude/runner-1' }, 'claude/hunt-1')
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'runner', round: null })
    expect(missingReports(t.id)).toEqual([])
    // A new brief to the runner from the orchestrator is a run of its own, so it is flagged until its report is written.
    work.handoff(pid, t.id, { to: 'claude/runner-1' }, 'claude')
    expect(missingReports(t.id)).toEqual([expect.objectContaining({ agent: 'runner', runs: 2, reports: 1 })])
  })

  it('takes each brief to a helper as a run of its own, even after the helper handed back', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'second brief')
    work.handoff(pid, t.id, { to: 'claude/runner-1' }, 'claude')
    work.handoff(pid, t.id, { to: 'claude/hunt-1' }, 'claude/runner-1')
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt-1', round: null })
    work.handoff(pid, t.id, { to: 'claude/runner-1' }, 'claude/hunt-1')
    // The runner briefs the same hunt again: a new run, with no report yet.
    work.handoff(pid, t.id, { to: 'claude/hunt-1' }, 'claude/runner-1')
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'runner', round: null })
    expect(missingReports(t.id)).toEqual([expect.objectContaining({ agent: 'hunt', runs: 2, reports: 1 })])
  })

  it('takes a return that both sides recorded as one, so the next brief is a run of its own', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'return recorded twice')
    const brief = work.handoff(pid, t.id, { to: 'orch/runner-1' }, 'orch/t7')
    await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'runner-1',
      round: null,
      runId: brief.runId,
    })
    // The runner records its return, and the agent that briefed it records the same one.
    work.handoff(pid, t.id, { to: 'orch/t7' }, 'orch/runner-1')
    work.handoff(pid, t.id, { from: 'orch/runner-1', to: 'orch/t7' }, 'orch/t7')
    expect(missingReports(t.id)).toEqual([])
    // A second brief, with no report yet, is flagged; so is the one after another return recorded twice.
    work.handoff(pid, t.id, { to: 'orch/runner-1' }, 'orch/t7')
    expect(missingReports(t.id)).toEqual([expect.objectContaining({ agent: 'runner', runs: 2, reports: 1 })])
    work.handoff(pid, t.id, { to: 'orch/t7' }, 'orch/runner-1')
    work.handoff(pid, t.id, { from: 'orch/runner-1', to: 'orch/t7' }, 'orch/t7')
    work.handoff(pid, t.id, { to: 'orch/runner-1' }, 'orch/t7')
    expect(missingReports(t.id)).toEqual([expect.objectContaining({ agent: 'runner', runs: 3, reports: 1 })])
  })

  it('takes a hand-back to the runner that both sides recorded as no run of the runner', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'hand back recorded twice')
    work.handoff(pid, t.id, { to: 'orch/runner-1' }, 'orch/t7')
    work.handoff(pid, t.id, { to: 'orch/hunt-1' }, 'orch/runner-1')
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt-1', round: null })
    work.handoff(pid, t.id, { to: 'orch/runner-1' }, 'orch/hunt-1')
    work.handoff(pid, t.id, { from: 'orch/hunt-1', to: 'orch/runner-1' }, 'orch/runner-1')
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'runner', round: null })
    expect(missingReports(t.id)).toEqual([])
  })

  it('does not fold a runner-like name that is not the runner role into the runner kind', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'bad runner name')
    const before = reportCount()
    for (const to of ['runner-pr-7', 'review-queue/runner-pr-7']) {
      const handed = await tool('handoff', { projectId: pid, ticketId: t.id, to })
      const refused = await tool('write_run_report', {
        projectId: pid,
        ticketId: t.id,
        runId: handed.runId,
        agent: 'runner',
        round: 1,
      })
      expect(refused).toEqual({
        error: expect.stringContaining(`run ${handed.runId} is a run of ${to}, not of runner`),
      })
    }
    expect(reportCount()).toBe(before)
    expect(await tool('list_run_reports', { projectId: pid, ticketId: t.id, agent: 'runner' })).toEqual([])
  })

  it('a second write with the same runId replaces the first, and a rewrite of legacy duplicate rows leaves one row', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'replacement')
    const handed = work.handoff(pid, t.id, { to: 'hunt', model: 'opus', effort: 'medium' }, AGENT)
    const first = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: handed.runId,
      agent: 'hunt',
      round: 3,
      sections: { brief: 'First take.' },
      difficulty: 2,
    })
    const second = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: handed.runId,
      agent: 'hunt',
      round: 3,
      sections: { brief: 'Second take.' },
      difficulty: 4,
    })
    expect(second).toMatchObject({
      id: first.id,
      sections: { brief: 'Second take.' },
      difficulty: 4,
      model: 'opus',
      effort: 'medium',
    })
    // Legacy rows: the same run reported once under the hand-off and once under its span.
    const span = spanBetween(pid, t.id, 'hunt', 3, ago(300), ago(200), handed.runId)
    dbm.db
      .insert(dbm.schema.runReports)
      .values({
        projectId: pid,
        ticketId: t.id,
        agent: 'hunt',
        round: 3,
        runRef: handed.runId,
        sections: { brief: 'one' },
        author: AGENT,
      })
      .run()
    dbm.db
      .insert(dbm.schema.runReports)
      .values({
        projectId: pid,
        ticketId: t.id,
        agent: 'hunt',
        round: 3,
        runRef: span,
        sections: { brief: 'two' },
        author: AGENT,
      })
      .run()
    const rewritten = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: span,
      agent: 'hunt',
      round: 3,
      sections: { brief: 'Third take.' },
    })
    expect(rewritten).toMatchObject({ runRef: handed.runId, sections: { brief: 'Third take.' } })
    const rows = dbm.db
      .select({ id: dbm.schema.runReports.id })
      .from(dbm.schema.runReports)
      .where(eq(dbm.schema.runReports.ticketId, t.id))
      .all()
    expect(rows).toHaveLength(1)
  })

  it('refuses a report with no section, or only blank ones, over MCP and REST, and writes nothing', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'sectionless')
    const before = reportCount()
    const raw = async (args: Record<string, unknown>) =>
      (await rpc('tools/call', { name: 'write_run_report', arguments: args })) as {
        isError?: boolean
        content: { text: string }[]
      }
    const missing = await raw({
      projectId: pid,
      ticketId: t.id,
      agent: 'verify',
      counts: countsFor('verify'),
    })
    expect(missing.isError).toBe(true)
    expect(missing.content[0]!.text).toMatch(/needs at least one non-empty section/)
    const blank = await raw({
      projectId: pid,
      ticketId: t.id,
      agent: 'verify',
      counts: countsFor('verify'),
      sections: { brief: '   ', problems: '\n' },
    })
    expect(blank.isError).toBe(true)
    expect(blank.content[0]!.text).toMatch(/needs at least one non-empty section/)
    const rest = await call(
      'POST',
      `/api/projects/${pid}/run-reports`,
      { ticketId: t.id, agent: 'verify', counts: countsFor('verify') },
      'agent',
    )
    expect(rest.status).toBe(400)
    expect(rest.body.error).toMatch(/needs at least one non-empty section/)
    expect(reportCount()).toBe(before)
  })

  it('accepts a round past 20 on the report, the span and the list filter', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'round 25')
    const report = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'hunt',
      round: 25,
    })
    expect(report.round).toBe(25)
    const listed = await tool('list_run_reports', { projectId: pid, ticketId: t.id, round: 25 })
    expect(listed.map((r: { id: number }) => r.id)).toEqual([report.id])
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'review',
      agent: 'verify',
      round: 25,
    })
    const event = dbm.db
      .select({ round: dbm.schema.ticketEvents.round })
      .from(dbm.schema.ticketEvents)
      .where(eq(dbm.schema.ticketEvents.id, span.spanId))
      .get()
    expect(event!.round).toBe(25)
  })
})

describe('an agent filter', () => {
  it('finds a report stored under a sub-identity as that agent’s, and not another agent’s', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const sub = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'orch/hunt-1',
      round: 2,
    })
    const plain = await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt', round: 3 })
    const verify = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'verify',
      round: 2,
    })
    const hunt = await tool('list_run_reports', { projectId: pid, agent: 'hunt' })
    expect(hunt.map((r: { id: number }) => r.id).sort()).toEqual([sub.id, plain.id].sort())
    const onlyVerify = await tool('list_run_reports', { projectId: pid, agent: 'verify' })
    expect(onlyVerify.map((r: { id: number }) => r.id)).toEqual([verify.id])
    // The limit counts the filtered rows: verify is newest, and a limit of one must not hide hunt's.
    const one = await tool('list_run_reports', { projectId: pid, agent: 'hunt', limit: 1 })
    expect(one.map((r: { id: number }) => r.id)).toEqual([plain.id])
  })

  it('tells a project agent named like a numbered worker apart from the default agent', async () => {
    const pid = newProject()
    const created = await call('POST', `/api/projects/${pid}/agents`, { name: 'hunt-1' })
    expect(created.status).toBe(201)
    const t = newTicket(pid)
    const mine = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'hunt-1',
      round: 2,
    })
    const plain = await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt', round: 2 })
    // Each name lists its own reports only, not the other's.
    const mineOnly = await tool('list_run_reports', { projectId: pid, agent: 'hunt-1' })
    expect(mineOnly.map((r: { id: number }) => r.id)).toEqual([mine.id])
    const plainOnly = await tool('list_run_reports', { projectId: pid, agent: 'hunt' })
    expect(plainOnly.map((r: { id: number }) => r.id)).toEqual([plain.id])
    // A run of the project agent is flagged as its own, and the default agent's report does not clear it.
    const flaggedTicket = newTicket(pid, 'numbered hunter')
    const run = spanBetween(pid, flaggedTicket.id, 'hunt-1', 2, ago(120), ago(60))
    const flagged = await needs.changeTicket(flaggedTicket.id, { status: 'review' }, HUMAN, {
      agent: false,
    })
    expect(flagged.missingRunReports).toEqual([
      expect.objectContaining({ agent: 'hunt-1', round: 2, runs: 1, spans: 1, reports: 0 }),
    ])
    await tool('write_run_report', { projectId: pid, ticketId: flaggedTicket.id, agent: 'hunt', round: 2 })
    await needs.changeTicket(flaggedTicket.id, { status: 'in_progress' }, HUMAN, { agent: false })
    const still = await needs.changeTicket(flaggedTicket.id, { status: 'review' }, HUMAN, { agent: false })
    expect(still.missingRunReports).toEqual([expect.objectContaining({ agent: 'hunt-1' })])
    // The run's own report, named by its runId, lands in the cycle the run started in, so it clears that run.
    // A report with no runId would land in the current cycle and leave the earlier run flagged.
    await tool('write_run_report', {
      projectId: pid,
      ticketId: flaggedTicket.id,
      runId: run,
      agent: 'hunt-1',
      round: 2,
    })
    await needs.changeTicket(flaggedTicket.id, { status: 'in_progress' }, HUMAN, { agent: false })
    const clean = await needs.changeTicket(flaggedTicket.id, { status: 'review' }, HUMAN, { agent: false })
    expect(clean.missingRunReports).toEqual([])
  })
})

describe('how a run duration is read back', () => {
  it('takes the start and end from the run’s span when the report names the run, and keeps its own figure', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    // The span ran from 150 s to 60 s ago, 90 s; the report's own times and estimate say otherwise.
    const runId = timedSpan(pid, t.id, 'hunt', 2, 150, 60)
    const measured = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId,
      agent: 'hunt',
      round: 2,
      startedAt: ago(160),
      endedAt: ago(50),
      durationMs: 40 * MIN,
    })
    expect(measured).toMatchObject({ durationSource: 'measured', runRef: runId, agent: 'hunt', round: 2 })
    expect(Math.abs(measured.durationMs - 90_000)).toBeLessThan(2_000)
    expect(Math.abs(Date.parse(measured.startedAt) - Date.parse(ago(150)))).toBeLessThan(2_000)
    expect(Math.abs(Date.parse(measured.endedAt) - Date.parse(ago(60)))).toBeLessThan(2_000)
    expect(measured.reportedDurationMs).toBe(40 * MIN)
  })

  it('keeps each report to the run its runId names, when two runs of one agent share a round', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const shorter = timedSpan(pid, t.id, 'hunt', 2, 500, 410) // 90 s
    const longer = timedSpan(pid, t.id, 'hunt', 2, 1000, 600) // 400 s
    const a = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: shorter,
      agent: 'hunt',
      round: 2,
    })
    const b = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: longer,
      agent: 'hunt',
      round: 2,
    })
    expect(Math.abs(a.durationMs - 90_000)).toBeLessThan(2_000)
    expect(Math.abs(b.durationMs - 400_000)).toBeLessThan(2_000)
    expect(Math.abs(Date.parse(a.startedAt) - Date.parse(ago(500)))).toBeLessThan(2_000)
    expect(Math.abs(Date.parse(b.startedAt) - Date.parse(ago(1000)))).toBeLessThan(2_000)
  })

  it('reads a hand-off run with no span from the hand-off to the write', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const handed = handoffAt(pid, t.id, 'hunt', ago(300))
    const r = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: handed.id,
      agent: 'hunt',
    })
    expect(r.durationSource).toBe('measured')
    expect(r.runRef).toBe(handed.id)
    expect(r.round).toBeNull()
    expect(Math.abs(Date.parse(r.startedAt) - Date.parse(ago(300)))).toBeLessThan(2_000)
    expect(r.durationMs).toBeGreaterThanOrEqual(300_000 - 2_000)
  })

  it('stores an open span’s run with its start and no end: an open span is never measured', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    // The span started 600 s ago and is still open at the write.
    const started = work.startSpan(pid, t.id, { phase: 'review', round: 2, agent: 'hunt' }, AGENT)
    dbm.db
      .update(dbm.schema.ticketEvents)
      .set({ at: ago(600) })
      .where(eq(dbm.schema.ticketEvents.id, started.spanId))
      .run()
    const r = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: started.spanId,
      agent: 'hunt',
      round: 2,
      durationMs: 5 * MIN,
    })
    expect(r).toMatchObject({
      runRef: started.spanId,
      endedAt: null,
      durationMs: 0,
      durationSource: 'unknown',
      reportedDurationMs: 5 * MIN,
    })
    expect(Math.abs(Date.parse(r.startedAt) - Date.parse(ago(600)))).toBeLessThan(2_000)
  })

  it('fills in an open span’s run report when the span ends: its end and measured duration, reportedDurationMs kept', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const started = work.startSpan(pid, t.id, { phase: 'review', round: 2, agent: 'hunt' }, AGENT)
    dbm.db
      .update(dbm.schema.ticketEvents)
      .set({ at: ago(600) })
      .where(eq(dbm.schema.ticketEvents.id, started.spanId))
      .run()
    const written = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: started.spanId,
      agent: 'hunt',
      round: 2,
      durationMs: 5 * MIN,
    })
    expect(written).toMatchObject({ endedAt: null, durationSource: 'unknown' })
    const ended = await tool('end_span', {
      projectId: pid,
      ticketId: t.id,
      spanId: started.spanId,
      agent: 'hunt',
    })
    const r = dbm.db
      .select()
      .from(dbm.schema.runReports)
      .where(eq(dbm.schema.runReports.id, written.id))
      .get()
    expect(r).toMatchObject({
      endedAt: ended.span.end,
      durationMs: ended.span.durationMs,
      durationSource: 'measured',
      reportedDurationMs: 5 * MIN,
      startedAt: written.startedAt,
    })
    expect(r!.durationMs).toBeGreaterThanOrEqual(600_000 - 2_000)
  })

  it('leaves an open span’s run report with no end while the span is still open', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const started = work.startSpan(pid, t.id, { phase: 'review', round: 2, agent: 'hunt' }, AGENT)
    const written = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: started.spanId,
      agent: 'hunt',
      round: 2,
    })
    // Another run's span ending leaves this one open, and its report, as it is.
    closedSpan(pid, t.id, 'spec', 1, 30)
    const r = dbm.db
      .select()
      .from(dbm.schema.runReports)
      .where(eq(dbm.schema.runReports.id, written.id))
      .get()
    expect(r).toMatchObject({ endedAt: null, durationMs: 0, durationSource: 'unknown' })
  })

  it('a later span end leaves a hand-off-only run and a report written after its span ended unchanged', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const handed = handoffAt(pid, t.id, 'hunt', ago(300))
    const fromHandoff = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: handed.id,
      agent: 'hunt',
    })
    const done = closedSpan(pid, t.id, 'verify', 1, 90)
    const afterEnd = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: done.span.id,
      agent: 'verify',
      round: 1,
    })
    // A third run, whose span is ended after both reports were written.
    const later = work.startSpan(pid, t.id, { phase: 'review', round: 2, agent: 'refute' }, AGENT)
    work.endSpan(pid, t.id, { spanId: later.spanId, agent: 'refute' }, AGENT)
    const rows = dbm.db
      .select()
      .from(dbm.schema.runReports)
      .where(eq(dbm.schema.runReports.ticketId, t.id))
      .all()
    const byId = (id: number) => rows.find((row) => row.id === id)
    expect(byId(fromHandoff.id)).toMatchObject({
      endedAt: fromHandoff.endedAt,
      durationMs: fromHandoff.durationMs,
      durationSource: 'measured',
    })
    expect(byId(afterEnd.id)).toMatchObject({
      endedAt: afterEnd.endedAt,
      durationMs: afterEnd.durationMs,
      durationSource: 'measured',
    })
  })

  it('keeps the agent’s own duration only as reportedDurationMs, with no start or end, when the report names no run', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    closedSpan(pid, t.id, 'hunt', 2, 90)
    const own = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'hunt',
      round: 2,
      startedAt: hoursAgo(5),
      endedAt: hoursAgo(4),
      durationMs: 40 * MIN,
    })
    // The span is not the run: the agent's own times are not the run's, and nothing is measured.
    expect(own.durationSource).toBe('unknown')
    expect(own.durationMs).toBe(0)
    expect(own.reportedDurationMs).toBe(40 * MIN)
    expect(own.startedAt).toBeNull()
    expect(own.endedAt).toBeNull()
    expect(own.runRef).toBeNull()
    // Times alone give the difference between them, both taken from one instant.
    const base = Date.now()
    const timed = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'hunt',
      startedAt: new Date(base - 2 * 60 * MIN).toISOString(),
      endedAt: new Date(base - 60 * MIN).toISOString(),
    })
    expect(timed.durationSource).toBe('unknown')
    expect(timed.durationMs).toBe(0)
    expect(timed.reportedDurationMs).toBe(60 * MIN)
    expect(timed.startedAt).toBeNull()
  })

  it('stores no duration for a report without a runId, and keeps the agent’s figure only as reportedDurationMs', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const estimated = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'builder',
      durationMs: 25 * MIN,
    })
    expect(estimated.durationSource).toBe('unknown')
    expect(estimated.durationMs).toBe(0)
    expect(estimated.reportedDurationMs).toBe(25 * MIN)
    // Both times from one instant, so the difference is exact.
    const base = Date.now()
    const fromTimes = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'builder',
      startedAt: new Date(base - 2 * 60 * MIN).toISOString(),
      endedAt: new Date(base - 60 * MIN).toISOString(),
    })
    expect(fromTimes.durationSource).toBe('unknown')
    expect(fromTimes.durationMs).toBe(0)
    expect(fromTimes.reportedDurationMs).toBe(60 * MIN)
  })

  it('keeps a lost run’s self-reported duration when the lease closed its span: the close is not measured', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    // The run started 40 min ago and its last heartbeat was 35 min ago: the lease closed the span there.
    const started = work.startSpan(pid, t.id, { phase: 'review', round: 2, agent: 'hunt' }, AGENT)
    dbm.db
      .update(dbm.schema.ticketEvents)
      .set({ at: ago(40 * 60) })
      .where(eq(dbm.schema.ticketEvents.id, started.spanId))
      .run()
    work.heartbeat(pid, t.id, { agent: 'hunt' }, AGENT)
    dbm.db
      .update(dbm.schema.ticketEvents)
      .set({ at: ago(35 * 60) })
      .where(and(eq(dbm.schema.ticketEvents.ticketId, t.id), eq(dbm.schema.ticketEvents.kind, 'heartbeat')))
      .run()
    const lost = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: started.spanId,
      agent: 'hunt',
      round: 2,
      durationMs: 40 * MIN,
    })
    // The lease's close is not the agent's end: no measured duration, the agent's own figure kept.
    expect(lost.durationSource).toBe('unknown')
    expect(lost.endedAt).toBeNull()
    expect(lost.durationMs).toBe(0)
    expect(lost.reportedDurationMs).toBe(40 * MIN)
  })

  it('says the duration is unknown, not a zero, when a report gives no timing', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const untimed = await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt' })
    expect(untimed.durationSource).toBe('unknown')
    expect(untimed.durationMs).toBe(0)
    expect(untimed.reportedDurationMs).toBeNull()
    expect(untimed.startedAt).toBeNull()
    expect(untimed.endedAt).toBeNull()
  })
})

describe('the hand-off flag', () => {
  it('names a subagent run the timeline records with no report, and clears once one is written', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    closedSpan(pid, t.id, 'hunt', 2, 30)
    const moved = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(moved.missingRunReports).toEqual([expect.objectContaining({ agent: 'hunt', round: 2, spans: 1 })])
    // The ticket page carries the same flag in a review stage.
    expect((await call('GET', `/api/tickets/${t.id}`)).body.missingRunReports).toEqual([
      expect.objectContaining({ agent: 'hunt', round: 2 }),
    ])
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt', round: 2 })
    await needs.changeTicket(t.id, { status: 'in_progress' }, HUMAN, { agent: false })
    const clean = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(clean.missingRunReports).toEqual([])
    // A ticket only the orchestrator worked has no subagent run and no flag.
    const onlyOrchestrator = newTicket(pid, 'driven')
    work.startSpan(pid, onlyOrchestrator.id, { phase: 'build', agent: 'orch' }, AGENT)
    work.endSpan(pid, onlyOrchestrator.id, { agent: 'orch' }, AGENT)
    const driven = await needs.changeTicket(onlyOrchestrator.id, { status: 'review' }, HUMAN, {
      agent: false,
    })
    expect(driven.missingRunReports).toEqual([
      { agent: 'builder', round: null, runs: 1, spans: 1, reports: 0, since: expect.any(String) },
    ])
  })

  it('flags the work of an agent that worked alone until one report is written, and asks nothing of a ticket with no work', async () => {
    const pid = newProject()
    const untouched = newTicket(pid, 'nothing recorded')
    const none = await needs.changeTicket(untouched.id, { status: 'review' }, HUMAN, { agent: false })
    expect(none.missingRunReports).toEqual([])
    const t = newTicket(pid, 'worked alone')
    const { runId } = work.startSpan(pid, t.id, { phase: 'build', agent: 'solo' }, AGENT)
    work.endSpan(pid, t.id, { agent: 'solo' }, AGENT)
    const flagged = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(flagged.missingRunReports).toMatchObject([{ agent: 'builder', runs: 1, reports: 0 }])
    // The builder's report, naming the agent's own build span, clears it.
    const written = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId,
      agent: 'builder',
      sections: { brief: 'Asked for a small fix.' },
      counts: {
        criteria: 1,
        findingsFixed: 0,
        tests: 1,
        appliedAsProposed: 0,
        adapted: 0,
        writtenAnew: 0,
        discarded: 0,
      },
    })
    expect(written.error).toBeUndefined()
    expect((await call('GET', `/api/tickets/${t.id}`)).body.missingRunReports).toEqual([])
  })

  it('asks for the builder’s report of an agent that built alone and had only a check run by a subagent', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'built alone, checked by a subagent')
    work.startSpan(pid, t.id, { phase: 'build', agent: 'solo' }, AGENT)
    work.endSpan(pid, t.id, { agent: 'solo' }, AGENT)
    closedSpan(pid, t.id, 'intent', null, 10)
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'intent' })
    const flagged = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(flagged.missingRunReports).toMatchObject([{ agent: 'builder', runs: 1, reports: 0 }])
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'builder' })
    expect((await call('GET', `/api/tickets/${t.id}`)).body.missingRunReports).toEqual([])
  })

  it('asks nothing of a parent whose lanes did the work, unless it was built itself', async () => {
    const pid = newProject()
    const driven = newTicket(pid, 'only drove its lane')
    const built = newTicket(pid, 'built beside its lane')
    for (const [parent, phase] of [
      [driven, 'review'],
      [built, 'build'],
    ] as const) {
      features.createTicket(pid, { title: 'lane', status: 'in_progress', parentId: parent.id }, HUMAN)
      work.startSpan(pid, parent.id, { phase, agent: 'orch' }, AGENT)
      work.endSpan(pid, parent.id, { agent: 'orch' }, AGENT)
    }
    const move = async (id: number) =>
      (await needs.changeTicket(id, { status: 'review' }, HUMAN, { agent: false })).missingRunReports
    expect(await move(driven.id)).toEqual([])
    expect(await move(built.id)).toMatchObject([{ agent: 'builder' }])
  })

  it('refuses a builder’s report on a span of the orchestrator that is no build, where a builder ran', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'wrong run named')
    closedSpan(pid, t.id, 'builder', null, 30)
    const review = work.startSpan(pid, t.id, { phase: 'review', agent: 'orch' }, AGENT)
    const own = work.startSpan(pid, t.id, { phase: 'build', agent: 'orch' }, AGENT)
    const report = (runId: number) =>
      tool('write_run_report', { projectId: pid, ticketId: t.id, runId, agent: 'builder' })
    expect((await report(review.runId)).error).toContain('is a run of orch, not of builder')
    // A build of its own beside the builder's is one it may report.
    expect((await report(own.runId)).error).toBeUndefined()
  })

  it('counts a check of the last fixes, recorded with the last round’s number, as no new round', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'fixes checked')
    for (const agent of ['spec', 'env', 'verify', 'hunt', 'hunt', 'refute'])
      closedSpan(pid, t.id, agent, 1, 90)
    closedSpan(pid, t.id, 'verify', 1, 10)
    const moved = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(moved.missingReviewPhases).toEqual([])
    expect(moved.missingRunReports).toContainEqual(
      expect.objectContaining({ agent: 'verify', round: 1, runs: 2 }),
    )
  })

  it('flags a round with more recorded runs than reports', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    closedSpan(pid, t.id, 'hunt', 2, 90)
    closedSpan(pid, t.id, 'hunt', 2, 400)
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt', round: 2 })
    const moved = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(moved.missingRunReports).toEqual([
      expect.objectContaining({ agent: 'hunt', round: 2, runs: 2, spans: 2, reports: 1 }),
    ])
  })

  it('counts a hand-off as a recorded run: flagged alone, one run beside its span', async () => {
    const pid = newProject()
    const onlyHandoff = newTicket(pid, 'briefed, no span')
    work.handoff(pid, onlyHandoff.id, { to: 'hunt' }, AGENT)
    const flagged = await needs.changeTicket(onlyHandoff.id, { status: 'review' }, HUMAN, {
      agent: false,
    })
    expect(flagged.missingRunReports).toEqual([
      expect.objectContaining({ agent: 'hunt', round: null, runs: 1, spans: 0, reports: 0 }),
    ])
    // A hand-off names no round, so a report that names the run's round still counts as its evidence.
    await tool('write_run_report', { projectId: pid, ticketId: onlyHandoff.id, agent: 'hunt', round: 1 })
    await needs.changeTicket(onlyHandoff.id, { status: 'in_progress' }, HUMAN, { agent: false })
    const cleared = await needs.changeTicket(onlyHandoff.id, { status: 'review' }, HUMAN, {
      agent: false,
    })
    expect(cleared.missingRunReports).toEqual([])
    // A normal run has the span and the hand-off that briefed it: one run, one report, nothing flagged.
    const normal = newTicket(pid, 'briefed and worked')
    const briefed = handoffAt(pid, normal.id, 'hunt', ago(120))
    spanBetween(pid, normal.id, 'hunt', 1, ago(100), ago(60), briefed.id)
    await tool('write_run_report', { projectId: pid, ticketId: normal.id, agent: 'hunt', round: 1 })
    const clean = await needs.changeTicket(normal.id, { status: 'review' }, HUMAN, { agent: false })
    expect(clean.missingRunReports).toEqual([])
  })

  it('flags a hand-off with no span as its own run, and clears it only with a later report', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'reported, then briefed again')
    // A report of an earlier hunt run, written before this hand-off: it cannot cover the run it briefs.
    const earlier = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'hunt',
      round: 1,
    })
    reportWrittenAt(earlier.id, ago(300))
    handoffAt(pid, t.id, 'hunt', ago(60))
    const flagged = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(flagged.missingRunReports).toEqual([
      expect.objectContaining({ agent: 'hunt', round: null, runs: 1, spans: 0, reports: 0 }),
    ])
    // A report written after the hand-off is its evidence, whatever round it names.
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt', round: 2 })
    await needs.changeTicket(t.id, { status: 'in_progress' }, HUMAN, { agent: false })
    const cleared = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(cleared.missingRunReports).toEqual([])
  })

  it('treats a span with no round and a round-1 report with no runId as one run, both ways round', async () => {
    const pid = newProject()
    const noRound = newTicket(pid, 'span with no round')
    closedSpan(pid, noRound.id, 'hunt', null, 300)
    await tool('write_run_report', { projectId: pid, ticketId: noRound.id, agent: 'hunt', round: 1 })
    const matched = await needs.changeTicket(noRound.id, { status: 'review' }, HUMAN, { agent: false })
    expect(matched.missingRunReports.filter((m) => m.agent === 'hunt')).toEqual([])
    const reverse = newTicket(pid, 'span in round 1')
    closedSpan(pid, reverse.id, 'hunt', 1, 300)
    await tool('write_run_report', { projectId: pid, ticketId: reverse.id, agent: 'hunt' })
    const back = await needs.changeTicket(reverse.id, { status: 'review' }, HUMAN, { agent: false })
    expect(back.missingRunReports.filter((m) => m.agent === 'hunt')).toEqual([])
  })

  it('one report covers one run: a round-1 report the span already counts does not clear a later hand-off', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'one report, two runs')
    // A round-1 hunt run: its hand-off, the span that briefed it, and no report for it yet.
    const briefed = handoffAt(pid, t.id, 'hunt', ago(1000))
    spanBetween(pid, t.id, 'hunt', 1, ago(900), ago(600), briefed.id)
    // A later hunt hand-off with no span after it: a run of its own.
    handoffAt(pid, t.id, 'hunt', ago(300))
    // One round-1 report, written after that later hand-off: it is the round-1 run's evidence only.
    const only = await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt', round: 1 })
    reportWrittenAt(only.id, ago(100))
    const flagged = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(flagged.missingRunReports).toEqual([
      expect.objectContaining({ agent: 'hunt', round: null, runs: 1, spans: 0, reports: 0 }),
    ])
    // A report of its own, written after it, clears that run.
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt', round: 2 })
    await needs.changeTicket(t.id, { status: 'in_progress' }, HUMAN, { agent: false })
    const cleared = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(cleared.missingRunReports).toEqual([])
  })

  it('covers each run by the report that names it: a span started with its hand-off, then a later hand-off with no span', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'a round, then a run that left no span')
    // A round-1 run: its hand-off, and the span started with it.
    const first = handoffAt(pid, t.id, 'hunt', ago(600))
    const span = spanBetween(pid, t.id, 'hunt', 1, ago(580), ago(500), first.id)
    await tool('write_run_report', { projectId: pid, ticketId: t.id, runId: span, agent: 'hunt', round: 1 })
    // A later hand-off that records a run of its own, and that run's own report.
    const later = handoffAt(pid, t.id, 'hunt', ago(120))
    const flagged = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(flagged.missingRunReports).toEqual([
      expect.objectContaining({ agent: 'hunt', round: null, runs: 1, spans: 0, reports: 0 }),
    ])
    await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: later.id,
      agent: 'hunt',
      round: 2,
    })
    await needs.changeTicket(t.id, { status: 'in_progress' }, HUMAN, { agent: false })
    const cleared = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(cleared.missingRunReports).toEqual([])
  })
})

describe('one key per run, and a span that names no hand-off', () => {
  it('a second report for a run replaces the first, whichever of its two ids it names: hand-off then span, one row, the flag names only the other run', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'two ids, one run')
    const handoff = handoffAt(pid, t.id, 'hunt', ago(400))
    const span = spanBetween(pid, t.id, 'hunt', 1, ago(300), ago(200), handoff.id)
    // A second span of the same agent and round, with no hand-off of its own, is a run of its own.
    const second = spanBetween(pid, t.id, 'hunt', 1, ago(150), ago(60))
    const byHandoff = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: handoff.id,
      agent: 'hunt',
      round: 1,
    })
    expect(byHandoff.runRef).toBe(handoff.id)
    // The span is the same run: its write replaces the report and keeps its row.
    const bySpan = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: span,
      agent: 'hunt',
      round: 1,
      sections: { brief: 'Second take.' },
    })
    expect(bySpan).toMatchObject({
      id: byHandoff.id,
      runRef: handoff.id,
      sections: { brief: 'Second take.' },
    })
    expect(
      dbm.db
        .select({ n: count() })
        .from(dbm.schema.runReports)
        .where(eq(dbm.schema.runReports.ticketId, t.id))
        .get()!.n,
    ).toBe(1)
    const moved = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(moved.missingRunReports).toEqual([
      expect.objectContaining({ agent: 'hunt', round: 1, runs: 2, spans: 2, reports: 1 }),
    ])
    await tool('write_run_report', { projectId: pid, ticketId: t.id, runId: second, agent: 'hunt', round: 1 })
    await needs.changeTicket(t.id, { status: 'in_progress' }, HUMAN, { agent: false })
    const cleared = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(cleared.missingRunReports).toEqual([])
  })

  it('counts a span and a hand-off that name no link as two runs: each needs its own report', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'span first, hand-off after, no link')
    const span = spanBetween(pid, t.id, 'hunt', 1, ago(300), ago(200))
    const hand = handoffAt(pid, t.id, 'hunt', ago(250))
    await tool('write_run_report', { projectId: pid, ticketId: t.id, runId: span, agent: 'hunt', round: 1 })
    const flagged = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(flagged.missingRunReports).toEqual([
      expect.objectContaining({ agent: 'hunt', round: null, runs: 1, spans: 0, reports: 0 }),
    ])
    await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: hand.id,
      agent: 'hunt',
      round: 1,
    })
    await needs.changeTicket(t.id, { status: 'in_progress' }, HUMAN, { agent: false })
    const cleared = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(cleared.missingRunReports).toEqual([])
  })
})

describe('a span started with its hand-off’s runId is that run’s span', () => {
  it('takes each run’s start from its own linked span: each report takes its own span', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'two hunts, hand-off first')
    const hand1 = handoffAt(pid, t.id, 'hunt-1', ago(1100))
    spanBetween(pid, t.id, 'hunt-1', 1, ago(1000), ago(950), hand1.id)
    const hand2 = handoffAt(pid, t.id, 'hunt-2', ago(900))
    spanBetween(pid, t.id, 'hunt-2', 1, ago(800), ago(750), hand2.id)
    const r1 = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: hand1.id,
      agent: 'hunt-1',
      round: 1,
    })
    const r2 = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: hand2.id,
      agent: 'hunt-2',
      round: 1,
    })
    expect(r1).toMatchObject({ runRef: hand1.id, round: 1, durationSource: 'measured' })
    expect(Math.abs(Date.parse(r1.startedAt) - Date.parse(ago(1000)))).toBeLessThan(2_000)
    expect(r2).toMatchObject({ runRef: hand2.id, round: 1, durationSource: 'measured' })
    expect(Math.abs(Date.parse(r2.startedAt) - Date.parse(ago(800)))).toBeLessThan(2_000)
    const moved = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(moved.missingRunReports).toEqual([])
  })

  it('links each of two spans to its own hand-off, started in the reverse order: each report takes its own span', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'two hunts, hand-offs first, spans reversed')
    const hand1 = handoffAt(pid, t.id, 'hunt-1', ago(1000))
    const hand2 = handoffAt(pid, t.id, 'hunt-2', ago(990))
    spanBetween(pid, t.id, 'hunt-2', 1, ago(900), ago(850), hand2.id)
    spanBetween(pid, t.id, 'hunt-1', 1, ago(700), ago(650), hand1.id)
    const r1 = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: hand1.id,
      agent: 'hunt-1',
      round: 1,
    })
    expect(r1).toMatchObject({ runRef: hand1.id, durationSource: 'measured' })
    expect(Math.abs(Date.parse(r1.startedAt) - Date.parse(ago(700)))).toBeLessThan(2_000)
    const r2 = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: hand2.id,
      agent: 'hunt-2',
      round: 1,
    })
    expect(r2).toMatchObject({ runRef: hand2.id, durationSource: 'measured' })
    expect(Math.abs(Date.parse(r2.startedAt) - Date.parse(ago(900)))).toBeLessThan(2_000)
    const moved = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(moved.missingRunReports).toEqual([])
  })

  it('links two hand-offs to one agent to two spans one to one: each report takes its own span', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'two hand-offs, one agent')
    const hand1 = handoffAt(pid, t.id, 'hunt-1', ago(1000))
    spanBetween(pid, t.id, 'hunt-1', 1, ago(900), ago(850), hand1.id)
    const hand2 = handoffAt(pid, t.id, 'hunt-1', ago(800))
    spanBetween(pid, t.id, 'hunt-1', 2, ago(700), ago(650), hand2.id)
    const r1 = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: hand1.id,
      agent: 'hunt-1',
      round: 1,
    })
    const r2 = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: hand2.id,
      agent: 'hunt-1',
      round: 2,
    })
    expect(r1).toMatchObject({ runRef: hand1.id, round: 1 })
    expect(Math.abs(Date.parse(r1.startedAt) - Date.parse(ago(900)))).toBeLessThan(2_000)
    expect(r2).toMatchObject({ runRef: hand2.id, round: 2 })
    expect(Math.abs(Date.parse(r2.startedAt) - Date.parse(ago(700)))).toBeLessThan(2_000)
  })

  it('counts two hunts each reported by its linked span as two runs, with no missing report', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'two hunts, hand-off then span')
    const hand1 = handoffAt(pid, t.id, 'hunt-1', ago(1000))
    const span1 = spanBetween(pid, t.id, 'hunt-1', 1, ago(900), ago(850), hand1.id)
    const hand2 = handoffAt(pid, t.id, 'hunt-2', ago(800))
    const span2 = spanBetween(pid, t.id, 'hunt-2', 1, ago(700), ago(650), hand2.id)
    await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: span1,
      agent: 'hunt-1',
      round: 1,
    })
    await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: span2,
      agent: 'hunt-2',
      round: 1,
    })
    const moved = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(moved.missingRunReports).toEqual([])
  })
})

describe('a span started with a hand-off’s runId, read as one run', () => {
  it('takes each report’s start from its own span when two spans each name their hand-off: the spans are in order', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'two spans, each named by its hand-off')
    const hand1 = handoffAt(pid, t.id, 'hunt', ago(1000))
    const hand2 = handoffAt(pid, t.id, 'hunt', ago(990))
    const span1 = spanBetween(pid, t.id, 'hunt', 1, ago(900), ago(850), hand1.id)
    const span2 = spanBetween(pid, t.id, 'hunt', 1, ago(800), ago(750), hand2.id)
    const r1 = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: span1,
      agent: 'hunt',
      round: 1,
    })
    const r2 = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: span2,
      agent: 'hunt',
      round: 1,
    })
    expect(r1).toMatchObject({ runRef: hand1.id, durationSource: 'measured' })
    expect(Math.abs(Date.parse(r1.startedAt) - Date.parse(ago(900)))).toBeLessThan(2_000)
    expect(r2).toMatchObject({ runRef: hand2.id, durationSource: 'measured' })
    expect(Math.abs(Date.parse(r2.startedAt) - Date.parse(ago(800)))).toBeLessThan(2_000)
    const moved = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(moved.missingRunReports).toEqual([])
  })

  it('keeps a hand-off with no span as its own run, at its own time, and reads the linked one from its span', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'one unspanned hand-off, one linked')
    const unspanned = handoffAt(pid, t.id, 'hunt-1', ago(1000))
    const linked = handoffAt(pid, t.id, 'hunt-2', ago(900))
    spanBetween(pid, t.id, 'hunt-2', 1, ago(800), ago(750), linked.id)
    const r1 = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: unspanned.id,
      agent: 'hunt-1',
    })
    expect(r1).toMatchObject({ runRef: unspanned.id, durationSource: 'measured', round: null })
    expect(Math.abs(Date.parse(r1.startedAt) - Date.parse(ago(1000)))).toBeLessThan(2_000)
    const r2 = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: linked.id,
      agent: 'hunt-2',
      round: 1,
    })
    expect(r2).toMatchObject({ runRef: linked.id, round: 1 })
    expect(Math.abs(Date.parse(r2.startedAt) - Date.parse(ago(800)))).toBeLessThan(2_000)
    const moved = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(moved.missingRunReports).toEqual([])
  })

  it('stores the round of a span with none as the report’s round, and counts the hunt in the review phases', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'work', status: 'in_progress', complexity: 'mid' }, HUMAN)
    closedSpan(pid, t.id, 'spec', 1, 700)
    closedSpan(pid, t.id, 'env', 1, 690)
    closedSpan(pid, t.id, 'verify', 1, 680)
    closedSpan(pid, t.id, 'refute', 1, 670)
    const briefed = handoffAt(pid, t.id, 'hunt', ago(600))
    const linked = spanBetween(pid, t.id, 'hunt', null, ago(590), ago(580), briefed.id)
    const r = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: linked,
      agent: 'hunt',
      round: 1,
    })
    expect(r).toMatchObject({ runRef: briefed.id, round: 1 })
    closedSpan(pid, t.id, 'hunt', 1, 570)
    // Two hunts in round 1 (the linked one, and one of its own): the phase is complete.
    expect(missingReviewPhases(t.id)).toEqual([])
  })

  it('refuses a span of another agent started with a hand-off’s runId, and takes a span with no agent as its caller’s', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'work', status: 'in_progress', complexity: 'mid' }, HUMAN)
    closedSpan(pid, t.id, 'spec', 1, 700)
    closedSpan(pid, t.id, 'env', 1, 690)
    closedSpan(pid, t.id, 'verify', 1, 680)
    closedSpan(pid, t.id, 'refute', 1, 670)
    const briefed = handoffAt(pid, t.id, 'hunt', ago(600))
    const linkedSpans = () =>
      dbm.db
        .select({ n: count() })
        .from(dbm.schema.ticketEvents)
        .where(
          and(
            eq(dbm.schema.ticketEvents.ticketId, t.id),
            eq(dbm.schema.ticketEvents.kind, 'span_start'),
            eq(dbm.schema.ticketEvents.refId, briefed.id),
          ),
        )
        .get()!.n
    expect(() =>
      work.startSpan(pid, t.id, { phase: 'review', round: 1, agent: 'builder', runId: briefed.id }, AGENT),
    ).toThrow(`runId ${briefed.id} is a run of hunt, not of builder`)
    expect(linkedSpans()).toBe(0)
    // No agent given, the caller is the agent: a span by the caller (not of the hunt's kind) is refused.
    expect(() => work.startSpan(pid, t.id, { phase: 'review', round: 1, runId: briefed.id }, AGENT)).toThrow(
      `runId ${briefed.id} is a run of hunt, not of ${AGENT}`,
    )
    expect(linkedSpans()).toBe(0)
    // No agent given by a sub-agent of the hunt's kind: the span is that sub-agent's, and its report counts one hunt.
    work.startSpan(pid, t.id, { phase: 'review', round: 1, runId: briefed.id }, 'orch/hunt')
    expect(linkedSpans()).toBe(1)
    const r = await call(
      'POST',
      `/api/projects/${pid}/run-reports`,
      {
        ticketId: t.id,
        runId: briefed.id,
        agent: 'hunt',
        round: 1,
        counts: countsFor('hunt'),
        sections: { brief: 'Test run.' },
      },
      'agent',
    )
    expect(r.body).toMatchObject({ runRef: briefed.id, agent: 'hunt', round: 1 })
    expect(missingReviewPhases(t.id)).toEqual([{ round: 1, phase: 'hunt', expected: 2, found: 1 }])
  })

  it('a sub-agent’s linked span is its own: its bare end closes it, another kind’s span is refused, and its report counts one hunt', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'work', status: 'in_progress', complexity: 'mid' }, HUMAN)
    closedSpan(pid, t.id, 'spec', 1, 700)
    closedSpan(pid, t.id, 'env', 1, 690)
    closedSpan(pid, t.id, 'verify', 1, 680)
    closedSpan(pid, t.id, 'refute', 1, 670)
    const briefed = handoffAt(pid, t.id, 'hunt', ago(600))
    expect(() =>
      work.startSpan(
        pid,
        t.id,
        { phase: 'review', round: 1, agent: 'orch/builder', runId: briefed.id },
        AGENT,
      ),
    ).toThrow(`runId ${briefed.id} is a run of hunt, not of orch/builder`)
    const started = work.startSpan(pid, t.id, { phase: 'review', round: 1, runId: briefed.id }, 'orch/hunt')
    expect(started.runId).toBe(briefed.id)
    const span = dbm.db
      .select()
      .from(dbm.schema.ticketEvents)
      .where(eq(dbm.schema.ticketEvents.id, started.spanId))
      .get()!
    expect(span).toMatchObject({ agent: 'orch/hunt', kind: 'span_start', refId: briefed.id })
    const ended = work.endSpan(pid, t.id, {}, 'orch/hunt')
    expect(ended.event).toMatchObject({ kind: 'span_end', agent: 'orch/hunt' })
    await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: started.spanId,
      agent: 'hunt',
      round: 1,
    })
    expect(missingReviewPhases(t.id)).toEqual([{ round: 1, phase: 'hunt', expected: 2, found: 1 }])
  })

  it('refuses a report whose agent is not the run’s subject, naming the run’s agent, and writes nothing', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const briefed = handoffAt(pid, t.id, 'hunt', ago(600))
    spanBetween(pid, t.id, 'hunt', 1, ago(590), ago(580), briefed.id)
    const before = reportCount()
    const refused = await call(
      'POST',
      `/api/projects/${pid}/run-reports`,
      {
        ticketId: t.id,
        runId: briefed.id,
        agent: 'builder',
        round: 1,
        counts: countsFor('builder'),
        sections: { brief: 'Test run.' },
      },
      'agent',
    )
    expect(refused.status).toBe(400)
    expect(refused.body.error).toContain(`run ${briefed.id} is a run of hunt, not of builder`)
    expect(reportCount()).toBe(before)
  })

  it('refuses a runId that is not a hand-off of the ticket, naming it, and writes no span', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'bad runId')
    const span = work.startSpan(pid, t.id, { phase: 'review', round: 1, agent: 'hunt' }, AGENT).spanId
    const before = reportCount()
    const notHandoff = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'review',
      agent: 'hunt',
      runId: span,
    })
    expect(notHandoff).toEqual({
      error: expect.stringContaining(`runId ${span} is not a hand-off of #${t.id}`),
    })
    const unknown = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'review',
      agent: 'hunt',
      runId: 999_999,
    })
    expect(unknown).toEqual({ error: expect.stringContaining('runId 999999 is not a hand-off') })
    const spanCount = dbm.db
      .select({ n: count() })
      .from(dbm.schema.ticketEvents)
      .where(and(eq(dbm.schema.ticketEvents.ticketId, t.id), eq(dbm.schema.ticketEvents.kind, 'span_start')))
      .get()!.n
    expect(spanCount).toBe(1)
    expect(reportCount()).toBe(before)
  })

  it('refuses a second span for a hand-off that already has one, naming the span', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'two spans, one hand-off')
    const briefed = handoffAt(pid, t.id, 'hunt', ago(600))
    const first = spanBetween(pid, t.id, 'hunt', 1, ago(500), ago(400), briefed.id)
    const again = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'review',
      agent: 'hunt',
      runId: briefed.id,
    })
    expect(again).toEqual({
      error: expect.stringContaining(`hand-off ${briefed.id} on #${t.id} already has span ${first}`),
    })
  })
})

describe('the review phases flag', () => {
  const ticketOf = (pid: number, complexity: 'low' | 'mid' | 'high' | 'max' = 'mid') =>
    features.createTicket(pid, { title: 'work', status: 'in_progress', complexity }, HUMAN)
  const toReview = (id: number) => needs.changeTicket(id, { status: 'review' }, HUMAN, { agent: false })
  const spans = (pid: number, id: number, round: number, phases: string[]) =>
    phases.forEach((phase, i) => closedSpan(pid, id, phase, round, 600 - i * 10))

  it('names the phase the last round lacks and the hunt that ran once, and the move still succeeds', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    spans(pid, t.id, 1, ['spec', 'env', 'verify', 'hunt', 'hunt', 'refute'])
    spans(pid, t.id, 2, ['spec', 'env', 'verify', 'hunt', 'refute'])
    const moved = await toReview(t.id)
    expect(moved.status).toBe('review')
    expect(moved.missingReviewPhases).toEqual([{ round: 2, phase: 'hunt', expected: 2, found: 1 }])
    // The ticket page carries the same flag in a review stage.
    expect((await call('GET', `/api/tickets/${t.id}`)).body.missingReviewPhases).toEqual(
      moved.missingReviewPhases,
    )
  })

  it('counts a hunt run with a hand-off and a span once, though it is reported under both ids', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    spans(pid, t.id, 1, ['spec', 'env', 'verify', 'refute'])
    const handoff = handoffAt(pid, t.id, 'hunt', ago(1000))
    const span = spanBetween(pid, t.id, 'hunt', 1, ago(900), ago(800), handoff.id)
    await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: handoff.id,
      agent: 'hunt',
      round: 1,
    })
    // The span names the same run: its write replaces the hand-off's report, so the run still counts once.
    const replaced = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: span,
      agent: 'hunt',
      round: 1,
      sections: { brief: 'The span’s take.' },
    })
    expect(replaced).toMatchObject({ runRef: handoff.id, sections: { brief: 'The span’s take.' } })
    expect((await toReview(t.id)).missingReviewPhases).toEqual([
      { round: 1, phase: 'hunt', expected: 2, found: 1 },
    ])
  })

  it('is empty when every phase ran in the last round, a numbered hunt worker counting as a hunt', async () => {
    const pid = newProject()
    const t = ticketOf(pid, 'high')
    spans(pid, t.id, 1, ['spec', 'env', 'verify', 'hunt-1', 'hunt-2', 'refute'])
    expect((await toReview(t.id)).missingReviewPhases).toEqual([])
  })

  it('takes the last round past 20 as the highest round on its spans and reports', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    spans(pid, t.id, 1, ['spec', 'env', 'verify', 'hunt', 'hunt', 'refute'])
    spans(pid, t.id, 25, ['env', 'verify', 'hunt', 'refute'])
    expect((await toReview(t.id)).missingReviewPhases).toEqual([
      { round: 25, phase: 'hunt', expected: 2, found: 1 },
    ])
    closedSpan(pid, t.id, 'hunt', 25, 100)
    expect(missingReviewPhases(t.id)).toEqual([])
  })

  it('counts a hand-off to a review phase after a send-back as the next cycle: a hand-off-only round reports round 2, not round 1', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    spans(pid, t.id, 1, ['spec', 'env', 'verify', 'hunt', 'hunt', 'refute'])
    await toReview(t.id)
    await needs.changeTicket(t.id, { status: 'in_progress' }, HUMAN, { agent: false })
    const handed = work.handoff(pid, t.id, { to: 'hunt' }, AGENT)
    const report = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: handed.runId,
      agent: 'hunt',
      round: 2,
    })
    expect(report).toMatchObject({ reviewCycle: 2, round: 2, agent: 'hunt', durationSource: 'measured' })
    const moved = await toReview(t.id)
    // Round 2 is the last round: hunt ran once of the two the round needs, and every missing phase is round 2's.
    expect(moved.missingReviewPhases).toEqual([
      { round: 2, phase: 'env', expected: 1, found: 0 },
      { round: 2, phase: 'verify', expected: 1, found: 0 },
      { round: 2, phase: 'hunt', expected: 2, found: 1 },
      { round: 2, phase: 'refute', expected: 1, found: 0 },
    ])
    expect(moved.missingReviewPhases.some((m) => m.round === 1)).toBe(false)
    // The span control: a span start after the send-back still starts the next cycle.
    const control = ticketOf(pid)
    spans(pid, control.id, 1, ['spec', 'env', 'verify', 'hunt', 'hunt', 'refute'])
    await toReview(control.id)
    await needs.changeTicket(control.id, { status: 'in_progress' }, HUMAN, { agent: false })
    const started = work.startSpan(pid, control.id, { phase: 'review', round: 2, agent: 'hunt' }, AGENT)
    work.endSpan(pid, control.id, { spanId: started.spanId, agent: 'hunt' }, AGENT)
    const bySpan = await tool('write_run_report', {
      projectId: pid,
      ticketId: control.id,
      runId: started.spanId,
      agent: 'hunt',
      round: 2,
    })
    expect(bySpan.reviewCycle).toBe(2)
    const movedControl = await toReview(control.id)
    expect(movedControl.missingReviewPhases.some((m) => m.round === 1)).toBe(false)
    expect(movedControl.missingReviewPhases.every((m) => m.round === 2)).toBe(true)
  })

  it('credits a phase with a run report alone, and counts one run with a span and a report once', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    spans(pid, t.id, 1, ['spec', 'env', 'verify', 'hunt'])
    // A report with no span credits refute; the second hunt has a report for the same run as its span.
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'refute', round: 1 })
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt', round: 1 })
    expect((await toReview(t.id)).missingReviewPhases).toEqual([
      { round: 1, phase: 'hunt', expected: 2, found: 1 },
    ])
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt-2', round: 1 })
    // Read in place: a move out of review would be a send-back, which restarts the count.
    expect(missingReviewPhases(t.id)).toEqual([])
  })

  it('does not read the move from review to Approved as a send-back', async () => {
    const pid = newProject()
    const t = ticketOf(pid, 'high')
    for (const round of [1, 2, 3])
      spans(pid, t.id, round, ['spec', 'env', 'verify', 'hunt', 'hunt', 'refute'])
    await toReview(t.id)
    await needs.changeTicket(t.id, { status: 'approved' }, HUMAN, { agent: false })
    dbm.db
      .update(dbm.schema.ticketEvents)
      .set({ at: ago(300) })
      .where(and(eq(dbm.schema.ticketEvents.ticketId, t.id), eq(dbm.schema.ticketEvents.kind, 'stage')))
      .run()
    // The old rounds still count: with a send-back the count would restart and every phase read missing.
    expect(missingReviewPhases(t.id)).toEqual([])
  })

  describe('after a send-back', () => {
    const full = ['spec', 'env', 'verify', 'hunt', 'hunt', 'refute']
    const sendBack = async (id: number) => {
      await toReview(id)
      await needs.changeTicket(id, { status: 'in_progress' }, HUMAN, { agent: false })
      // The two moves happened 300 seconds ago: the re-run's spans start after them.
      dbm.db
        .update(dbm.schema.ticketEvents)
        .set({ at: ago(300) })
        .where(and(eq(dbm.schema.ticketEvents.ticketId, id), eq(dbm.schema.ticketEvents.kind, 'stage')))
        .run()
    }
    const rerun = (pid: number, id: number, round: number, phases: string[]) =>
      phases.forEach((phase, i) => closedSpan(pid, id, phase, round, 100 - i * 5))

    it('does not let the old rounds hide a phase the re-run lacks', async () => {
      const pid = newProject()
      const t = ticketOf(pid, 'high')
      for (const round of [1, 2, 3]) spans(pid, t.id, round, full)
      await sendBack(t.id)
      rerun(pid, t.id, 1, ['spec', 'env', 'verify', 'hunt', 'refute'])
      expect((await toReview(t.id)).missingReviewPhases).toEqual([
        { round: 1, phase: 'hunt', expected: 2, found: 1 },
      ])
    })

    it('is unchanged without a send-back: the old rounds count', async () => {
      const pid = newProject()
      const t = ticketOf(pid, 'high')
      for (const round of [1, 2, 3]) spans(pid, t.id, round, full)
      closedSpan(pid, t.id, 'hunt', 1, 50)
      expect((await toReview(t.id)).missingReviewPhases).toEqual([])
    })

    it('does not count run reports from before the send-back', async () => {
      const pid = newProject()
      const t = ticketOf(pid)
      for (const agent of ['spec', 'env', 'verify', 'hunt', 'hunt-2', 'refute'])
        await tool('write_run_report', { projectId: pid, ticketId: t.id, agent, round: 1 })
      await sendBack(t.id)
      dbm.db
        .update(dbm.schema.runReports)
        .set({ createdAt: ago(600) })
        .where(eq(dbm.schema.runReports.ticketId, t.id))
        .run()
      rerun(pid, t.id, 1, ['spec', 'env', 'verify', 'hunt', 'hunt'])
      expect((await toReview(t.id)).missingReviewPhases).toEqual([
        { round: 1, phase: 'refute', expected: 1, found: 0 },
      ])
    })

    it('flags every phase of a re-entered cycle that has no runs yet', async () => {
      const pid = newProject()
      const t = ticketOf(pid)
      spans(pid, t.id, 1, full)
      await sendBack(t.id)
      expect((await toReview(t.id)).missingReviewPhases).toEqual([
        { round: 1, phase: 'spec', expected: 1, found: 0 },
        { round: 1, phase: 'env', expected: 1, found: 0 },
        { round: 1, phase: 'verify', expected: 1, found: 0 },
        { round: 1, phase: 'hunt', expected: 2, found: 0 },
        { round: 1, phase: 'refute', expected: 1, found: 0 },
      ])
    })

    it('keeps the kind of a review stage deleted under a ticket, so the move out of it is a send-back', async () => {
      const pid = newProject()
      const t = ticketOf(pid)
      const peer = stages.createStage(pid, { name: 'Peer check', kind: 'review' }, HUMAN)
      await needs.changeTicket(t.id, { status: peer.key }, HUMAN, { agent: false })
      stages.deleteStage(pid, peer.id, { moveTo: 'todo' }, HUMAN)
      await needs.changeTicket(t.id, { status: 'in_progress' }, HUMAN, { agent: false })
      await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
      dbm.db
        .update(dbm.schema.ticketEvents)
        .set({ at: ago(300) })
        .where(and(eq(dbm.schema.ticketEvents.ticketId, t.id), eq(dbm.schema.ticketEvents.kind, 'stage')))
        .run()
      const written = await tool('write_run_report', {
        projectId: pid,
        ticketId: t.id,
        agent: 'hunt',
        round: 1,
      })
      expect(written).toMatchObject({ round: 1, reviewCycle: 2 })
    })

    it('reads a move out of a review stage since deleted as a send-back: the re-entry starts cycle 2', async () => {
      const pid = newProject()
      const t = ticketOf(pid)
      const peer = stages.createStage(pid, { name: 'Peer check', kind: 'review' }, HUMAN)
      await needs.changeTicket(t.id, { status: peer.key }, HUMAN, { agent: false })
      await needs.changeTicket(t.id, { status: 'todo' }, HUMAN, { agent: false })
      stages.deleteStage(pid, peer.id, {}, HUMAN)
      await needs.changeTicket(t.id, { status: 'in_progress' }, HUMAN, { agent: false })
      await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
      // The moves happened 300 seconds ago, so the run written now is after the re-entry.
      dbm.db
        .update(dbm.schema.ticketEvents)
        .set({ at: ago(300) })
        .where(and(eq(dbm.schema.ticketEvents.ticketId, t.id), eq(dbm.schema.ticketEvents.kind, 'stage')))
        .run()
      const written = await tool('write_run_report', {
        projectId: pid,
        ticketId: t.id,
        agent: 'hunt',
        round: 1,
      })
      expect(written).toMatchObject({ round: 1, reviewCycle: 2 })
    })
  })

  it('is empty for a low ticket, a ticket with no timeline activity and a project with no software kind', async () => {
    const pid = newProject()
    const low = ticketOf(pid, 'low')
    spans(pid, low.id, 1, ['spec'])
    expect((await toReview(low.id)).missingReviewPhases).toEqual([])
    const quiet = ticketOf(pid)
    expect((await toReview(quiet.id)).missingReviewPhases).toEqual([])
    const music = dbm.db
      .insert(dbm.schema.projects)
      .values({ name: 'songs', kinds: ['music'] })
      .returning()
      .get().id
    const song = features.createTicket(music, { title: 'song', status: 'in_progress' }, HUMAN)
    spans(music, song.id, 1, ['spec'])
    expect(missingReviewPhases(song.id)).toEqual([])
  })

  it('counts activity with no round as round 1, and flags every phase of it', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    work.handoff(pid, t.id, { to: 'builder' }, AGENT)
    expect((await toReview(t.id)).missingReviewPhases.map((m: { phase: string }) => m.phase)).toEqual([
      'spec',
      'env',
      'verify',
      'hunt',
      'refute',
    ])
  })

  it('counts runs with no round as round 1: six review phase spans with no round are a complete round', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    ;['spec', 'env', 'verify', 'hunt', 'hunt', 'refute'].forEach((phase, i) =>
      closedSpan(pid, t.id, phase, null, 600 - i * 10),
    )
    expect((await toReview(t.id)).missingReviewPhases).toEqual([])
  })

  it('matches a report naming round 1 to a hunt span with no round: one hunt run, so the missing hunt is flagged', async () => {
    const pid = newProject()
    const noRound = ticketOf(pid)
    const numbered = ticketOf(pid)
    const others = ['spec', 'env', 'verify', 'refute']
    for (const t of [noRound, numbered])
      others.forEach((phase, i) => closedSpan(pid, t.id, phase, 1, 600 - i * 10))
    closedSpan(pid, noRound.id, 'hunt', null, 500)
    closedSpan(pid, numbered.id, 'hunt', 1, 500)
    for (const t of [noRound, numbered])
      await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt', round: 1 })
    const expected = [{ round: 1, phase: 'hunt', expected: 2, found: 1 }]
    expect((await toReview(noRound.id)).missingReviewPhases).toEqual(expected)
    expect((await toReview(numbered.id)).missingReviewPhases).toEqual(expected)
  })

  it('checks only the last round: an earlier gap is not flagged once the last one is complete', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    spans(pid, t.id, 1, ['spec', 'env'])
    spans(pid, t.id, 2, ['spec', 'env', 'verify', 'hunt', 'hunt', 'refute'])
    expect((await toReview(t.id)).missingReviewPhases).toEqual([])
  })

  it('is [] outside review: a move to another stage, and the view of a ticket in progress', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    spans(pid, t.id, 1, ['spec'])
    const moved = await needs.changeTicket(t.id, { title: 'renamed' }, HUMAN, { agent: false })
    expect(moved.missingReviewPhases).toEqual([])
    expect((await call('GET', `/api/tickets/${t.id}`)).body.missingReviewPhases).toEqual([])
  })
})

describe('the review phases flag in the rounds after the first', () => {
  const ticketOf = (pid: number, complexity: 'mid' | 'high' = 'high') =>
    features.createTicket(pid, { title: 'work', status: 'in_progress', complexity }, HUMAN)
  const toReview = (id: number) => needs.changeTicket(id, { status: 'review' }, HUMAN, { agent: false })
  const spans = (pid: number, id: number, round: number, phases: string[]) =>
    phases.forEach((phase, i) => closedSpan(pid, id, phase, round, 600 - i * 10))
  const preset = (pid: number, id: string) => call('PUT', `/api/projects/${pid}/workflow`, { preset: id })
  const FULL = ['spec', 'env', 'verify', 'hunt', 'hunt', 'refute']
  /** Makes the project follow a custom workflow as the board stored one while the presets had a merge check. */
  const storedCustom = (pid: number, base: string) => {
    const tweak = { order: [...WORKFLOW_PRESET_DEFS[base as 'standard'].steps] }
    dbm.db
      .update(dbm.schema.projects)
      .set({
        workflowPreset: 'custom-abcdef0123',
        workflowCustom: [
          { id: 'custom-abcdef0123', name: 'Old', base: base as 'standard', tweak, seed: tweak },
        ],
      })
      .where(eq(dbm.schema.projects.id, pid))
      .run()
  }
  /** A record exactly as the review skill tells its orchestrator to write it: a span of the record's phase, noted, ended at once. */
  const record = async (pid: number, id: number, round: number, which: keyof typeof REVIEW_ROUND_RECORDS) => {
    const { phase, note } = REVIEW_ROUND_RECORDS[which]
    const started = await tool('start_span', { projectId: pid, ticketId: id, phase, round, note })
    expect(started.spanId).toBeTypeOf('number')
    await tool('end_span', { projectId: pid, ticketId: id, spanId: started.spanId })
  }

  it('names the records once, with the literals the review skill writes', () => {
    expect(REVIEW_ROUND_RECORDS).toEqual({
      delta: { phase: 'review', note: 'delta round' },
      baseUnchanged: { phase: 'merge', note: 'base unchanged' },
    })
  })

  it('accepts a delta round of verify and one hunt, also through the move to review', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    spans(pid, t.id, 1, FULL)
    await record(pid, t.id, 2, 'delta')
    spans(pid, t.id, 2, ['verify', 'hunt'])
    expect(missingReviewPhases(t.id)).toEqual([])
    const moved = await toReview(t.id)
    expect(moved.missingReviewPhases).toEqual([])
    // The record is the orchestrator's own span: no phase agent's run, so no report is owed for it.
    expect(moved.missingRunReports.map((r: { agent: string }) => r.agent)).not.toContain(AGENT)
  })

  it('still flags a delta round that lacks its verify or its hunt, with the delta round’s expectations', async () => {
    const pid = newProject()
    const noHunt = ticketOf(pid)
    spans(pid, noHunt.id, 1, FULL)
    await record(pid, noHunt.id, 2, 'delta')
    spans(pid, noHunt.id, 2, ['verify'])
    expect(missingReviewPhases(noHunt.id)).toEqual([{ round: 2, phase: 'hunt', expected: 1, found: 0 }])
    const noVerify = ticketOf(pid)
    spans(pid, noVerify.id, 1, FULL)
    await record(pid, noVerify.id, 2, 'delta')
    spans(pid, noVerify.id, 2, ['hunt'])
    expect(missingReviewPhases(noVerify.id)).toEqual([{ round: 2, phase: 'verify', expected: 1, found: 0 }])
    // A delta record with nothing run yet makes its round the last one: both phases are missing.
    const bare = ticketOf(pid)
    spans(pid, bare.id, 1, FULL)
    await record(pid, bare.id, 2, 'delta')
    expect(missingReviewPhases(bare.id)).toEqual([
      { round: 2, phase: 'verify', expected: 1, found: 0 },
      { round: 2, phase: 'hunt', expected: 1, found: 0 },
    ])
  })

  it('reads a later round of verify and one hunt with no delta record as a full round, and a delta record on round 1 as nothing', async () => {
    const pid = newProject()
    const unmarked = ticketOf(pid)
    spans(pid, unmarked.id, 1, FULL)
    spans(pid, unmarked.id, 2, ['verify', 'hunt'])
    expect(missingReviewPhases(unmarked.id)).toEqual([
      { round: 2, phase: 'env', expected: 1, found: 0 },
      { round: 2, phase: 'hunt', expected: 2, found: 1 },
      { round: 2, phase: 'refute', expected: 1, found: 0 },
    ])
    const first = ticketOf(pid)
    await record(pid, first.id, 1, 'delta')
    spans(pid, first.id, 1, ['verify', 'hunt'])
    expect(missingReviewPhases(first.id)).toEqual([
      { round: 1, phase: 'spec', expected: 1, found: 0 },
      { round: 1, phase: 'env', expected: 1, found: 0 },
      { round: 1, phase: 'hunt', expected: 2, found: 1 },
      { round: 1, phase: 'refute', expected: 1, found: 0 },
    ])
    // Another note, or the literal on another phase, is no delta record.
    const near = ticketOf(pid)
    spans(pid, near.id, 1, FULL)
    const started = await tool('start_span', {
      projectId: pid,
      ticketId: near.id,
      phase: 'review',
      round: 2,
      note: 'delta',
    })
    await tool('end_span', { projectId: pid, ticketId: near.id, spanId: started.spanId })
    const wrongPhase = await tool('start_span', {
      projectId: pid,
      ticketId: near.id,
      phase: 'verify',
      round: 2,
      note: REVIEW_ROUND_RECORDS.delta.note,
    })
    await tool('end_span', { projectId: pid, ticketId: near.id, spanId: wrongPhase.spanId })
    spans(pid, near.id, 2, ['verify', 'hunt'])
    expect(missingReviewPhases(near.id).map((m) => m.phase)).toEqual(['env', 'hunt', 'refute'])
  })

  it('never lists a merge check on a built-in level, and still does on a custom workflow stored with one', async () => {
    const ROUNDS = {
      standard: FULL,
      thorough: [...FULL, 'hunt-security'],
      maximum: [...FULL, 'hunt-security', ...FULL, 'hunt-security'],
    }
    for (const [base, phases] of Object.entries(ROUNDS)) {
      const pid = newProject()
      await preset(pid, base)
      const plain = ticketOf(pid)
      spans(pid, plain.id, 1, phases)
      expect((await toReview(plain.id)).missingReviewPhases, base).toEqual([])
      storedCustom(pid, base)
      const old = ticketOf(pid)
      spans(pid, old.id, 1, phases)
      const expected = base === 'maximum' ? 2 : 1
      expect((await toReview(old.id)).missingReviewPhases, base).toEqual([
        { round: 1, phase: 'merge', expected, found: 0 },
      ])
    }
  })

  it('counts a merge recorded as base unchanged as the round’s merge check, and only with the record', async () => {
    const pid = newProject()
    storedCustom(pid, 'standard')
    const skipped = ticketOf(pid)
    spans(pid, skipped.id, 1, FULL)
    await record(pid, skipped.id, 1, 'baseUnchanged')
    expect((await toReview(skipped.id)).missingReviewPhases).toEqual([])
    // A merge agent's own run counts as well.
    const ran = ticketOf(pid)
    spans(pid, ran.id, 1, [...FULL, 'merge'])
    expect(missingReviewPhases(ran.id)).toEqual([])
    // A record of an earlier round does not stand in for the last round's merge check.
    const earlier = ticketOf(pid)
    spans(pid, earlier.id, 1, FULL)
    await record(pid, earlier.id, 1, 'baseUnchanged')
    spans(pid, earlier.id, 2, ['env', 'verify', 'hunt', 'hunt', 'refute'])
    expect(missingReviewPhases(earlier.id)).toEqual([{ round: 2, phase: 'merge', expected: 1, found: 0 }])
    await record(pid, earlier.id, 2, 'baseUnchanged')
    expect(missingReviewPhases(earlier.id)).toEqual([])
  })

  it('does not flag a full later round for the spec it no longer runs, and still flags round 1 without one', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    spans(pid, t.id, 1, FULL)
    spans(pid, t.id, 2, ['env', 'verify', 'hunt', 'hunt', 'refute'])
    expect((await toReview(t.id)).missingReviewPhases).toEqual([])
    const first = ticketOf(pid)
    spans(pid, first.id, 1, ['env', 'verify', 'hunt', 'hunt', 'refute'])
    expect(missingReviewPhases(first.id)).toEqual([{ round: 1, phase: 'spec', expected: 1, found: 0 }])
  })

  it('does not count records from before a send-back', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    spans(pid, t.id, 1, FULL)
    await record(pid, t.id, 2, 'delta')
    await record(pid, t.id, 2, 'baseUnchanged')
    // The records were written 500 seconds ago, before the send-back 300 seconds ago.
    dbm.db
      .update(dbm.schema.ticketEvents)
      .set({ at: ago(500) })
      .where(and(eq(dbm.schema.ticketEvents.ticketId, t.id), eq(dbm.schema.ticketEvents.by, AGENT)))
      .run()
    await toReview(t.id)
    await needs.changeTicket(t.id, { status: 'in_progress' }, HUMAN, { agent: false })
    dbm.db
      .update(dbm.schema.ticketEvents)
      .set({ at: ago(300) })
      .where(and(eq(dbm.schema.ticketEvents.ticketId, t.id), eq(dbm.schema.ticketEvents.kind, 'stage')))
      .run()
    // A re-run of round 2 with verify and one hunt and no record of its own is a full later round.
    for (const [i, phase] of ['verify', 'hunt'].entries()) closedSpan(pid, t.id, phase, 2, 100 - i * 5)
    expect(missingReviewPhases(t.id)).toEqual([
      { round: 2, phase: 'env', expected: 1, found: 0 },
      { round: 2, phase: 'hunt', expected: 2, found: 1 },
      { round: 2, phase: 'refute', expected: 1, found: 0 },
    ])
  })

  it('owes no run report for the records of an orchestrator named like a run kind, and still one for its real runs', async () => {
    const RUNNER = `${AGENT}/runner-1`
    const pid = newProject()
    const t = ticketOf(pid)
    const asRunner = (name: string, args: Record<string, unknown>) =>
      tool(name, { projectId: pid, ticketId: t.id, agentName: RUNNER, ...args })
    /** A span the runner starts and ends through the tools, as itself (no `agent`). */
    const runnerSpan = async (phase: string, round: number, note?: string) => {
      const started = await asRunner('start_span', { phase, round, ...(note ? { note } : {}) })
      expect(started.spanId).toBeTypeOf('number')
      await asRunner('end_span', { spanId: started.spanId })
    }
    const round = async (n: number, phases: string[], records: (keyof typeof REVIEW_ROUND_RECORDS)[]) => {
      // The runner's own review span of the round and its one report; each phase agent's span and report.
      await runnerSpan('review', n)
      await asRunner('write_run_report', { agent: 'runner', round: n })
      spans(pid, t.id, n, phases)
      for (const agent of phases)
        await tool('write_run_report', { projectId: pid, ticketId: t.id, agent, round: n })
      for (const which of records)
        await runnerSpan(REVIEW_ROUND_RECORDS[which].phase, n, ` ${REVIEW_ROUND_RECORDS[which].note} `)
    }
    await round(1, ['spec', 'env', 'verify', 'hunt', 'hunt', 'refute'], ['baseUnchanged'])
    await round(2, ['verify', 'hunt'], ['delta', 'baseUnchanged'])
    const moved = await toReview(t.id)
    expect(moved.missingReviewPhases).toEqual([])
    expect(moved.missingRunReports).toEqual([])

    // Control: a second review span of round 2 that is no record is a run, and it has no report.
    await runnerSpan('review', 2, 'delta round, again')
    expect((await call('GET', `/api/tickets/${t.id}`)).body.missingRunReports).toMatchObject([
      { agent: 'runner', round: 2, runs: 2, spans: 2, reports: 1 },
    ])
    // Control: a merge agent's own merge span is its run, whatever its note says.
    const other = ticketOf(pid)
    const merge = work.startSpan(
      pid,
      other.id,
      { phase: 'merge', round: 1, agent: 'merge', note: REVIEW_ROUND_RECORDS.baseUnchanged.note },
      AGENT,
    )
    work.endSpan(pid, other.id, { spanId: merge.spanId, agent: 'merge' }, AGENT)
    expect((await toReview(other.id)).missingRunReports).toMatchObject([
      { agent: 'merge', round: 1, runs: 1, spans: 1, reports: 0 },
    ])
  })

  it('takes the delta round of each preset: Thorough verify and one hunt, Maximum two of each, Light none', async () => {
    const thorough = newProject()
    await preset(thorough, 'thorough')
    const t = ticketOf(thorough)
    spans(thorough, t.id, 1, ['spec', 'env', 'verify', 'hunt', 'hunt', 'hunt-security', 'refute'])
    await record(thorough, t.id, 2, 'delta')
    spans(thorough, t.id, 2, ['verify', 'hunt'])
    expect(missingReviewPhases(t.id)).toEqual([])

    const maximum = newProject()
    await preset(maximum, 'maximum')
    const m = ticketOf(maximum)
    spans(maximum, m.id, 1, [...FULL, 'hunt', ...FULL, 'hunt'])
    expect(missingReviewPhases(m.id)).toEqual([])
    // Each of the two reviews records its round as a delta round.
    await record(maximum, m.id, 2, 'delta')
    await record(maximum, m.id, 2, 'delta')
    spans(maximum, m.id, 2, ['verify', 'hunt', 'verify'])
    expect(missingReviewPhases(m.id)).toEqual([{ round: 2, phase: 'hunt', expected: 2, found: 1 }])
    closedSpan(maximum, m.id, 'hunt', 2, 100)
    expect(missingReviewPhases(m.id)).toEqual([])

    // Light has no refute and so no delta round: its one reviewer runs in every round, record or not.
    const light = newProject()
    await preset(light, 'light')
    const l = ticketOf(light)
    spans(light, l.id, 1, ['hunt'])
    await record(light, l.id, 2, 'delta')
    expect(missingReviewPhases(l.id)).toEqual([{ round: 2, phase: 'hunt', expected: 1, found: 0 }])
    closedSpan(light, l.id, 'reviewer', 2, 100)
    expect(missingReviewPhases(l.id)).toEqual([])
  })
})

describe('the templates', () => {
  const templateDir = path.join(import.meta.dirname, 'skill', 'review', 'run-reports')
  const template = (agent: string) => fs.readFileSync(path.join(templateDir, `${agent}.md`), 'utf8')
  const flat = (text: string) => text.replace(/\s+/g, ' ')
  const commonPart = [
    'the kind of run',
    'ticket',
    'the brief block',
    'round',
    'branch and head SHA',
    'runId',
    'who briefed it',
    'duration',
    'where the time went',
    'readingMs',
    'runningMs',
    'waitingMs',
    'writingMs',
    'the brief, and whether it was enough',
    'what you read and ran',
    'the steps, against your instructions',
    'difficulty and unverified',
    'problems',
    'what you could not check, and your assumptions',
    'what you would do with more time',
    'what would have made the run better',
    'counts',
    'Start no span of your own',
    'a second write with the same `runId` replaces the first',
    'a report with no non-empty section is refused',
  ]
  const specific: Record<string, string[]> = {
    spec: ['intent', 'inferences', 'questions'],
    builder: ['approach', 'alternatives', 'selfTests', 'fixPass'],
    runner: ['scheduling', 'judging'],
    env: ['provisioning', 'freshness'],
    verify: ['evidence', 'unexercised'],
    hunt: ['techniques', 'surfaces', 'candidates'],
    refute: ['disproof', 'unsettled'],
    merge: ['conflicts'],
    intent: ['asked', 'compared', 'pushbacks'],
  }

  it('ships one per default agent, in the review bundle, each different and carrying its own part', () => {
    const paths = agentsModule.reviewBundlePaths()
    const seen = new Set<string>()
    for (const agent of AGENTS) {
      expect(paths, agent).toContain(`run-reports/${agent}.md`)
      const text = template(agent)
      seen.add(text)
      for (const part of specific[agent]!)
        expect(text.toLowerCase(), `${agent} ${part}`).toContain(part.toLowerCase())
      expect(text).toContain(`run-reports/${agent}.md`)
    }
    expect(seen.size).toBe(AGENTS.length)
    // The common part too, the templates are no aliases of each other.
    expect(fs.existsSync(path.join(templateDir, 'common.md'))).toBe(true)
  })

  it('carries the whole common part in every one of the nine', () => {
    for (const agent of AGENTS) {
      const text = template(agent)
      for (const part of commonPart) expect(flat(text), `${agent}: ${part}`).toContain(part)
      // And what the agent does, beyond the common part.
      for (const part of specific[agent]!)
        expect(text.toLowerCase(), `${agent}: ${part}`).toContain(part.toLowerCase())
    }
  })

  it('names in each template the counts its schema requires, and no confidence rating', () => {
    for (const agent of AGENTS) {
      const text = template(agent)
      expect(text, agent).not.toMatch(/confidence/i)
      expect(text, agent).toContain('unverified')
      // The counts item is one bullet, wrapped over its indented continuation lines.
      const lines = text.split('\n')
      const start = lines.findIndex((l) => l.startsWith('- **counts**: `counts` with '))
      expect(start, agent).toBeGreaterThanOrEqual(0)
      let end = start + 1
      while (end < lines.length && lines[end]!.startsWith('  ')) end += 1
      const line = lines.slice(start, end).join(' ')
      const keys = [...line.matchAll(/`([A-Za-z]+)`/g)].map((m) => m[1]!).filter((k) => k !== 'counts')
      expect(keys.sort(), agent).toEqual([...RUN_REPORT_COUNTS[agent]].sort())
    }
  })

  it('names its own template and the rule in each default agent’s instructions, never another’s', () => {
    const byName = new Map(defaultAgents.DEFAULT_AGENTS.map((a) => [a.name, a]))
    // The merge agent is no default: its file in the bundle is what a workflow with the check briefs it from.
    expect(byName.has('merge')).toBe(false)
    for (const agent of AGENTS) {
      const instructions =
        byName.get(agent)?.instructions ??
        fs.readFileSync(path.join(templateDir, '..', 'agents', `feature-review-${agent}.md`), 'utf8')
      expect(instructions, agent).toContain(`run-reports/${agent}.md`)
      expect(instructions, agent).toMatch(/one report per subagent run/i)
      expect(instructions, agent).toMatch(/written before the hand-off/i)
      expect(instructions, agent).toMatch(/part of\s+finishing/i)
      expect(instructions, agent).toMatch(/orchestrator writes none/i)
      for (const other of AGENTS.filter((a) => a !== agent))
        expect(instructions, `${agent} names ${other}`).not.toContain(`run-reports/${other}.md`)
    }
  })

  it('is the rule in AGENTS.md, in the served board skill, and has the templates behind it', async () => {
    const root = path.join(import.meta.dirname, '..', '..')
    const texts = [
      fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'),
      fs.readFileSync(path.join(import.meta.dirname, 'skill', 'board.md'), 'utf8'),
    ]
    for (const text of texts) {
      expect(text).toMatch(/one report per subagent run/i)
      expect(text).toMatch(/written before the hand-off/i)
      expect(text).toMatch(/part of\s+finishing/i)
      expect(text).toMatch(/orchestrator that only drives others writes none/i)
      expect(text).toMatch(/No ticket ends without a report/)
      expect(text).toContain('run-reports/')
    }
    const served = await handle(
      new Request('http://localhost/api/agent-setup/skill?client=claude', { headers: {} }),
    )
    expect(served.status).toBe(200)
    const body = await served.text()
    expect(body).toMatch(/one report per subagent run/i)
    expect(body).toMatch(/written before the hand-off/i)
    expect(body).toContain('run-reports/')
  })
})

describe('a project agent’s own template', () => {
  it('starts with the common part, is saved with the agent, and reads back through get_project', async () => {
    const pid = newProject()
    const created = await call('POST', `/api/projects/${pid}/agents`, { name: 'auditor' })
    expect(created.status).toBe(201)
    expect(created.body.reportTemplate).toContain('the kind of run')
    expect(created.body.reportTemplate).toBe(projectAgents.commonRunReportTemplate)
    const own = '## The rule\n\nAudit the audit: one run report, before the hand-off.\n'
    const saved = await call('PATCH', `/api/agents/${created.body.id}`, { reportTemplate: own })
    expect(saved.body.reportTemplate).toBe(own)
    const project = await call('GET', `/api/projects/${pid}`)
    expect(project.body.agents.find((a: { name: string }) => a.name === 'auditor').reportTemplate).toBe(own)
    // A report of a project agent is kept like any other, and lists under its name.
    const t = newTicket(pid)
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'auditor' })
    const listed = await tool('list_run_reports', { projectId: pid, agent: 'auditor' })
    expect(listed).toHaveLength(1)
    expect(listed[0].ticketTitle).toBe(t.title)
  })

  it('defaults every default agent added to the project to the common part', async () => {
    const pid = newProject()
    defaultAgents.addDefaultAgents(pid, HUMAN)
    const rows = projectAgents.listAgents(pid)
    expect(rows.map((a) => a.name).sort()).toEqual(AGENTS.filter((a) => a !== 'merge').sort())
    for (const a of rows) expect(a.reportTemplate).toBe(projectAgents.commonRunReportTemplate)
  })
})

describe('the review phases flag follows the ticket’s workflow', () => {
  const ticketOf = (pid: number, complexity: 'low' | 'mid' | 'high' | 'max' = 'mid', extra = {}) =>
    features.createTicket(pid, { title: 'work', status: 'in_progress', complexity, ...extra }, HUMAN)
  const spans = (pid: number, id: number, round: number, phases: string[]) =>
    phases.forEach((phase, i) => closedSpan(pid, id, phase, round, 600 - i * 10))
  const preset = (pid: number, id: string) => call('PUT', `/api/projects/${pid}/workflow`, { preset: id })
  const STANDARD = ['spec', 'env', 'verify', 'hunt', 'hunt', 'refute']

  it('under Light expects one hunt and never asks for the other phases (H2)', async () => {
    const pid = newProject()
    await preset(pid, 'light')
    const t = ticketOf(pid)
    spans(pid, t.id, 1, ['hunt'])
    expect(missingReviewPhases(t.id)).toEqual([])
    // A round of only a spec ran: the hunt is what is missing, and nothing else is asked for.
    const none = ticketOf(pid)
    work.handoff(pid, none.id, { to: 'builder' }, AGENT)
    expect(missingReviewPhases(none.id)).toEqual([{ round: 1, phase: 'hunt', expected: 1, found: 0 }])
    const toReview = await needs.changeTicket(none.id, { status: 'review' }, HUMAN, { agent: false })
    expect(toReview.missingReviewPhases).toEqual([{ round: 1, phase: 'hunt', expected: 1, found: 0 }])
  })

  it('under Thorough expects three hunts (H3)', async () => {
    const pid = newProject()
    await preset(pid, 'thorough')
    const t = ticketOf(pid)
    spans(pid, t.id, 1, STANDARD)
    expect(missingReviewPhases(t.id)).toEqual([{ round: 1, phase: 'hunt', expected: 3, found: 2 }])
    closedSpan(pid, t.id, 'hunt-3', 1, 300)
    expect(missingReviewPhases(t.id)).toEqual([])
  })

  it('counts a hunt named after its checklist and Light’s reviewer, and no other near name', async () => {
    const thorough = newProject()
    await preset(thorough, 'thorough')
    const t = ticketOf(thorough)
    spans(thorough, t.id, 1, ['spec', 'env', 'verify', 'hunt-1', 'hunt-2', 'hunt-security', 'refute'])
    expect(missingReviewPhases(t.id)).toEqual([])
    // A numbered word, and a sub-identity's last segment, count the same way.
    const other = ticketOf(thorough)
    spans(thorough, other.id, 1, [
      'spec',
      'env',
      'verify',
      'hunt-1',
      'orch/hunt-security-2',
      'hunt',
      'refute',
    ])
    expect(missingReviewPhases(other.id)).toEqual([])
    // Not a hunt: a name that only starts with the word, or has nothing after the dash.
    const near = ticketOf(thorough)
    spans(thorough, near.id, 1, ['spec', 'env', 'verify', 'hunt-1', 'hunt-2', 'huntress', 'hunt-', 'refute'])
    expect(missingReviewPhases(near.id)).toEqual([{ round: 1, phase: 'hunt', expected: 3, found: 2 }])

    const light = newProject()
    await preset(light, 'light')
    const l = ticketOf(light)
    spans(light, l.id, 1, ['reviewer'])
    expect(missingReviewPhases(l.id)).toEqual([])
    // A reviewer is a hunt only as the board names it: another word is not.
    const reviewers = ticketOf(light)
    spans(light, reviewers.id, 1, ['reviewers', 'code-reviewer'])
    expect(missingReviewPhases(reviewers.id)).toEqual([{ round: 1, phase: 'hunt', expected: 1, found: 0 }])
  })

  it('counts a span or report named reviewer as a hunt even when the project has an agent of that name', async () => {
    const pid = newProject()
    defaultAgents.addDefaultAgents(pid, HUMAN)
    projectAgents.createAgent(pid, { name: 'reviewer' }, HUMAN)
    await preset(pid, 'light')
    const flags = async (id: number) => {
      const moved = await needs.changeTicket(id, { status: 'review' }, HUMAN, { agent: false })
      await needs.changeTicket(id, { status: 'in_progress' }, HUMAN, { agent: false })
      return [moved.missingReviewPhases, moved.missingRunReports]
    }
    // Spans and reports named after the one reviewer, and after the hunt, in every pairing: neither flag.
    for (const [spanName, reportName] of [
      ['reviewer', 'reviewer'],
      ['hunt', 'hunt'],
      ['reviewer', 'hunt'],
      ['hunt', 'reviewer'],
    ] as const) {
      const t = ticketOf(pid)
      closedSpan(pid, t.id, spanName, 1, 60)
      await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: reportName, round: 1 })
      expect(await flags(t.id), `${spanName} span, ${reportName} report`).toEqual([[], []])
    }
    // Without the report the run is flagged, as a hunt.
    const bare = ticketOf(pid)
    closedSpan(pid, bare.id, 'reviewer', 1, 60)
    const [phases, reports] = await flags(bare.id)
    expect(phases).toEqual([])
    expect(reports).toEqual([expect.objectContaining({ agent: 'hunt', round: 1, runs: 1, reports: 0 })])
  })

  it('under Maximum doubles each phase (H3)', async () => {
    const pid = newProject()
    await preset(pid, 'maximum')
    const t = ticketOf(pid)
    spans(pid, t.id, 1, [...STANDARD, 'hunt', ...STANDARD])
    expect(missingReviewPhases(t.id)).toEqual([{ round: 1, phase: 'hunt', expected: 6, found: 5 }])
    closedSpan(pid, t.id, 'hunt', 1, 200)
    expect(missingReviewPhases(t.id)).toEqual([])
    const bare = ticketOf(pid)
    spans(pid, bare.id, 1, ['spec', 'env'])
    expect(missingReviewPhases(bare.id).map((m) => `${m.phase}:${m.expected}`)).toEqual([
      'spec:2',
      'env:2',
      'verify:2',
      'hunt:6',
      'refute:2',
    ])
  })

  it('changes with a ticket’s own preset, and with the project’s tweaks (H3)', async () => {
    const pid = newProject()
    const t = ticketOf(pid, 'mid', { workflowPreset: 'light' })
    spans(pid, t.id, 1, ['hunt'])
    // The project is Standard; the ticket is Light.
    expect(missingReviewPhases(t.id)).toEqual([])
    const plain = ticketOf(pid)
    spans(pid, plain.id, 1, ['hunt'])
    expect(missingReviewPhases(plain.id).map((m) => m.phase)).toEqual([
      'spec',
      'env',
      'verify',
      'hunt',
      'refute',
    ])
    await call('PATCH', `/api/tickets/${t.id}`, { workflowPreset: null })
    expect(missingReviewPhases(t.id).map((m) => m.phase)).toContain('spec')
    // A project whose Standard has no review for mid expects nothing.
    await call('PUT', `/api/projects/${pid}/workflow/standard`, { rounds: { mid: 0 } })
    expect(missingReviewPhases(t.id)).toEqual([])
    await call('PUT', `/api/projects/${pid}/workflow/standard`, { steps: { review: { enabled: false } } })
    expect(missingReviewPhases(plain.id)).toEqual([])
  })

  it("counts by the step's role whichever Team agent a node names, and a missing pick changes nothing (B11)", async () => {
    const pid = newProject()
    projectAgents.createAgent(pid, { name: 'sec-hunter', instructions: 'Look for holes.' }, HUMAN)
    projectAgents.createAgent(pid, { name: 'acme-dev', instructions: 'Build.' }, HUMAN)
    const picked = await call('PUT', `/api/projects/${pid}/workflow/thorough`, {
      agents: {
        'review.hunt-a': 'sec-hunter',
        'review.hunt-b': 'sec-hunter',
        'review.hunt-security': 'acme-dev',
        build: 'acme-dev',
      },
    })
    expect(picked.status).toBe(200)
    await preset(pid, 'thorough')
    const t = ticketOf(pid)
    // The ticket agent names every phase by its role, as the served text says; the three hunts are hunts.
    spans(pid, t.id, 1, ['spec', 'env', 'verify', 'hunt', 'hunt', 'hunt-security', 'refute'])
    expect(missingReviewPhases(t.id)).toEqual([])
    // A span named after the Team agent is no phase of the round: the board counts by role.
    const wrong = ticketOf(pid)
    spans(pid, wrong.id, 1, ['spec', 'env', 'verify', 'sec-hunter', 'sec-hunter', 'acme-dev', 'refute'])
    expect(missingReviewPhases(wrong.id)).toEqual([{ round: 1, phase: 'hunt', expected: 3, found: 0 }])
    // What a round needs is the same with no pick, with picks, and with picks whose agents left the Team.
    const { ticketWorkflow } = await import('./workflow')
    const { reviewPhaseRuns } = await import('#/lib/workflow')
    const needed = () => reviewPhaseRuns(ticketWorkflow({ id: t.id, projectId: pid, complexity: 'mid' }))
    const withPicks = needed()
    for (const name of ['sec-hunter', 'acme-dev'])
      projectAgents.deleteAgent(projectAgents.findAgent(pid, name)!.id, HUMAN)
    expect(needed()).toEqual(withPicks)
    expect(missingReviewPhases(t.id)).toEqual([])
    await call('DELETE', `/api/projects/${pid}/workflow/thorough`)
    expect(needed()).toEqual(withPicks)
    expect(withPicks).toEqual([
      { phase: 'spec', expected: 1 },
      { phase: 'env', expected: 1 },
      { phase: 'verify', expected: 1 },
      { phase: 'hunt', expected: 3 },
      { phase: 'refute', expected: 1 },
    ])
  })

  it('reads run kinds the same with or without a Team agent bound to a hunt (B11)', async () => {
    const pid = newProject()
    projectAgents.createAgent(pid, { name: 'sec-hunter' }, HUMAN)
    await call('PUT', `/api/projects/${pid}/workflow/standard`, { agents: { 'review.hunt-a': 'sec-hunter' } })
    const t = ticketOf(pid)
    spans(pid, t.id, 1, ['spec', 'env', 'verify', 'hunt-1', 'orch/hunt-2', 'refute'])
    expect(missingReviewPhases(t.id)).toEqual([])
    const reports = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'hunt',
      round: 1,
    })
    expect(reports.agent).toBe('hunt')
  })

  it('stays empty for a low ticket, whatever the preset, and for a project with no software kind (H3)', async () => {
    const pid = newProject()
    for (const id of ['light', 'standard', 'thorough', 'maximum']) {
      await preset(pid, id)
      const low = ticketOf(pid, 'low')
      spans(pid, low.id, 1, ['spec'])
      expect(missingReviewPhases(low.id), id).toEqual([])
    }
    const music = dbm.db
      .insert(dbm.schema.projects)
      .values({ name: 'songs2', kinds: ['music'] })
      .returning()
      .get().id
    const song = features.createTicket(music, { title: 'song', status: 'in_progress' }, HUMAN)
    spans(music, song.id, 1, ['spec'])
    expect(missingReviewPhases(song.id)).toEqual([])
  })
})

describe('a run and the board’s record of it', () => {
  it('answers the run it records with its runId and the time the board measured, over MCP and REST', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const before = Date.now()
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'review',
      round: 2,
      agent: 'hunt',
    })
    expect(span.runId).toBe(span.spanId)
    expect(Math.abs(Date.parse(span.at) - before)).toBeLessThan(5_000)
    const handed = await tool('handoff', { projectId: pid, ticketId: t.id, to: 'verify' })
    expect(handed).toMatchObject({ runId: handed.event.id, at: handed.event.at })
    const rest = await call(
      'POST',
      `/api/projects/${pid}/tickets/${t.id}/events`,
      { kind: 'handoff', to: 'refute' },
      'agent',
    )
    expect(rest.status).toBe(201)
    expect(rest.body).toMatchObject({ runId: rest.body.event.id, at: rest.body.event.at })
    // The id resolves to that run: a report names it and takes its round from the span.
    const r = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: span.runId,
      agent: 'hunt',
    })
    expect(r).toMatchObject({ runRef: span.runId, round: 2 })
  })

  it('takes the agent and round from the run, and never stores the agent’s own start and end as the run’s', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const runId = timedSpan(pid, t.id, 'hunt', 2, 150, 60)
    const r = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId,
      agent: 'hunt',
      round: 5,
      startedAt: ago(9_000),
      endedAt: ago(8_000),
      durationMs: 7 * MIN,
    })
    expect(r.round).toBe(2)
    expect(r.agent).toBe('hunt')
    expect(Math.abs(Date.parse(r.startedAt) - Date.parse(ago(150)))).toBeLessThan(2_000)
    expect(r.reportedDurationMs).toBe(7 * MIN)
  })

  it('refuses a run that is unknown, of another ticket, not a run, or of another agent, and writes nothing', async () => {
    const pid = newProject()
    const ticket = newTicket(pid)
    const other = newTicket(pid, 'the other one')
    const runId = (
      await tool('start_span', {
        projectId: pid,
        ticketId: ticket.id,
        phase: 'review',
        round: 1,
        agent: 'hunt',
      })
    ).runId
    const waitId = (await tool('start_wait', { projectId: pid, ticketId: ticket.id, reason: 'lock' })).waitId
    const before = reportCount()
    expect(
      await tool('write_run_report', { projectId: pid, ticketId: ticket.id, runId: 999_999, agent: 'hunt' }),
    ).toEqual({
      error: expect.stringMatching(/run not found/),
    })
    expect(
      await tool('write_run_report', { projectId: pid, ticketId: other.id, runId, agent: 'hunt' }),
    ).toEqual({
      error: expect.stringMatching(/is not a run of #/),
    })
    expect(
      await tool('write_run_report', { projectId: pid, ticketId: ticket.id, runId: waitId, agent: 'hunt' }),
    ).toEqual({
      error: expect.stringMatching(/is not a run/),
    })
    expect(
      await tool('write_run_report', { projectId: pid, ticketId: ticket.id, runId, agent: 'verify' }),
    ).toEqual({
      error: expect.stringMatching(/is a run of hunt, not of verify/),
    })
    expect(reportCount()).toBe(before)
    // The REST path: unknown is 404, the rest 400, and nothing written.
    expect(
      (
        await call(
          'POST',
          `/api/projects/${pid}/run-reports`,
          {
            ticketId: ticket.id,
            runId: 999_999,
            agent: 'hunt',
            counts: countsFor('hunt'),
            sections: { brief: 'Test run.' },
          },
          'agent',
        )
      ).status,
    ).toBe(404)
    expect(
      (
        await call(
          'POST',
          `/api/projects/${pid}/run-reports`,
          {
            ticketId: ticket.id,
            runId,
            agent: 'verify',
            counts: countsFor('verify'),
            sections: { brief: 'Test run.' },
          },
          'agent',
        )
      ).status,
    ).toBe(400)
    expect(reportCount()).toBe(before)
  })

  it('stores a full headSha, resolves a short one in the ticket’s repo, and refuses one that does not resolve', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-sha-'))
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=run-reports', '-c', 'user.email=run-reports@example.invalid', ...args],
        {
          cwd: dir,
          encoding: 'utf8',
        },
      ).trim()
    git('init', '-q')
    git('commit', '-q', '--allow-empty', '-m', 'the run worked here')
    const full = git('rev-parse', 'HEAD')
    const pid = newProject()
    dbm.db.update(dbm.schema.repos).set({ repoPath: dir }).where(eq(dbm.schema.repos.projectId, pid)).run()
    const t = newTicket(pid)
    try {
      expect(
        (
          await tool('write_run_report', {
            projectId: pid,
            ticketId: t.id,
            agent: 'verify',
            headSha: full.slice(0, 10),
          })
        ).headSha,
      ).toBe(full)
      expect(
        (await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'verify', headSha: full }))
          .headSha,
      ).toBe(full)
      // A branch named like the prefix, at a later commit, does not stand for the commit the prefix names.
      git('commit', '-q', '--allow-empty', '-m', 'a later commit')
      git('branch', full.slice(0, 10), 'HEAD')
      expect(
        (
          await tool('write_run_report', {
            projectId: pid,
            ticketId: t.id,
            agent: 'verify',
            headSha: full.slice(0, 10),
          })
        ).headSha,
      ).toBe(full)
      const before = reportCount()
      expect(
        await tool('write_run_report', {
          projectId: pid,
          ticketId: t.id,
          agent: 'verify',
          headSha: 'deadbeef',
        }),
      ).toEqual({
        error: expect.stringMatching(/headSha deadbeef is not one commit of app/),
      })
      expect(
        await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'verify', headSha: 'xyz1' }),
      ).toEqual({
        error: expect.stringMatching(/headSha is a commit/),
      })
      expect(reportCount()).toBe(before)
      const rest = await call(
        'POST',
        `/api/projects/${pid}/run-reports`,
        {
          ticketId: t.id,
          agent: 'verify',
          headSha: 'deadbeef',
          counts: countsFor('verify'),
          sections: { brief: 'Test run.' },
        },
        'agent',
      )
      expect(rest.status).toBe(400)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a span started with a hand-off is that hand-off’s run: the second hand-off’s report takes the second span', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'two briefings')
    const first = handoffAt(pid, t.id, 'hunt', ago(1000))
    const second = handoffAt(pid, t.id, 'hunt', ago(950))
    spanBetween(pid, t.id, 'hunt', 1, ago(900), ago(850), first.id)
    spanBetween(pid, t.id, 'hunt', 2, ago(700), ago(650), second.id)
    const r = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: second.id,
      agent: 'hunt',
    })
    expect(r).toMatchObject({ runRef: second.id, round: 2, durationSource: 'measured' })
    expect(Math.abs(Date.parse(r.startedAt) - Date.parse(ago(700)))).toBeLessThan(2_000)
  })

  it('takes a sub-agent run’s model and effort from its hand-off when the span gives none, the span’s when it does', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'settings on the hand-off')
    const { event } = work.handoff(pid, t.id, { to: 'hunt', model: 'opus', effort: 'high' }, AGENT)
    const started = work.startSpan(
      pid,
      t.id,
      { phase: 'review', round: 1, agent: 'hunt', runId: event.id },
      AGENT,
    )
    dbm.db
      .update(dbm.schema.ticketEvents)
      .set({ at: ago(600) })
      .where(eq(dbm.schema.ticketEvents.id, event.id))
      .run()
    const byRun = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: started.spanId,
      agent: 'hunt',
    })
    expect(byRun).toMatchObject({ model: 'opus', effort: 'high' })
    // A second hand-off briefs the second span, which gives a model of its own: the span's model wins, and the
    // effort it leaves out is the hand-off's.
    const second = work.handoff(pid, t.id, { to: 'hunt', model: 'haiku', effort: 'low' }, AGENT)
    const own = work.startSpan(
      pid,
      t.id,
      { phase: 'review', round: 2, agent: 'hunt', model: 'sonnet', runId: second.event.id },
      AGENT,
    )
    const ownRun = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: own.spanId,
      agent: 'hunt',
    })
    expect(ownRun).toMatchObject({ model: 'sonnet', effort: 'low' })
  })

  it('a second report for a run replaces the first and keeps its row, and the other run’s flag stays', async () => {
    const pid = newProject()
    const t = newTicket(pid, 'one report per run')
    const first = work.startSpan(pid, t.id, { phase: 'review', round: 1, agent: 'hunt' }, AGENT)
    const second = work.startSpan(pid, t.id, { phase: 'review', round: 1, agent: 'hunt' }, AGENT)
    const written = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: first.spanId,
      agent: 'hunt',
      round: 1,
    })
    expect(written.id).toBeDefined()
    const again = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: first.spanId,
      agent: 'hunt',
      round: 1,
      sections: { brief: 'Rewritten.' },
    })
    expect(again).toMatchObject({ id: written.id, sections: { brief: 'Rewritten.' } })
    const reportsOfTicket = () =>
      dbm.db
        .select({ n: count() })
        .from(dbm.schema.runReports)
        .where(eq(dbm.schema.runReports.ticketId, t.id))
        .get()!.n
    expect(reportsOfTicket()).toBe(1)
    // The other run of the same agent and round still has no report: the flag names it, and its report clears it.
    const moved = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(moved.missingRunReports).toEqual([
      expect.objectContaining({ agent: 'hunt', round: 1, spans: 2, reports: 1 }),
    ])
    await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: second.spanId,
      agent: 'hunt',
      round: 1,
    })
    await needs.changeTicket(t.id, { status: 'in_progress' }, HUMAN, { agent: false })
    const cleared = await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })
    expect(cleared.missingRunReports).toEqual([])
  })

  it('refuses a model that is not a CLI model id or an effort outside its list, names the allowed values, and keeps the run’s own', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    // Any CLI's model id is a model (gpt-4 is one); a value with spaces or shell text is not.
    expect(await tool('handoff', { projectId: pid, ticketId: t.id, to: 'hunt', model: 'gpt 4; rm' })).toEqual(
      {
        error: expect.stringMatching(/model must be a CLI model id: letters, digits/),
      },
    )
    expect(
      await tool('start_span', {
        projectId: pid,
        ticketId: t.id,
        phase: 'review',
        agent: 'hunt',
        effort: 'auto',
      }),
    ).toEqual({
      error: expect.stringMatching(/effort must be one of: low, medium, high/),
    })
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'review',
      round: 1,
      agent: 'hunt',
      model: 'opus',
      effort: 'high',
    })
    // The report cannot change the run's model or effort: its own are not read.
    const r = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: span.runId,
      agent: 'hunt',
      model: 'haiku',
      effort: 'low',
    })
    expect(r).toMatchObject({ model: 'opus', effort: 'high' })
    // A report of a run with no hand-off or span carries neither.
    const bare = await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt' })
    expect(bare).toMatchObject({ model: '', effort: '' })
  })
})

describe('review cycles', () => {
  const ticketOf = (pid: number, complexity: 'high' = 'high') =>
    features.createTicket(pid, { title: 'cycles', status: 'in_progress', complexity }, HUMAN)
  const toReview = (id: number) => needs.changeTicket(id, { status: 'review' }, HUMAN, { agent: false })
  const sendBack = (id: number) => needs.changeTicket(id, { status: 'in_progress' }, HUMAN, { agent: false })

  it('starts at cycle 1 and increments each time review work is re-entered after a send-back', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    const first = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'review',
      round: 1,
      agent: 'hunt',
    })
    await toReview(t.id)
    const r1 = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: first.runId,
      agent: 'hunt',
      round: 1,
    })
    expect(r1.reviewCycle).toBe(1)
    await sendBack(t.id)
    await toReview(t.id)
    const second = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'review',
      round: 1,
      agent: 'hunt',
    })
    const r2 = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: second.runId,
      agent: 'hunt',
      round: 1,
    })
    // The new run is cycle 2 and round 1 again; the first run's report keeps cycle 1.
    expect(r2).toMatchObject({ reviewCycle: 2, round: 1 })
    expect((await tool('get_run_report', { projectId: pid, reportId: r1.id })).reviewCycle).toBe(1)
  })

  it('does not hand a hand-off of the new cycle a span of the one before', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    closedSpan(pid, t.id, 'hunt', 1, 600)
    await toReview(t.id)
    await sendBack(t.id)
    await toReview(t.id)
    // Stage moves at now; the hand-off and the new run are placed after them, the old span well before.
    dbm.db
      .update(dbm.schema.ticketEvents)
      .set({ at: ago(300) })
      .where(and(eq(dbm.schema.ticketEvents.ticketId, t.id), eq(dbm.schema.ticketEvents.kind, 'stage')))
      .run()
    const handed = handoffAt(pid, t.id, 'hunt', ago(200))
    const r = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: handed.id,
      agent: 'hunt',
    })
    expect(r.reviewCycle).toBe(2)
    expect(r.durationSource).toBe('measured')
    expect(Math.abs(Date.parse(r.startedAt) - Date.parse(ago(200)))).toBeLessThan(2_000)
  })

  it('does not let a cycle-1 round-1 hunt satisfy a cycle-2 round-1 hunt', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    const spans = (round: number, phases: string[], at: number) =>
      phases.forEach((phase, i) => closedSpan(pid, t.id, phase, round, at - i * 5))
    spans(1, ['spec', 'env', 'verify', 'hunt', 'hunt', 'refute'], 600)
    await toReview(t.id)
    await sendBack(t.id)
    await toReview(t.id)
    dbm.db
      .update(dbm.schema.ticketEvents)
      .set({ at: ago(300) })
      .where(and(eq(dbm.schema.ticketEvents.ticketId, t.id), eq(dbm.schema.ticketEvents.kind, 'stage')))
      .run()
    spans(1, ['spec', 'env', 'verify', 'hunt', 'refute'], 100)
    expect(missingReviewPhases(t.id)).toEqual([{ round: 1, phase: 'hunt', expected: 2, found: 1 }])
  })

  it('does not let a report of an earlier cycle clear a run of the current cycle', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    closedSpan(pid, t.id, 'hunt', 1, 600)
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt', round: 1 })
    await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt', round: 1 })
    await toReview(t.id)
    await sendBack(t.id)
    await toReview(t.id)
    dbm.db
      .update(dbm.schema.ticketEvents)
      .set({ at: ago(300) })
      .where(and(eq(dbm.schema.ticketEvents.ticketId, t.id), eq(dbm.schema.ticketEvents.kind, 'stage')))
      .run()
    closedSpan(pid, t.id, 'hunt', 1, 100)
    // Cycle 1's span has its two reports; cycle 2's span of the same kind and round has none.
    expect((await call('GET', `/api/tickets/${t.id}`)).body.missingRunReports).toEqual([
      expect.objectContaining({ agent: 'hunt', round: 1, runs: 1, spans: 1, reports: 0 }),
    ])
  })

  it('places a report written without a run in the ticket’s current cycle', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    const r = await tool('write_run_report', { projectId: pid, ticketId: t.id, agent: 'hunt', round: 1 })
    expect(r.reviewCycle).toBe(1)
  })

  // The stage moves happened 300 seconds ago, so a hand-off written 200 seconds ago is after any re-entry.
  const movesAgo300 = (id: number) =>
    dbm.db
      .update(dbm.schema.ticketEvents)
      .set({ at: ago(300) })
      .where(and(eq(dbm.schema.ticketEvents.ticketId, id), eq(dbm.schema.ticketEvents.kind, 'stage')))
      .run()
  const handoffCycle = async (pid: number, id: number) => {
    const handed = handoffAt(pid, id, 'hunt', ago(200))
    return (await tool('write_run_report', { projectId: pid, ticketId: id, runId: handed.id, agent: 'hunt' }))
      .reviewCycle
  }

  it('keeps the cycle across a pause in blocked: review, blocked, review is still cycle 1, with no phase reset', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    for (const [i, phase] of ['spec', 'env', 'verify', 'hunt', 'hunt', 'refute'].entries())
      closedSpan(pid, t.id, phase, 1, 600 - i * 5)
    await toReview(t.id)
    await needs.changeTicket(t.id, { status: 'blocked' }, HUMAN, { agent: false })
    await toReview(t.id)
    movesAgo300(t.id)
    expect(await handoffCycle(pid, t.id)).toBe(1)
    expect(missingReviewPhases(t.id)).toEqual([])
  })

  it('keeps the cycle across a pause in blocked from approved: approved, blocked, review is still cycle 1', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    await toReview(t.id)
    await needs.changeTicket(t.id, { status: 'approved' }, HUMAN, { agent: false })
    await needs.changeTicket(t.id, { status: 'blocked' }, HUMAN, { agent: false })
    await toReview(t.id)
    movesAgo300(t.id)
    expect(await handoffCycle(pid, t.id)).toBe(1)
  })

  it('starts cycle 2 when approved is sent back to in_progress and review is re-entered', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    await toReview(t.id)
    await needs.changeTicket(t.id, { status: 'approved' }, HUMAN, { agent: false })
    await needs.changeTicket(t.id, { status: 'in_progress' }, HUMAN, { agent: false })
    await toReview(t.id)
    movesAgo300(t.id)
    expect(await handoffCycle(pid, t.id)).toBe(2)
  })

  it('starts cycle 2 when review is sent back to an open stage (to do) and review is re-entered, with round 1 reset', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    closedSpan(pid, t.id, 'hunt', 1, 600)
    await toReview(t.id)
    await needs.changeTicket(t.id, { status: 'todo' }, HUMAN, { agent: false })
    await toReview(t.id)
    movesAgo300(t.id)
    const handed = handoffAt(pid, t.id, 'hunt', ago(200))
    const r = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      runId: handed.id,
      agent: 'hunt',
      round: 1,
    })
    expect(r).toMatchObject({ reviewCycle: 2, round: 1 })
  })

  it('starts cycle 2 when review is paused in blocked, sent back from the pause to an open stage, and re-entered, with round 1 reset', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    closedSpan(pid, t.id, 'hunt', 1, 600)
    await toReview(t.id)
    await needs.changeTicket(t.id, { status: 'blocked' }, HUMAN, { agent: false })
    await needs.changeTicket(t.id, { status: 'todo' }, HUMAN, { agent: false })
    await needs.changeTicket(t.id, { status: 'in_progress' }, HUMAN, { agent: false })
    await toReview(t.id)
    movesAgo300(t.id)
    expect(await handoffCycle(pid, t.id)).toBe(2)
    expect(missingReviewPhases(t.id)).toContainEqual({ round: 1, phase: 'spec', expected: 1, found: 0 })
  })

  it('starts cycle 2 when review is sent back to cancelled and re-entered through in progress', async () => {
    const pid = newProject()
    const t = ticketOf(pid)
    await toReview(t.id)
    await needs.changeTicket(t.id, { status: 'cancelled' }, HUMAN, { agent: false })
    await needs.changeTicket(t.id, { status: 'in_progress' }, HUMAN, { agent: false })
    await toReview(t.id)
    movesAgo300(t.id)
    expect(await handoffCycle(pid, t.id)).toBe(2)
  })
})

describe('counts, unverified and the reports written before this change', () => {
  it.each(AGENTS)(
    'refuses a %s report whose counts miss a key its schema names, or add one it does not',
    async (agent) => {
      const pid = newProject()
      const t = newTicket(pid)
      const keys = RUN_REPORT_COUNTS[agent]
      const missing = await tool('write_run_report', { projectId: pid, ticketId: t.id, agent, counts: {} })
      expect(missing.error).toEqual(expect.any(String))
      for (const k of keys) expect(missing.error, `${agent} allows ${k}`).toContain(k)
      const extra = await tool('write_run_report', {
        projectId: pid,
        ticketId: t.id,
        agent,
        counts: { ...countsFor(agent), notAKey: 1 },
      })
      expect(extra.error).toContain('notAKey')
      for (const k of keys) expect(extra.error, `${agent} allows ${k}`).toContain(k)
      // The schema's own keys pass.
      expect(
        await tool('write_run_report', { projectId: pid, ticketId: t.id, agent, counts: countsFor(agent) }),
      ).toMatchObject({
        agent,
      })
    },
  )

  it('refuses the old confirmed and plausible count keys and accepts the new reproduced and traced keys', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const old = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'refute',
      counts: { candidates: 1, confirmed: 1, plausible: 0, refuted: 0, major: 1, medium: 0, minor: 0 },
    })
    expect(old.error).toEqual(expect.any(String))
    expect(old.error).toContain('confirmed')
    const fresh = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'refute',
      counts: countsFor('refute'),
    })
    expect(fresh).toMatchObject({ agent: 'refute', counts: countsFor('refute') })
  })

  it('refuses an intent report whose counts do not add up, and stores the fourth status and the push-backs when they do', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const base = { projectId: pid, ticketId: t.id, agent: 'intent' }
    // asks must equal doneAsAsked + doneDifferently + notDone + cannotJudge.
    const bad = await tool('write_run_report', {
      ...base,
      counts: { asks: 5, doneAsAsked: 1, doneDifferently: 0, notDone: 0, cannotJudge: 0 },
    })
    expect(bad.error).toContain('must add up')
    expect(bad.error).toContain('cannotJudge')
    const missing = await tool('write_run_report', {
      ...base,
      counts: { asks: 1, doneAsAsked: 1, doneDifferently: 0, notDone: 0 },
    })
    expect(missing.error).toContain('cannotJudge')
    const counts = { asks: 3, doneAsAsked: 1, doneDifferently: 0, notDone: 1, cannotJudge: 1 }
    const good = await tool('write_run_report', {
      ...base,
      counts,
      sections: {
        asked: 'the new filter styles',
        compared: 'done as asked | not done (the settings toggle) | cannot judge (the release notes step)',
        pushbacks: '1. narrow reading: the example filter was taken as the whole scope — shot-1.png | none',
      },
    })
    expect(good.agent).toBe('intent')
    expect(good.counts).toEqual(counts)
    expect(good.sections.pushbacks).toContain('narrow reading')
  })

  it('keeps the counts of a project agent named like a built-in hunt, and checks a hunt-security report without one against the hunt schema', async () => {
    const pid = newProject()
    const created = await call('POST', `/api/projects/${pid}/agents`, { name: 'hunt-security' })
    expect(created.status).toBe(201)
    const t = newTicket(pid)
    const own = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'hunt-security',
      counts: { securityFindings: 2 },
    })
    expect(own.counts).toEqual({ securityFindings: 2 })
    // A project without that agent: the name folds into hunt, whose counts are the hunt schema's only.
    const plain = newProject()
    const plainTicket = newTicket(plain)
    expect(
      await tool('write_run_report', {
        projectId: plain,
        ticketId: plainTicket.id,
        agent: 'hunt-security',
        counts: { securityFindings: 2 },
      }),
    ).toEqual({ error: expect.stringContaining('counts of hunt have no securityFindings') })
  })

  it('leaves a project agent’s own counts as they are', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const r = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'auditor',
      counts: { anything: 2 },
    })
    expect(r.counts).toEqual({ anything: 2 })
  })

  it('stores unverified as a list of up to 20 strings of up to 300 characters, and refuses confidence', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const r = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'verify',
      unverified: ['the staging login', 'the mobile layout'],
    })
    expect(r).toMatchObject({ unverified: ['the staging login', 'the mobile layout'], confidence: null })
    expect(
      await tool('write_run_report', {
        projectId: pid,
        ticketId: t.id,
        agent: 'verify',
        unverified: Array(21).fill('x'),
      }),
    ).toEqual({
      error: expect.any(String),
    })
    expect(
      await tool('write_run_report', {
        projectId: pid,
        ticketId: t.id,
        agent: 'verify',
        unverified: ['x'.repeat(301)],
      }),
    ).toEqual({
      error: expect.any(String),
    })
    const confidence = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'verify',
      confidence: 3,
    })
    expect(confidence.error).toMatch(/unverified/)
    const rest = await call(
      'POST',
      `/api/projects/${pid}/run-reports`,
      {
        ticketId: t.id,
        agent: 'verify',
        confidence: 3,
        counts: countsFor('verify'),
        sections: { brief: 'Test run.' },
      },
      'agent',
    )
    expect(rest.status).toBe(400)
    expect(rest.body.error).toMatch(/unverified/)
  })

  it('reads a report written before this change: its confidence stays, the new fields read as null', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    // A row with only the columns the table had before this change.
    const old = dbm.db
      .insert(dbm.schema.runReports)
      .values({
        projectId: pid,
        ticketId: t.id,
        agent: 'hunt',
        round: 1,
        confidence: 4,
        counts: { candidates: 3 },
        durationSource: 'measured',
        durationMs: 60_000,
        reportedDurationMs: 60_000,
        author: AGENT,
      })
      .returning()
      .get()
    const byId = await tool('get_run_report', { projectId: pid, reportId: old.id })
    expect(byId).toMatchObject({
      confidence: 4,
      runRef: null,
      reviewCycle: null,
      unverified: null,
      counts: { candidates: 3 },
    })
    expect(
      (await tool('list_run_reports', { projectId: pid, ticketId: t.id })).map((r: { id: number }) => r.id),
    ).toEqual([old.id])
    const ticket = await call('GET', `/api/tickets/${t.id}`)
    expect(ticket.body.runReports[0]).toMatchObject({
      id: old.id,
      confidence: 4,
      unverified: null,
      runRef: null,
      reviewCycle: null,
    })
    expect((await call('GET', `/api/projects/${pid}/run-reports/${old.id}`)).body).toMatchObject({
      id: old.id,
      reviewCycle: null,
    })
    // Missing-run checks read it too, by its write time.
    closedSpan(pid, t.id, 'hunt', 1, 60)
    expect(
      (await needs.changeTicket(t.id, { status: 'review' }, HUMAN, { agent: false })).missingRunReports,
    ).toEqual([])
  })
})

describe('the review flags of a workflow with no review (A12)', () => {
  const toReview = (id: number) => needs.changeTicket(id, { status: 'review' }, HUMAN, { agent: false })
  const drafted = (pid: number, tags: string[]) =>
    features.createTicket(pid, { title: 'draft', status: 'in_progress', complexity: 'high', tags }, HUMAN)

  it('flags nothing for a content-tagged ticket with build spans and no review, and still flags a Standard one', async () => {
    const pid = newProject()
    dbm.db
      .update(dbm.schema.projects)
      .set({ workflowTags: { Brand: 'content' } })
      .where(eq(dbm.schema.projects.id, pid))
      .run()
    const content = drafted(pid, ['brand'])
    const standard = drafted(pid, ['Implementation'])
    for (const t of [content, standard]) {
      closedSpan(pid, t.id, 'build', 1, 600)
      closedSpan(pid, t.id, 'gate', 1, 500)
    }
    expect((await toReview(content.id)).missingReviewPhases).toEqual([])
    expect(missingReviewPhases(content.id)).toEqual([])
    expect((await toReview(standard.id)).missingReviewPhases.map((m: { phase: string }) => m.phase)).toEqual([
      'spec',
      'env',
      'verify',
      'hunt',
      'refute',
    ])
  })
})

describe("a run's facts: the CLI, the model and the effort", () => {
  const KEYS = ['CLAUDE_CONFIG_DIR', 'XDG_DATA_HOME'] as const
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]])) as Record<string, string | undefined>
  let home = ''
  beforeAll(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-run-facts-'))
    process.env.CLAUDE_CONFIG_DIR = path.join(home, 'claude')
    process.env.XDG_DATA_HOME = path.join(home, 'xdg')
  })
  afterAll(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    fs.rmSync(home, { recursive: true, force: true })
  })

  /**
   * A working folder on disk with the workspace row the board keeps for the ticket. The ticket is the builder's, so its
   * own spans (named builder) are the ones whose top-level record is read (see recordRunFacts).
   */
  function workFolder(ticketId: number, name = 'wt') {
    const dir = fs.mkdtempSync(path.join(home, `${name}-`))
    dbm.db.insert(dbm.schema.workspaces).values({ ticketId, name, path: dir }).run()
    dbm.db
      .update(dbm.schema.tickets)
      .set({ assignee: 'builder' })
      .where(eq(dbm.schema.tickets.id, ticketId))
      .run()
    return dir
  }
  /** Claude Code's record folder for a working folder: its resolved path with each non-alphanumeric character as `-`. */
  const claudeDirOf = (folder: string) =>
    path.join(home, 'claude', 'projects', path.resolve(folder).replace(/[^A-Za-z0-9]/g, '-'))
  const now = () => new Date().toISOString()
  /** An assistant line of a Claude Code record, the way the CLI writes it. */
  const assistant = (folder: string, model: string, sidechain = false) => ({
    type: 'assistant',
    isSidechain: sidechain,
    cwd: folder,
    sessionId: 'session',
    timestamp: now(),
    message: { model, role: 'assistant' },
  })
  function writeFile(file: string, lines: unknown[]) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  }
  const sessionFile = (folder: string) => path.join(claudeDirOf(folder), `${randomUUID()}.jsonl`)
  const eventOf = (id: number) =>
    dbm.db.select().from(dbm.schema.ticketEvents).where(eq(dbm.schema.ticketEvents.id, id)).get()!

  const report = (pid: number, ticketId: number, agent: string, runId: number, round?: number) =>
    tool('write_run_report', {
      projectId: pid,
      ticketId,
      agent,
      runId,
      ...(round === undefined ? {} : { round }),
      sections: { brief: 'Run.' },
    })

  it('refuses a model that is not a CLI model id, a CLI it does not name and an effort outside its list', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const base = { projectId: pid, ticketId: t.id, phase: 'build', agent: 'builder' }
    expect(await tool('start_span', { ...base, model: 'opus; rm -rf' })).toEqual({
      error: expect.stringMatching(/model must be a CLI model id/),
    })
    expect(await tool('start_span', { ...base, cli: 'gemini' })).toEqual({
      error: expect.stringMatching(/cli must be one of: claude, codex, opencode/),
    })
    expect(await tool('start_span', { ...base, effort: 'max' })).toEqual({
      error: expect.stringMatching(/effort must be one of: low, medium, high/),
    })
    // Every CLI's model id, and the aliases, are accepted as sent.
    for (const model of [
      'opus',
      'claude-haiku-5-5',
      'gpt-5-codex',
      'anthropic/claude-haiku-5-5',
      'deepseek-v4.1-flash',
    ]) {
      expect(await tool('start_span', { ...base, model }), model).toMatchObject({
        spanId: expect.any(Number),
      })
    }
  })

  it('a launcher beat carries the facts to the agent’s next run, and fills its open run only where it has none', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    // The launcher starts the agent: its beat says what it was started with.
    await tool('heartbeat', {
      projectId: pid,
      ticketId: t.id,
      agent: 'builder',
      model: 'claude-haiku-5-5',
      effort: 'high',
      cli: 'claude',
    })
    // The agent's span names no facts: it takes the launcher's, each marked as requested.
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
    })
    expect(eventOf(span.spanId)).toMatchObject({
      model: 'claude-haiku-5-5',
      modelSource: 'requested',
      effort: 'high',
      effortSource: 'requested',
      cli: 'claude',
      cliSource: 'requested',
    })
    // A span the agent sent a model for keeps it: a later beat does not overwrite it.
    const sent = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'review',
      round: 1,
      agent: 'builder',
      model: 'sonnet',
    })
    await tool('heartbeat', { projectId: pid, ticketId: t.id, agent: 'builder', model: 'opus' })
    expect(eventOf(sent.spanId)).toMatchObject({ model: 'sonnet', modelSource: 'requested' })
    // A launcher that beats after an open span began fills the facts it has: the empty ones only.
    const late = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'verify',
      agent: 'verifier',
    })
    await tool('heartbeat', {
      projectId: pid,
      ticketId: t.id,
      agent: 'verifier',
      cli: 'codex',
      effort: 'low',
    })
    expect(eventOf(late.spanId)).toMatchObject({
      cli: 'codex',
      cliSource: 'requested',
      effort: 'low',
      model: '',
    })
  })

  it('a helper’s run never takes the briefing agent’s facts: its own as sent, else unknown', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    await tool('heartbeat', {
      projectId: pid,
      ticketId: t.id,
      agent: 'builder',
      model: 'claude-opus-5-5',
      cli: 'claude',
    })
    const brief = await tool('handoff', { projectId: pid, ticketId: t.id, from: 'builder', to: 'hunt' })
    const helper = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'review',
      round: 1,
      agent: 'hunt',
      runId: brief.runId,
    })
    expect(eventOf(helper.spanId)).toMatchObject({ model: '', modelSource: '', cli: '', cliSource: '' })
    const r = await report(pid, t.id, 'hunt', brief.runId, 1)
    expect(r).toMatchObject({ model: '', modelSource: '', cli: '', cliSource: '' })
    // A helper briefed with its own model reads that model, as requested.
    const other = await tool('handoff', {
      projectId: pid,
      ticketId: t.id,
      from: 'builder',
      to: 'refute',
      model: 'haiku',
    })
    const helperSpan = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'review',
      round: 1,
      agent: 'refute',
      runId: other.runId,
    })
    expect(eventOf(helperSpan.spanId)).toMatchObject({ model: '', modelSource: '' })
    expect(await report(pid, t.id, 'refute', other.runId, 1)).toMatchObject({
      model: 'haiku',
      modelSource: 'requested',
    })
  })

  it('a report keeps the run’s facts, never the model its body names, and a bare run reads unknown', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
      model: 'opus',
    })
    const r = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'builder',
      runId: span.runId,
      model: 'haiku',
      effort: 'low',
      cli: 'codex',
      sections: { brief: 'Run.' },
    })
    expect(r).toMatchObject({ model: 'opus', modelSource: 'requested', effort: '', cli: '', cliSource: '' })
    const bare = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'builder',
      model: 'opus',
      sections: { brief: 'Run.' },
    })
    expect(bare).toMatchObject({ model: '', modelSource: '', effort: '', cli: '', cliSource: '' })
  })

  it('reads the model and the CLI from the Claude Code record of the ticket agent’s own run, beating what was requested', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const folder = workFolder(t.id, 'own')
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
      model: 'opus',
      effort: 'high',
      cli: 'claude',
    })
    writeFile(sessionFile(folder), [assistant(folder, 'claude-haiku-5-5')])
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: span.spanId, agent: 'builder' })
    expect(await report(pid, t.id, 'builder', span.runId)).toMatchObject({
      model: 'claude-haiku-5-5',
      modelSource: 'recorded',
      cli: 'claude',
      cliSource: 'recorded',
      effort: 'high',
      effortSource: 'requested',
    })
  })

  it('does not read a record of another working folder', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const mine = workFolder(t.id, 'mine')
    const other = newTicket(pid)
    const elsewhere = workFolder(other.id, 'elsewhere')
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
      model: 'opus',
    })
    writeFile(sessionFile(elsewhere), [assistant(elsewhere, 'claude-haiku-5-5')])
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: span.spanId, agent: 'builder' })
    expect(mine).toBeTruthy()
    expect(await report(pid, t.id, 'builder', span.runId)).toMatchObject({
      model: 'opus',
      modelSource: 'requested',
    })
  })

  it('a helper reads its own sub-agent record, matched by the runId its brief names, never the parent’s', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const folder = workFolder(t.id, 'helper')
    const parent = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
      model: 'opus',
    })
    const sessionId = randomUUID()
    writeFile(path.join(claudeDirOf(folder), `${sessionId}.jsonl`), [assistant(folder, 'claude-opus-5-5')])
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: parent.spanId, agent: 'builder' })
    const brief = await tool('handoff', {
      projectId: pid,
      ticketId: t.id,
      from: 'builder',
      to: 'hunt',
      model: 'haiku',
    })
    const helper = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'review',
      round: 1,
      agent: 'hunt',
      runId: brief.runId,
    })
    // The sub-agent's transcript: its brief names the runId, and its own lines name the model it ran on.
    const user = {
      type: 'user',
      isSidechain: true,
      cwd: folder,
      sessionId,
      message: { role: 'user', content: `Hunt the change. runId: ${brief.runId}` },
    }
    writeFile(path.join(claudeDirOf(folder), sessionId, 'subagents', 'agent-h1.jsonl'), [
      user,
      assistant(folder, 'claude-sonnet-5-5', true),
      assistant(folder, 'claude-sonnet-5-5', true),
    ])
    // Another helper's transcript, whose brief names another runId, is not this helper's.
    writeFile(path.join(claudeDirOf(folder), sessionId, 'subagents', 'agent-h2.jsonl'), [
      { ...user, message: { role: 'user', content: 'Hunt another change. runId: 9999999' } },
      assistant(folder, 'claude-opus-5-5', true),
    ])
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: helper.spanId, agent: 'hunt' })
    expect(await report(pid, t.id, 'hunt', brief.runId, 1)).toMatchObject({
      model: 'claude-sonnet-5-5',
      modelSource: 'recorded',
      cli: 'claude',
      cliSource: 'recorded',
    })
    // The parent's own run keeps its own record.
    expect(await report(pid, t.id, 'builder', parent.runId)).toMatchObject({
      model: 'claude-opus-5-5',
      modelSource: 'recorded',
    })
  })

  it('a helper whose record cannot be matched reads its own requested value, or unknown, never the parent’s recorded one', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const folder = workFolder(t.id, 'unmatched')
    const parent = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
      model: 'opus',
    })
    writeFile(sessionFile(folder), [assistant(folder, 'claude-opus-5-5')])
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: parent.spanId, agent: 'builder' })
    const bare = await tool('handoff', { projectId: pid, ticketId: t.id, from: 'builder', to: 'hunt' })
    await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'review',
      round: 1,
      agent: 'hunt',
      runId: bare.runId,
    })
    expect(await report(pid, t.id, 'hunt', bare.runId, 1)).toMatchObject({ model: '', modelSource: '' })
  })

  it('a record of another CLI than the one the run was asked to run in is not this run’s', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const folder = workFolder(t.id, 'other-cli')
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
      model: 'gpt-5-codex',
      cli: 'codex',
    })
    // A Claude Code session of the same folder ran during the run: it is not the Codex run's record.
    writeFile(sessionFile(folder), [assistant(folder, 'claude-haiku-5-5')])
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: span.spanId, agent: 'builder' })
    expect(await report(pid, t.id, 'builder', span.runId)).toMatchObject({
      model: 'gpt-5-codex',
      modelSource: 'requested',
      cli: 'codex',
      cliSource: 'requested',
    })
  })

  it('a run that asked for no CLI and no model reads no record of its folder: which CLI ran it is unknown', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const folder = workFolder(t.id, 'nothing-asked')
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
    })
    writeFile(sessionFile(folder), [assistant(folder, 'claude-haiku-5-5')])
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: span.spanId, agent: 'builder' })
    expect(await report(pid, t.id, 'builder', span.runId)).toMatchObject({
      model: '',
      modelSource: '',
      cli: '',
      cliSource: '',
    })
  })

  it('two records that name the same model settle the model, and not the CLI', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const folder = workFolder(t.id, 'both-readers')
    // Its own data folder: the store of the other tests is not this one.
    const dataHome = path.join(home, 'xdg-both')
    const before = process.env.XDG_DATA_HOME
    process.env.XDG_DATA_HOME = dataHome
    try {
      const storeDir = path.join(dataHome, 'opencode')
      fs.mkdirSync(storeDir, { recursive: true })
      const store = new Database(path.join(storeDir, 'opencode.db'))
      store.exec(
        fs.readFileSync(path.join(process.cwd(), 'src/server/opencode-2.2.7-session.fixture.sql'), 'utf8'),
      )
      const span = await tool('start_span', {
        projectId: pid,
        ticketId: t.id,
        phase: 'build',
        agent: 'builder',
        model: 'claude-haiku-5-5',
      })
      const at = Date.now()
      store
        .prepare(
          `INSERT INTO session_v2 (id, project_id, slug, directory, version, time_created, time_updated)
           VALUES ('ses_both_readers', 'global', 'both', ?, '2.2.7', ?, ?)`,
        )
        .run(folder, at, at)
      store
        .prepare(
          `INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
           VALUES ('msg_both', 'ses_both_readers', 'assistant', 1, ?, ?, ?)`,
        )
        .run(at, at, JSON.stringify({ model: { id: 'claude-haiku-5-5', providerID: 'anthropic' } }))
      store.close()
      writeFile(sessionFile(folder), [assistant(folder, 'claude-haiku-5-5')])
      await tool('end_span', { projectId: pid, ticketId: t.id, spanId: span.spanId, agent: 'builder' })
      // The model is the same in both records; which CLI ran is not settled, so no CLI is recorded.
      expect(await report(pid, t.id, 'builder', span.runId)).toMatchObject({
        model: 'claude-haiku-5-5',
        modelSource: 'recorded',
        cli: '',
        cliSource: '',
      })
    } finally {
      if (before === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = before
    }
  })

  it('a Codex run reads the model its rollout names, when it asked for Codex', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const folder = workFolder(t.id, 'codex')
    const codexHome = path.join(home, 'codex-home')
    const before = process.env.CODEX_HOME
    process.env.CODEX_HOME = codexHome
    try {
      const span = await tool('start_span', {
        projectId: pid,
        ticketId: t.id,
        phase: 'build',
        agent: 'builder',
        cli: 'codex',
      })
      const day = path.join(codexHome, 'sessions', '2026', '12', '22')
      const id = randomUUID()
      writeFile(path.join(day, `rollout-2026-12-22T10-00-00-${id}.jsonl`), [
        { type: 'session_meta', payload: { cwd: folder } },
        { type: 'turn_context', timestamp: now(), payload: { model: 'gpt-5-codex' } },
      ])
      await tool('end_span', { projectId: pid, ticketId: t.id, spanId: span.spanId, agent: 'builder' })
      expect(await report(pid, t.id, 'builder', span.runId)).toMatchObject({
        model: 'gpt-5-codex',
        modelSource: 'recorded',
        cli: 'codex',
        cliSource: 'recorded',
      })
    } finally {
      if (before === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = before
    }
  })

  it('a report that is refused records nothing: the run keeps the facts it had', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const folder = workFolder(t.id, 'refused')
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
      model: 'opus',
    })
    writeFile(sessionFile(folder), [assistant(folder, 'claude-haiku-5-5')])
    // Another agent's report of this run is refused, and must not record the run's record.
    expect(
      await tool('write_run_report', {
        projectId: pid,
        ticketId: t.id,
        agent: 'hunt',
        runId: span.runId,
        sections: { brief: 'Run.' },
      }),
    ).toMatchObject({
      error: expect.stringMatching(/is a run of builder, not of hunt/),
    })
    expect(eventOf(span.spanId)).toMatchObject({ model: 'opus', modelSource: 'requested' })
  })

  it('a beat never fills a helper’s run, which takes only what its hand-off and its own span gave it', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const brief = await tool('handoff', { projectId: pid, ticketId: t.id, from: 'builder', to: 'hunt' })
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'review',
      round: 1,
      agent: 'hunt',
      runId: brief.runId,
    })
    // The helper's own beat, with facts: a helper's run is not a launched agent's, so the beat leaves it as it is.
    await tool('heartbeat', {
      projectId: pid,
      ticketId: t.id,
      agent: 'hunt',
      model: 'claude-haiku-5-5',
      cli: 'claude',
    })
    expect(eventOf(span.spanId)).toMatchObject({ model: '', modelSource: '', cli: '' })
  })

  it('a launcher beat that fills an open run refreshes the reports already written for it', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
    })
    const early = await report(pid, t.id, 'builder', span.runId)
    expect(early).toMatchObject({ model: '', modelSource: '' })
    // The launcher's beat arrives after the span began: the open run takes its facts, and so do its reports.
    await tool('heartbeat', {
      projectId: pid,
      ticketId: t.id,
      agent: 'builder',
      model: 'claude-haiku-5-5',
      cli: 'claude',
    })
    expect(await tool('get_run_report', { projectId: pid, reportId: early.id })).toMatchObject({
      model: 'claude-haiku-5-5',
      modelSource: 'requested',
      cli: 'claude',
      cliSource: 'requested',
    })
  })

  it('a helper’s report written while its run is open keeps the hand-off’s facts when the span ends', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const brief = await tool('handoff', {
      projectId: pid,
      ticketId: t.id,
      from: 'builder',
      to: 'hunt',
      model: 'haiku',
      cli: 'codex',
    })
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'review',
      round: 1,
      agent: 'hunt',
      runId: brief.runId,
    })
    const early = await report(pid, t.id, 'hunt', brief.runId, 1)
    expect(early).toMatchObject({
      model: 'haiku',
      modelSource: 'requested',
      cli: 'codex',
      cliSource: 'requested',
    })
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: span.spanId, agent: 'hunt' })
    expect(await tool('get_run_report', { projectId: pid, reportId: early.id })).toMatchObject({
      model: 'haiku',
      modelSource: 'requested',
      cli: 'codex',
      cliSource: 'requested',
    })
  })

  it('a report written while its run was open takes the run’s record once the run ends', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const folder = workFolder(t.id, 'open-report')
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
      model: 'haiku',
    })
    // Written while the run is open: no record is there yet, so the report keeps what was requested.
    const early = await report(pid, t.id, 'builder', span.runId)
    expect(early).toMatchObject({ model: 'haiku', modelSource: 'requested' })
    writeFile(sessionFile(folder), [assistant(folder, 'claude-haiku-5-5')])
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: span.spanId, agent: 'builder' })
    expect(await tool('get_run_report', { projectId: pid, reportId: early.id })).toMatchObject({
      model: 'claude-haiku-5-5',
      modelSource: 'recorded',
    })
  })

  it('a record’s model replaces a requested alias of its own model, but not another family’s', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const folder = workFolder(t.id, 'alias')
    const alias = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
      model: 'opus',
    })
    const other = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'verify',
      agent: 'builder',
      model: 'gpt-5-codex',
    })
    writeFile(sessionFile(folder), [assistant(folder, 'claude-opus-5-5')])
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: alias.spanId, agent: 'builder' })
    writeFile(sessionFile(folder), [assistant(folder, 'claude-haiku-5-5')])
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: other.spanId, agent: 'builder' })
    expect(await report(pid, t.id, 'builder', alias.runId)).toMatchObject({
      model: 'claude-opus-5-5',
      modelSource: 'recorded',
    })
    expect(await report(pid, t.id, 'builder', other.runId)).toMatchObject({
      model: 'gpt-5-codex',
      modelSource: 'requested',
    })
  })

  it('a requested model of another tier of the same family gives way to the record, as the CLI ran it', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const folder = workFolder(t.id, 'tier')
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
      model: 'opus',
    })
    writeFile(sessionFile(folder), [assistant(folder, 'claude-haiku-5-5')])
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: span.spanId, agent: 'builder' })
    expect(await report(pid, t.id, 'builder', span.runId)).toMatchObject({
      model: 'claude-haiku-5-5',
      modelSource: 'recorded',
    })
  })

  it('an OpenCode run is not read from a Claude Code record of its folder', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const folder = workFolder(t.id, 'cli-hint')
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
      cli: 'opencode',
    })
    writeFile(sessionFile(folder), [assistant(folder, 'claude-haiku-5-5')])
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: span.spanId, agent: 'builder' })
    expect(await report(pid, t.id, 'builder', span.runId)).toMatchObject({
      model: '',
      cli: 'opencode',
      cliSource: 'requested',
    })
  })

  it('an OpenCode store of another storage version gives no recorded model, and no error', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const folder = workFolder(t.id, 'version')
    // Its own data folder: the store of the other tests is not this one.
    const dataHome = path.join(home, 'xdg-version')
    const before = process.env.XDG_DATA_HOME
    process.env.XDG_DATA_HOME = dataHome
    const storeDir = path.join(dataHome, 'opencode')
    fs.mkdirSync(storeDir, { recursive: true })
    const store = new Database(path.join(storeDir, 'opencode.db'))
    store.exec(
      fs.readFileSync(path.join(process.cwd(), 'src/server/opencode-2.2.7-session.fixture.sql'), 'utf8'),
    )
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
      cli: 'opencode',
      model: 'opus',
    })
    const at = Date.now()
    store
      .prepare(
        `INSERT INTO session_v2 (id, project_id, slug, directory, version, time_created, time_updated) VALUES (?, 'global', 'v', ?, '2.2.8', ?, ?)`,
      )
      .run('ses_version_2_2_8', folder, at, at)
    store
      .prepare(
        `INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES ('msg_v8', 'ses_version_2_2_8', 'assistant', 1, ?, ?, ?)`,
      )
      .run(at, at, JSON.stringify({ model: { id: 'deepseek-v4.1-flash', providerID: 'opencode-go' } }))
    store.close()
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: span.spanId, agent: 'builder' })
    try {
      expect(await report(pid, t.id, 'builder', span.runId)).toMatchObject({
        model: 'opus',
        modelSource: 'requested',
      })
    } finally {
      if (before === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = before
    }
  })

  it('a name never sets the CLI: an agent named for Codex reads unknown until a record or a sent value says so', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'codex-reviewer',
    })
    expect(eventOf(span.spanId)).toMatchObject({ cli: '', cliSource: '' })
  })

  it('reads the model from the OpenCode store of the ticket agent’s own run', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const folder = workFolder(t.id, 'opencode')
    const storeDir = path.join(home, 'xdg', 'opencode')
    fs.mkdirSync(storeDir, { recursive: true })
    const store = new Database(path.join(storeDir, 'opencode.db'))
    // The 2.2.7 store as the reader knows it: its own fixture's tables, one session in the folder, one assistant reply.
    store.exec(
      fs.readFileSync(path.join(process.cwd(), 'src/server/opencode-2.2.7-session.fixture.sql'), 'utf8'),
    )
    const sessionId = 'ses_worktree_run'
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
      cli: 'opencode',
    })
    const at = Date.now()
    store
      .prepare(
        `INSERT INTO session_v2 (id, project_id, slug, directory, version, time_created, time_updated)
         VALUES (?, 'global', 'worktree', ?, '2.2.7', ?, ?)`,
      )
      .run(sessionId, folder, at, at)
    store
      .prepare(
        `INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
         VALUES ('msg_worktree_reply', ?, 'assistant', 1, ?, ?, ?)`,
      )
      .run(
        sessionId,
        at,
        at,
        JSON.stringify({ model: { id: 'deepseek-v4.1-flash', providerID: 'opencode-go' } }),
      )
    store.close()
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: span.spanId, agent: 'builder' })
    expect(await report(pid, t.id, 'builder', span.runId)).toMatchObject({
      model: 'opencode-go/deepseek-v4.1-flash',
      modelSource: 'recorded',
      cli: 'opencode',
      cliSource: 'recorded',
    })
  })

  it.each(['claude', 'codex', 'opencode'] as const)(
    '%s runs read back their CLI, model and effort on the report',
    async (cli) => {
      const pid = newProject()
      const t = newTicket(pid)
      const span = await tool('start_span', {
        projectId: pid,
        ticketId: t.id,
        phase: 'build',
        agent: 'builder',
        cli,
        model: 'gpt-5-codex',
        effort: 'medium',
      })
      expect(await report(pid, t.id, 'builder', span.runId)).toMatchObject({
        cli,
        cliSource: 'requested',
        model: 'gpt-5-codex',
        modelSource: 'requested',
        effort: 'medium',
        effortSource: 'requested',
      })
    },
  )

  it('an agent’s span other than the ticket agent’s own never takes the top-level record of the folder', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const folder = workFolder(t.id, 'sub')
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'orch/builder-1',
      model: 'opus',
    })
    writeFile(sessionFile(folder), [assistant(folder, 'claude-haiku-5-5')])
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: span.spanId, agent: 'orch/builder-1' })
    expect(await report(pid, t.id, 'builder', span.runId)).toMatchObject({
      model: 'opus',
      modelSource: 'requested',
    })
  })

  it('two records that name different models for one run settle neither: the run keeps what was requested', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const folder = workFolder(t.id, 'two')
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
      model: 'opus',
    })
    writeFile(sessionFile(folder), [assistant(folder, 'claude-haiku-5-5')])
    writeFile(sessionFile(folder), [assistant(folder, 'claude-sonnet-5-5')])
    await tool('end_span', { projectId: pid, ticketId: t.id, spanId: span.spanId, agent: 'builder' })
    expect(await report(pid, t.id, 'builder', span.runId)).toMatchObject({
      model: 'opus',
      modelSource: 'requested',
    })
  })

  it('an empty fact is no value, as a field left out: a beat or a span with empty fields is accepted', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    expect(
      await tool('heartbeat', {
        projectId: pid,
        ticketId: t.id,
        agent: 'builder',
        model: '',
        effort: '',
        cli: '',
      }),
    ).toMatchObject({ at: expect.any(String) })
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
      model: '',
      cli: '',
    })
    expect(eventOf(span.spanId)).toMatchObject({ model: '', modelSource: '', cli: '', cliSource: '' })
  })

  it('a later beat that names only some facts keeps the earlier ones, each from the newest beat that named it', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    await tool('heartbeat', {
      projectId: pid,
      ticketId: t.id,
      agent: 'builder',
      model: 'claude-haiku-5-5',
      effort: 'high',
    })
    await tool('heartbeat', { projectId: pid, ticketId: t.id, agent: 'builder', cli: 'codex' })
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
    })
    expect(eventOf(span.spanId)).toMatchObject({
      model: 'claude-haiku-5-5',
      effort: 'high',
      cli: 'codex',
      cliSource: 'requested',
    })
  })

  it('a launcher’s facts reach only the runs of its own lease: an older beat is a run that has ended', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    await tool('heartbeat', {
      projectId: pid,
      ticketId: t.id,
      agent: 'builder',
      model: 'claude-haiku-5-5',
      cli: 'claude',
    })
    // The beat is older than the lease: the run it was sent for has ended.
    const beat = dbm.db
      .select({ id: dbm.schema.ticketEvents.id })
      .from(dbm.schema.ticketEvents)
      .where(and(eq(dbm.schema.ticketEvents.ticketId, t.id), eq(dbm.schema.ticketEvents.kind, 'heartbeat')))
      .get()!
    dbm.db
      .update(dbm.schema.ticketEvents)
      .set({ at: new Date(Date.now() - 60 * MIN).toISOString() })
      .where(eq(dbm.schema.ticketEvents.id, beat.id))
      .run()
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
    })
    expect(eventOf(span.spanId)).toMatchObject({ model: '', cli: '' })
  })

  it('a report read back names a stored legacy fact as requested, and an unknown one as unknown', async () => {
    const pid = newProject()
    const t = newTicket(pid)
    const span = await tool('start_span', {
      projectId: pid,
      ticketId: t.id,
      phase: 'build',
      agent: 'builder',
      model: 'opus',
    })
    const written = await tool('write_run_report', {
      projectId: pid,
      ticketId: t.id,
      agent: 'builder',
      runId: span.runId,
      sections: { brief: 'Run.' },
    })
    // A row written before the sources were kept: the value with no source.
    dbm.db
      .update(dbm.schema.runReports)
      .set({ modelSource: '', effortSource: '', cliSource: '' })
      .where(eq(dbm.schema.runReports.id, written.id))
      .run()
    expect(await tool('get_run_report', { projectId: pid, reportId: written.id })).toMatchObject({
      model: 'opus',
      modelSource: 'requested',
      effortSource: '',
      cliSource: '',
    })
  })
})
