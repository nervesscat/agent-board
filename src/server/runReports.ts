import { execFileSync } from 'node:child_process'

import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'

import { db, schema } from '#/db'
import { hasGitSide } from '#/lib/kinds'
import { reviewPhaseRuns } from '#/lib/workflow'
import {
  RUN_REPORT_AGENTS,
  RUN_REPORT_COUNTS,
  RUN_REPORT_TIME_KEYS,
  type RunReport,
  type RunReportAgent,
  type RunReportRow,
  type RunReportStep,
  type RunReportTime,
} from '#/lib/runReports'
import type { TimelineHandoff, TimelineSpan } from '#/lib/workTimeline'
import { HttpError, notFound } from './http'
import { listAgents } from './projectAgents'
import { getProject } from './projects'
import { listStages } from './stages'
import { ticketWorkflow } from './workflow'
import { ticketTimeline } from './workTimeline'

/**
 * Run reports: what a subagent records about how it did one run, before it hands back (the templates
 * ship under src/server/skill/review/run-reports). One row per run, so a ticket with three rounds has
 * three hunt reports, each with its round.
 *
 * A run is the span start or the hand-off the board recorded for it (its `runId`, answered when the
 * event is recorded, with the time the board measured). The report takes its agent, round, model and
 * effort from that run, and its start and end from the run's span when one covers it (else the hand-off's
 * own time, to the write). Without a `runId` the duration is unknown (`durationMs` 0): the report keeps its
 * own estimate only as `reportedDurationMs`, and no start or end. Each report carries the review cycle its run
 * started in: a send-back and a later re-entry into review start the next cycle, and the round count
 * restarts with it. Counts are checked against the agent's schema; the prose goes in named sections.
 * Writes are quiet: no activity row, as for the timeline itself.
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

/** A name as it is compared: the last segment of a sub-identity (`orch/hunt-1` is `hunt-1`), lowercased. */
const segment = (name: string) => name.trim().toLowerCase().split('/').at(-1) ?? ''

/**
 * The kind of run a name stands for: a known agent (`hunt`) or that agent's numbered worker (`hunt-1`).
 * A known name wins before the number is stripped, so a project agent actually named `hunt-1` is not
 * folded into `hunt`. A hunt may also carry a word (`hunt-security`, `hunt-security-2`), and Light's one
 * reviewer (`reviewer`) is a hunt; `huntress` or a bare `hunt-` is neither. The one exception to the
 * known-name rule is `reviewer` itself: even where the project has an agent of that name it counts as
 * `hunt`, for the review phases and for its run report alike, so one span or report named `reviewer` and
 * one named `hunt` (the hunt template's name) each clear both flags of Light's one review run.
 */
function runKindOf(name: string, known: Set<string>) {
  const seg = segment(name)
  if (!seg) return null
  if (seg === 'reviewer' && known.has('hunt')) return 'hunt'
  if (known.has(seg)) return seg
  const base = seg.replace(/-\d+$/, '')
  if (base !== seg && known.has(base)) return base
  if (known.has('hunt') && (seg === 'reviewer' || /^hunt-[a-z][a-z0-9_]*(-\d+)?$/.test(seg))) return 'hunt'
  return null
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
 * re-enters review work after a send-back: a move out of a review stage (Approved is still waiting for the
 * merge, so no send-back) to a stage that is not in review, then a later move into a review stage or the
 * start of a review phase's span. The first cycle is 1; each re-entry adds one.
 */
function reviewCycleOf(ticket: schema.Ticket, events: schema.TicketEvent[]): (at: string) => number {
  const stages = listStages(ticket.projectId)
  const kindOfStage = (key: string) => stages.find((s) => s.key === key)?.kind
  const inReview = (key: string) => ['review', 'approved'].includes(kindOfStage(key) ?? '')
  const phases = new Set<string>(reviewPhaseRuns(ticketWorkflow(ticket)).map((p) => p.phase))
  const known = knownKinds(ticket.projectId)
  const reentries: string[] = []
  let sentBack = false
  for (const e of [...events].sort(byTime)) {
    if (e.kind === 'stage') {
      if (inReview(e.fromStage) && !inReview(e.toStage)) sentBack = true
      else if (kindOfStage(e.toStage) === 'review' && sentBack) {
        reentries.push(e.at)
        sentBack = false
      }
    } else if (e.kind === 'span_start' && sentBack && phases.has(runKindOf(e.agent, known) ?? '')) {
      reentries.push(e.at)
      sentBack = false
    }
  }
  return (at) => 1 + reentries.filter((r) => r <= at).length
}

/** A hand-off with the span it briefed: the run that started next of its kind. */
type Briefing = { handoff: TimelineHandoff; span: TimelineSpan }

/**
 * Each hand-off paired with the span it briefed, in time order, one to one per agent and review cycle (a span
 * of another cycle is never chosen, and no span is taken twice). A hand-off names its agent (`to`, required),
 * so it pairs only with a span of that agent: the first unpaired one that starts at or after it; when there is
 * none, the first unpaired one that started before it and after the previous hand-off to that agent (so a span
 * started first and then handed off is paired too). A hand-off with no span left is not paired: it records a
 * run of its own. The hand-off carries no round, so the span's round is the run's. Both the run a report names
 * and the hand-off flag read this pairing, so they agree.
 */
function briefings(
  timeline: { spans: TimelineSpan[]; handoffs: TimelineHandoff[] },
  known: Set<string>,
  cycleOf: (at: string) => number,
): Briefing[] {
  const spans = [...timeline.spans].sort((a, b) => a.start.localeCompare(b.start) || a.id - b.id)
  const taken = new Set<number>()
  const previousHandoff = new Map<string, string>()
  const pairs: Briefing[] = []
  for (const handoff of [...timeline.handoffs].sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id)) {
    if (!runKindOf(handoff.to, known)) continue
    const agent = segment(handoff.to)
    const cycle = cycleOf(handoff.at)
    const after = previousHandoff.get(agent) ?? ''
    previousHandoff.set(agent, handoff.at)
    const candidates = spans.filter(
      (s) => !taken.has(s.id) && segment(s.agent) === agent && cycleOf(s.start) === cycle,
    )
    const span =
      candidates.find((s) => s.start >= handoff.at) ??
      candidates.find((s) => s.start < handoff.at && s.start > after)
    if (!span) continue
    taken.add(span.id)
    pairs.push({ handoff, span })
  }
  return pairs
}

/**
 * The canonical key of a run, by any id that names it: a paired run is its span's, so its span start and its
 * hand-off give the same key; a hand-off with no span is its own. A run has one key, so one report.
 */
function canonicalRun(briefed: Briefing[]) {
  const keys = new Map<number, number>()
  for (const b of briefed) {
    keys.set(b.span.id, b.span.id)
    keys.set(b.handoff.id, b.span.id)
  }
  return (id: number) => keys.get(id) ?? id
}

/**
 * The reports that count, one per run: of the reports that name the same run (by its canonical key), the first
 * written. A report with no runRef names no run and counts on its own.
 */
function countedReports<T extends { id: number; runRef: number | null; createdAt: string }>(
  rows: T[],
  canonical: (id: number) => number,
): T[] {
  const seen = new Set<number>()
  return [...rows]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id)
    .filter((r) => {
      if (r.runRef === null) return true
      const key = canonical(r.runRef)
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
      'the runId the board answered when the run was recorded (start_span, or handoff to the run): the report takes its agent, round, model, effort and start and end from that run',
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
    .max(20)
    .nullable()
    .optional()
    .describe("the review round the run belongs to; null or left out outside a review. The run's round wins"),
  branch: z.string().max(300).optional().describe('the branch the run worked'),
  headSha: z
    .string()
    .max(64)
    .optional()
    .describe("the commit the run worked at: a full SHA, or a short one that resolves in the ticket's repo"),
  briefedBy: z.string().max(80).optional().describe('the orchestrator or agent that briefed this run'),
  startedAt: Moment.optional().describe(
    'your own account of when the run began: kept only when a runId is given to replace it, else dropped',
  ),
  endedAt: Moment.optional().describe(
    'your own account of when the run ended: kept only when a runId is given to replace it, else dropped',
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
      'the prose, one named field per section: brief, readRan, problems, gaps, moreTime, improvements, then the ones of your agent',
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
  let full = ''
  try {
    full = execFileSync(
      'git',
      ['-C', repo!.repoPath, 'rev-parse', '--verify', '--quiet', `${sha}^{commit}`],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 10_000,
      },
    ).trim()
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
  return counts
}

/** One event of a ticket's timeline by its id. */
const eventOf = (id: number) =>
  db.select().from(schema.ticketEvents).where(eq(schema.ticketEvents.id, id)).get()

/**
 * The run a report names, checked against the ticket and the agent: its times, round, model and effort. Its
 * `id` is the run's canonical key, and `ids` every id that names it (its span start and its hand-off).
 */
function runOf(
  ticket: schema.Ticket,
  runId: number,
  agent: string,
  known: Set<string>,
  timeline: { spans: TimelineSpan[] },
  briefed: Briefing[],
  cycleOf: (at: string) => number,
  now: string,
  inputRound: number | null,
) {
  const ev = eventOf(runId)
  if (!ev) throw notFound('run')
  if (ev.ticketId !== ticket.id) throw new HttpError(403, `run ${runId} is not a run of #${ticket.id}`)
  if (ev.kind !== 'span_start' && ev.kind !== 'handoff')
    throw new HttpError(400, `run ${runId} is not a run: a span start or a hand-off is one`)
  const subject = ev.kind === 'span_start' ? ev.agent : ev.toAgent
  const kind = runKindOf(subject, known) ?? segment(subject)
  if (kind !== (runKindOf(agent, known) ?? segment(agent)))
    throw new HttpError(400, `run ${runId} is a run of ${subject}, not of ${agent}`)
  // A sub-agent's run has two ids: its hand-off and the span start that briefed it. Each one's own model and
  // effort are read from the pair, the span's own winning when it gives one.
  const pair = briefed.find((b) => (ev.kind === 'span_start' ? b.span.id === ev.id : b.handoff.id === ev.id))
  const ids = pair ? [pair.span.id, pair.handoff.id] : [ev.id]
  const span =
    ev.kind === 'span_start' ? (timeline.spans.find((s) => s.id === ev.id) ?? null) : (pair?.span ?? null)
  const spanStart = ev.kind === 'span_start' ? ev : span ? eventOf(span.id) : undefined
  const handoff = ev.kind === 'handoff' ? ev : pair ? eventOf(pair.handoff.id) : undefined
  const start = span?.start ?? ev.at
  const end = span && !span.open ? span.end : now
  return {
    id: pair ? pair.span.id : ev.id,
    ids,
    agent: subject,
    round: span ? (span.round ?? null) : inputRound,
    startedAt: start,
    endedAt: end,
    durationMs: Math.max(0, Date.parse(end) - Date.parse(start)),
    model: spanStart?.model || handoff?.model || '',
    effort: spanStart?.effort || handoff?.effort || '',
    cycle: cycleOf(ev.at),
  }
}

/** Store one run report and answer it as it reads back. */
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
  const counts = checkedCounts(agent, known, input.counts ?? {})
  const headSha = resolvedHeadSha(t, input.headSha)
  const own = input.durationMs ?? (ownStart !== null && ownEnd !== null && inOrder ? ownEnd - ownStart : null)
  const now = new Date().toISOString()
  const { events, timeline } = ticketTimeline(t.id)
  const cycleOf = reviewCycleOf(t, events)
  const run =
    input.runId === undefined
      ? null
      : runOf(
          t,
          input.runId,
          agent,
          known,
          timeline,
          briefings(timeline, known, cycleOf),
          cycleOf,
          now,
          input.round ?? null,
        )
  // A run has one report: a second one for the same run is refused, whichever of its ids it names, and the run
  // stays flagged until its own report lands.
  const prior = run
    ? db
        .select({ id: schema.runReports.id })
        .from(schema.runReports)
        .where(inArray(schema.runReports.runRef, run.ids))
        .get()
    : undefined
  if (run && prior)
    throw new HttpError(400, `run ${run.id} already has a report (report ${prior.id}): a run has one report`)
  const row = db
    .insert(schema.runReports)
    .values({
      projectId,
      ticketId: t.id,
      agent: run?.agent ?? agent,
      round: run ? run.round : (input.round ?? null),
      branch: clean(input.branch),
      headSha,
      model: run?.model ?? '',
      effort: run?.effort ?? '',
      runRef: run?.id ?? null,
      reviewCycle: run?.cycle ?? cycleOf(now),
      briefedBy: clean(input.briefedBy),
      startedAt: run?.startedAt ?? null,
      endedAt: run?.endedAt ?? null,
      durationMs: run?.durationMs ?? 0,
      durationSource: run ? 'measured' : 'unknown',
      reportedDurationMs: own,
      time: fullTime(input.time),
      difficulty: input.difficulty ?? null,
      confidence: null,
      unverified: input.unverified ?? [],
      steps: (input.steps ?? []) as RunReportStep[],
      counts,
      sections: input.sections ?? {},
      author: actor,
    })
    .returning()
    .get()
  return row
}

/** One report in full, scoped to its project: another project's is not found. */
export function getReport(projectId: number, reportId: number): RunReport {
  const row = db.select().from(schema.runReports).where(eq(schema.runReports.id, reportId)).get()
  if (!row || row.projectId !== projectId) throw notFound('run report')
  return row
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
    .map(({ report, ticketTitle }) => ({ ...report, ticketTitle }))
}

/** One ticket's reports, newest first (the ticket page's Agents side). */
export function ticketReports(ticketId: number): RunReport[] {
  return db
    .select()
    .from(schema.runReports)
    .where(eq(schema.runReports.ticketId, ticketId))
    .orderBy(desc(schema.runReports.createdAt), desc(schema.runReports.id))
    .all()
}

/** A subagent run the work timeline records that has no report: the hand-off's flag. */
export interface MissingRunReport {
  agent: string
  round: number | null
  /** How many runs it recorded: its spans, plus a hand-off that no span answered. */
  runs: number
  /** How many spans of them. */
  spans: number
  /**
   * How many reports cover them: of that agent and round for the runs a span recorded; for the runs only
   * a hand-off recorded, the reports of that agent written after those hand-offs, one apiece. Fewer than
   * `runs` is what flags it.
   */
  reports: number
  /** The earliest of them. */
  since: string
}

/**
 * The subagent runs of a ticket's work timeline that no report covers, by agent and round: spans whose
 * agent is one of the default subagents or the project's own (a numbered worker counts as its agent),
 * and the hand-offs to one of them that no span answered, which record a run of their own. A hand-off
 * carries a time and an agent, never a round: it is paired with its span as `briefings` pairs them (a span
 * started after it, else one started before it), so the paired run counts once, as the span. A hand-off that
 * fits no span is its own run, with no round, and only a report written after it covers it, one report each:
 * a report from before it never does. Reports are counted one per run (`countedReports`). A group is
 * flagged when it has fewer reports than runs. The orchestrator's own spans name no such agent, so a
 * ticket worked only by the orchestrator has an empty list. Enforcement is a flag: a move to review
 * goes through and answers with this.
 */
export function missingReports(ticketId: number): MissingRunReport[] {
  const t = db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId)).get()
  if (!t) return []
  const known = knownKinds(t.projectId)
  // A span group is one kind and round of one review cycle: a cycle's runs are never another cycle's reports.
  type Group = {
    agent: string
    round: number | null
    cycle: number
    spans: number
    handoffs: number
    since: string
  }
  const reportKey = (kind: string, round: number | null, cycle: number) => `${kind}|${round ?? ''}|${cycle}`
  const groups = new Map<string, Group>()
  const { timeline, events } = ticketTimeline(ticketId)
  const cycleOf = reviewCycleOf(t, events)
  for (const span of timeline.spans) {
    const kind = runKindOf(span.agent, known)
    if (!kind) continue
    const cycle = cycleOf(span.start)
    const key = `span|${reportKey(kind, span.round ?? null, cycle)}`
    const found = groups.get(key)
    if (found) {
      found.spans += 1
      if (span.start < found.since) found.since = span.start
    } else {
      groups.set(key, {
        agent: kind,
        round: span.round ?? null,
        cycle,
        spans: 1,
        handoffs: 0,
        since: span.start,
      })
    }
  }
  // A hand-off briefs the run that starts next of its kind (paired one to one, as runOf reads them); one
  // with no span left to brief records a run of its own. A briefed hand-off does not add a run.
  const briefing = briefings(timeline, known, cycleOf)
  const canonical = canonicalRun(briefing)
  const briefed = new Set(briefing.map((b) => b.handoff.id))
  const unanswered = timeline.handoffs.flatMap((h) => {
    const kind = runKindOf(h.to, known)
    return kind && !briefed.has(h.id) ? [{ agent: kind, at: h.at }] : []
  })
  for (const { agent, at } of unanswered) {
    const key = `handoff|${agent}`
    const found = groups.get(key)
    if (found) {
      found.handoffs += 1
      if (at < found.since) found.since = at
    } else {
      groups.set(key, { agent, round: null, cycle: cycleOf(at), spans: 0, handoffs: 1, since: at })
    }
  }
  if (!groups.size) return []
  const reported = new Map<string, number>()
  const reportsByKind = new Map<string, { at: string; round: number | null; cycle: number }[]>()
  for (const r of countedReports(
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
    canonical,
  )) {
    const kind = runKindOf(r.agent, known) ?? segment(r.agent)
    const cycle = r.cycle ?? cycleOf(r.createdAt)
    const key = reportKey(kind, r.round ?? null, cycle)
    reported.set(key, (reported.get(key) ?? 0) + 1)
    reportsByKind.set(kind, [
      ...(reportsByKind.get(kind) ?? []),
      { at: r.createdAt, round: r.round ?? null, cycle },
    ])
  }
  // One report covers one run: a span group takes the reports of its own round and cycle first (earliest
  // written first), so a hand-off-only run can only be cleared by a report that no span group has counted.
  for (const g of groups.values()) {
    if (g.spans === 0) continue
    const take = Math.min(reported.get(reportKey(g.agent, g.round, g.cycle)) ?? 0, g.spans)
    const pool = reportsByKind.get(g.agent) ?? []
    const taken = pool
      .filter((r) => r.round === g.round && r.cycle === g.cycle)
      .sort((a, b) => a.at.localeCompare(b.at))
      .slice(0, take)
    reportsByKind.set(
      g.agent,
      pool.filter((r) => !taken.includes(r)),
    )
  }
  /**
   * How many of the runs a report covers: a group with spans counts its own round's and cycle's reports; a
   * run only a hand-off recorded needs a report of that agent written after it, one apiece, taken in time
   * order so two such runs need two reports. A report in the hand-off's own millisecond counts: the two
   * cannot be put in order, and refusing it would leave a flag no later report clears.
   */
  const covered = (g: Group) => {
    if (g.spans > 0) return reported.get(reportKey(g.agent, g.round, g.cycle)) ?? 0
    const written = (reportsByKind.get(g.agent) ?? []).map((r) => r.at).sort()
    const times = unanswered
      .filter((h) => h.agent === g.agent)
      .map((h) => h.at)
      .sort()
    let taken = 0
    for (const at of written) if (taken < times.length && at >= times[taken]!) taken += 1
    return taken
  }
  return [...groups.values()]
    .map((g) => ({ ...g, reports: covered(g) }))
    .filter((g) => g.reports < g.spans + g.handoffs)
    .map(({ agent, round, spans, handoffs, reports, since }) => ({
      agent,
      round,
      runs: spans + handoffs,
      spans,
      reports,
      since,
    }))
    .sort((a, b) => a.since.localeCompare(b.since) || a.agent.localeCompare(b.agent))
}

/** A review phase the ticket's last round has fewer runs of than the cycle requires: the hand-off's flag. */
export interface MissingReviewPhase {
  round: number
  phase: string
  /** How many runs the phase needs in a round (two for the hunts, one for each other phase). */
  expected: number
  /** How many the round has: the larger of its spans and its reports of that kind. */
  found: number
}

/**
 * The review phases the ticket's last round lacks. Every round runs the phases of the ticket's effective
 * workflow (`ticketWorkflow`: its own preset, else the project's, with the project's tweaks, for its
 * complexity: Standard spec, env, verify, two hunts, refute and the merge check; Light one hunt; Thorough
 * three hunts; Maximum twice Thorough's); a phase counts as run when a span or a run report of its kind
 * (a numbered worker counts as its agent) carries the round, the larger of the two so one run with a
 * span and a report is one run. The last round is the highest round on any span or report of a review
 * phase, or 1 when the timeline has activity but names no round. Empty when the workflow has no review
 * for the ticket (a low ticket, a review turned off or with no rounds), for a project with no software
 * kind, and for a ticket whose timeline has no activity at all. The intent check is no round phase. Only the runs of the ticket's current review cycle count: a send-back and a re-entry into review start the rounds at 1 again.
 * Enforcement is a flag, never a refusal: a move to review goes through and answers with this.
 */
export function missingReviewPhases(ticketId: number): MissingReviewPhase[] {
  const t = db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId)).get()
  if (!t || !hasGitSide(getProject(t.projectId).kinds)) return []
  const required = reviewPhaseRuns(ticketWorkflow(t))
  if (!required.length) return []
  const { timeline, events } = ticketTimeline(ticketId)
  if (!timeline.spans.length && !timeline.handoffs.length && !timeline.waits.length) return []
  const cycleOf = reviewCycleOf(t, events)
  const known = knownKinds(t.projectId)
  const phases = new Set<string>(required.map((p) => p.phase))
  const canonical = canonicalRun(briefings(timeline, known, cycleOf))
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
    canonical,
  )
  // A run counts with its kind, round and review cycle: a send-back starts the next cycle, and only the
  // runs of the cycle the ticket is in count (a report written before cycles is placed by its write time).
  const spanRuns = timeline.spans.map((s) => ({
    kind: runKindOf(s.agent, known),
    cycle: cycleOf(s.start),
    round: s.round ?? null,
  }))
  const reportRuns = reports.map((r) => ({
    kind: runKindOf(r.agent, known),
    cycle: r.cycle ?? cycleOf(r.createdAt),
    round: r.round ?? null,
  }))
  const usable = (r: { kind: string | null; round: number | null }) =>
    !!r.kind && phases.has(r.kind) && r.round != null
  const all = [...spanRuns, ...reportRuns].filter(usable)
  // The ticket's current cycle is the one it is in now, so a re-entry with no runs yet counts every phase missing.
  const current = cycleOf(new Date().toISOString())
  // The last round is the highest one of the current cycle; a run with no round is not counted.
  const last = Math.max(0, ...all.filter((r) => r.cycle === current).map((r) => r.round!))
  const tally = (runs: typeof spanRuns) => {
    const counts = new Map<string, number>()
    for (const r of runs)
      if (usable(r) && r.cycle === current && r.round === (last || 1))
        counts.set(r.kind!, (counts.get(r.kind!) ?? 0) + 1)
    return counts
  }
  const spans = tally(spanRuns)
  const reported = tally(reportRuns)
  const round = last || 1
  return required.flatMap(({ phase, expected }) => {
    const found = Math.max(spans.get(phase) ?? 0, reported.get(phase) ?? 0)
    return found < expected ? [{ round, phase, expected, found }] : []
  })
}
