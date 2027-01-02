import { and, desc, eq, gt, inArray, isNull, max, notInArray } from 'drizzle-orm'

import { db, schema } from '#/db'
import {
  type ChartApproval,
  type ChartBox,
  type ChartMark,
  chartDifference,
  chartLines,
  chartProblem,
  type ChartStep,
  type DraftState,
  marksAfter,
  marksSeen,
  MAX_BOXES,
  MAX_TITLE,
  mergeCharts,
  NO_MARKS,
  sameChart,
} from '#/lib/decisionChart'
import { hasGitSide } from '#/lib/kinds'
import { escapeMarkdown } from '#/lib/markdownPlain'
import { isBoardRecord } from '#/lib/roles'
import { runKindOf } from '#/lib/runReports'
import { logActivity } from './activity'
import type { Caller } from './auth'
import { jobSteps } from './chartSteps'
import { backFromBlocked, getTicket, postUpdate } from './features'
import { HttpError } from './http'
import { managedPreview } from './managedPreview'
import { getProjectMap } from './projectMap'
import { getProject } from './projects'
import { ticketRepo } from './repos'
import { resumeAfterApproval, resumeForAsk, startsByItself } from './resume'
import { isActive } from './runs'
import { approvalPatch, firstOfKind, kindOf, listStages, movePatch } from './stages'
import { BOARD_MOVE, noteStageMove } from './workTimeline'

/**
 * Decision charts: what a ticket will do in a few boxes (src/lib/decisionChart.ts), the state of its UI draft, and the
 * person's approval of both together. Agents and the person write the same chart; only the person approves.
 *
 * A write names the version it was made from. When someone else changed the chart since, the two changes are merged, and
 * a write that would undo someone's words is refused instead (409, `changed-meanwhile`): no change is ever lost. Any
 * change of the chart, or a new UI draft, takes the approval away.
 *
 * A ticket whose chart waits for approval is held: the board refuses the start of its build. One that is being built
 * already, or has no chart, never is, unless the person took their approval back.
 */

type Who = Pick<Caller, 'name' | 'kind'>
type Row = schema.TicketChart

/** How long a draft being made, or an ask, may go without a word from an agent before the window says so. */
const SILENT_MS = 30 * 60_000

const rowOf = (ticketId: number): Row | undefined =>
  db.select().from(schema.ticketCharts).where(eq(schema.ticketCharts.ticketId, ticketId)).get()

/** The top-level ticket: a lane is a part of its work, and its chart is the lane's too. */
function rootOf(ticketId: number): schema.Ticket {
  let ticket = getTicket(ticketId)
  while (ticket.parentId) ticket = getTicket(ticket.parentId)
  return ticket
}

const drawn = (row: Row | undefined): row is Row => !!row && row.version > 0

export const approvalOf = (row: Pick<Row, 'approvedAt' | 'approvedBoxes'>): ChartApproval =>
  row.approvedAt ? 'approved' : row.approvedBoxes ? 'again' : 'open'

/**
 * Whether the ticket, or a lane of it, has a build on its timeline: then its chart holds nothing back any more. A
 * ticket that was finished and is open again is not being built: its builds from before count no more.
 */
function buildStarted(root: number): boolean {
  const family = [root]
  for (let level = [root]; level.length; ) {
    level = db
      .select({ id: schema.tickets.id })
      .from(schema.tickets)
      .where(inArray(schema.tickets.parentId, level))
      .all()
      .map((t) => t.id)
    family.push(...level)
  }
  const reopened =
    db
      .select({ id: max(schema.ticketEvents.id) })
      .from(schema.ticketEvents)
      .where(
        and(
          eq(schema.ticketEvents.ticketId, root),
          eq(schema.ticketEvents.kind, 'stage'),
          inArray(schema.ticketEvents.fromKind, ['done', 'cancelled']),
          notInArray(schema.ticketEvents.toKind, ['done', 'cancelled']),
        ),
      )
      .get()?.id ?? 0
  return db
    .select({
      kind: schema.ticketEvents.kind,
      phase: schema.ticketEvents.phase,
      to: schema.ticketEvents.toAgent,
    })
    .from(schema.ticketEvents)
    .where(
      and(
        inArray(schema.ticketEvents.ticketId, family),
        gt(schema.ticketEvents.id, reopened),
        inArray(schema.ticketEvents.kind, ['span_start', 'handoff']),
      ),
    )
    .all()
    .some((e) => isBuild(e.kind === 'handoff' ? { to: e.to } : { phase: e.phase }))
}

const BUILDER = new Set(['builder'])
const isBuild = (e: { phase?: string; to?: string }) =>
  e.phase?.toLowerCase() === 'build' || (!!e.to && runKindOf(e.to, BUILDER) === 'builder')

/** Whether the ticket's build waits for the person to approve its chart. */
export function chartHolds(ticketId: number): boolean {
  const root = rootOf(ticketId)
  const row = rowOf(root.id)
  if (!drawn(row) || row.approvedAt || root.archivedAt) return false
  const kind = kindOf(listStages(root.projectId), root.status)
  if (kind !== 'open' && kind !== 'active' && kind !== 'blocked') return false
  // Taken back is the person's own word: it stops a build that has begun, too.
  return row.withdrawnAt !== null || !buildStarted(root.id)
}

/** Refuses the start of a build (a span of phase build, a hand-off to the builder) that waits for approval. */
export function guardBuild(ticketId: number, start: { phase?: string; to?: string }) {
  if (!isBuild(start) || !chartHolds(ticketId)) return
  const root = rootOf(ticketId).id
  throw new HttpError(
    409,
    `the build of #${ticketId} waits: a person has not approved the decision chart of #${root} yet. Move the ticket to blocked and end your turn; the board tells you when it is approved. A UI draft is not a build: start_ui_draft`,
    'chart-not-approved',
  )
}

/** Refuses making tickets lanes of another while their charts wait: a lane has no chart, so nothing to approve. */
export function guardMerge(ticketIds: readonly number[]) {
  const waiting = ticketIds.filter((id) => chartHolds(id))
  if (waiting.length)
    throw new HttpError(
      409,
      `the decision chart of ${waiting.map((id) => `#${id}`).join(', ')} waits for approval, and a lane has no chart of its own: approve it first, or merge the other ticket into this one`,
      'chart-not-approved',
    )
}

// --- reading ---

export type ChartStepView = ChartStep & { mark: ChartMark | null }
export type ChartBoxView = ChartStepView & { no: ChartStepView | null }

function lastAgentSignal(ticketId: number): string {
  return (
    db
      .select()
      .from(schema.ticketEvents)
      .where(eq(schema.ticketEvents.ticketId, ticketId))
      .orderBy(desc(schema.ticketEvents.id))
      .limit(50)
      .all()
      .find((e) => e.kind !== 'stage' && !isBoardRecord(e.agent, e.by))?.at ?? ''
  )
}

const silent = (...at: (string | null)[]) =>
  Date.now() - Math.max(0, ...at.map((a) => Date.parse(a ?? '') || 0)) > SILENT_MS

/** The person's last change that can still be taken back, with the chart that taking it back gives. */
function undoable(row: Row, who: Who) {
  const human = who.kind === 'human'
  const change = db
    .select()
    .from(schema.ticketChartChanges)
    .where(
      and(
        eq(schema.ticketChartChanges.ticketId, row.ticketId),
        eq(schema.ticketChartChanges.kind, 'changed'),
        isNull(schema.ticketChartChanges.undoneAt),
        human ? eq(schema.ticketChartChanges.agent, false) : eq(schema.ticketChartChanges.by, who.name),
      ),
    )
    .orderBy(desc(schema.ticketChartChanges.version))
    .get()
  if (!change) return null
  const merged = mergeCharts(change.after, change.before, row.boxes)
  return 'chart' in merged ? { change, chart: merged.chart } : null
}

const PERSON: Who = { name: '', kind: 'human' }

/** The chart as the window and the agents read it; null on a ticket that has none and was not asked for one. */
export function chartView(ticketId: number) {
  const row = rowOf(ticketId)
  if (!row) return null
  const step = (s: ChartStep): ChartStepView => ({
    id: s.id,
    title: s.title,
    mark: row.marks.boxes[s.id] ?? null,
  })
  const signal = row.draftState === 'making' || row.askedFor ? lastAgentSignal(ticketId) : ''
  return {
    version: row.version,
    // Whether the person ever looked: what comes after that is marked.
    seen: row.seenAt !== null,
    boxes: row.boxes.map((b): ChartBoxView => ({ ...step(b), no: b.no ? step(b.no) : null })),
    removed: row.marks.removed,
    screen: row.screen,
    draft: {
      state: row.draftState,
      reason: row.draftReason,
      page: row.draftPage,
      by: row.draftBy,
      at: row.draftAt,
      version: row.draftVersion,
      // No agent said a word for a while: it may be gone.
      silent: row.draftState === 'making' && silent(row.draftAt, signal),
    },
    approval: { state: approvalOf(row), at: row.approvedAt, by: row.approvedBy },
    held: chartHolds(ticketId),
    canUndo: drawn(row) && undoable(row, PERSON) !== null,
    asked: row.askedFor
      ? { for: row.askedFor, by: row.askedBy, at: row.askedAt, silent: silent(row.askedAt, signal) }
      : null,
    askError: row.askError,
    // Whether someone is on it, or comes by itself: else what was asked or approved waits for the next agent.
    starts: startsByItself(ticketId),
    building: buildStarted(rootOf(ticketId).id),
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt,
  }
}
export type ChartView = NonNullable<ReturnType<typeof chartView>>

/** The chart with who changed it, for an agent: the approved one too when it is not the chart as it stands. */
export function readChart(ticketId: number) {
  const root = rootOf(ticketId)
  const chart = chartView(root.id)
  const row = rowOf(root.id)
  const changes = db
    .select({
      version: schema.ticketChartChanges.version,
      kind: schema.ticketChartChanges.kind,
      by: schema.ticketChartChanges.by,
      at: schema.ticketChartChanges.at,
      before: schema.ticketChartChanges.before,
      after: schema.ticketChartChanges.after,
    })
    .from(schema.ticketChartChanges)
    .where(eq(schema.ticketChartChanges.ticketId, root.id))
    .orderBy(desc(schema.ticketChartChanges.version))
    .limit(20)
    .all()
    .map(({ before, after, ...c }) => ({ ...c, what: before.length ? chartDifference(before, after) : '' }))
  return {
    ticketId: root.id,
    chart,
    text: drawn(row) ? chartLines(row.boxes) : '',
    sinceApproval: row?.approvedBoxes && !row.approvedAt ? chartDifference(row.approvedBoxes, row.boxes) : '',
    changes,
  }
}

export type WorkflowChart = {
  ticketId: number
  held: boolean
  approved: boolean
  /** It has a UI draft; `draftOwed`: no agent has made it yet. */
  draft: boolean
  draftOwed: boolean
  lines: string
}

/** What the workflow's text says of the chart; null on a ticket with none, which it never mentions. */
export function chartForWorkflow(ticketId: number): WorkflowChart | null {
  const root = rootOf(ticketId).id
  const row = rowOf(root)
  if (!drawn(row)) return null
  return {
    ticketId: root,
    held: chartHolds(ticketId),
    approved: row.approvedAt !== null,
    draft: row.screen,
    draftOwed: row.screen && (row.draftState === 'none' || row.draftState === 'failed'),
    lines: chartLines(row.boxes),
  }
}

/** The tickets of a project whose chart waits for the person: Needs you. */
export function chartsWaiting(projectId: number) {
  const stages = listStages(projectId)
  return db
    .select({ chart: schema.ticketCharts, ticket: schema.tickets })
    .from(schema.ticketCharts)
    .innerJoin(schema.tickets, eq(schema.tickets.id, schema.ticketCharts.ticketId))
    .where(
      and(
        eq(schema.tickets.projectId, projectId),
        isNull(schema.tickets.archivedAt),
        // One that became a lane is part of its ticket's chart.
        isNull(schema.tickets.parentId),
        isNull(schema.ticketCharts.approvedAt),
      ),
    )
    .all()
    .filter(({ chart, ticket }) => {
      const kind = kindOf(stages, ticket.status)
      return drawn(chart) && (kind === 'open' || kind === 'active' || kind === 'blocked')
    })
    .map(({ chart, ticket }) => ({
      ticketId: ticket.id,
      ticketTitle: ticket.title,
      status: ticket.status,
      version: chart.version,
      again: approvalOf(chart) === 'again',
      // What the person can do now: approve, or read the chart while its draft is not there yet.
      ready: !chart.screen || chart.draftState === 'ready',
      draft: chart.screen ? chart.draftState : null,
      at: [chart.updatedAt, chart.draftAt ?? ''].sort().at(-1)!,
    }))
    .sort((a, b) => b.at.localeCompare(a.at) || b.ticketId - a.ticketId)
}
export type ChartWaiting = ReturnType<typeof chartsWaiting>[number]

// --- writing ---

/** The ticket a chart is written on: a top-level one on the board, not finished. */
function writable(ticketId: number): schema.Ticket {
  const ticket = getTicket(ticketId)
  if (ticket.parentId)
    throw new HttpError(400, `#${ticketId} is a lane: its chart is the one of #${rootOf(ticketId).id}`)
  if (ticket.prId) throw new HttpError(400, `#${ticketId} is a pull request's ticket: it has no chart`)
  if (ticket.archivedAt) throw new HttpError(409, `ticket ${ticketId} is archived`)
  const kind = kindOf(listStages(ticket.projectId), ticket.status)
  if (kind === 'done' || kind === 'cancelled')
    throw new HttpError(
      409,
      `#${ticketId} is finished: its chart shows what it was meant to do and stays as it is`,
    )
  return ticket
}

/** The ticket as it is said to be drawn on: with a chart. */
function withChart(ticketId: number): { ticket: schema.Ticket; row: Row } {
  const ticket = writable(ticketId)
  const row = rowOf(ticketId)
  if (!drawn(row))
    throw new HttpError(409, `#${ticketId} has no decision chart yet: draw it first (set_chart)`, 'no-chart')
  return { ticket, row }
}

function put(ticketId: number, values: Partial<typeof schema.ticketCharts.$inferInsert>) {
  db.insert(schema.ticketCharts)
    .values({ ticketId, ...values })
    .onConflictDoUpdate({ target: schema.ticketCharts.ticketId, set: values })
    .run()
}

const now = () => new Date().toISOString()

function note(ticket: schema.Ticket, who: Who, did: string) {
  logActivity({
    projectId: ticket.projectId,
    actor: who.name,
    kind: 'ticket',
    text: `${did} of #${ticket.id} ${escapeMarkdown(ticket.title)}`,
    refType: 'ticket',
    refId: ticket.id,
  })
}

/** Says something on the ticket, where the agent that works it finds it: its inbox, and the prompt of its next run. */
const tell = (ticketId: number, body: string, who: Who) =>
  postUpdate(ticketId, body, [], who.name, { progress: who.kind === 'agent', tab: 'agents' })

/**
 * Something the person approved is not what is there any more: the approval is gone, and the agent that builds from it
 * is told once, however many changes follow before the next approval.
 */
function unapprove(ticket: schema.Ticket, row: Row, who: Who, what: string) {
  if (!row.approvedAt) return
  put(ticket.id, { approvedAt: null, approvedBy: '' })
  tell(
    ticket.id,
    `Changed since it was approved: ${what}. It waits for approval again. An agent building this ticket reads it (\`get_chart\`), goes on with what did not change, and leaves the changed part until it is approved.`,
    who,
  )
}

/** An agent's ticket that now waits for the person's approval stands in blocked, as one with an open question does. */
function waitForPerson(ticketId: number) {
  const ticket = getTicket(ticketId)
  const stages = listStages(ticket.projectId)
  const blocked = firstOfKind(stages, 'blocked')
  if (!blocked || kindOf(stages, ticket.status) !== 'active' || !chartHolds(ticketId)) return
  db.update(schema.tickets)
    .set({
      status: blocked.key,
      ...movePatch(stages, ticket.status, blocked.key, ticket.startedAt),
      ...approvalPatch(stages, ticket.status, blocked.key, 'board'),
    })
    .where(eq(schema.tickets.id, ticketId))
    .run()
  noteStageMove(ticketId, ticket.status, blocked.key, BOARD_MOVE)
}

export type BoxInput =
  | string
  | { id?: string; title: string; no?: string | { id?: string; title: string } | null }

const newId = () => `b${crypto.randomUUID().slice(0, 8)}`
const oneLine = (title: string) => title.replace(/\s+/g, ' ').trim()

/**
 * The boxes as given, each with an id: its own, else that of the box of `base` with the same title, else a new one. An
 * agent's own name for a new box (`new`, `1`) is no id: two of them would pick the same one. The page's are kept, which
 * it goes on using for the box it added.
 */
function withIds(input: readonly BoxInput[], base: readonly ChartBox[], who: Who): ChartBox[] {
  const steps = new Set(base.flatMap((b) => (b.no ? [b.id, b.no.id] : [b.id])))
  const known = <T extends { id?: string }>(b: T): T =>
    who.kind === 'human' || !b.id || steps.has(b.id) ? b : { ...b, id: undefined }
  const given: Exclude<BoxInput, string>[] = input.map((b) => known(typeof b === 'string' ? { title: b } : b))
  const sides = given.map((b) => (typeof b.no === 'string' ? { title: b.no } : b.no ? known(b.no) : null))
  const taken = new Set([...given, ...sides].flatMap((b) => (b?.id ? [b.id] : [])))
  const pick = (box: { id?: string; title: string }, known: readonly ChartStep[]): ChartStep => {
    const title = oneLine(box.title)
    const id = box.id ?? known.find((k) => k.title === title && !taken.has(k.id))?.id ?? newId()
    taken.add(id)
    return { id, title }
  }
  const questions = base.flatMap((b) => (b.no ? [b.no] : []))
  return given.map((b, i) => {
    const side = sides[i]
    return { ...pick(b, base), ...(side ? { no: pick(side, questions) } : {}) }
  })
}

function boxesAt(ticketId: number, version: number): ChartBox[] | null {
  return (
    db
      .select({ after: schema.ticketChartChanges.after })
      .from(schema.ticketChartChanges)
      .where(
        and(eq(schema.ticketChartChanges.ticketId, ticketId), eq(schema.ticketChartChanges.version, version)),
      )
      .get()?.after ?? null
  )
}

/** Writes the next version of the chart, with its marks and its line in the history. */
function commit(
  row: Row | undefined,
  ticketId: number,
  after: ChartBox[],
  who: Who,
  kind: 'changed' | 'undone',
) {
  const before = row?.boxes ?? []
  const version = (row?.version ?? 0) + 1
  const agent = who.kind === 'agent'
  const marks = row?.marks ?? NO_MARKS
  db.transaction(() => {
    db.insert(schema.ticketChartChanges)
      .values({ ticketId, version, kind: before.length ? kind : 'made', by: who.name, agent, before, after })
      .run()
    put(ticketId, {
      boxes: after,
      version,
      // Nobody has looked yet: there is nothing it could differ from.
      marks:
        row?.seenAt || !agent ? marksAfter(marks, before, after, { by: who.name, agent, version }) : NO_MARKS,
      ...(agent ? {} : { seenAt: row?.seenAt ?? now() }),
      updatedBy: who.name,
      updatedAt: now(),
    })
  })
}

const LOOK_AGAIN = 'read it again (get_chart), then make your change to that one'

/**
 * Saves a chart. `version` is the one it was made from (0 or left out for the first). `screen`: whether the ticket
 * changes one, which gives it a UI draft; a project without software has none.
 */
export function saveChart(
  ticketId: number,
  input: { boxes: readonly BoxInput[]; version?: number; screen?: boolean },
  who: Who,
) {
  const ticket = writable(ticketId)
  // Asked for and not drawn yet, it has a row but no chart.
  const known = rowOf(ticketId)
  const row = drawn(known) ? known : null
  const first = !row
  const software = hasGitSide(getProject(ticket.projectId).kinds)
  if (!software && input.screen)
    throw new HttpError(
      400,
      'a UI draft is made in the front end of a software project: this project has none',
    )
  if (!first && input.version === undefined)
    throw new HttpError(
      409,
      `#${ticketId} has a chart already (version ${row.version}): ${LOOK_AGAIN}, keep the id of every box that stays, and pass version`,
      'changed-meanwhile',
    )
  const base = first ? [] : boxesAt(ticketId, input.version!)
  if (!base)
    throw new HttpError(409, `the chart has no version ${input.version}: ${LOOK_AGAIN}`, 'changed-meanwhile')
  const mine = withIds(input.boxes, base, who)
  const problem = chartProblem(mine)
  if (problem) throw new HttpError(400, problem, 'chart-limits')
  // Two first charts at once: the second one never replaces the first unseen.
  if (first && input.version)
    throw new HttpError(
      409,
      `#${ticketId} has no chart yet: leave version out for the first`,
      'changed-meanwhile',
    )
  const merged = first ? { chart: mine } : mergeCharts(base, mine, row.boxes)
  if ('clash' in merged)
    throw new HttpError(
      409,
      `${row!.updatedBy} changed the chart meanwhile (it is version ${row!.version} now), and both changes cannot hold: ${merged.clash.join('; ')}. Nothing is lost and nothing was saved: ${LOOK_AGAIN}`,
      'changed-meanwhile',
    )
  const changed = first || !sameChart(merged.chart, row.boxes)
  const screen = !software ? false : (input.screen ?? row?.screen ?? true)
  const screenChanged = !first && screen !== row.screen
  if (changed) commit(known, ticketId, merged.chart, who, 'changed')
  if (first || screenChanged) put(ticketId, { screen })
  if (first && known?.askedFor === 'chart') put(ticketId, { askedFor: '', askedAt: null, askError: '' })
  if (first) note(ticket, who, 'drew the decision chart')
  else if (changed) note(ticket, who, 'changed the decision chart')
  if (!first && (changed || screenChanged)) unapprove(ticket, row, who, 'the decision chart')
  if (!screen && who.kind === 'agent') waitForPerson(ticketId)
  return { ...answer(ticketId), next: who.kind === 'agent' ? nextFor(ticketId, { first, changed }) : '' }
}

const answer = (ticketId: number) => ({ ticketId, chart: chartView(ticketId)! })

/** What the agent that saved a chart does next, in words it can follow without reading anything else. */
function nextFor(ticketId: number, { first, changed }: { first: boolean; changed: boolean }): string {
  const { projectId } = getTicket(ticketId)
  const row = rowOf(ticketId)!
  const start = `start a second agent now for its UI draft, with only this: "Call start_ui_draft on the board for ticket ${ticketId} (project ${projectId}), do the steps it answers in order, then stop." If you cannot start one, do it yourself.`
  if (!row.screen)
    return first
      ? 'Stop here: the person reads the chart and approves it on the board. Nothing is built before that.'
      : ''
  if (first || row.draftState === 'none') return `The ticket changes a screen: ${start}`
  if (changed && row.draftState === 'ready')
    return `The UI draft was made from version ${row.draftVersion}. When this change shows on the screen, ${start}`
  return ''
}

/** Takes back the caller's own last change, whatever others changed since. */
export function undoChart(ticketId: number, who: Who) {
  const { ticket, row } = withChart(ticketId)
  const last = undoable(row, who)
  if (!last)
    throw new HttpError(
      409,
      'there is nothing to undo, or someone changed the same box since',
      'changed-meanwhile',
    )
  commit(row, ticketId, last.chart, who, 'undone')
  db.update(schema.ticketChartChanges)
    .set({ undoneAt: now() })
    .where(eq(schema.ticketChartChanges.id, last.change.id))
    .run()
  note(ticket, who, 'took back a change to the decision chart')
  unapprove(ticket, row, who, 'the decision chart')
  return answer(ticketId)
}

/** The person has looked at the chart as it was in `version`: what changed up to it is marked no more. */
export function seeChart(ticketId: number, version: number) {
  const row = rowOf(ticketId)
  if (!drawn(row)) return { ticketId, chart: chartView(ticketId) }
  put(ticketId, { marks: marksSeen(row.marks, version), seenAt: now() })
  return answer(ticketId)
}

// --- the person's part ---

/** The approval of the chart and the UI draft together, of the very ones the person has on the screen. */
export function approveChart(ticketId: number, seen: { version: number; draftAt: string | null }, who: Who) {
  if (who.kind !== 'human') throw new HttpError(403, 'only the human approves')
  const { ticket, row } = withChart(ticketId)
  if (row.version !== seen.version || (row.screen && row.draftAt !== seen.draftAt))
    throw new HttpError(
      409,
      'something changed since you looked: look again, then approve',
      'changed-meanwhile',
    )
  if (row.screen && row.draftState !== 'ready')
    throw new HttpError(409, 'the UI draft is not ready: the approval is for both', 'draft-not-ready')
  if (row.approvedAt) return answer(ticketId)
  const difference = row.approvedBoxes ? chartDifference(row.approvedBoxes, row.boxes) : ''
  put(ticketId, { approvedAt: now(), approvedBy: who.name, approvedBoxes: row.boxes, withdrawnAt: null })
  const what = row.screen ? 'the decision chart and its UI draft' : 'the decision chart'
  note(ticket, who, `approved ${what}`)
  tell(
    ticketId,
    `Approved ${what}: build it.${difference ? `\n\nNew since the last approval:\n${difference}` : ''}`,
    who,
  )
  // Read before the ticket goes back to work: how long it stood waiting.
  const since = waitingSince(ticketId)
  backFromBlocked(getTicket(ticketId))
  buildApproved(ticketId, since)
  return answer(ticketId)
}

/**
 * Since when the ticket has waited for the person: an agent that gave a sign after it is at work. While nothing is built
 * that is since an agent last changed the chart or its draft (what the person did themselves says nothing of agents).
 * Once a build has begun it is since the ticket came to stand in blocked, and null while it does not: then any agent
 * that is still heard from is building it.
 */
function waitingSince(ticketId: number): string | null {
  const ticket = getTicket(ticketId)
  const row = rowOf(ticketId)!
  const blocked =
    kindOf(listStages(ticket.projectId), ticket.status) === 'blocked'
      ? (db
          .select({ at: max(schema.ticketEvents.at) })
          .from(schema.ticketEvents)
          .where(
            and(
              eq(schema.ticketEvents.ticketId, ticketId),
              eq(schema.ticketEvents.kind, 'stage'),
              eq(schema.ticketEvents.toStage, ticket.status),
            ),
          )
          .get()?.at ?? null)
      : null
  if (buildStarted(ticketId)) return blocked
  const drawnAt = db
    .select({ at: max(schema.ticketChartChanges.at) })
    .from(schema.ticketChartChanges)
    .where(and(eq(schema.ticketChartChanges.ticketId, ticketId), eq(schema.ticketChartChanges.agent, true)))
    .get()?.at
  return [blocked ?? '', drawnAt ?? '', row.draftAt ?? ''].sort().at(-1) || null
}

/** Has an agent build the approved ticket, on a project that resumes work by itself. */
export function buildApproved(ticketId: number, since: string | null = waitingSince(ticketId)) {
  const row = rowOf(ticketId)
  if (!drawn(row) || !row.approvedAt) return null
  const what = row.screen ? 'the decision chart and its UI draft' : 'the decision chart'
  return resumeAfterApproval(
    ticketId,
    `The human approved ${what} of this ticket: it is to be built now, on the same branch${row.screen ? ', from the draft' : ''}. The result is checked against the chart, and you ask nothing it answers:\n\n${chartLines(row.boxes)}`,
    since,
  )
}

/** What an agent that was asked for a chart or a UI draft is told, whole. */
const askLead = (what: 'chart' | 'draft', id: number) =>
  what === 'chart'
    ? `Draw its decision chart, and nothing else of the ticket. Call get_job_steps with job "chart", read the ticket with get_ticket (ticketId ${id}, short: true), do the steps in order and stop. Do not claim the ticket.`
    : `Make its UI draft, and nothing else of the ticket. Call start_ui_draft with ticketId ${id}, do the steps it answers in order and stop. Do not claim the ticket.`

/** Starts, once more, an agent for what was asked: the chart, or its UI draft when there is a chart. */
export function askAgain(ticketId: number) {
  const what = drawn(rowOf(ticketId)) ? 'draft' : 'chart'
  put(ticketId, { askedFor: what, askedAt: now(), askError: '' })
  return resumeForAsk(ticketId, askLead(what, ticketId))
}

/** A run that only drew a chart or made a draft has ended: what was approved while it was still ending is built now. */
export function askEnded(ticketId: number, startedAt: string) {
  const row = rowOf(ticketId)
  if (row?.approvedAt && row.approvedAt > startedAt && !buildStarted(rootOf(ticketId).id))
    buildApproved(ticketId)
}

/** Takes the approval back: the chart is as it was before it, waiting. */
export function withdrawApproval(ticketId: number, who: Who) {
  if (who.kind !== 'human') throw new HttpError(403, 'only the human approves')
  const { ticket, row } = withChart(ticketId)
  if (!row.approvedAt) return answer(ticketId)
  put(ticketId, { approvedAt: null, approvedBy: '', approvedBoxes: null, withdrawnAt: now() })
  note(ticket, who, 'took back the approval of the decision chart')
  tell(
    ticketId,
    'Took back the approval of the decision chart: do not build it before it is approved again.',
    who,
  )
  waitForPerson(ticketId)
  return answer(ticketId)
}

/**
 * The person asks for the chart, or for a (new) UI draft. It is said on the ticket, and a project that resumes work by
 * itself gets an agent started for it at once.
 */
export function askForChart(ticketId: number, what: 'chart' | 'draft', who: Who) {
  if (who.kind !== 'human')
    throw new HttpError(403, 'a person asks here: an agent draws the chart (set_chart)')
  const ticket = writable(ticketId)
  const row = rowOf(ticketId)
  const asked = { askedFor: what, askedBy: who.name, askedAt: now(), askError: '' }
  if (what === 'chart') {
    if (drawn(row)) return answer(ticketId)
    put(ticketId, asked)
    note(ticket, who, 'asked for the decision chart')
    tell(
      ticketId,
      'Draw the decision chart of this ticket: `get_job_steps` with `job: "chart"`, then its steps in order. Nothing else of the ticket.',
      who,
    )
    resumeForAsk(ticketId, askLead('chart', ticketId))
    return answer(ticketId)
  }
  const { row: chart } = withChart(ticketId)
  if (!hasGitSide(getProject(ticket.projectId).kinds))
    throw new HttpError(400, 'this project has no front end to make a UI draft in')
  put(ticketId, { ...asked, screen: true, draftState: 'none', draftReason: '', draftAt: now() })
  unapprove(ticket, chart, who, 'its UI draft')
  note(ticket, who, 'asked for a UI draft')
  tell(
    ticketId,
    'Make the UI draft of this ticket: `start_ui_draft`, then the steps it answers in order. Nothing else.',
    who,
  )
  resumeForAsk(ticketId, askLead('draft', ticketId))
  return answer(ticketId)
}

/** The board could not start an agent for what was asked: the window says so, and the person can ask again. */
export function askFailed(ticketId: number, reason: string) {
  const row = rowOf(ticketId)
  if (!row) return
  if (row.askedFor) put(ticketId, { askedFor: '', askedAt: null, askError: reason })
  else if (row.draftState === 'making')
    put(ticketId, { draftState: 'failed', draftReason: reason, draftAt: now() })
}

/** The person goes without a UI draft: the chart alone is to be approved. */
export function skipDraft(ticketId: number, who: Who) {
  if (who.kind !== 'human')
    throw new HttpError(403, 'a person decides this: an agent saves the chart with screen: false')
  const { ticket, row } = withChart(ticketId)
  if (!row.screen) return answer(ticketId)
  put(ticketId, { screen: false, askedFor: '', askedAt: null, askError: '' })
  unapprove(ticket, row, who, 'it goes without a UI draft')
  note(ticket, who, 'left out the UI draft')
  return answer(ticketId)
}

// --- the UI draft ---

/** An agent begins the UI draft: the window says so, and the agent gets all it needs in this one answer. */
export function startUiDraft(ticketId: number, who: Who) {
  const { ticket, row } = withChart(ticketId)
  const project = getProject(ticket.projectId)
  if (!hasGitSide(project.kinds))
    throw new HttpError(
      400,
      'a UI draft is made in the front end of a software project: this project has none',
    )
  if (
    row.draftState === 'making' &&
    row.draftBy !== who.name &&
    !silent(row.draftAt, lastAgentSignal(ticketId))
  )
    throw new HttpError(
      409,
      `${row.draftBy} is making the UI draft of #${ticketId} already: stop here`,
      'draft-running',
    )
  put(ticketId, {
    screen: true,
    draftState: 'making',
    draftReason: '',
    draftBy: who.name,
    draftAt: now(),
    draftVersion: row.version,
    askedFor: '',
    askedAt: null,
    askError: '',
  })
  unapprove(ticket, row, who, 'its UI draft is being made again')
  note(ticket, who, 'started the UI draft')
  const map = getProjectMap(project.id)
  const repo = ticketRepo(ticket)
  const workspaces = db.select().from(schema.workspaces).where(eq(schema.workspaces.ticketId, ticketId)).all()
  const facts = [
    `Ticket ${ticketId}, project ${project.id}.`,
    ...(repo ? [`Main checkout, never edited: ${repo.repoPath}`] : []),
    `Base branch: ${ticket.baseBranch}`,
    ...(ticket.branch ? [`The ticket's branch: ${ticket.branch}`] : []),
    ...workspaces
      .filter((w) => w.path)
      .map((w) => `The ticket's worktree: ${w.path} (${w.branch || 'no branch'})`),
  ]
  return {
    ...answer(ticketId),
    text: [
      jobSteps('ui-draft'),
      `# Where\n\n${facts.join('\n')}`,
      `# The ticket: ${ticket.title}\n\n${ticket.body.trim() || '(no more than its title)'}`,
      `# The chart, version ${row.version}\n\n${chartLines(row.boxes)}`,
      map.body
        ? `# The project's map (updatedAt ${map.updatedAt})\n\n${map.body}`
        : `# The project has no map yet: make it first\n\n${jobSteps('project-map').replace(/^# .*\n+/, '')}`,
    ].join('\n\n'),
  }
}

const isPage = (page: string) =>
  /^\/(?!\/)\S*$/.test(page) || (/^https?:\/\/\S+$/i.test(page) && URL.canParse(page))

/** Whether a preview of the ticket is up, or was given to it as an address. */
function hasPreview(ticketId: number): boolean {
  return db
    .select()
    .from(schema.workspaces)
    .where(eq(schema.workspaces.ticketId, ticketId))
    .all()
    .some((w) => !!w.previewUrl || isActive(managedPreview(w.id)))
}

export function reportUiDraft(
  ticketId: number,
  input: { state: 'ready' | 'failed'; version?: number; page?: string; reason?: string },
  who: Who,
) {
  const { ticket, row } = withChart(ticketId)
  if (input.state === 'failed') {
    const reason = oneLine(input.reason ?? '')
    if (!reason) throw new HttpError(400, 'say why in one short sentence for the person: reason')
    put(ticketId, { draftState: 'failed', draftReason: reason, draftBy: who.name, draftAt: now() })
    unapprove(ticket, row, who, 'its UI draft')
    note(ticket, who, 'could not make the UI draft')
    return answer(ticketId)
  }
  const page = (input.page ?? '').trim()
  if (page && !isPage(page))
    throw new HttpError(400, 'page is a path in the preview, such as /projects/1, or an http(s) address')
  if (input.version === undefined)
    throw new HttpError(
      400,
      "pass version: the chart's version the draft was made from (start_ui_draft gave it)",
    )
  if (input.version !== row.version) {
    const base = boxesAt(ticketId, input.version)
    // Still being made, and heard from: the draft follows the chart before the person is told that it is ready.
    if (row.draftState === 'making') put(ticketId, { draftAt: now(), draftVersion: row.version })
    throw new HttpError(
      409,
      `the chart changed while you made the draft: it is version ${row.version} now.\n${base ? chartDifference(base, row.boxes) : chartLines(row.boxes)}\nMake the draft follow it, then report again with version ${row.version}`,
      'chart-changed',
    )
  }
  if (!hasPreview(ticketId))
    throw new HttpError(
      409,
      'the ticket has no preview to look at: start_preview first, or report it as failed',
    )
  put(ticketId, {
    screen: true,
    draftState: 'ready',
    draftReason: '',
    draftPage: page,
    draftBy: who.name,
    draftAt: now(),
    draftVersion: row.version,
    askedFor: '',
    askedAt: null,
    askError: '',
  })
  unapprove(ticket, row, who, 'its UI draft')
  note(ticket, who, 'finished the UI draft')
  waitForPerson(ticketId)
  return answer(ticketId)
}

/** What a chart must keep to, for a message or a page. */
export const CHART_LIMITS = { boxes: MAX_BOXES, title: MAX_TITLE }
export type { DraftState }
