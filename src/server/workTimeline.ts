import { and, desc, eq, getTableColumns, gte, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import { z } from 'zod'

import { db, schema } from '#/db'
import {
  type AgentEventKind,
  type BoardEventKind,
  KNOWN_PHASES,
  LEASE_TTL_MINUTES,
  type StageHow,
  WAIT_REASONS,
  type WaitReason,
} from '#/lib/constants'
import {
  MODEL_ID_PATTERN,
  MODEL_ID_RULE,
  RUN_CLIS,
  type RunFacts,
  runFactsOf,
  sameFamily,
} from '#/lib/runFacts'
import { RUN_REPORT_AGENTS, RUN_REPORT_EFFORTS, runKindOf, runNameSegment } from '#/lib/runReports'
import { nextTask } from '#/lib/tasks'
import {
  buildTimeline,
  sumTotals,
  type TimelinePost,
  type WorkTimeline,
  type WorkTotals,
} from '#/lib/workTimeline'
import { listActors } from './actors'
import { listAgents } from './projectAgents'
import { guardBuild } from './decisionCharts'
import { recordedRun } from './runRecord'
import { HttpError, notFound } from './http'
import { kindOf, listStages, type Stage } from './stages'
import { slices } from './turns'
import { escapeMarkdown } from '#/lib/markdownPlain'

/**
 * A ticket's work timeline: what its agents record as they work it (a span of a phase, a hand-off to
 * another agent, a wait and why, a heartbeat; MCP tools and `POST /api/projects/:id/tickets/:ticketId/events`)
 * and what the board sees itself (`noteBoardEvent`: a push to its branch, its PR set or merged, its
 * preview's state, a move between stages). From these come the stalled flag and the working / waiting /
 * blocked-on-human totals (src/lib/workTimeline.ts), worked out when they are read.
 *
 * Writes are quiet: no activity row and no `updatedAt` bump, so heartbeats neither flood the Daily view
 * nor reorder the board. Every event takes the server's time.
 */

export type TicketEvent = schema.TicketEvent

/** Who did the work and what about it; `agent` defaults to the caller. */
export type EventBase = { agent?: string; note?: string }

/** The ticket an event is for, checked against the project the caller named. */
function scopedTicket(projectId: number, ticketId: number) {
  const project = db.select().from(schema.projects).where(eq(schema.projects.id, projectId)).get()
  if (!project) throw notFound('project')
  const t = db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId)).get()
  if (!t) throw notFound('ticket')
  if (t.projectId !== projectId) throw new HttpError(403, `#${ticketId} is not a ticket of this project`)
  if (t.archivedAt) throw new HttpError(409, `#${ticketId} is archived`)
  return t
}

const clean = (s: string | undefined) => s?.trim() ?? ''

function insert(
  t: Pick<schema.Ticket, 'id' | 'projectId'>,
  actor: string,
  values: Omit<typeof schema.ticketEvents.$inferInsert, 'ticketId' | 'projectId' | 'by' | 'agent'> & {
    agent?: string
  },
) {
  return db
    .insert(schema.ticketEvents)
    .values({
      ...values,
      agent: clean(values.agent) || actor,
      ticketId: t.id,
      projectId: t.projectId,
      by: actor,
    })
    .returning()
    .get()
}

/** A known phase in its stored casing (`Build` is `build`); any other phase as given, trimmed. */
function phaseName(phase: string) {
  const p = phase.trim()
  return (KNOWN_PHASES as readonly string[]).includes(p.toLowerCase()) ? p.toLowerCase() : p
}

/** The model, effort and CLI a run is set to on its span start, hand-off or heartbeat (left out: none given). */
type RunSettings = { model?: string; effort?: string; cli?: string }

/** The facts the caller sent, each as requested: a launcher or the agent said so when it started the run. */
function factsOf(values: { model: string; effort: string; cli: string }): RunFacts {
  return {
    model: values.model,
    modelSource: values.model ? 'requested' : '',
    effort: values.effort,
    effortSource: values.effort ? 'requested' : '',
    cli: values.cli,
    cliSource: values.cli ? 'requested' : '',
  }
}

/**
 * The facts a launcher gave the agent on its beats: each fact is the newest beat's that named it. Only the beats within
 * the lease count: a launcher beats while the run it started is going, so a beat older than the lease belongs to a run
 * that has ended, and a later run started by hand does not inherit its facts. The beats' `agent` is the name the beat
 * was sent under, so a helper's beat never reaches the ticket agent's runs and the reverse.
 */
function launcherFacts(
  ticketId: number,
  agent: string,
  now: Date = new Date(),
): { model: string; effort: string; cli: string } {
  const since = new Date(now.getTime() - LEASE_TTL_MINUTES * 60_000).toISOString()
  const beats = db
    .select({
      model: schema.ticketEvents.model,
      effort: schema.ticketEvents.effort,
      cli: schema.ticketEvents.cli,
    })
    .from(schema.ticketEvents)
    .where(
      and(
        eq(schema.ticketEvents.ticketId, ticketId),
        eq(schema.ticketEvents.kind, 'heartbeat'),
        eq(schema.ticketEvents.agent, agent),
        gte(schema.ticketEvents.at, since),
        or(
          ne(schema.ticketEvents.model, ''),
          ne(schema.ticketEvents.effort, ''),
          ne(schema.ticketEvents.cli, ''),
        ),
      ),
    )
    .orderBy(desc(schema.ticketEvents.id))
    .all()
  const newest = (fact: 'model' | 'effort' | 'cli') => beats.find((b) => b[fact])?.[fact] ?? ''
  return { model: newest('model'), effort: newest('effort'), cli: newest('cli') }
}

/**
 * The facts a new run starts with: what the caller sent. An agent's own run (not briefed by a hand-off) also takes,
 * for each fact the caller left out, what its launcher gave on its heartbeats: the launcher knows the model and the
 * CLI it started the agent with, the agent does not. A hand-off's run (a helper) never does: its facts are its own.
 */
function runFactsFor(ticketId: number, agent: string, input: RunSettings, ownRun: boolean): RunFacts {
  const launch = ownRun ? launcherFacts(ticketId, agent) : { model: '', effort: '', cli: '' }
  return factsOf({
    model: input.model || launch.model,
    effort: input.effort || launch.effort,
    cli: input.cli || launch.cli,
  })
}

/**
 * A launcher's heartbeat that carries facts fills the agent's open run where that run has none of them (a run's own
 * facts, sent or recorded, are never overwritten). The run is the agent's newest span start still open.
 */
function fillOpenRun(ticketId: number, agent: string, facts: RunFacts) {
  const starts = db
    .select()
    .from(schema.ticketEvents)
    .where(
      and(
        eq(schema.ticketEvents.ticketId, ticketId),
        eq(schema.ticketEvents.kind, 'span_start'),
        eq(schema.ticketEvents.agent, agent),
      ),
    )
    .orderBy(desc(schema.ticketEvents.id))
    .limit(10)
    .all()
  // Only a span of the run the beat belongs to: an open span started before the lease is one the agent never ended.
  const since = new Date(Date.now() - LEASE_TTL_MINUTES * 60_000).toISOString()
  const open = starts.find(
    (s) =>
      // A hand-off's run is a helper's: a beat of the briefing agent (which names it when no agent is given) never fills it.
      s.refId === null &&
      s.at >= since &&
      !db
        .select({ id: schema.ticketEvents.id })
        .from(schema.ticketEvents)
        .where(and(eq(schema.ticketEvents.kind, 'span_end'), eq(schema.ticketEvents.refId, s.id)))
        .get(),
  )
  if (!open) return
  const set: Partial<typeof schema.ticketEvents.$inferInsert> = {}
  if (!open.model && facts.model) Object.assign(set, { model: facts.model, modelSource: 'requested' })
  if (!open.effort && facts.effort) Object.assign(set, { effort: facts.effort, effortSource: 'requested' })
  if (!open.cli && facts.cli) Object.assign(set, { cli: facts.cli, cliSource: 'requested' })
  if (Object.keys(set).length > 0) {
    db.update(schema.ticketEvents).set(set).where(eq(schema.ticketEvents.id, open.id)).run()
    // The run's reports take the facts it now has, whether or not the run ever ends.
    refreshRunReports(Object.assign(open, set))
  }
}

/** The workspaces' folders of a ticket: the CLI keys its records by the folder a run ran in. */
function workspaceFolders(ticketId: number): string[] {
  return db
    .select({ path: schema.workspaces.path })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.ticketId, ticketId))
    .all()
    .map((w) => w.path)
    .filter((p) => p.trim() !== '')
}

/**
 * Reads a run's model and CLI from the CLI's own session record (runRecord.ts) and stores what it names on the run's
 * start row: a recorded value beats a requested one, and a recorded value is never replaced. `start` is updated in
 * place, so a report written in the same call reads the new values. A helper's run (briefed by a hand-off) is matched
 * by the hand-off's id, which its brief names.
 */
export function recordRunFacts(
  ticket: { id: number; assignee: string },
  start: {
    id: number
    at: string
    refId: number | null
    agent: string
    model: string
    cli: string
    modelSource: string
    cliSource: string
  },
  helper: boolean,
  endAt: string | null,
) {
  if (start.modelSource === 'recorded' && start.cliSource === 'recorded') return
  // An own run (no hand-off) is the ticket agent's: only its own spans are read from the top-level record, so another
  // agent's span in the same folder (a sub-identity's, say) never takes the ticket agent's model.
  if (!helper && start.agent !== ticket.assignee) return
  // Nothing asked for: which CLI ran the run is unknown, and a record of the folder could be another session's. Only a helper's
  // record (matched by the runId its brief names) is read then.
  if (!helper && start.cli === '' && start.model === '') return
  const folders = workspaceFolders(ticket.id)
  if (folders.length === 0) return
  const run = recordedRun({
    folders,
    cli: start.cli,
    helper,
    runId: helper && start.refId !== null ? start.refId : start.id,
    startMs: Date.parse(start.at),
    endMs: endAt === null ? null : Date.parse(endAt),
    nowMs: Date.now(),
  })
  // A record of another CLI than the one the run was asked to run in is not this run's (a session of another CLI in the
  // same folder): the requested CLI stands, and the model is not taken from that record either.
  if (!run || (start.cli !== '' && run.cli !== '' && start.cli !== run.cli)) return
  // With no CLI asked for, the record's model must be of the family the run asked for (an alias of the same family counts):
  // a model of another family is another run's record in the folder, not this run's, and the requested model stands.
  if (start.cli === '' && start.model !== '' && !sameFamily(start.model, run.model)) return
  const set: Partial<typeof schema.ticketEvents.$inferInsert> = {}
  if (start.modelSource !== 'recorded') Object.assign(set, { model: run.model, modelSource: 'recorded' })
  if (start.cliSource !== 'recorded' && run.cli !== '')
    Object.assign(set, { cli: run.cli, cliSource: 'recorded' })
  // Nothing new (the model was recorded already, and no CLI is named): an update with no values is refused by the database.
  if (Object.keys(set).length === 0) return
  db.update(schema.ticketEvents).set(set).where(eq(schema.ticketEvents.id, start.id)).run()
  Object.assign(start, set)
}

export function startSpan(
  projectId: number,
  ticketId: number,
  input: EventBase & { phase: string; round?: number | null; runId?: number } & RunSettings,
  actor: string,
) {
  const t = scopedTicket(projectId, ticketId)
  const phase = phaseName(input.phase)
  if (!phase) throw new HttpError(400, 'phase is required')
  guardBuild(t.id, { phase })
  const agent = clean(input.agent)
  // A span started with a hand-off's runId is that hand-off's run: one span per hand-off, the hand-off's id as its key.
  if (input.runId !== undefined) {
    const briefing = db
      .select({ id: schema.ticketEvents.id, toAgent: schema.ticketEvents.toAgent })
      .from(schema.ticketEvents)
      .where(
        and(
          eq(schema.ticketEvents.id, input.runId),
          eq(schema.ticketEvents.ticketId, t.id),
          eq(schema.ticketEvents.kind, 'handoff'),
        ),
      )
      .get()
    if (!briefing)
      throw new HttpError(
        400,
        `runId ${input.runId} is not a hand-off of #${ticketId}: give the runId a hand-off answered`,
      )
    // The run is the hand-off's agent: a span whose agent (the caller when none is given) is of another kind is refused.
    const known = new Set<string>([
      ...RUN_REPORT_AGENTS,
      ...listAgents(projectId).map((a) => a.name.toLowerCase()),
    ])
    const subject = briefing.toAgent
    const spanAgent = agent || actor
    if (
      (runKindOf(spanAgent, known) ?? runNameSegment(spanAgent)) !==
      (runKindOf(subject, known) ?? runNameSegment(subject))
    )
      throw new HttpError(400, `runId ${input.runId} is a run of ${subject}, not of ${spanAgent}`)
    const taken = db
      .select({ id: schema.ticketEvents.id })
      .from(schema.ticketEvents)
      .where(and(eq(schema.ticketEvents.kind, 'span_start'), eq(schema.ticketEvents.refId, briefing.id)))
      .get()
    if (taken)
      throw new HttpError(409, `hand-off ${input.runId} on #${ticketId} already has span ${taken.id}`)
  }
  const facts = runFactsFor(t.id, agent || actor, input, input.runId === undefined)
  const event = insert(t, actor, {
    kind: 'span_start',
    agent,
    phase,
    round: input.round ?? null,
    note: clean(input.note),
    ...facts,
    refId: input.runId ?? null,
  })
  // The run's id is the span start's, or the hand-off's it was started with: a run report names it.
  return { spanId: event.id, runId: input.runId ?? event.id, at: event.at, event }
}

/**
 * The start an end closes: `id` when given (it must be one of this ticket's and still open), else the
 * latest open start of `kind` on the ticket by that agent (of that phase, for a span).
 */
function openStart(
  ticketId: number,
  kind: 'span_start' | 'wait_start',
  opts: { id?: number; agent: string; phase?: string },
) {
  const what = kind === 'span_start' ? 'span' : 'wait'
  const endKind = kind === 'span_start' ? 'span_end' : 'wait_end'
  const ended = (id: number) =>
    !!db
      .select({ id: schema.ticketEvents.id })
      .from(schema.ticketEvents)
      .where(
        and(
          eq(schema.ticketEvents.ticketId, ticketId),
          eq(schema.ticketEvents.kind, endKind),
          eq(schema.ticketEvents.refId, id),
        ),
      )
      .get()
  if (opts.id !== undefined) {
    const start = db
      .select()
      .from(schema.ticketEvents)
      .where(
        and(
          eq(schema.ticketEvents.id, opts.id),
          eq(schema.ticketEvents.ticketId, ticketId),
          eq(schema.ticketEvents.kind, kind),
        ),
      )
      .get()
    if (!start) throw new HttpError(409, `no open ${what} ${opts.id} on #${ticketId}`)
    if (ended(start.id)) throw new HttpError(409, `${what} ${opts.id} on #${ticketId} has already ended`)
    return start
  }
  const phase = opts.phase ? phaseName(opts.phase) : ''
  const candidates = db
    .select()
    .from(schema.ticketEvents)
    .where(
      and(
        eq(schema.ticketEvents.ticketId, ticketId),
        eq(schema.ticketEvents.kind, kind),
        eq(schema.ticketEvents.agent, opts.agent),
        phase ? eq(schema.ticketEvents.phase, phase) : undefined,
      ),
    )
    .orderBy(desc(schema.ticketEvents.at), desc(schema.ticketEvents.id))
    .all()
  const open = candidates.find((c) => !ended(c.id))
  if (!open)
    throw new HttpError(
      409,
      `no open ${what} on #${ticketId} by ${opts.agent}${phase ? ` of phase ${phase}` : ''}`,
    )
  return open
}

const duration = (start: TicketEvent, end: TicketEvent) => ({
  start: start.at,
  end: end.at,
  durationMs: Math.max(0, Date.parse(end.at) - Date.parse(start.at)),
})

/**
 * A run report written while its span was open stored no end. When the span ends, its run's reports that have no
 * end take the span's end and measured duration, so the report reads the run as it ended. Reports that already
 * have an end are left as they are.
 */
function endRunReports(start: TicketEvent, endAt: string) {
  // The run's key: the hand-off's id when the span was started with one (its refId), else the span's own.
  const runRef = start.refId ?? start.id
  const open = db
    .select({ id: schema.runReports.id, startedAt: schema.runReports.startedAt })
    .from(schema.runReports)
    .where(and(eq(schema.runReports.runRef, runRef), isNull(schema.runReports.endedAt)))
    .all()
  for (const r of open)
    db.update(schema.runReports)
      .set({
        endedAt: endAt,
        durationMs: Math.max(0, Date.parse(endAt) - Date.parse(r.startedAt ?? endAt)),
        durationSource: 'measured',
      })
      .where(eq(schema.runReports.id, r.id))
      .run()
}

/**
 * A run's reports take the run's facts as they stand: a report written while the run was still open keeps what the run
 * had then, so when the run's record is read at its end, its reports take the record's facts too.
 */
function refreshRunReports(start: schema.TicketEvent) {
  // The run's facts as its reports read them: the span's own, else its hand-off's (the same order as the reports).
  const handoff =
    start.refId === null
      ? undefined
      : db.select().from(schema.ticketEvents).where(eq(schema.ticketEvents.id, start.refId)).get()
  const facts = runFactsOf(start, handoff)
  db.update(schema.runReports)
    .set({
      model: facts.model,
      modelSource: facts.modelSource,
      effort: facts.effort,
      effortSource: facts.effortSource,
      cli: facts.cli,
      cliSource: facts.cliSource,
    })
    .where(eq(schema.runReports.runRef, start.refId ?? start.id))
    .run()
}

export function endSpan(
  projectId: number,
  ticketId: number,
  input: EventBase & { spanId?: number; phase?: string },
  actor: string,
) {
  const t = scopedTicket(projectId, ticketId)
  const agent = clean(input.agent) || actor
  const start = openStart(t.id, 'span_start', { id: input.spanId, agent, phase: input.phase })
  const event = insert(t, actor, {
    kind: 'span_end',
    agent,
    phase: start.phase,
    round: start.round,
    refId: start.id,
    note: clean(input.note),
  })
  endRunReports(start, event.at)
  // A span started with a hand-off is a helper's run; an own run is the agent's (its record is the agent's session).
  recordRunFacts(t, start, start.refId !== null, event.at)
  refreshRunReports(start)
  return { event, span: { id: start.id, phase: start.phase, round: start.round, ...duration(start, event) } }
}

export function handoff(
  projectId: number,
  ticketId: number,
  input: EventBase & { from?: string; to: string } & RunSettings,
  actor: string,
) {
  const t = scopedTicket(projectId, ticketId)
  const agent = clean(input.agent) || actor
  const to = clean(input.to)
  if (!to) throw new HttpError(400, 'to is required: the agent the work goes to')
  guardBuild(t.id, { to })
  // The helper's run: its own facts as sent, never the briefing agent's (the launcher's facts are its own agent's).
  const facts = runFactsFor(t.id, to, input, false)
  const event = insert(t, actor, {
    kind: 'handoff',
    agent,
    fromAgent: clean(input.from) || agent,
    toAgent: to,
    note: clean(input.note),
    ...facts,
  })
  // The run a report of `to` names: the board measured its start at `at`.
  return { event, runId: event.id, at: event.at }
}

/**
 * A wait on the ticket. `on` names the agent the work was handed to (a delegated wait: the time counts as
 * working); left out, the wait reads as it always did.
 */
export function startWait(
  projectId: number,
  ticketId: number,
  input: EventBase & { reason: WaitReason; on?: string },
  actor: string,
) {
  const t = scopedTicket(projectId, ticketId)
  const event = insert(t, actor, {
    kind: 'wait_start',
    agent: input.agent,
    reason: input.reason,
    on: clean(input.on) || null,
    note: clean(input.note),
  })
  return { waitId: event.id, event }
}

export function endWait(
  projectId: number,
  ticketId: number,
  input: EventBase & { waitId?: number },
  actor: string,
) {
  const t = scopedTicket(projectId, ticketId)
  const agent = clean(input.agent) || actor
  const start = openStart(t.id, 'wait_start', { id: input.waitId, agent })
  const event = insert(t, actor, {
    kind: 'wait_end',
    agent,
    reason: start.reason,
    refId: start.id,
    note: clean(input.note),
  })
  return { event, wait: { id: start.id, reason: start.reason, ...duration(start, event) } }
}

export function heartbeat(
  projectId: number,
  ticketId: number,
  input: EventBase & RunSettings,
  actor: string,
) {
  const t = scopedTicket(projectId, ticketId)
  // A beat that carries facts is a launcher's word for the agent's runs: it is kept on the beat and fills the agent's
  // open run where that run has none (see fillOpenRun). A beat without facts is a plain heartbeat, as before.
  const facts = factsOf({ model: input.model ?? '', effort: input.effort ?? '', cli: input.cli ?? '' })
  const event = insert(t, actor, { kind: 'heartbeat', agent: input.agent, note: clean(input.note), ...facts })
  if (facts.model || facts.effort || facts.cli) fillOpenRun(t.id, clean(input.agent) || actor, facts)
  const lastSignalAt = [t.createdAt, t.startedAt, event.at]
    .filter((x): x is string => !!x)
    .reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a))
  const leaseUntil = new Date(Date.parse(event.at) + LEASE_TTL_MINUTES * 60_000).toISOString()
  return { at: event.at, lastSignalAt, leaseUntil }
}

// --- what the board sees itself ---

/**
 * Record an event the board saw on a ticket (agent and by `board`), and answer it. It never fails its
 * caller: a push, a merge or a stage move goes through whether or not its event could be written (then
 * it answers undefined).
 */
/**
 * A board note as it is stored: its plain text cut to 500 characters, then escaped. The cut comes first, so it never
 * splits an escape sequence (a backslash left at the end of a note).
 */
export const boardNote = (plain: string): string => escapeMarkdown(plain.slice(0, 500))

export function noteBoardEvent(
  ticketId: number,
  kind: BoardEventKind,
  fields: {
    note?: string
    fromStage?: string
    toStage?: string
    fromKind?: string
    toKind?: string
    movedBy?: string
    how?: StageHow
  } = {},
): TicketEvent | undefined {
  try {
    const t = db
      .select({ id: schema.tickets.id, projectId: schema.tickets.projectId })
      .from(schema.tickets)
      .where(eq(schema.tickets.id, ticketId))
      .get()
    if (!t) return undefined
    return insert(t, 'board', {
      kind,
      note: fields.note ?? '',
      fromStage: fields.fromStage ?? '',
      toStage: fields.toStage ?? '',
      fromKind: fields.fromKind ?? '',
      toKind: fields.toKind ?? '',
      movedBy: fields.movedBy ?? '',
      how: fields.how ?? '',
    })
  } catch (err) {
    console.error(`could not record the ${kind} event of ticket ${ticketId}:`, err)
    return undefined
  }
}

/** Who moved a ticket between stages and how: the human's or an agent's name, or `board` for its own. */
export type StageMover = {
  by: string
  how: StageHow
  /** The kind of the stage it left, for a caller that removes the stage before the move is noted. */
  fromKind?: string
}

/** The board's own move: a decision card, a resume, a PR's own ticket, a superseded PR ticket. */
export const BOARD_MOVE: StageMover = { by: 'board', how: 'board' }

/**
 * A ticket's move between stages (`from` null: it was created), when it moved at all, with who moved it
 * and how. The row stays the board's (`agent` and `by` are `board`), so a move never reads as an agent's
 * word for the lease or the last heard; who moved it is `movedBy`. The stages' kinds are kept with the move
 * too, so it still says what it was after its stage is renamed or deleted. Answers the event, when written.
 */
export function noteStageMove(
  ticketId: number,
  from: string | null,
  to: string,
  mover: StageMover,
): TicketEvent | undefined {
  if (from === to) return undefined
  const t = db
    .select({ projectId: schema.tickets.projectId })
    .from(schema.tickets)
    .where(eq(schema.tickets.id, ticketId))
    .get()
  const stages = t ? listStages(t.projectId) : []
  const kindAt = (key: string | null) => (key ? (stages.find((s) => s.key === key)?.kind ?? '') : '')
  return noteBoardEvent(ticketId, 'stage', {
    fromStage: from ?? '',
    toStage: to,
    fromKind: mover.fromKind ?? kindAt(from),
    toKind: kindAt(to),
    movedBy: mover.by.slice(0, 120),
    how: mover.how,
  })
}

// --- reads ---

type TimelineTicket = Pick<
  schema.Ticket,
  'id' | 'projectId' | 'status' | 'archivedAt' | 'prId' | 'assignee' | 'createdAt' | 'startedAt' | 'parentId'
>

const EVENT_COLUMNS = Object.entries(getTableColumns(schema.ticketEvents))

/**
 * The events of these tickets, every column. A project has tens of thousands, all plain texts and numbers,
 * and mapping them one by one as a select does takes several times as long as reading them.
 */
function eventsOf(ticketIds: number[]): TicketEvent[] {
  const columns = EVENT_COLUMNS.map(([, column]) => sql`${column}`)
  const rows = db.values<unknown[]>(
    sql`select ${sql.join(columns, sql`, `)} from ${schema.ticketEvents} where ${inArray(schema.ticketEvents.ticketId, ticketIds)}`,
  )
  return rows.map((row) => {
    const event: Record<string, unknown> = {}
    for (let i = 0; i < EVENT_COLUMNS.length; i++) event[EVENT_COLUMNS[i]![0]] = row[i]
    return event as TicketEvent
  })
}

/** Adds to a ticket's list in place: copying it for each row costs the square of a long history. */
function add<T>(lists: Map<number, T[]>, ticketId: number, item: T) {
  const own = lists.get(ticketId)
  if (own) own.push(item)
  else lists.set(ticketId, [item])
}

/**
 * Each ticket's timeline, from one read of their events, posts, decisions and tasks; the tickets may be
 * of several projects. An agent's post refreshes the lease a heartbeat does; a human's does not. A
 * pending decision card, or a blocked task that is the step the ticket (or one of its lanes) works next,
 * makes it wait on the human.
 */
export function timelinesFor(
  tickets: TimelineTicket[],
  now: Date = new Date(),
): Map<number, { events: TicketEvent[]; timeline: WorkTimeline }> {
  const ids = tickets.map((t) => t.id)
  const rows = ids.length ? eventsOf(ids) : []
  const byTicket = new Map<number, TicketEvent[]>()
  for (const r of rows) add(byTicket, r.ticketId, r)
  // Posts: an agent's (or the board's own) refresh the lease; a human's do not.
  const humans = new Set(listActors().flatMap((a) => (a.kind === 'human' ? [a.name] : [])))
  const posts = new Map<number, TimelinePost[]>()
  // Every decision card: when it was posted and answered. One still unanswered makes the ticket wait on the human.
  const cards = new Map<number, { at: string; decidedAt: string | null }[]>()
  const postRows = ids.length
    ? db
        .select({
          ticketId: schema.updates.ticketId,
          author: schema.updates.author,
          card: isNotNull(schema.updates.decision).mapWith(Boolean),
          decidedAt: schema.updates.decidedAt,
          firstDecidedAt: schema.updates.firstDecidedAt,
          createdAt: schema.updates.createdAt,
        })
        .from(schema.updates)
        .where(inArray(schema.updates.ticketId, ids))
        .all()
    : []
  for (const p of postRows) {
    add(posts, p.ticketId, { at: p.createdAt, agent: p.author, human: humans.has(p.author) })
    // The card's answer is its first one: a changed answer does not move the time the wait on the human ended.
    if (p.card) add(cards, p.ticketId, { at: p.createdAt, decidedAt: p.firstDecidedAt ?? p.decidedAt })
  }
  const deciding = new Set(
    [...cards].flatMap(([id, list]) => (list.some((c) => c.decidedAt === null) ? [id] : [])),
  )
  const projects = new Map<number, { stages: Stage[]; stallMinutes: number }>()
  const projectOf = (id: number) => {
    let p = projects.get(id)
    if (!p) {
      const row = db
        .select({ stallMinutes: schema.projects.stallMinutes })
        .from(schema.projects)
        .where(eq(schema.projects.id, id))
        .get()
      p = { stages: listStages(id), stallMinutes: row?.stallMinutes ?? 30 }
      projects.set(id, p)
    }
    return p
  }
  // Whether the step a ticket works next is blocked on the human: its own next step's, and a lane's own
  // next step rolled up into its parent, as the card's badge and Needs you count them. A lane reads its
  // own tree alone: its parent's blocked step is not the lane's, so a lane's row and its page agree.
  const lanes = new Map<number, { id: number; status: string; projectId: number }[]>()
  const family = new Set(ids)
  // Every child is registered in its parent's `lanes` once, whether or not the read already loaded it as
  // a row: a lane that is itself a row still rolls its next step up into its parent. The sets only decide
  // what to expand next, never what to register.
  const registered = new Set<number>()
  const expanded = new Set<number>()
  let level = [...ids]
  while (level.length) {
    const parents = level.filter((id) => !expanded.has(id))
    if (!parents.length) break
    for (const id of parents) expanded.add(id)
    const children = db
      .select({
        id: schema.tickets.id,
        parentId: schema.tickets.parentId,
        status: schema.tickets.status,
        projectId: schema.tickets.projectId,
      })
      .from(schema.tickets)
      .where(inArray(schema.tickets.parentId, parents))
      .all()
    level = []
    for (const lane of children) {
      family.add(lane.id)
      if (!registered.has(lane.id)) {
        registered.add(lane.id)
        lanes.set(lane.parentId!, [...(lanes.get(lane.parentId!) ?? []), lane])
      }
      if (!expanded.has(lane.id)) level.push(lane.id)
    }
  }
  const ownTasks = new Map<number, (typeof schema.tasks.$inferSelect)[]>()
  if (family.size)
    for (const task of db
      .select()
      .from(schema.tasks)
      .where(inArray(schema.tasks.ticketId, [...family]))
      .all())
      add(ownTasks, task.ticketId, task)
  const nextBlocked = new Map(
    [...family].map((id) => [id, nextTask(ownTasks.get(id) ?? [])?.blocked === true]),
  )
  // A cancelled or done lane's tasks are out of the work, as they are out of the rolled-up progress.
  const closedLane = (lane: { status: string; projectId: number }) => {
    const kind = kindOf(projectOf(lane.projectId).stages, lane.status)
    return kind === 'cancelled' || kind === 'done'
  }
  const blockedNext = (id: number, seen = new Set<number>()): boolean => {
    if (seen.has(id)) return false
    seen.add(id)
    return (
      nextBlocked.get(id) === true ||
      (lanes.get(id) ?? []).some((lane) => !closedLane(lane) && blockedNext(lane.id, seen))
    )
  }
  // When the blocked step that holds a ticket was tagged: its own, or a lane's blocked step it waits on (the earliest).
  const blockedSince = (id: number, seen = new Set<number>()): string | null => {
    if (seen.has(id)) return null
    seen.add(id)
    const next = nextTask(ownTasks.get(id) ?? [])
    const own = next?.blocked ? next.blockedAt : null
    const lanesTagged = (lanes.get(id) ?? [])
      .filter((lane) => !closedLane(lane) && blockedNext(lane.id))
      .map((lane) => blockedSince(lane.id, seen))
    return [own, ...lanesTagged].filter((x): x is string => !!x).sort()[0] ?? null
  }
  // The latest progress post on a ticket or any of its lanes: what a parent's day-long quiet counts from.
  const progressPosts = family.size
    ? db
        .select({ ticketId: schema.updates.ticketId, createdAt: schema.updates.createdAt })
        .from(schema.updates)
        .where(and(inArray(schema.updates.ticketId, [...family]), eq(schema.updates.progress, true)))
        .all()
    : []
  const progressOf = new Map<number, string>()
  for (const p of progressPosts) {
    const seen = progressOf.get(p.ticketId)
    if (!seen || Date.parse(p.createdAt) > Date.parse(seen)) progressOf.set(p.ticketId, p.createdAt)
  }
  const familyProgress = new Map<number, string | null>()
  const visiting = new Set<number>()
  const progressAt = (id: number): string | null => {
    if (familyProgress.has(id)) return familyProgress.get(id)!
    // A parent cycle in bad data must not hang the read.
    if (visiting.has(id)) return null
    visiting.add(id)
    let at = progressOf.get(id) ?? null
    for (const lane of lanes.get(id) ?? []) {
      const child = progressAt(lane.id)
      if (child && (!at || Date.parse(child) > Date.parse(at))) at = child
    }
    visiting.delete(id)
    familyProgress.set(id, at)
    return at
  }
  return new Map(
    tickets.map((t) => {
      const events = byTicket.get(t.id) ?? []
      const { stages, stallMinutes } = projectOf(t.projectId)
      const timeline = buildTimeline(events, {
        now,
        stages,
        ticket: t,
        stallMinutes,
        posts: posts.get(t.id) ?? [],
        waiting: {
          decision: deciding.has(t.id),
          blockedTask: blockedNext(t.id),
          blockedSince: blockedSince(t.id),
        },
        decisions: cards.get(t.id) ?? [],
        progressAt: progressAt(t.id),
      })
      return [t.id, { events, timeline }] as const
    }),
  )
}

/** How many tickets a slice of `timelinesInSlices` reads. */
const TICKETS = 100

/**
 * `timelinesFor` for a whole project's list, some tickets at a time with the event loop's turn in between:
 * finished tickets are in it too, and all of their history in one go holds the server.
 */
export async function timelinesInSlices(tickets: TimelineTicket[], now: Date = new Date()) {
  const all: ReturnType<typeof timelinesFor> = new Map()
  const pause = slices()
  // A slice reads the stages of each project it has a ticket of: one project's tickets go together.
  const inOrder = [...tickets].sort((a, b) => a.projectId - b.projectId)
  for (let i = 0; i < inOrder.length; i += TICKETS) {
    for (const [id, timeline] of timelinesFor(inOrder.slice(i, i + TICKETS), now)) all.set(id, timeline)
    await pause()
  }
  return all
}

/** One ticket's events, newest first (every kind), and its timeline. */
export function ticketTimeline(ticketId: number, now: Date = new Date()) {
  const t = db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId)).get()
  if (!t) throw notFound('ticket')
  const { events, timeline } = timelinesFor([t], now).get(t.id)!
  const newest = [...events].sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id)
  return { events: newest, timeline }
}

/** What `get_ticket` carries: the totals, the state, who was last heard from, and the open spans and waits. */
export function workOf(timeline: WorkTimeline) {
  return {
    totals: timeline.totals,
    liveness: timeline.liveness,
    stalled: timeline.stalled,
    lastSignalAt: timeline.lastSignalAt,
    lastWordAt: timeline.lastWordAt,
    lastHeard: timeline.lastHeard,
    stage: timeline.stage,
    progressAt: timeline.progressAt,
    waitingOnHuman: timeline.waitingOnHuman,
    open: {
      spans: timeline.spans.filter((s) => s.open),
      waits: timeline.waits.filter((w) => w.open),
    },
  }
}

export type ProjectWork = {
  /** The server's time when it was read: the browser's clock is corrected by it (see useServerOffset). */
  now: string
  stallMinutes: number
  totals: WorkTotals
  tickets: {
    id: number
    totals: WorkTotals
    liveness: WorkTimeline['liveness']
    stalled: WorkTimeline['stalled']
    stage: WorkTimeline['stage']
    progressAt: WorkTimeline['progressAt']
    waitingOnHuman: WorkTimeline['waitingOnHuman']
  }[]
}

/**
 * The project's totals: every ticket and lane added up, archived tickets and PR tickets left out; with
 * each one's totals, state and stalled flag.
 */
export function projectWork(projectId: number, now: Date = new Date()): ProjectWork {
  const project = db.select().from(schema.projects).where(eq(schema.projects.id, projectId)).get()
  if (!project) throw notFound('project')
  const tickets = db
    .select()
    .from(schema.tickets)
    .where(
      and(
        eq(schema.tickets.projectId, projectId),
        isNull(schema.tickets.archivedAt),
        isNull(schema.tickets.prId),
      ),
    )
    .all()
  const all = timelinesFor(tickets, now)
  const rows = tickets.map((t) => {
    const { timeline } = all.get(t.id)!
    return {
      id: t.id,
      totals: timeline.totals,
      liveness: timeline.liveness,
      stalled: timeline.stalled,
      stage: timeline.stage,
      progressAt: timeline.progressAt,
      waitingOnHuman: timeline.waitingOnHuman,
    }
  })
  return {
    now: now.toISOString(),
    stallMinutes: project.stallMinutes,
    totals: sumTotals(rows.map((r) => r.totals)),
    tickets: rows,
  }
}

// --- what the MCP tools and REST take ---

// A name of an agent or a sub-agent: as long as an agent name may be (auth.ts, MAX_AGENT_NAME).
const Name = z.string().trim().min(1).max(80)
const Phase = z.string().trim().min(1).max(60)
/** The agent a wait hands the work to: a name, like `agent`. */
const On = Name
/** Every event's own fields: who did the work (a sub-agent's name too; the caller when left out) and a note. */
export const eventBase = {
  agent: Name.optional(),
  note: z.string().max(500).optional(),
}
/**
 * The facts of a run, as its span start, hand-off or heartbeat gives them: the model (any CLI model id, the aliases
 * included), the effort (low, medium or high) and the CLI it runs in. Left out, a fact is unknown or inherited (see
 * requestedFacts). The refusal names the allowed values.
 */
// '' is no value (a client that sends its empty fields), as the field left out: stored as unknown, never refused.
const RunModel = z.string().refine((v) => v === '' || MODEL_ID_PATTERN.test(v), {
  message: `model must be a CLI model id: ${MODEL_ID_RULE}`,
})
const RunEffort = z
  .string()
  .refine((v) => v === '' || (RUN_REPORT_EFFORTS as readonly string[]).includes(v), {
    message: `effort must be one of: ${RUN_REPORT_EFFORTS.join(', ')}`,
  })
const RunCli = z.string().refine((v) => v === '' || (RUN_CLIS as readonly string[]).includes(v), {
  message: `cli must be one of: ${RUN_CLIS.join(', ')}`,
})
const runSettings = { model: RunModel.optional(), effort: RunEffort.optional(), cli: RunCli.optional() }
/** Each agent kind's fields, as the tool of that name and the REST body of that kind take them. */
export const eventFields = {
  span_start: {
    phase: Phase,
    round: z.number().int().min(1).optional(),
    runId: z
      .number()
      .int()
      .optional()
      .describe("the runId of the hand-off that briefed this sub-agent: this span is that run's span"),
    ...runSettings,
  },
  span_end: { spanId: z.number().int().optional(), phase: Phase.optional() },
  handoff: { from: Name.optional(), to: Name, ...runSettings },
  wait_start: { reason: z.enum(WAIT_REASONS), on: On.optional() },
  wait_end: { waitId: z.number().int().optional() },
  heartbeat: runSettings,
} as const satisfies Record<AgentEventKind, z.ZodRawShape>

/** `POST /api/projects/:id/tickets/:ticketId/events`: one agent event, by its kind; a board kind is refused. */
export const EventBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('span_start'), ...eventBase, ...eventFields.span_start }),
  z.object({ kind: z.literal('span_end'), ...eventBase, ...eventFields.span_end }),
  z.object({ kind: z.literal('handoff'), ...eventBase, ...eventFields.handoff }),
  z.object({ kind: z.literal('wait_start'), ...eventBase, ...eventFields.wait_start }),
  z.object({ kind: z.literal('wait_end'), ...eventBase, ...eventFields.wait_end }),
  z.object({ kind: z.literal('heartbeat'), ...eventBase, ...runSettings }),
])

/** Record one agent event; answers as its tool does. */
export function recordEvent(
  projectId: number,
  ticketId: number,
  body: z.infer<typeof EventBody>,
  actor: string,
) {
  switch (body.kind) {
    case 'span_start':
      return startSpan(projectId, ticketId, body, actor)
    case 'span_end':
      return endSpan(projectId, ticketId, body, actor)
    case 'handoff':
      return handoff(projectId, ticketId, body, actor)
    case 'wait_start':
      return startWait(projectId, ticketId, body, actor)
    case 'wait_end':
      return endWait(projectId, ticketId, body, actor)
    case 'heartbeat':
      return heartbeat(projectId, ticketId, body, actor)
  }
}
