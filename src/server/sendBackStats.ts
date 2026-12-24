import { and, eq, gte, inArray, isNotNull, lt } from 'drizzle-orm'

import { db, schema } from '#/db'
import { type SendBackReason, type StageKind } from '#/lib/constants'
import { notFound } from './http'
import { kindOf, listStages } from './stages'
import { timelinesFor } from './workTimeline'

/**
 * The send-back panel of the Agents page: per week, the tickets handed off to review, the send-backs by
 * reason, the share of the defect and misread send-backs the last intent check or review round had
 * flagged, and the review rounds and working hours per handed-off ticket. Weeks are UTC, Monday to
 * Sunday, newest first; a week with no hand-off and no send-back still reads as a row of zeros.
 */

export type SendBackWeek = {
  /** Monday of the week, YYYY-MM-DD (UTC). */
  week: string
  /** Distinct tickets with a stage event into a review-kind stage during the week. */
  handedOff: number
  /** Send-backs recorded during the week, by reason (`none` for one with no reason yet). */
  sentBack: { total: number } & Record<SendBackReason | 'none', number>
  /**
   * Of the week's defect and misread send-backs whose checks were recorded (at least the intent check
   * or the review), how many had been flagged by either; `share` is null when none was recorded.
   */
  flagged: { recorded: number; flagged: number; share: number | null }
  /** Average of each handed-off ticket's highest review round; null when none was handed off. */
  roundsPerTicket: number | null
  /** Average working hours (workingMs of the work timeline) per handed-off ticket; null when none. */
  hoursPerTicket: number | null
}

export type SendBackStats = { weeks: SendBackWeek[] }

const DAY_MS = 86_400_000

/** The Monday 00:00 UTC of the week `date` falls in. */
export function weekStartOf(date: Date): Date {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d
}

const round1 = (value: number) => Math.round(value * 10) / 10

export function sendBackStats(
  projectId: number,
  { weeks = 8, now = new Date() }: { weeks?: number; now?: Date } = {},
): SendBackStats {
  const project = db
    .select({ id: schema.projects.id })
    .from(schema.projects)
    .where(eq(schema.projects.id, projectId))
    .get()
  if (!project) throw notFound('project')
  const current = weekStartOf(now)
  const startOf = (i: number) => new Date(current.getTime() - i * 7 * DAY_MS)
  const fromMs = startOf(weeks - 1).getTime()
  const from = new Date(fromMs).toISOString()
  const to = new Date(current.getTime() + 7 * DAY_MS).toISOString()
  const stages = listStages(projectId)
  const kindAtMove = (event: { toKind: string; toStage: string }): StageKind | '' =>
    (event.toKind as StageKind) || (event.toStage ? kindOf(stages, event.toStage) : '')

  // A PR's own ticket is reviewed on the PR queue, not handed off: it is left out, as the counts of the lists are.
  const prOwn = new Set(
    db
      .select({ id: schema.tickets.id })
      .from(schema.tickets)
      .where(and(eq(schema.tickets.projectId, projectId), isNotNull(schema.tickets.prId)))
      .all()
      .map((t) => t.id),
  )
  const events = db
    .select()
    .from(schema.ticketEvents)
    .where(
      and(
        eq(schema.ticketEvents.projectId, projectId),
        gte(schema.ticketEvents.at, from),
        lt(schema.ticketEvents.at, to),
      ),
    )
    .all()
  const sendBacks = db
    .select()
    .from(schema.ticketSendBacks)
    .where(
      and(
        eq(schema.ticketSendBacks.projectId, projectId),
        gte(schema.ticketSendBacks.at, from),
        lt(schema.ticketSendBacks.at, to),
      ),
    )
    .all()

  const weekOf = (at: string) => Math.floor((weekStartOf(new Date(at)).getTime() - fromMs) / (7 * DAY_MS))
  const rows: SendBackWeek[] = Array.from({ length: weeks }, (_, i) => {
    return {
      week: startOf(i).toISOString().slice(0, 10),
      handedOff: 0,
      sentBack: { total: 0, defect: 0, misread: 0, 'new-ask': 0, none: 0 },
      flagged: { recorded: 0, flagged: 0, share: null },
      roundsPerTicket: null,
      hoursPerTicket: null,
    }
  })
  /** The distinct tickets handed off in each week, by row index (newest first). */
  const handedTickets: Set<number>[] = rows.map(() => new Set())
  for (const e of events) {
    if (e.kind !== 'stage' || kindAtMove(e) !== 'review' || prOwn.has(e.ticketId)) continue
    const index = weeks - 1 - weekOf(e.at)
    if (index < 0 || index >= weeks) continue
    handedTickets[index]!.add(e.ticketId)
  }
  for (let i = 0; i < weeks; i++) rows[i]!.handedOff = handedTickets[i]!.size

  for (const b of sendBacks) {
    if (prOwn.has(b.ticketId)) continue
    const index = weeks - 1 - weekOf(b.at)
    if (index < 0 || index >= weeks) continue
    const row = rows[index]!
    row.sentBack.total++
    if (b.reason) row.sentBack[b.reason]++
    else row.sentBack.none++
    if (b.reason === 'defect' || b.reason === 'misread') {
      if (b.intentCheck || b.reviewCheck) {
        row.flagged.recorded++
        if (b.intentCheck === 'flagged' || b.reviewCheck === 'flagged') row.flagged.flagged++
      }
    }
  }
  for (const row of rows)
    row.flagged.share = row.flagged.recorded ? row.flagged.flagged / row.flagged.recorded : null

  // The review rounds and working hours of every ticket handed off in the window, read once.
  const allHanded = [...new Set(handedTickets.flatMap((s) => [...s]))]
  const reports = allHanded.length
    ? db.select().from(schema.runReports).where(inArray(schema.runReports.ticketId, allHanded)).all()
    : []
  const spanRounds = new Map<number, number>()
  if (allHanded.length)
    for (const e of db
      .select({
        ticketId: schema.ticketEvents.ticketId,
        round: schema.ticketEvents.round,
      })
      .from(schema.ticketEvents)
      .where(
        and(inArray(schema.ticketEvents.ticketId, allHanded), eq(schema.ticketEvents.kind, 'span_start')),
      )
      .all())
      if (e.round !== null && e.round > (spanRounds.get(e.ticketId) ?? 0)) spanRounds.set(e.ticketId, e.round)
  const roundsOf = new Map<number, number>()
  for (const id of allHanded) {
    const mine = reports.filter((r) => r.ticketId === id)
    const cycles = mine.filter((r) => r.reviewCycle !== null)
    const picked = cycles.length
      ? mine.filter((r) => r.reviewCycle === Math.max(...cycles.map((r) => r.reviewCycle!)))
      : mine
    const rounds = picked.map((r) => r.round).filter((r): r is number => r !== null && r !== undefined)
    const max = rounds.length ? Math.max(...rounds) : (spanRounds.get(id) ?? 0)
    roundsOf.set(id, max)
  }
  const ticketRows = allHanded.length
    ? db.select().from(schema.tickets).where(inArray(schema.tickets.id, allHanded)).all()
    : []
  const timelines = timelinesFor(ticketRows, now)
  const hoursOf = (id: number) => (timelines.get(id)?.timeline.totals.workingMs ?? 0) / 3_600_000
  for (let i = 0; i < weeks; i++) {
    const ids = [...handedTickets[i]!]
    if (!ids.length) continue
    const row = rows[i]!
    row.roundsPerTicket = round1(ids.reduce((sum, id) => sum + (roundsOf.get(id) ?? 0), 0) / ids.length)
    row.hoursPerTicket = round1(ids.reduce((sum, id) => sum + hoursOf(id), 0) / ids.length)
  }
  return { weeks: rows }
}
