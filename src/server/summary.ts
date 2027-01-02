import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lt, max, ne } from 'drizzle-orm'

import { db, schema } from '#/db'
import { type StageKind, URGENT_TODO_DAYS, URGENT_TODO_TAGS } from '#/lib/constants'
import { faultTagOf, leadKindOf } from '#/lib/kindWords'
import { mergeLayout, shownIn } from '#/lib/layout'
import { askingHuman, asksHuman } from '#/lib/needsYou'
import { isClosed, stageColumn } from '#/lib/stages'
import { nextTask } from '#/lib/tasks'
import { activityOf, STALE_MS } from '#/lib/workTimeline'
import { dayBounds } from './activity'
import { listActors } from './actors'
import { chartsWaiting } from './decisionCharts'
import { today } from './daily'
import { inlineExcerpt, pastHeadings } from '#/lib/markdownExcerpt'
import { escapeMarkdown } from '#/lib/markdownPlain'
import { gist, listHumanThreads, listTickets } from './features'
import { pendingInstructionChanges } from './instructionsHistory'
import { pendingWorkflowChanges } from './workflowHistory'
import { moduleOn } from './modules'
import { getProject } from './projects'
import { refreshPrsInBackground } from './prs'
import { listAgents } from './projectAgents'
import { listRepos } from './repos'
import { reportDueFor } from './reportDue'
import { idsIn, type Picked, projectError, type ProjectError } from './scope'
import { listStages, startStage, type Stage } from './stages'
import { slices } from './turns'
import { timelinesFor } from './workTimeline'

/**
 * The one-glance picture of a project (or of every project): what waits on the human, what is in
 * progress, what got done today, what is next, and what carries over from before today. Read by the
 * Home and Overview pages and by agents starting a session (`get_summary`).
 */

const DAY_MS = 86_400_000

/** Worked on, waiting on the human, or handed off: a ticket in any of these is in progress. */
const IN_PROGRESS: StageKind[] = ['active', 'blocked', 'review', 'approved']
const inProgress = (kind: StageKind | undefined) => !!kind && IN_PROGRESS.includes(kind)

/** A stage that parks work for later instead of lining it up next (Backlog, Icebox, Someday…). */
const BACKLOG = /backlog|icebox|someday|later|parking/i
export const isBacklog = (s: Pick<Stage, 'key' | 'name'>) => BACKLOG.test(s.key) || BACKLOG.test(s.name)

/**
 * The top-level ticket of a ticket's family: the ticket itself when it is top-level, else its highest
 * ancestor in `byId`. Needs you counts a family (a top-level ticket and its lanes, to any depth) once.
 */
export function familyRoot<T extends { id: number; parentId: number | null }>(t: T, byId: Map<number, T>): T {
  let root = t
  while (root.parentId) {
    const parent = byId.get(root.parentId)
    if (!parent) break
    root = parent
  }
  return root
}

/** A ticket as `listTickets` reads it. */
type Row = ReturnType<typeof listTickets>[number]

/** A ticket that was already in progress before today. */
export interface CarryOver {
  id: number
  title: string
  status: string
  kind: StageKind
  assignee: string
  since: string
  /** Calendar days since it started. */
  days: number
  lastPost: Post | null
  stale: boolean
}

export interface SummaryOptions {
  /** The names the human signs in under; every human the board has seen when left out. */
  humans?: string[]
  /** The moment the summary is taken; now unless a test pins it. */
  now?: Date
  /** Refresh stale PR queues from GitHub in the background (the next read sees them). */
  refreshPrs?: boolean
}

export type Post = { ticketId: number; author: string; text: string; createdAt: string }

/** What a summary is of: its moment, the human's names and the projects. */
function summaryScope(asked: number | readonly number[] | undefined, opts: SummaryOptions) {
  const now = opts.now ?? new Date()
  const date = today(now)
  const humans = opts.humans ?? listActors().flatMap((a) => (a.kind === 'human' ? [a.name] : []))
  const several = typeof asked === 'object' ? idsIn(schema.projects.id, asked) : undefined
  const projects =
    typeof asked === 'number' && asked
      ? [getProject(asked)]
      : db.select().from(schema.projects).where(several).orderBy(asc(schema.projects.name)).all()
  if (opts.refreshPrs) for (const p of projects) if (moduleOn(p.id, 'nav.prs')) refreshPrsInBackground(p.id)
  return { ctx: { now, date, humans }, projects, head: { date, generatedAt: now.toISOString() } }
}

/** One project's summary, or every project's (one block each, by name). */
export function getSummary(projectId: number | undefined, opts: SummaryOptions = {}) {
  const { ctx, projects, head } = summaryScope(projectId, opts)
  return {
    ...head,
    projects: projects.map((p) => {
      const steps = projectSummary(p, ctx)
      for (;;) {
        const step = steps.next()
        if (step.done) return step.value
      }
    }),
  }
}

/**
 * `getSummary`, giving the event loop its turn between its reads: on a big project they hold the server
 * for a while together. What is written between two of them shows in the later one, as it would in a
 * summary asked for a moment later. A project deleted meanwhile is left out (not found, when it was the
 * one asked for).
 */
export async function getSummaryInTurns(
  projectId: number | undefined,
  opts: SummaryOptions = {},
): Promise<Summary> {
  const summary = await summaryInTurns(projectId, opts, (_project, err) => {
    throw err
  })
  if (projectId && !summary.projects.length) getProject(projectId)
  return summary
}

/** `getSummaryInTurns` of several projects, a block each, by name. One that fails is named, without its block. */
export async function combinedSummary(
  { projects }: Picked,
  opts: SummaryOptions = {},
): Promise<Summary & { errors: ProjectError[] }> {
  const errors: ProjectError[] = []
  const summary = await summaryInTurns(
    projects.map((p) => p.id),
    opts,
    (project, err) => errors.push(projectError(project, err)),
  )
  return { ...summary, errors }
}

async function summaryInTurns(
  asked: number | readonly number[] | undefined,
  opts: SummaryOptions,
  onError: (project: schema.Project, err: unknown) => void,
) {
  const { ctx, projects, head } = summaryScope(asked, opts)
  const pause = slices()
  const summaries: ProjectSummary[] = []
  const there = (id: number) =>
    !!db.select({ id: schema.projects.id }).from(schema.projects).where(eq(schema.projects.id, id)).get()
  for (const p of projects) {
    const steps = projectSummary(p, ctx)
    try {
      while (there(p.id)) {
        const step = steps.next()
        if (step.done) summaries.push(step.value)
        await pause()
        if (step.done) break
      }
    } catch (err) {
      onError(p, err)
    }
  }
  return { ...head, projects: summaries }
}

export type Summary = ReturnType<typeof getSummary>
export type ProjectSummary = Summary['projects'][number]

/**
 * A project summary's decision cards before a hidden PR queue takes its PR tickets' cards out of
 * `needsYou.decisions`. Kept beside the summary, not in it: the decision-waiting alert reads them, so a
 * PR's decision still reminds the human, and no REST or MCP output carries them.
 */
const decisionsBeforeLayout = new WeakMap<object, ProjectSummary['needsYou']['decisions']>()
export const decisionsOfSummary = (summary: object) => decisionsBeforeLayout.get(summary) ?? []

/**
 * A project's summary, read in steps: each `yield` is a place where a reader that must not hold the server
 * stops for a moment (getSummaryInTurns). Nothing after one relies on the database being as it was before.
 */
function* projectSummary(project: schema.Project, ctx: { now: Date; date: string; humans: string[] }) {
  const { now, date, humans } = ctx
  const { from, to } = dayBounds(date)
  const stages = listStages(project.id)
  const stageByKey = new Map(stages.map((s) => [s.key, s]))
  const kind = (status: string) => stageByKey.get(status)?.kind
  // Archived tickets are left out here, lanes of archived tickets with them.
  const tickets = listTickets(project.id)
  const byId = new Map(tickets.map((t) => [t.id, t]))
  const ids = tickets.map((t) => t.id)
  const top = tickets.filter((t) => t.parentId === null)
  const children = new Map<number, Row[]>()
  for (const t of tickets) if (t.parentId) children.set(t.parentId, [...(children.get(t.parentId) ?? []), t])
  const below = (id: number): number[] =>
    (children.get(id) ?? []).flatMap((lane) => [lane.id, ...below(lane.id)])
  const parentOf = (t: Row) => {
    const p = t.parentId ? byId.get(t.parentId) : undefined
    return p ? { id: p.id, title: p.title } : null
  }
  const parse = moveParser(stages)
  yield

  // --- needs you ---
  // A PR's own ticket is not in the lists above: its decisions and threads show here as PR rows (`prTicket`).
  const prTicketRows = db
    .select()
    .from(schema.tickets)
    .where(
      and(
        eq(schema.tickets.projectId, project.id),
        isNotNull(schema.tickets.prId),
        isNull(schema.tickets.archivedAt),
      ),
    )
    .all()
  const prTicketById = new Map(prTicketRows.map((t) => [t.id, t]))
  /** A ticket's stage kind, a PR's own ticket included: what decides whether its entries ask the human. */
  const kindOfTicket = (ticketId: number): StageKind | undefined => {
    const t = byId.get(ticketId) ?? prTicketById.get(ticketId)
    return t ? kind(t.status) : undefined
  }
  const deciding = [...ids, ...prTicketRows.map((t) => t.id)]
  const decisions = deciding.length
    ? askingHuman(
        db
          .select({
            id: schema.updates.id,
            ticketId: schema.updates.ticketId,
            author: schema.updates.author,
            body: schema.updates.body,
            decision: schema.updates.decision,
            archiveTickets: schema.updates.archiveTickets,
            createdAt: schema.updates.createdAt,
          })
          .from(schema.updates)
          .where(
            and(
              inArray(schema.updates.ticketId, deciding),
              isNotNull(schema.updates.decision),
              isNull(schema.updates.decidedAt),
            ),
          )
          .orderBy(desc(schema.updates.createdAt))
          .all(),
        kindOfTicket,
        // An archive request is only ever asked on a finished ticket: it must stay answerable.
        (d) => !!d.archiveTickets,
      ).map((d) => ({
        postId: d.id,
        ticketId: d.ticketId,
        ticketTitle: (byId.get(d.ticketId) ?? prTicketById.get(d.ticketId))?.title ?? '',
        prTicket: prTicketById.has(d.ticketId),
        question: gist(d.body),
        options: d.decision?.length ?? 0,
        author: d.author,
        createdAt: d.createdAt,
      }))
    : []
  const repos = listRepos(project.id)
  const repoName = (id: number | null) => repos.find((r) => r.id === id)?.name ?? null
  // Someone else's open PRs the human has not approved and has no comments waiting on.
  const prsToReview = db
    .select()
    .from(schema.prs)
    .where(
      and(
        eq(schema.prs.projectId, project.id),
        eq(schema.prs.open, true),
        eq(schema.prs.involvesMe, true),
        eq(schema.prs.waitingOn, 'me'),
        eq(schema.prs.reviewStage, 'pending'),
        eq(schema.prs.hold, false),
      ),
    )
    .orderBy(desc(schema.prs.updatedAt))
    .all()
    .map((p) => ({
      id: p.id,
      number: p.number,
      title: p.title,
      url: p.url,
      repo: repos.length > 1 ? repoName(p.repoId) : null,
      author: p.author,
      isDraft: p.isDraft,
      updatedAt: p.updatedAt,
    }))
  const prQueueHidden = !moduleOn(project.id, 'nav.prs')
  yield
  const threads = humans.length
    ? askingHuman(
        // A thread the summary does not show is not built, since its title and last line parse markdown: one on
        // a ticket that does not ask the human; while the PR queue is hidden, a PR's own ticket's and a PR review's.
        listHumanThreads(project.id, humans, (last, ticketId) => {
          if (
            prQueueHidden &&
            (last.parentType === 'review' || (ticketId !== null && prTicketById.has(ticketId)))
          )
            return false
          return (
            ticketId === null ||
            ((byId.has(ticketId) || prTicketById.has(ticketId)) && asksHuman(kindOfTicket(ticketId)))
          )
        }),
        kindOfTicket,
      ).map(({ as: _as, ...th }) => ({
        ...th,
        prTicket: th.ticketId !== null && prTicketById.has(th.ticketId),
      }))
    : []
  yield
  // Tasks and subtasks tagged blocked on the human, on work still going: not on a done or cancelled
  // ticket, nor under one (a cancelled lane's tasks are out of the work, as in the rollup).
  const closed = (t: Row | undefined): boolean =>
    !!t &&
    (kind(t.status) === 'done' ||
      kind(t.status) === 'cancelled' ||
      closed(t.parentId ? byId.get(t.parentId) : undefined))
  const live = tickets.filter((t) => t.blockedTasks > 0 && !closed(t)).map((t) => t.id)
  const taskRows = live.length
    ? db
        .select()
        .from(schema.tasks)
        .where(inArray(schema.tasks.ticketId, live))
        .orderBy(asc(schema.tasks.position), asc(schema.tasks.id))
        .all()
    : []
  const taskText = new Map(taskRows.map((task) => [task.id, task.text]))
  // Only the step a ticket (or lane) works next — its first open task with no open subtask — is one
  // a blocked tag really stops. A blocked step further down stays counted on the ticket, not surfaced.
  const ownTasks = new Map<number, typeof taskRows>()
  for (const task of taskRows) ownTasks.set(task.ticketId, [...(ownTasks.get(task.ticketId) ?? []), task])
  const nextId = new Map([...ownTasks].map(([id, own]) => [id, nextTask(own)?.id ?? null]))
  const order = new Map(live.map((id, i) => [id, i]))
  const blockedTasks = askingHuman(
    taskRows
      .filter((task) => task.blocked && !task.done && nextId.get(task.ticketId) === task.id)
      .sort((a, b) => order.get(a.ticketId)! - order.get(b.ticketId)!)
      .map((task) => {
        const t = byId.get(task.ticketId)!
        return {
          taskId: task.id,
          text: task.text,
          reason: task.blockedReason,
          // The task it is a step of, when it is a subtask.
          parentTask: task.parentId ? (taskText.get(task.parentId) ?? null) : null,
          ticketId: t.id,
          ticketTitle: t.title,
          status: t.status,
          // The ticket it is a lane of.
          parent: parentOf(t),
        }
      }),
    kindOfTicket,
  )
  // Active tickets and lanes nobody was heard from on for longer than the project allows (the work timeline).
  // A closed ticket has no state, waits on nobody and is in no list below: its history is not read.
  const unclosed = tickets.filter((t) => !isClosed(kind(t.status) ?? 'open'))
  yield
  const timelines = timelinesFor(unclosed, now)
  yield
  const stalled = unclosed
    .flatMap((t) => {
      const state = timelines.get(t.id)!.timeline.liveness?.state
      const s = timelines.get(t.id)!.timeline.stalled
      return state === 'stalled' && s
        ? [
            {
              ticketId: t.id,
              title: t.title,
              status: t.status,
              assignee: t.assignee,
              parent: parentOf(t),
              lastSignalAt: s.since,
              lastAgent: s.lastAgent,
              lastBy: s.lastBy,
              lastFrom: s.lastFrom,
              // The open spans and waits and the last heard, so the stall says why (the same read as `stalled`).
              activity: activityOf(timelines.get(t.id)!.timeline),
            },
          ]
        : []
    })
    .sort((a, b) => Date.parse(a.lastSignalAt) - Date.parse(b.lastSignalAt))
  // A run whose lease expired with its span still open: the agent is gone, which is not the human's turn.
  // It has its own block, outside Needs you, and is not counted in `needsYou.total`.
  const lostContact = unclosed
    .flatMap((t) => {
      const l = timelines.get(t.id)!.timeline.liveness
      if (l?.state !== 'lost') return []
      return [
        {
          ticketId: t.id,
          title: t.title,
          status: t.status,
          assignee: t.assignee,
          parent: parentOf(t),
          agent: l.agent,
          phase: l.phase,
          since: l.since,
          lastSignalAt: l.lastSignalAt,
          lastWordAt: l.lastWordAt,
          silentMinutes: l.silentMinutes,
          spans: l.spans,
          activity: activityOf(timelines.get(t.id)!.timeline),
        },
      ]
    })
    .sort((a, b) => Date.parse(a.lastSignalAt) - Date.parse(b.lastSignalAt))
  // Tickets that waited too long: in a review stage, or in To do (the project's start stage), longer than
  // the project's setting; a Bug or Security ticket in To do after a day. Waiting counts from the stage the
  // ticket entered (the work timeline's `stage.since`). A review ticket listed here is not in `reviews`.
  const todoStage = startStage(stages)
  const inTodo = (t: Row) => todoStage.kind === 'open' && t.status === todoStage.key
  // The fault tag of the project's lead kind is urgent too: a revision in art is what a bug is in software.
  const urgentTags = new Set<string>(
    [...URGENT_TODO_TAGS, faultTagOf(leadKindOf(project.kinds, project.principalKind))].map((tag) =>
      tag.toLowerCase(),
    ),
  )
  const waitLimitDays = (t: Row) =>
    inTodo(t) && t.tags.some((tag) => urgentTags.has(tag.trim().toLowerCase()))
      ? URGENT_TODO_DAYS
      : project.waitingLongDays
  const waiting = tickets.flatMap((t) => {
    // A cancelled or done ticket, or a lane under one, asks nothing (as in blocked tasks above).
    if (closed(t)) return []
    const inReview = kind(t.status) === 'review' && !t.approvedAt && t.status !== 'approved'
    if (!inReview && !inTodo(t)) return []
    const { since } = timelines.get(t.id)!.timeline.stage
    const waitedMs = now.getTime() - Date.parse(since)
    if (waitedMs <= waitLimitDays(t) * DAY_MS) return []
    return [
      {
        ticketId: t.id,
        title: t.title,
        status: t.status,
        assignee: t.assignee,
        parent: parentOf(t),
        // In a review stage (else in To do): the review list counts it, the To do one does not.
        review: inReview,
        // When the ticket entered its stage, and how long it has waited since (milliseconds).
        since,
        waitedMs,
      },
    ]
  })
  // The last summary line of each: the first line of its newest summary version that says something (not its
  // opening heading alone), null without one.
  const summaryLine = new Map<number, string | null>()
  if (waiting.length) {
    const versions = db
      .select({ ticketId: schema.updates.ticketId, body: schema.updates.body })
      .from(schema.updates)
      .where(
        and(
          inArray(
            schema.updates.ticketId,
            waiting.map((w) => w.ticketId),
          ),
          eq(schema.updates.summary, true),
        ),
      )
      .orderBy(desc(schema.updates.createdAt), desc(schema.updates.id))
      .all()
    for (const v of versions) if (!summaryLine.has(v.ticketId)) summaryLine.set(v.ticketId, firstLine(v.body))
  }
  // A family (a top-level ticket and its lanes) is listed once: when the ticket itself waits, its row
  // is the family's; when only lanes do, the family's row points at the top-level ticket and carries
  // the longest-waiting lane's facts, with the root's assignee when it has one. `lane` names that lane:
  // the stage and the wait are its own, not those of the ticket the row is titled by.
  const waitingFamilies = new Map<number, { root: Row; rows: typeof waiting }>()
  for (const row of waiting) {
    const root = familyRoot(byId.get(row.ticketId)!, byId)
    const family = waitingFamilies.get(root.id)
    if (family) family.rows.push(row)
    else waitingFamilies.set(root.id, { root, rows: [row] })
  }
  const waitingLong = [...waitingFamilies.values()]
    .map(({ root, rows }) => {
      const own = rows.find((r) => r.ticketId === root.id)
      if (own) return { ...own, lane: null, lastSummary: summaryLine.get(own.ticketId) ?? null }
      const rep = [...rows].sort(
        (a, b) => Date.parse(a.since) - Date.parse(b.since) || a.ticketId - b.ticketId,
      )[0]!
      return {
        ticketId: root.id,
        title: root.title,
        status: rep.status,
        assignee: root.assignee || rep.assignee,
        parent: null,
        lane: { id: rep.ticketId, title: rep.title },
        review: rep.review,
        since: rep.since,
        waitedMs: rep.waitedMs,
        lastSummary: summaryLine.get(rep.ticketId) ?? null,
      }
    })
    .sort((a, b) => Date.parse(a.since) - Date.parse(b.since) || a.ticketId - b.ticketId)
  const waitingRoots = new Set(waitingLong.map((w) => w.ticketId))
  // Not what is approved already: a ticket judged by the human, or one in the Approved stage (a lane
  // is judged by moving there), which is listed as approved, to merge below. A family waiting long is
  // already listed there, once; among the rest a family is one entry too: the parent's own row when
  // it is in review, else one lane's row under the parent (`lane` names it).
  const reviewFamilies = new Map<number, { root: Row; rows: Row[] }>()
  for (const t of tickets) {
    if (!(kind(t.status) === 'review' && !t.approvedAt && t.status !== 'approved') || closed(t)) continue
    const root = familyRoot(t, byId)
    if (waitingRoots.has(root.id)) continue
    const family = reviewFamilies.get(root.id)
    if (family) family.rows.push(t)
    else reviewFamilies.set(root.id, { root, rows: [t] })
  }
  const reviews = [...reviewFamilies.values()].map(({ root, rows }) => {
    const own = rows.find((r) => r.id === root.id)
    const rep = own ?? rows[0]!
    const timeline = timelines.get(rep.id)!.timeline
    return {
      id: root.id,
      title: root.title,
      status: rep.status,
      parent: parentOf(root),
      lane: own ? null : { id: rep.id, title: rep.title },
      assignee: own ? root.assignee : root.assignee || rep.assignee,
      prNumber: rep.prNumber,
      updatedAt: rep.updatedAt,
      // The stage entered, so the row counts its wait from it and not from `updatedAt`.
      stage: timeline.stage,
      waitingOnHuman: timeline.waitingOnHuman,
    }
  })
  // The last handed over first, by the wait each row shows: `updatedAt` also moves when the board ticks a phase.
  reviews.sort((a, b) => Date.parse(b.stage.since) - Date.parse(a.stage.since) || b.id - a.id)
  // Open waits on the human on work still going. A ticket already asking with an open decision card
  // is listed once, as that card.
  const decided = new Set(decisions.map((d) => d.ticketId))
  const humanWaits = tickets
    .filter((t) => kind(t.status) === 'active' && !closed(t) && !decided.has(t.id))
    .flatMap((t) =>
      timelines
        .get(t.id)!
        .timeline.waits.filter((w) => (w.open || w.autoClosed) && w.reason === 'human')
        .map((w) => ({
          waitId: w.id,
          ticketId: t.id,
          ticketTitle: t.title,
          status: t.status,
          assignee: t.assignee,
          parent: parentOf(t),
          agent: w.agent,
          note: w.note,
          since: w.start,
        })),
    )
    .sort((a, b) => Date.parse(a.since) - Date.parse(b.since))

  yield
  // --- in progress: since when and the last progress post, for every ticket in progress ---
  const working = top.filter((t) => inProgress(kind(t.status)))
  // When the work started is on the ticket; only tickets that predate that are read from the log.
  const unstarted = working.filter((t) => !t.startedAt).map((t) => t.id)
  const events = unstarted.length
    ? db
        .select()
        .from(schema.activity)
        .where(
          and(
            eq(schema.activity.refType, 'ticket'),
            eq(schema.activity.kind, 'ticket'),
            inArray(schema.activity.refId, unstarted),
          ),
        )
        .orderBy(asc(schema.activity.createdAt), asc(schema.activity.id))
        .all()
    : []
  const scope = new Map(working.map((t) => [t.id, [t.id, ...below(t.id)]]))
  const lastPosts = lastProgressPosts([...scope.values()].flat())
  const lastPost = (id: number): Post | null =>
    (scope.get(id) ?? [])
      .map((x) => lastPosts.get(x))
      .filter((p) => p !== undefined)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
  const previews = previewsOf([...scope.values()].flat())
  const preview = (id: number) =>
    (scope.get(id) ?? []).map((x) => previews.get(x)).find((p) => p !== undefined) ?? null
  const rank = (status: string) => {
    const i = stages.findIndex((s) => s.key === status)
    return i < 0 ? stages.length : i
  }
  const startOfToday = new Date(`${date}T00:00:00`).getTime()
  const progress = working
    .map((t) => {
      const since =
        t.startedAt ??
        progressSince(
          t,
          events.filter((e) => e.refId === t.id),
          parse,
        )
      const post = lastPost(t.id)
      return {
        id: t.id,
        title: t.title,
        status: t.status,
        kind: kind(t.status)!,
        assignee: t.assignee,
        reserved: t.reserved,
        decisions: t.decisions,
        blockedTasks: t.blockedTasks,
        blockedNext: t.blockedNext,
        rollup: t.rollup,
        lanes: t.lanes.total,
        lastPost: post,
        preview: preview(t.id),
        since,
        // Calendar days since it started, 0 when it started today.
        days: Math.round((startOfToday - new Date(`${today(new Date(since))}T00:00:00`).getTime()) / DAY_MS),
        // Handed off for review, it waits on the human rather than on its own posts.
        // Active and silent past the project's threshold (the work timeline's rule).
        stalled: !!timelines.get(t.id)!.timeline.stalled,
        // What the ticket is doing now, with the per-agent facts behind it.
        liveness: timelines.get(t.id)!.timeline.liveness,
        // The facts the one work-state line reads: its stage and when it entered it, the last progress
        // post on it or a lane, and whether the human's turn is a fact the board already counts.
        stage: timelines.get(t.id)!.timeline.stage,
        progressAt: timelines.get(t.id)!.timeline.progressAt,
        waitingOnHuman: timelines.get(t.id)!.timeline.waitingOnHuman,
        // The open spans and waits, and who was last heard from (the same read as `stalled`).
        activity: activityOf(timelines.get(t.id)!.timeline),
        stale:
          kind(t.status) !== 'review' &&
          kind(t.status) !== 'approved' &&
          now.getTime() - new Date(post?.createdAt ?? since).getTime() > STALE_MS,
        updatedAt: t.updatedAt,
      }
    })
    // Those at work by their last change; those waiting for a look or a merge by the wait they show, as above.
    .sort(
      (a, b) =>
        rank(a.status) - rank(b.status) ||
        (a.kind === 'review' || a.kind === 'approved'
          ? Date.parse(b.stage.since) - Date.parse(a.stage.since)
          : 0) ||
        b.updatedAt.localeCompare(a.updatedAt),
    )

  yield
  // --- done today ---
  const todays = db
    .select()
    .from(schema.activity)
    .where(
      and(
        eq(schema.activity.projectId, project.id),
        eq(schema.activity.refType, 'ticket'),
        eq(schema.activity.kind, 'ticket'),
        gte(schema.activity.createdAt, from),
        lt(schema.activity.createdAt, to),
      ),
    )
    .orderBy(asc(schema.activity.createdAt), asc(schema.activity.id))
    .all()
  const doneAt = new Map<number, string>()
  for (const e of todays) {
    const t = e.refId === null ? undefined : byId.get(e.refId)
    if (t && kind(t.status) === 'done' && parse(e.text)?.to.kind === 'done') doneAt.set(t.id, e.createdAt)
  }
  const doneTickets = [...doneAt]
    .map(([id, at]) => {
      const t = byId.get(id)!
      return { id, title: t.title, status: t.status, parent: parentOf(t), assignee: t.assignee, doneAt: at }
    })
    .sort((a, b) => b.doneAt.localeCompare(a.doneAt))
  // A PR leaves the open queue when it is merged or closed, once: fetching it merged again on a later
  // day does not move when it left.
  const closedPrs = db
    .select()
    .from(schema.prs)
    .where(
      and(
        eq(schema.prs.projectId, project.id),
        eq(schema.prs.open, false),
        eq(schema.prs.involvesMe, true),
        gte(schema.prs.closedAt, from),
        lt(schema.prs.closedAt, to),
      ),
    )
    .orderBy(desc(schema.prs.closedAt))
    .all()
    .map((p) => ({
      id: p.id,
      number: p.number,
      title: p.title,
      url: p.url,
      repo: repos.length > 1 ? repoName(p.repoId) : null,
      closedAt: p.closedAt!,
      tickets: tickets
        .filter(
          (t) =>
            (t.repoId ?? repos[0]?.id) === p.repoId &&
            (t.prNumber === p.number || (t.prNumber === null && !!t.branch && t.branch === p.headRef)),
        )
        .map((t) => ({ id: t.id, title: t.title })),
    }))
  const activity =
    db
      .select({ n: count() })
      .from(schema.activity)
      .where(
        and(
          eq(schema.activity.projectId, project.id),
          gte(schema.activity.createdAt, from),
          lt(schema.activity.createdAt, to),
        ),
      )
      .get()?.n ?? 0

  yield
  // Orchestrators' changes of the project's instructions, applied and waiting on the human's review.
  const instructionsShown = moduleOn(project.id, 'nav.instructions')
  const instructionChanges = (instructionsShown ? pendingInstructionChanges(project.id) : []).map((c) => ({
    changeId: c.id,
    projectId: c.projectId,
    changedBy: c.changedBy,
    role: c.role,
    createdAt: c.createdAt,
    excerpt: excerpt(c.newValue),
    revertable: c.revertable,
  }))

  // Orchestrators' changes of the project's workflow (or a ticket's), applied and waiting on the human's review,
  // or reviewed while they still block an older pending one (reviewed: true).
  const workflowChanges = pendingWorkflowChanges(project.id).map((c) => ({
    changeId: c.id,
    projectId: c.projectId,
    ticketId: c.ticketId,
    changedBy: c.changedBy,
    role: c.role,
    createdAt: c.createdAt,
    revertable: c.revertable,
    reviewed: c.state === 'accepted',
  }))

  // Decision charts that wait for the human's approval: nothing of their tickets is built before it.
  const charts = chartsWaiting(project.id)

  // A menu page the layout hides raises nothing here: its rows and its tickets' entries are left out.
  const shownDecisions = prQueueHidden ? decisions.filter((d) => !d.prTicket) : decisions
  // The PR queue's threads: a PR's own ticket's, and a PR review's (its review result, no ticket).
  const shownThreads = prQueueHidden
    ? threads.filter((th) => !th.prTicket && th.parentType !== 'review')
    : threads
  const shownPrs = prQueueHidden ? [] : prsToReview
  const shownClosedPrs = prQueueHidden ? [] : closedPrs
  const shownInstructionChanges = instructionsShown ? instructionChanges : []
  const shownWorkflowChanges = moduleOn(project.id, 'nav.workflow') ? workflowChanges : []

  // --- next: the head of the first open column that lines work up (not a backlog) ---
  const open = stages.filter((s) => s.kind === 'open')
  const nextStage = open.find((s) => !isBacklog(s)) ?? open.at(-1) ?? null
  const column = nextStage ? stageColumn(top, nextStage.key) : []

  const summary = {
    // `overview`: the cards its Overview shows, in order (the project's layout), for Home too.
    project: {
      id: project.id,
      name: project.name,
      overview: shownIn(mergeLayout(project.layout), 'overview'),
    },
    stages: stages.map(({ key, name, kind, color }) => ({ key, name, kind, color })),
    agents: listAgents(project.id).map(({ id, name, avatarUrl, character }) => ({
      id,
      name,
      avatarUrl,
      character,
    })),
    needsYou: {
      decisions: shownDecisions,
      humanWaits,
      prs: shownPrs,
      threads: shownThreads,
      reviews,
      waitingLong,
      blockedTasks,
      instructionChanges: shownInstructionChanges,
      workflowChanges: shownWorkflowChanges,
      charts,
      stalled,
      total:
        shownDecisions.length +
        humanWaits.length +
        shownPrs.length +
        shownThreads.length +
        reviews.length +
        waitingLong.length +
        blockedTasks.length +
        shownInstructionChanges.length +
        shownWorkflowChanges.length +
        charts.length +
        stalled.length,
    },
    // The tickets in an approved-kind stage: the human's go-ahead to merge, which an orchestrator merges without asking again.
    approvedToMerge: tickets
      .filter((t) => kind(t.status) === 'approved')
      .map((t) => ({
        ticketId: t.id,
        title: t.title,
        prNumber: t.prNumber,
        label: 'approved, to merge' as const,
      })),
    inProgress: progress.filter((t) => t.kind !== 'review' && t.kind !== 'approved'),
    // Lost contact: outside Needs you and its count (the facts are per agent, not per ticket).
    lostContact,
    doneToday: { tickets: doneTickets, prs: shownClosedPrs, activity },
    next: {
      stage: nextStage ? { key: nextStage.key, name: nextStage.name } : null,
      tickets: column.slice(0, 5).map((t) => ({
        id: t.id,
        title: t.title,
        assignee: t.assignee,
        reserved: t.reserved,
        tags: t.tags,
        rollup: t.rollup,
        updatedAt: t.updatedAt,
      })),
      total: column.length,
      blocked: top.filter((t) => kind(t.status) === 'blocked').length,
      backlog: top.filter((t) => kind(t.status) === 'open' && t.status !== nextStage?.key).length,
    },
    carryingOver: progress.filter((t) => new Date(t.since).getTime() < startOfToday),
    // The project's report, while the board is reminding about it (due soon, or missing): null otherwise.
    reportDue: reportDueFor(project.id, now),
  }
  decisionsBeforeLayout.set(summary, decisions)
  return summary
}

/** The first line of a post that says something: past its opening headings, or the heading when there is no more. */
const firstLine = (body: string): string | null =>
  pastHeadings(body)
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean) ?? null

/** Markdown as one inline flow, its formatting kept, cut to `max` visible characters. */
export function excerpt(body: string, max = 200) {
  return inlineExcerpt(body, max)
}

type Move = { from: Stage | null; to: Stage }

/**
 * Reads the stage moves the activity log spells out with stage names: an edit or a claim
 * ("(status To do → In progress)"), and the human's verdict ("approved … (Done)", "(back to …)").
 * A name the project no longer has (a renamed stage) is not recognised, and the line is skipped.
 */
export function moveParser(stages: Stage[]): (text: string) => Move | null {
  // The log writes a stage's name as `escapeMarkdown` leaves it (Done \[prod\]); a name written plain reads too.
  const byName = new Map<string, Stage>()
  for (const s of stages) byName.set(escapeMarkdown(s.name), s).set(s.name, s)
  if (!byName.size) return () => null
  const names = [...byName.keys()]
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  const status = new RegExp(`\\(status (${names}) → (${names})(?:,|\\))`)
  const verdict = new RegExp(`^(?:approved|disapproved) .*\\((${names})\\)$`)
  const back = new RegExp(`\\(back to (${names})\\)$`)
  return (text) => {
    const m = status.exec(text)
    if (m) return { from: byName.get(m[1]!)!, to: byName.get(m[2]!)! }
    const v = verdict.exec(text) ?? back.exec(text)
    return v ? { from: null, to: byName.get(v[1]!)! } : null
  }
}

/**
 * When the ticket's current stretch in progress began, from its log (oldest first): the move into an
 * in-progress stage, or a claim while it was not known to be out of progress. Its creation when the
 * log does not say (it was created in progress, or moved before the log knew the stage's name). Only
 * for a ticket without `startedAt`, which says it directly.
 */
export function progressSince(
  t: Pick<schema.Ticket, 'createdAt'>,
  events: Pick<schema.Activity, 'text' | 'createdAt'>[],
  parse: (text: string) => Move | null,
): string {
  let since: string | null = null
  let working: boolean | null = null
  for (const e of events) {
    const move = parse(e.text)
    if (move) {
      working = inProgress(move.to.kind)
      if (!working) since = null
      else if (!since) since = move.from && inProgress(move.from.kind) ? t.createdAt : e.createdAt
    } else if (!since && working !== false && /^(?:claimed|took over) /.test(e.text)) since = e.createdAt
  }
  return since ?? t.createdAt
}

/** Each ticket's newest progress post (gist, author, when), in two reads whatever the number of tickets. */
export function lastProgressPosts(ids: number[]): Map<number, Post> {
  const out = new Map<number, Post>()
  if (!ids.length) return out
  const newest = db
    .select({ ticketId: schema.updates.ticketId, at: max(schema.updates.createdAt) })
    .from(schema.updates)
    .where(and(inArray(schema.updates.ticketId, ids), eq(schema.updates.progress, true)))
    .groupBy(schema.updates.ticketId)
    .all()
  const at = new Map(newest.map((r) => [r.ticketId, r.at]))
  if (!at.size) return out
  const rows = db
    .select({
      ticketId: schema.updates.ticketId,
      author: schema.updates.author,
      body: schema.updates.body,
      createdAt: schema.updates.createdAt,
    })
    .from(schema.updates)
    .where(
      and(
        inArray(schema.updates.ticketId, [...at.keys()]),
        inArray(
          schema.updates.createdAt,
          [...at.values()].filter((v) => v !== null),
        ),
        eq(schema.updates.progress, true),
      ),
    )
    .orderBy(desc(schema.updates.id))
    .all()
  for (const r of rows)
    if (r.createdAt === at.get(r.ticketId) && !out.has(r.ticketId))
      out.set(r.ticketId, {
        ticketId: r.ticketId,
        author: r.author,
        text: gist(r.body),
        createdAt: r.createdAt,
      })
  return out
}

/** The first workspace preview registered on each ticket, if any. */
export function previewsOf(ids: number[]) {
  const out = new Map<number, { url: string; workspace: string }>()
  if (!ids.length) return out
  const rows = db
    .select({
      ticketId: schema.workspaces.ticketId,
      name: schema.workspaces.name,
      url: schema.workspaces.previewUrl,
    })
    .from(schema.workspaces)
    .where(and(inArray(schema.workspaces.ticketId, ids), ne(schema.workspaces.previewUrl, '')))
    .orderBy(asc(schema.workspaces.id))
    .all()
  for (const r of rows) if (!out.has(r.ticketId)) out.set(r.ticketId, { url: r.url, workspace: r.name })
  return out
}
