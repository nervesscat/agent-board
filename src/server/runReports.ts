import { execFileSync } from 'node:child_process'

import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'

import { db, schema } from '#/db'
import { hasGitSide } from '#/lib/kinds'
import { factSource, runFactsOf } from '#/lib/runFacts'
import { REVIEW_ROUND_RECORDS, reviewPhaseRuns } from '#/lib/workflow'
import {
  RUN_REPORT_AGENTS,
  RUN_REPORT_COUNTS,
  RUN_REPORT_TIME_KEYS,
  type RunReport,
  type RunReportAgent,
  type RunReportRow,
  type RunReportStep,
  type RunReportTime,
  runKindOf,
  runNameSegment,
} from '#/lib/runReports'
import type { TimelineSpan } from '#/lib/workTimeline'
import { HttpError, notFound } from './http'
import { listAgents } from './projectAgents'
import { getProject } from './projects'
import { listStages } from './stages'
import { ticketWorkflow } from './workflow'
import { recordRunFacts, ticketTimeline } from './workTimeline'

/**
 * Run reports: what a subagent records about how it did one run, before it hands back (the templates
 * ship under src/server/skill/review/run-reports). One row per run, so a ticket with three rounds has
 * three hunt reports, each with its round.
 *
 * A run is the hand-off that briefed the sub-agent, or the span start the board recorded for it (its `runId`,
 * answered when the event is recorded, with the time the board measured). A span started with its hand-off's
 * runId is that hand-off's run, keyed by the hand-off's id; nothing else links a span to a hand-off. The report
 * takes its agent, round, model and effort from that run, and its start and end from the run's span when one
 * covers it (else the hand-off's own time, to the write). Without a `runId` the duration is unknown
 * (`durationMs` 0): the report keeps its own estimate only as `reportedDurationMs`, and no start or end. A run
 * has one report: a second write with the same runId replaces the first. A report with no non-empty section
 * is refused. Each report carries the review cycle its run started in: a send-back and a later re-entry into
 * review start the next cycle, and the round count restarts with it. Counts are checked against the agent's
 * schema; the prose goes in named sections. Writes are quiet: no activity row, as for the timeline itself.
 */

const clean = (s: string | undefined) => s?.trim() ?? ''

/** A ticket of the project the caller named; another project's is refused and nothing is written. */
function scopedTicket(projectId: number, ticketId: number) {
  const project = db.select().from(schema.projects).where(eq(schema.projects.id, projectId)).get()
  if (!project) throw notFound('project')
  const t = db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId)).get()
  if (!t) throw notFound('ticket')
  if (t.projectId !== projectId) throw new HttpError(403, `#${ticketId} is not a ticket of this project`)
  return t
}

/** The run kinds a ticket's timeline can name: the default subagents and the project's own agents. */
function knownKinds(projectId: number) {
  return new Set<string>([...RUN_REPORT_AGENTS, ...listAgents(projectId).map((a) => a.name.toLowerCase())])
}

/** The events of a ticket in time order, the same way the timeline reads them. */
const byTime = (a: { at: string; id: number }, b: { at: string; id: number }) =>
  a.at.localeCompare(b.at) || a.id - b.id

/**
 * The review cycle a moment of a ticket falls in, as a function of its time. A cycle starts when the ticket
 * re-enters review work after a send-back: a move out of a review or approved stage to an open, active, done or
 * cancelled stage, or out of a blocked pause that began in review or approved to one of those, then a later move
 * into a review stage or the start of a review phase's run (its span start or a hand-off to one). A move to a
 * blocked stage is a pause, not a send-back, so it keeps the cycle. The first cycle is 1; each re-entry adds one.
 */
function reviewCycleOf(ticket: schema.Ticket, events: schema.TicketEvent[]): (at: string) => number {
  const stages = listStages(ticket.projectId)
  // A move keeps the kinds its stages had when it was made; a stage deleted since has no kind now. A move
  // written before the kinds were kept ('') falls back to the stage's kind in the project's stages.
  const kindOfMove = (key: string, kind: string) => kind || (stages.find((s) => s.key === key)?.kind ?? '')
  const phases = new Set<string>(reviewPhaseRuns(ticketWorkflow(ticket)).map((p) => p.phase))
  const known = knownKinds(ticket.projectId)
  const reentries: string[] = []
  let sentBack = false
  // The kind of the stage a ticket was in before its current blocked pause, so a move out of the pause is judged by it.
  let pausedFromKind = ''
  for (const e of [...events].sort(byTime)) {
    if (e.kind === 'stage') {
      const fromKind = kindOfMove(e.fromStage, e.fromKind)
      const toKind = kindOfMove(e.toStage, e.toKind)
      if (toKind === 'blocked') {
        if (fromKind !== 'blocked') pausedFromKind = fromKind
        // A pause (a move to blocked) is not a send-back: it keeps the cycle, and a send-back still pending.
        continue
      }
      // Leaving review, directly or from a pause that began in review, sends the ticket back to work.
      const leftReview = ['review', 'approved'].includes(fromKind === 'blocked' ? pausedFromKind : fromKind)
      if (leftReview && ['open', 'active', 'done', 'cancelled'].includes(toKind ?? '')) sentBack = true
      else if (toKind === 'review' && sentBack) {
        reentries.push(e.at)
        sentBack = false
      }
    } else if (
      (e.kind === 'span_start' || e.kind === 'handoff') &&
      sentBack &&
      phases.has(runKindOf(e.kind === 'handoff' ? e.toAgent : e.agent, known) ?? '')
    ) {
      reentries.push(e.at)
      sentBack = false
    }
  }
  return (at) => 1 + reentries.filter((r) => r <= at).length
}

/**
 * The run key of each span start and hand-off, by its id. A span started with a hand-off's runId (its `refId`)
 * is that hand-off's run, so both carry the hand-off's id; every other span or hand-off is its own run. A run
 * has one key, so one report.
 */
function runKeyOf(events: schema.TicketEvent[]): (id: number) => number {
  const linked = new Map<number, number>()
  for (const e of events) if (e.kind === 'span_start' && e.refId !== null) linked.set(e.id, e.refId)
  return (id) => linked.get(id) ?? id
}

/**
 * The reports that count, one per run: of the reports that name the same run (by its key), the first
 * written. A report with no runRef names no run and counts on its own.
 */
function countedReports<T extends { id: number; runRef: number | null; createdAt: string }>(
  rows: T[],
  keyOf: (id: number) => number,
): T[] {
  const seen = new Set<number>()
  return [...rows]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id)
    .filter((r) => {
      if (r.runRef === null) return true
      const key = keyOf(r.runRef)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
}

// --- what the MCP tools and the REST body take ---

const Millis = z
  .number()
  .int()
  .min(0)
  .max(30 * 24 * 60 * 60 * 1000)
const Moment = z
  .string()
  .trim()
  .max(40)
  .refine((v) => !Number.isNaN(Date.parse(v)), 'an ISO time, such as 2026-11-12T09:30:00Z')
const Rating = z.number().int().min(1).max(5)
/** Where the run's time went; the fields left out count as 0. */
export const RunReportTimeInput = z.object({
  readingMs: Millis.optional().describe('reading the spec, the code, the diff'),
  runningMs: Millis.optional().describe('running commands, tests, probes, the browser'),
  waitingMs: Millis.optional().describe('waiting on a lock, a build, another agent'),
  writingMs: Millis.optional().describe('writing the change, the findings, the report'),
  otherMs: Millis.optional().describe('anything else'),
})

const StepInput = z.object({
  name: z.string().trim().min(1).max(200).describe('the step your instructions prescribe'),
  done: z.boolean().default(true),
  note: z.string().max(2_000).default('').describe('why it was skipped, or what it found'),
})

/** The fields of a report, apart from the project and ticket it is scoped to. */
export const runReportFields = {
  runId: z
    .number()
    .int()
    .optional()
    .describe(
      'the runId the board answered when the run was recorded: the hand-off that briefed you (your brief gives it) or the span start you began (its answer gives the hand-off’s runId when the span was started with one, else the span start’s own). The report takes its agent, round, model, effort, cli, their sources, and start and end from that run; a model, effort or cli in the body is not stored. A run has one report: a second write with the same runId replaces the first',
    ),
  agent: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .describe(
      `the kind of run: ${RUN_REPORT_AGENTS.join(', ')}, or one of the project's own agents. A ticket with several runs of one agent is told apart by round`,
    ),
  round: z
    .number()
    .int()
    .min(1)
    .nullable()
    .optional()
    .describe(
      "the review round the run belongs to (any whole number from 1 up, past 20 included); null or left out outside a review. A run's own round wins (its span's); with none, this one is the run's",
    ),
  branch: z.string().max(300).optional().describe('the branch the run worked'),
  headSha: z
    .string()
    .max(64)
    .optional()
    .describe("the commit the run worked at: a full SHA, or a short one that resolves in the ticket's repo"),
  briefedBy: z.string().max(80).optional().describe('the orchestrator or agent that briefed this run'),
  startedAt: Moment.optional().describe(
    "your own account of when the run began: never stored as the run's start (the span's or the hand-off's); checked for order against endedAt, and used only for reportedDurationMs when durationMs is not given",
  ),
  endedAt: Moment.optional().describe(
    "your own account of when the run ended: never stored as the run's end (the span's or the hand-off's); checked for order against startedAt, and used only for reportedDurationMs when durationMs is not given",
  ),
  durationMs: Millis.optional().describe(
    "your own estimate of the run's duration, kept as reportedDurationMs; without a runId the duration stays unknown",
  ),
  time: RunReportTimeInput.optional().describe('where the time went, in milliseconds'),
  difficulty: Rating.nullable().optional().describe('how hard the run was for you, 1 (easy) to 5 (hard)'),
  // Replaced by `unverified`: the key is refused rather than silently dropped.
  confidence: z
    .unknown()
    .refine((v) => v === undefined, {
      message: 'confidence is no longer stored: list what the run could not check in unverified instead',
    })
    .optional(),
  unverified: z
    .array(z.string().trim().min(1).max(300))
    .max(20)
    .optional()
    .describe('what the run could not check, one short sentence each (up to 20)'),
  steps: z
    .array(StepInput)
    .max(60)
    .optional()
    .describe('one entry per step your instructions prescribe: {name, done, note}'),
  counts: z
    .record(z.string().max(60), z.number().int())
    .refine((counts) => Object.keys(counts).length <= 40, 'at most 40 counts')
    .optional()
    .describe(
      'the numbers the run produced: the keys your agent template names, no others for a default agent',
    ),
  sections: z
    .record(z.string().trim().min(1).max(60), z.string().max(20_000))
    .refine((sections) => Object.keys(sections).length <= 40, 'at most 40 sections')
    .optional()
    .describe(
      'the prose, one named field per section: brief, readRan, problems, gaps, moreTime, improvements, then the ones of your agent. At least one non-empty section is required: a report with no section is refused',
    ),
}

/** `POST /api/projects/:id/run-reports` and the `write_run_report` tool's shape. */
export const RunReportBody = z.object({
  ticketId: z.number().int(),
  ...runReportFields,
})

/** Where each part of the run's time went, filled to every key. */
function fullTime(time: z.infer<typeof RunReportTimeInput> | undefined): RunReportTime {
  return Object.fromEntries(RUN_REPORT_TIME_KEYS.map((k) => [k, time?.[k] ?? 0])) as RunReportTime
}

const SHA = /^[0-9a-f]{40}$/
const SHORT_SHA = /^[0-9a-f]{4,39}$/

/**
 * The full SHA a report's headSha stands for. A short one resolves in the ticket's one repo (its repos
 * entry; the project's, when the ticket has none); an unknown one, one that matches more than one commit,
 * or a short one with no single repo to look in is refused and nothing is written.
 */
function resolvedHeadSha(ticket: schema.Ticket, raw: string | undefined): string {
  const sha = clean(raw).toLowerCase()
  if (!sha || SHA.test(sha)) return sha
  if (!SHORT_SHA.test(sha))
    throw new HttpError(
      400,
      'headSha is a commit: its full 40-character SHA, or 4 to 39 hex characters of it',
    )
  const onTicket = db
    .select({ repoPath: schema.repos.repoPath, name: schema.repos.name })
    .from(schema.ticketRepos)
    .innerJoin(schema.repos, eq(schema.ticketRepos.repoId, schema.repos.id))
    .where(eq(schema.ticketRepos.ticketId, ticket.id))
    .all()
  // A ticket with no repo entry is of the repo it names, else of the project's one repo.
  const repos = onTicket.length
    ? onTicket
    : db
        .select({ repoPath: schema.repos.repoPath, name: schema.repos.name })
        .from(schema.repos)
        .where(
          ticket.repoId ? eq(schema.repos.id, ticket.repoId) : eq(schema.repos.projectId, ticket.projectId),
        )
        .all()
  if (repos.length !== 1)
    throw new HttpError(
      400,
      `headSha ${sha} is short, and the ticket does not have one repo to look it up in: give the full 40-character SHA`,
    )
  const [repo] = repos
  // `rev-parse <name>` reads a ref of that name first, so a branch named like the prefix would stand for its own
  // tip. The objects with the prefix are listed instead (`--disambiguate` reads no refs), and only a commit among
  // them counts; several commits, or none, refuse the prefix.
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo!.repoPath, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10_000,
    }).trim()
  let full = ''
  try {
    const commits = git('rev-parse', `--disambiguate=${sha}`)
      .split('\n')
      .filter((o) => SHA.test(o) && git('cat-file', '-t', o) === 'commit')
    full = commits.length === 1 ? commits[0]! : ''
  } catch {
    full = ''
  }
  if (!SHA.test(full))
    throw new HttpError(
      400,
      `headSha ${sha} is not one commit of ${repo!.name}: it is unknown or matches several; give more of it`,
    )
  return full
}

/**
 * The counts a report carries, checked against its agent's schema when the agent is a default one: every
 * key must be one the schema names, and every one it names must be there (the schema's required and
 * allowed keys are the same). A project agent's own counts pass as they are.
 */
function checkedCounts(agent: string, known: Set<string>, counts: Record<string, number>) {
  const kind = runKindOf(agent, known)
  if (!kind || !(RUN_REPORT_AGENTS as readonly string[]).includes(kind)) return counts
  const keys = RUN_REPORT_COUNTS[kind as RunReportAgent]
  const unknown = Object.keys(counts).filter((k) => !keys.includes(k))
  if (unknown.length)
    throw new HttpError(
      400,
      `counts of ${kind} have no ${unknown.join(', ')}: its counts are ${keys.join(', ')}`,
    )
  const missing = keys.filter((k) => !(k in counts))
  if (missing.length)
    throw new HttpError(
      400,
      `counts of ${kind} need ${missing.join(', ')}: its counts are ${keys.join(', ')}`,
    )
  if (kind === 'intent') {
    const sum = counts.doneAsAsked! + counts.doneDifferently! + counts.notDone! + counts.cannotJudge!
    if (counts.asks !== sum)
      throw new HttpError(
        400,
        `counts of intent must add up: asks (${counts.asks}) must equal doneAsAsked + doneDifferently + notDone + cannotJudge (${sum})`,
      )
  }
  return counts
}

/** One event of a ticket's timeline by its id. */
const eventOf = (id: number) =>
  db.select().from(schema.ticketEvents).where(eq(schema.ticketEvents.id, id)).get()

/**
 * Reads the CLI's record for the run a report names, before the report is written, and keeps what it names on the run's
 * start row (recordRunFacts): a hand-off-only run keeps its facts on the hand-off. A run with no record keeps its requested
 * facts (or none). The ticket's events are updated in place, so the report reads the new facts.
 */
function recordReportRun(
  ticket: schema.Ticket,
  runId: number,
  events: schema.TicketEvent[],
  timeline: { spans: TimelineSpan[] },
) {
  const ev = events.find((e) => e.id === runId)
  if (!ev || ev.ticketId !== ticket.id || (ev.kind !== 'span_start' && ev.kind !== 'handoff')) return
  const spanEv =
    ev.kind === 'span_start' ? ev : events.find((e) => e.kind === 'span_start' && e.refId === ev.id)
  const handEv =
    ev.kind === 'handoff'
      ? ev
      : ev.refId === null
        ? undefined
        : events.find((e) => e.kind === 'handoff' && e.id === ev.refId)
  const target = spanEv ?? handEv
  if (!target) return
  const span = spanEv ? timeline.spans.find((s) => s.id === spanEv.id) : undefined
  const endAt = span && !span.open ? span.end : null
  recordRunFacts(ticket, target, handEv !== undefined, endAt)
}

/**
 * The run a report names, checked against the ticket and the agent: its times, round, model and effort. Its
 * `id` is the run's key, and `ids` every id that names it (the hand-off that briefed it and its span).
 */
function runOf(
  ticket: schema.Ticket,
  runId: number,
  agent: string,
  known: Set<string>,
  events: schema.TicketEvent[],
  timeline: { spans: TimelineSpan[] },
  cycleOf: (at: string) => number,
  now: string,
  inputRound: number | null,
) {
  const ev = eventOf(runId)
  if (!ev) throw notFound('run')
  if (ev.ticketId !== ticket.id) throw new HttpError(403, `run ${runId} is not a run of #${ticket.id}`)
  if (ev.kind !== 'span_start' && ev.kind !== 'handoff')
    throw new HttpError(400, `run ${runId} is not a run: a span start or a hand-off is one`)
  // A run's span and hand-off: the span start itself, or the hand-off it was started with, and the span
  // started with a hand-off. The run's key is the hand-off's id when there is one.
  const spanEv =
    ev.kind === 'span_start' ? ev : events.find((e) => e.kind === 'span_start' && e.refId === ev.id)
  const handEv =
    ev.kind === 'handoff'
      ? ev
      : ev.refId === null
        ? undefined
        : events.find((e) => e.kind === 'handoff' && e.id === ev.refId)
  // The run's subject is the agent its hand-off named, else its span's agent (a span started with a hand-off is
  // that hand-off's run, whichever agent the span names).
  const named = handEv ? handEv.toAgent : ev.agent
  const reported = runKindOf(agent, known) ?? runNameSegment(agent)
  // An agent that builds the change itself, with no builder subagent, has its build span under its own name: that run is
  // the builder's (the maker's, in a project with no software), and its report says so.
  // Where a builder ran, only a `build` span is one: another span named by a builder's report is a mistake.
  const ran = events.some(
    (e) =>
      (e.kind === 'span_start' || e.kind === 'handoff') &&
      runKindOf(e.kind === 'handoff' ? e.toAgent : e.agent, known) === reported,
  )
  const alone =
    !handEv &&
    runKindOf(named, known) === null &&
    ['builder', 'maker'].includes(reported) &&
    (ev.phase === 'build' || !ran)
  const subject = alone ? agent : named
  const kind = runKindOf(subject, known) ?? runNameSegment(subject)
  if (kind !== reported) throw new HttpError(400, `run ${runId} is a run of ${subject}, not of ${agent}`)
  const keyOf = runKeyOf(events)
  const span = spanEv ? timeline.spans.find((s) => s.id === spanEv.id) : undefined
  const start = span?.start ?? handEv?.at ?? ev.at
  // A span still open at the write has no end yet: the run keeps its start, with no end and no measured duration
  // until the span ends, which fills in its reports' end (endRunReports in workTimeline.ts). A span the lease
  // closed at the ticket's last signal (autoClosed) is not the agent's end either: its close is the last signal,
  // so the run keeps its start and its own estimate (reportedDurationMs) with no measured end.
  const open = span?.open === true || span?.autoClosed === true
  const end = open ? null : span ? span.end : now
  const ids = [...new Set([keyOf(ev.id), spanEv?.id, handEv?.id].filter((x): x is number => x !== undefined))]
  return {
    id: keyOf(ev.id),
    ids,
    agent: subject,
    round: span?.round ?? inputRound,
    startedAt: start,
    endedAt: end,
    durationMs: end === null ? 0 : Math.max(0, Date.parse(end) - Date.parse(start)),
    measured: end !== null,
    // The span's facts, else its hand-off's (see runFactsOf).
    ...runFactsOf(spanEv, handEv),
    cycle: cycleOf(start),
  }
}

/** Store one run report, replacing the run's earlier one, and answer it as it reads back. */
export function writeReport(
  projectId: number,
  input: z.infer<typeof RunReportBody>,
  actor: string,
): RunReport {
  const t = scopedTicket(projectId, input.ticketId)
  const known = knownKinds(projectId)
  const agent = clean(input.agent)
  const ownStart = input.startedAt ? Date.parse(input.startedAt) : null
  const ownEnd = input.endedAt ? Date.parse(input.endedAt) : null
  // Without a runId the agent's own start and end are dropped, so they are not checked: they only give the
  // reported duration when they are in order. With a runId they replace the run's times, and a run cannot end
  // before it starts: storing that would read as a measured-looking 0-minute run.
  const inOrder = ownStart === null || ownEnd === null || ownEnd >= ownStart
  if (input.runId !== undefined && !inOrder)
    throw new HttpError(400, "endedAt is before startedAt: give the run's start and end in order")
  // A report is finished work: at least one section must carry prose. A report with none (or only blank
  // ones) is refused and nothing is written.
  if (!Object.values(input.sections ?? {}).some((s) => s.trim() !== ''))
    throw new HttpError(
      400,
      'a run report needs at least one non-empty section (brief, readRan, problems, gaps, moreTime, improvements, then your agent’s own): a report with no section is refused',
    )
  const counts = checkedCounts(agent, known, input.counts ?? {})
  const headSha = resolvedHeadSha(t, input.headSha)
  const own = input.durationMs ?? (ownStart !== null && ownEnd !== null && inOrder ? ownEnd - ownStart : null)
  const now = new Date().toISOString()
  const { events, timeline } = ticketTimeline(t.id)
  // The run's facts are read from its CLI's record before the report keeps them (a recorded fact beats a requested one).
  // The run must be this report's (runOf refuses another) before anything is recorded for it.
  if (input.runId !== undefined) {
    runOf(
      t,
      input.runId,
      agent,
      known,
      events,
      timeline,
      reviewCycleOf(t, events),
      new Date().toISOString(),
      input.round ?? null,
    )
    recordReportRun(t, input.runId, events, timeline)
  }
  const cycleOf = reviewCycleOf(t, events)
  const run =
    input.runId === undefined
      ? null
      : runOf(t, input.runId, agent, known, events, timeline, cycleOf, now, input.round ?? null)
  // A run has one report: a second write with the same runId replaces the first, whichever of its ids it
  // names. A run reported before one key per run may have two rows (one per id); the replacement keeps the
  // first row and drops the rest, so the run ends with one.
  const prior = run
    ? db
        .select()
        .from(schema.runReports)
        .where(inArray(schema.runReports.runRef, run.ids))
        .orderBy(schema.runReports.createdAt, schema.runReports.id)
        .all()
    : []
  const values = {
    projectId,
    ticketId: t.id,
    agent: run?.agent ?? agent,
    round: run ? run.round : (input.round ?? null),
    branch: clean(input.branch),
    headSha,
    model: run?.model ?? '',
    modelSource: run?.modelSource ?? '',
    effort: run?.effort ?? '',
    effortSource: run?.effortSource ?? '',
    cli: run?.cli ?? '',
    cliSource: run?.cliSource ?? '',
    runRef: run?.id ?? null,
    reviewCycle: run?.cycle ?? cycleOf(now),
    briefedBy: clean(input.briefedBy),
    startedAt: run?.startedAt ?? null,
    endedAt: run?.endedAt ?? null,
    durationMs: run?.durationMs ?? 0,
    durationSource: (run?.measured ? 'measured' : 'unknown') as 'measured' | 'unknown',
    reportedDurationMs: own,
    time: fullTime(input.time),
    difficulty: input.difficulty ?? null,
    confidence: null,
    unverified: input.unverified ?? [],
    steps: (input.steps ?? []) as RunReportStep[],
    counts,
    sections: input.sections ?? {},
    author: actor,
  }
  if (prior.length) {
    const [keep, ...rest] = prior
    for (const row of rest) db.delete(schema.runReports).where(eq(schema.runReports.id, row.id)).run()
    return db
      .update(schema.runReports)
      .set({ ...values, createdAt: now })
      .where(eq(schema.runReports.id, keep!.id))
      .returning()
      .get()
  }
  return db.insert(schema.runReports).values(values).returning().get()
}

/**
 * A stored report with its facts' sources read as they are: a row written before the sources were kept reads as
 * requested where it names a value, and as unknown where it names none.
 */
const withFactSources = <
  T extends {
    model: string
    effort: string
    cli: string
    modelSource: string
    effortSource: string
    cliSource: string
  },
>(
  r: T,
): T => ({
  ...r,
  modelSource: factSource(r.model, r.modelSource),
  effortSource: factSource(r.effort, r.effortSource),
  cliSource: factSource(r.cli, r.cliSource),
})

/** One report in full, scoped to its project: another project's is not found. */
export function getReport(projectId: number, reportId: number): RunReport {
  const row = db.select().from(schema.runReports).where(eq(schema.runReports.id, reportId)).get()
  if (!row || row.projectId !== projectId) throw notFound('run report')
  return withFactSources(row)
}

export type RunReportFilter = { agent?: string; ticketId?: number; round?: number }

/**
 * A project's reports, newest first, each with its ticket's title. `agent` matches any casing and by
 * kind: a report written as `hunt`, `orch/hunt` or `opencode/hunt-1` is `hunt`'s. The limit applies to
 * those rows, so a kind's reports are not cut short by another kind's.
 */
export function listReports(projectId: number, limit = 60, filter: RunReportFilter = {}): RunReportRow[] {
  const known = knownKinds(projectId)
  const wanted = filter.agent ? runKindOf(filter.agent, known) : null
  // A name no agent kind covers is still found as it was stored, whatever its casing.
  const exact = filter.agent && !wanted ? filter.agent.trim().toLowerCase() : null
  const rows = db
    .select({ report: schema.runReports, ticketTitle: schema.tickets.title })
    .from(schema.runReports)
    .innerJoin(schema.tickets, eq(schema.runReports.ticketId, schema.tickets.id))
    .where(
      and(
        eq(schema.runReports.projectId, projectId),
        filter.ticketId === undefined ? undefined : eq(schema.runReports.ticketId, filter.ticketId),
        filter.round === undefined ? undefined : eq(schema.runReports.round, filter.round),
        exact ? sql`lower(${schema.runReports.agent}) = ${exact}` : undefined,
      ),
    )
    .orderBy(desc(schema.runReports.createdAt), desc(schema.runReports.id))
    .all()
  return rows
    .filter(({ report }) => !wanted || runKindOf(report.agent, known) === wanted)
    .slice(0, limit)
    .map(({ report, ticketTitle }) => withFactSources({ ...report, ticketTitle }))
}

/** One ticket's reports, newest first (the ticket page's Agents side). */
export function ticketReports(ticketId: number): RunReport[] {
  return db
    .select()
    .from(schema.runReports)
    .where(eq(schema.runReports.ticketId, ticketId))
    .orderBy(desc(schema.runReports.createdAt), desc(schema.runReports.id))
    .all()
    .map(withFactSources)
}

/** A subagent run the work timeline records that has no report: the hand-off's flag. */
export interface MissingRunReport {
  agent: string
  round: number | null
  /** How many runs it recorded: its spans, plus a hand-off that no span was started with. */
  runs: number
  /** How many spans of them. */
  spans: number
  /**
   * How many reports cover them: the reports naming one of the runs, and the reports with no runId that
   * cover the others (of that agent and round for a span's run; of that agent after the hand-off for a
   * hand-off's run). Fewer than `runs` is what flags it.
   */
  reports: number
  /** The earliest of them. */
  since: string
}

/**
 * A hand-off back up to the agent it came from: the sender is one of the receiver's sub-agents (`orch/runner/hunt`
 * handing to `orch/runner`), or the receiver briefed the sender earlier (`orch/runner` briefing `orch/hunt`, which
 * hands back to `orch/runner`). The board asks both sides to record that return, so one return may be here twice:
 * between two agents the first hand-off says who briefs whom, and every one the other way is a return, however many
 * there are. A return is no run of its own. Any other hand-off is a brief.
 */
const handBacks = (handoffs: { id: number; from: string; to: string }[]) => {
  const key = (from: string, to: string) => `${from.trim().toLowerCase()}>${to.trim().toLowerCase()}`
  const briefs = new Set<string>()
  const back = new Set<number>()
  for (const h of handoffs) {
    const nested =
      h.to.trim() !== '' && h.from.trim().toLowerCase().startsWith(`${h.to.trim().toLowerCase()}/`)
    if (nested || briefs.has(key(h.to, h.from))) back.add(h.id)
    else briefs.add(key(h.from, h.to))
  }
  return back
}

const hasLanes = (ticketId: number) =>
  db
    .select({ id: schema.tickets.id })
    .from(schema.tickets)
    .where(eq(schema.tickets.parentId, ticketId))
    .get() !== undefined

/**
 * The subagent runs of a ticket's work timeline that no report covers, by agent and round: spans whose agent
 * is one of the default subagents or the project's own (a numbered worker counts as its agent), and the
 * hand-offs to one of them that no span was started with, which record a run of their own. A span started
 * with a hand-off's runId is that hand-off's run, counted once, as the span (its start is the span's); a
 * hand-off that no span names is its own run, with no round, and only a report written after it covers it,
 * one report each: a report from before it never does. A report covers the run its runId names; a report
 * with no runId covers a span's run of its agent and round, or a hand-off's run of its agent written after
 * it, one apiece. A group is flagged when it has fewer reports than runs. The orchestrator's own spans name
 * no such agent. No ticket ends without a report, so an agent that did the work itself owes the one of the agent that
 * builds (`builder`, or `maker` in a project with no software): for its `build` span while no builder has a run or a
 * report on the ticket, and for any work on a ticket with no run, no report and no lanes. The records of a round's
 * shape (`REVIEW_ROUND_RECORDS`, matched by phase and trimmed note as `missingReviewPhases` matches them) are
 * no run, whatever the name they are written under: a review's orchestrator named like a run kind (a
 * `runner`) owes no report for them. The one such span that stays a run is a phase agent's own, a
 * `merge` agent's `merge` span. Enforcement is a flag: a move to review goes through and answers with this.
 */
export function missingReports(ticketId: number): MissingRunReport[] {
  const t = db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId)).get()
  if (!t) return []
  const known = knownKinds(t.projectId)
  const { timeline, events } = ticketTimeline(ticketId)
  const cycleOf = reviewCycleOf(t, events)
  const keyOf = runKeyOf(events)
  const records = Object.values(REVIEW_ROUND_RECORDS)
  const recordSpans = new Set(
    events
      .filter(
        (e) =>
          e.kind === 'span_start' && records.some((r) => e.phase === r.phase && e.note.trim() === r.note),
      )
      .map((e) => e.id),
  )
  type Run = {
    kind: string
    span: TimelineSpan | null
    start: string
    cycle: number
    round: number | null
    covered: boolean
  }
  // One run per key: a span's run is its hand-off's when it was started with one.
  const runs = new Map<number, Run>()
  for (const span of timeline.spans) {
    const kind = runKindOf(span.agent, known)
    if (!kind) continue
    if (recordSpans.has(span.id) && kind !== span.phase) continue
    runs.set(keyOf(span.id), {
      kind,
      span,
      start: span.start,
      cycle: cycleOf(span.start),
      round: span.round ?? null,
      covered: false,
    })
  }
  const returns = handBacks(timeline.handoffs)
  for (const h of timeline.handoffs) {
    const kind = runKindOf(h.to, known)
    if (!kind || runs.has(h.id) || returns.has(h.id)) continue
    runs.set(h.id, { kind, span: null, start: h.at, cycle: cycleOf(h.at), round: null, covered: false })
  }
  const rows = db
    .select({
      id: schema.runReports.id,
      runRef: schema.runReports.runRef,
      agent: schema.runReports.agent,
      round: schema.runReports.round,
      cycle: schema.runReports.reviewCycle,
      createdAt: schema.runReports.createdAt,
    })
    .from(schema.runReports)
    .where(eq(schema.runReports.ticketId, ticketId))
    .all()
  // The ticket's own work is a run too: a build under a name that is no subagent's, or any work on a ticket with no
  // run, no report and no lanes (a parent whose lanes did the work was only driven).
  const makers = ['builder', 'maker']
  const kinds = [...runs.values()].map((r) => r.kind).concat(rows.map((r) => runKindOf(r.agent, known) ?? ''))
  const own =
    timeline.spans.find((s) => s.phase === 'build' && !runKindOf(s.agent, known)) ??
    (kinds.length || hasLanes(ticketId) ? undefined : timeline.spans[0])
  if (own && !kinds.some((k) => makers.includes(k)))
    runs.set(own.id, {
      kind: hasGitSide(getProject(t.projectId).kinds) ? 'builder' : 'maker',
      span: own,
      start: own.start,
      cycle: cycleOf(own.start),
      round: own.round ?? null,
      covered: false,
    })
  if (!runs.size) return []
  // A report that names a run covers it; one that names none is kept for the runs left uncovered.
  const unnamed: { kind: string; round: number | null; cycle: number; at: string }[] = []
  for (const r of countedReports(rows, keyOf)) {
    const kind = runKindOf(r.agent, known) ?? runNameSegment(r.agent)
    const cycle = r.cycle ?? cycleOf(r.createdAt)
    if (r.runRef === null) {
      unnamed.push({ kind, round: r.round ?? null, cycle, at: r.createdAt })
      continue
    }
    const run = runs.get(keyOf(r.runRef))
    if (!run) continue
    run.covered = true
    run.round = run.span?.round ?? r.round ?? null
  }
  // A span's run is covered by a report with no runId of its agent, round and cycle, one apiece, earliest first.
  const taken = new Set<(typeof unnamed)[number]>()
  for (const run of runs.values()) {
    if (!run.span || run.covered) continue
    const match = unnamed.find(
      (p) =>
        !taken.has(p) && p.kind === run.kind && (p.round ?? 1) === (run.round ?? 1) && p.cycle === run.cycle,
    )
    if (match) {
      taken.add(match)
      run.covered = true
    }
  }
  // A hand-off's run is covered by a report with no runId of its agent written after it, one apiece, in time
  // order, so two such runs need two reports. A report in the hand-off's own millisecond counts: the two cannot
  // be put in order, and refusing it would leave a flag no later report clears.
  const briefed = [...runs.values()].filter((r) => !r.span)
  for (const kind of new Set(briefed.map((r) => r.kind))) {
    const times = briefed
      .filter((r) => r.kind === kind && !r.covered)
      .sort((a, b) => a.start.localeCompare(b.start))
    const written = unnamed
      .filter((p) => p.kind === kind && !taken.has(p))
      .sort((a, b) => a.at.localeCompare(b.at))
    let next = 0
    for (const p of written) {
      if (next < times.length && p.at >= times[next]!.start) {
        taken.add(p)
        times[next]!.covered = true
        next += 1
      }
    }
  }
  // Runs of one agent and round (and cycle) are a group; the runs only a hand-off recorded are one group per agent.
  const groups = new Map<string, MissingRunReport & { cycle: number }>()
  for (const run of runs.values()) {
    const key = run.span ? `span|${run.kind}|${run.round ?? 1}|${run.cycle}` : `handoff|${run.kind}`
    const group = groups.get(key) ?? {
      agent: run.kind,
      round: run.span ? run.round : null,
      cycle: run.cycle,
      runs: 0,
      spans: 0,
      reports: 0,
      since: run.start,
    }
    group.runs += 1
    if (run.span) group.spans += 1
    if (run.covered) group.reports += 1
    if (run.start < group.since) group.since = run.start
    groups.set(key, group)
  }
  return [...groups.values()]
    .filter((g) => g.reports < g.runs)
    .map(({ agent, round, runs, spans, reports, since }) => ({ agent, round, runs, spans, reports, since }))
    .sort((a, b) => a.since.localeCompare(b.since) || a.agent.localeCompare(b.agent))
}

/** A review phase the ticket's last round has fewer runs of than the cycle requires: the hand-off's flag. */
export interface MissingReviewPhase {
  round: number
  phase: string
  /** How many runs the phase needs in a round (two for the hunts, one for each other phase). */
  expected: number
  /** How many the round has: the runs of that kind, a span and the report that names it counted once. */
  found: number
}

/**
 * The review phases the ticket's last round lacks. Every round of the current review cycle runs the phases of the
 * ticket's effective workflow for its shape (`reviewPhaseRuns`): round 1 every phase (Standard spec, env, verify,
 * two hunts and refute; Light one hunt; Thorough three hunts; Maximum twice Thorough's); a later
 * round the same without the spec, which round 1 wrote once; a later round the orchestrator recorded as a delta
 * round (`REVIEW_ROUND_RECORDS.delta`: a `review` span of the round noted `delta round`) one verify and one hunt
 * per run of the round. A delta record on round 1 counts for nothing. A phase counts as run when a span or a run
 * report of its kind (a numbered worker counts as its agent) carries the round, one run per key: a span and the
 * report that names it are one run, of the span's round, else the report's. Where the workflow has a merge check, a `merge` span of the round noted
 * `base unchanged` (`REVIEW_ROUND_RECORDS.baseUnchanged`) counts as one merge check, skipped because the base was
 * already in the head, unless the merge agent's own span is that run already. The last round is the highest round
 * on any run of the current cycle or on either record, or 1 when the timeline has activity but names no round.
 * Empty when the workflow has no review for the ticket (a low ticket, a review turned off or with no rounds), for
 * a project with no software kind, and for a ticket whose timeline has no activity at all. The intent check is no
 * round phase. A hand-off to a review phase's agent is the start of its run, as a span start is. Only the runs
 * of the ticket's current review cycle count: a send-back and a re-entry into review
 * start the rounds at 1 again. Enforcement is a flag, never a refusal: a move to review goes through and answers
 * with this.
 */
export function missingReviewPhases(ticketId: number): MissingReviewPhase[] {
  const t = db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId)).get()
  if (!t || !hasGitSide(getProject(t.projectId).kinds)) return []
  const workflow = ticketWorkflow(t)
  const required = reviewPhaseRuns(workflow)
  if (!required.length) return []
  const { timeline, events } = ticketTimeline(ticketId)
  if (!timeline.spans.length && !timeline.handoffs.length && !timeline.waits.length) return []
  const cycleOf = reviewCycleOf(t, events)
  const known = knownKinds(t.projectId)
  const phases = new Set<string>(required.map((p) => p.phase))
  const keyOf = runKeyOf(events)
  // A run with two reports (one under each of its ids, from before a run had one key) counts once.
  const reports = countedReports(
    db
      .select({
        id: schema.runReports.id,
        runRef: schema.runReports.runRef,
        agent: schema.runReports.agent,
        round: schema.runReports.round,
        cycle: schema.runReports.reviewCycle,
        createdAt: schema.runReports.createdAt,
      })
      .from(schema.runReports)
      .where(eq(schema.runReports.ticketId, ticketId))
      .all(),
    keyOf,
  )
  // A run counts with its kind, round and review cycle: a send-back starts the next cycle, and only the runs of
  // the cycle the ticket is in count (a report written before cycles is placed by its write time). One run per
  // key: a span and the report that names it are one run, whose round is the span's, else the report's.
  type PhaseRun = { kind: string | null; cycle: number; round: number | null }
  // A run's kind is its subject's, as runOf reads it: the agent its hand-off named, else the agent of its span.
  const briefed = new Map(events.filter((e) => e.kind === 'handoff').map((e) => [e.id, e.toAgent]))
  const kindOfRun = (key: number, agent: string) => runKindOf(briefed.get(key) ?? agent, known)
  const runs = new Map<number, PhaseRun>()
  for (const s of timeline.spans)
    runs.set(keyOf(s.id), {
      kind: kindOfRun(keyOf(s.id), s.agent),
      cycle: cycleOf(s.start),
      round: s.round ?? null,
    })
  // A run with no round is round 1, as activity that names no round is.
  const roundOf = (r: PhaseRun) => r.round ?? 1
  const spanKeys = [...runs.keys()]
  const named = new Set<number>()
  const unnamed: PhaseRun[] = []
  for (const r of reports) {
    const run = {
      kind: runKindOf(r.agent, known),
      cycle: r.cycle ?? cycleOf(r.createdAt),
      round: r.round ?? null,
    }
    if (r.runRef === null) {
      unnamed.push(run)
      continue
    }
    const key = keyOf(r.runRef)
    named.add(key)
    const span = runs.get(key)
    if (span) span.round = span.round ?? run.round
    else runs.set(key, { ...run, kind: kindOfRun(key, r.agent) })
  }
  // A report that names no run is the run of a span of its agent, round and cycle that no report names, else a run
  // of its own.
  const extra: PhaseRun[] = []
  for (const u of unnamed) {
    const match = spanKeys.find((k) => {
      const run = runs.get(k)!
      return (
        !named.has(k) &&
        u.kind !== null &&
        run.kind === u.kind &&
        roundOf(run) === roundOf(u) &&
        run.cycle === u.cycle
      )
    })
    if (match === undefined) extra.push(u)
    else named.add(match)
  }
  const all = [...runs.values(), ...extra]
  const usable = (r: PhaseRun) => !!r.kind && phases.has(r.kind)
  // The ticket's current cycle is the one it is in now, so a re-entry with no runs yet counts every phase missing.
  const current = cycleOf(new Date().toISOString())
  // The orchestrator's records of a round's shape, in the current cycle: the `start_span` note, on a span of the
  // record's phase. A record span that is itself a run of that phase's agent is already counted as that run.
  const recorded = (record: { phase: string; note: string }) => {
    const rounds = new Map<number, number>()
    for (const e of events)
      if (
        e.kind === 'span_start' &&
        e.round != null &&
        e.phase === record.phase &&
        e.note.trim() === record.note &&
        cycleOf(e.at) === current &&
        runKindOf(e.agent, known) !== record.phase
      )
        rounds.set(e.round, (rounds.get(e.round) ?? 0) + 1)
    return rounds
  }
  const delta = recorded(REVIEW_ROUND_RECORDS.delta)
  const baseUnchanged = recorded(REVIEW_ROUND_RECORDS.baseUnchanged)
  // The last round is the highest one of the current cycle, records included.
  const last = Math.max(
    0,
    ...all.filter((r) => usable(r) && r.cycle === current).map(roundOf),
    ...delta.keys(),
    ...baseUnchanged.keys(),
  )
  const round = last || 1
  const counts = new Map<string, number>()
  for (const r of all)
    if (usable(r) && r.cycle === current && roundOf(r) === round)
      counts.set(r.kind!, (counts.get(r.kind!) ?? 0) + 1)
  const shape = round === 1 ? 'first' : delta.has(round) ? 'delta' : 'later'
  return reviewPhaseRuns(workflow, shape).flatMap(({ phase, expected }) => {
    const found = (counts.get(phase) ?? 0) + (phase === 'merge' ? (baseUnchanged.get(round) ?? 0) : 0)
    return found < expected ? [{ round, phase, expected, found }] : []
  })
}
