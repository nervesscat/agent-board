import { and, asc, desc, eq } from 'drizzle-orm'

import { db, schema } from '#/db'
import { SEND_BACK_REASONS, type SendBackCheck, type SendBackReason, type StageHow } from '#/lib/constants'
import { isSendBackMove } from '#/lib/stages'
import { logActivity } from './activity'
import { HttpError, notFound } from './http'
import type { Stage } from './stages'
import { escapeMarkdown } from '#/lib/markdownPlain'

/**
 * A ticket's stage history as `get_ticket` and the ticket page read it: each move between stages with
 * who made it and how (the stage events of the work timeline, src/server/workTimeline.ts), and the
 * human's send-backs from review with their reason. Old tickets have no rows, or stage rows written
 * before who and how were kept: those read with `by` and `how` null, never as invented history.
 */

/** One move between stages, oldest first. `from` null: the ticket was created in `to`. */
export type StageChange = {
  id: number
  at: string
  from: string | null
  to: string
  /** The human's or the agent's name, `board` for the board's own; null on a move recorded before it was kept. */
  by: string | null
  how: StageHow | null
}

/** The human sending the ticket back from review to work, with the reason when there is one. */
export type SendBack = {
  id: number
  /** The stage event of the move, in stageHistory; null when it could not be written. */
  eventId: number | null
  at: string
  from: string
  to: string
  by: string
  reason: SendBackReason | null
  reasonBy: string
  reasonAt: string | null
  /** The orchestrator who relayed the human's send-back from the chat; '' for the human's own move. */
  relayedBy: string
  /** The human's words as they gave them, when relayed; '' otherwise. */
  relayedText: string
  /** Whether the last intent check had flagged the point; null while it was not recorded. */
  intentCheck: SendBackCheck | null
  intentRef: string
  /** Whether the last review round had flagged the point; null while it was not recorded. */
  reviewCheck: SendBackCheck | null
  reviewRef: string
  checksBy: string
  checksAt: string | null
}

/**
 * A move that sends a ticket back from review: from a review or approved stage to an active or open
 * one. Only the human's such move is a send-back (or the orchestrator's relay of it); an agent's or the
 * board's is not (callers decide).
 */
export function isSendBack(stages: Stage[], from: string, to: string) {
  return isSendBackMove(stages, from, to)
}

/** Record the human's send-back of `ticket` from `from` to `to`, beside its stage event (when written). */
export function recordSendBack(
  ticket: Pick<schema.Ticket, 'id' | 'projectId'>,
  move: {
    eventId: number | null
    from: string
    to: string
    /** The human who sent it back, also when an orchestrator relayed their words. */
    by: string
    reason?: SendBackReason
    /** The orchestrator that relayed it from the chat, with the human's words as they gave them. */
    relayedBy?: string
    relayedText?: string
  },
) {
  const at = new Date().toISOString()
  return db
    .insert(schema.ticketSendBacks)
    .values({
      ticketId: ticket.id,
      projectId: ticket.projectId,
      eventId: move.eventId,
      fromStage: move.from,
      toStage: move.to,
      by: move.by,
      reason: move.reason ?? '',
      reasonBy: move.reason ? move.by : '',
      reasonAt: move.reason ? at : null,
      relayedBy: move.relayedBy ?? '',
      relayedText: move.relayedText?.trim() ?? '',
      at,
    })
    .returning()
    .get()
}

const asSendBack = (r: schema.TicketSendBack): SendBack => ({
  id: r.id,
  eventId: r.eventId,
  at: r.at,
  from: r.fromStage,
  to: r.toStage,
  by: r.by,
  reason: r.reason || null,
  reasonBy: r.reasonBy,
  reasonAt: r.reasonAt,
  relayedBy: r.relayedBy,
  relayedText: r.relayedText,
  intentCheck: r.intentCheck || null,
  intentRef: r.intentRef,
  reviewCheck: r.reviewCheck || null,
  reviewRef: r.reviewRef,
  checksBy: r.checksBy,
  checksAt: r.checksAt,
})

/**
 * Set (or with null, clear) the reason of one of a ticket's send-backs: the human's pick on the ticket
 * page, which replaces any earlier one. Callers make sure the actor is the human.
 */
export function setSendBackReason(
  ticketId: number,
  sendBackId: number,
  reason: SendBackReason | null,
  actor: string,
): SendBack {
  const row = db
    .select()
    .from(schema.ticketSendBacks)
    .where(and(eq(schema.ticketSendBacks.id, sendBackId), eq(schema.ticketSendBacks.ticketId, ticketId)))
    .get()
  if (!row) throw notFound('send-back')
  const updated = db
    .update(schema.ticketSendBacks)
    .set({
      reason: reason ?? '',
      reasonBy: reason ? actor : '',
      reasonAt: reason ? new Date().toISOString() : null,
    })
    .where(eq(schema.ticketSendBacks.id, row.id))
    .returning()
    .get()!
  const ticket = db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId)).get()
  if (ticket)
    logActivity({
      projectId: ticket.projectId,
      actor,
      kind: 'ticket',
      text: reason
        ? `gave the send-back of #${ticketId} ${escapeMarkdown(ticket.title)} the reason ${escapeMarkdown(reason)}`
        : `cleared the reason of the send-back of #${ticketId} ${escapeMarkdown(ticket.title)}`,
      refType: 'ticket',
      refId: ticketId,
    })
  return asSendBack(updated)
}

/**
 * What the last intent check and the last review round said of a send-back's point: `flagged` with the
 * link or reference to the finding, `not-flagged`, or null to clear one. A field left out keeps its
 * value; a check that is not `flagged` carries no reference.
 */
export type SendBackChecksInput = {
  intent?: SendBackCheck | null
  intentRef?: string
  review?: SendBackCheck | null
  reviewRef?: string
}

const MAX_CHECK_REF = 500

/** The next value of one side's check and reference, refusing a flagged one with no reference. */
function nextCheck(
  side: 'intent' | 'review',
  given: SendBackCheck | null | undefined,
  givenRef: string | undefined,
  check: string,
  ref: string,
) {
  const next = given === undefined ? check || null : given
  if (given === 'flagged' && !givenRef?.trim())
    throw new HttpError(400, `a ${side} check recorded as flagged needs the reference to the finding`)
  let nextRef = givenRef === undefined ? ref : givenRef.trim()
  if (nextRef.length > MAX_CHECK_REF)
    throw new HttpError(400, `a ${side} check's reference is at most ${MAX_CHECK_REF} characters`)
  if (next === 'flagged' && !nextRef)
    throw new HttpError(400, `a ${side} check recorded as flagged needs the reference to the finding`)
  if (next !== 'flagged') nextRef = ''
  return { check: next ?? '', ref: nextRef }
}

/**
 * Record whether the last intent check and the last review round had flagged the point of one of a
 * ticket's send-backs, with the reference to the finding when they did. Callers make sure the actor is
 * the human or a connected agent that is not a sub-identity.
 */
export function setSendBackChecks(
  ticketId: number,
  sendBackId: number,
  input: SendBackChecksInput,
  actor: string,
): SendBack {
  if (
    input.intent === undefined &&
    input.intentRef === undefined &&
    input.review === undefined &&
    input.reviewRef === undefined
  )
    throw new HttpError(400, 'give the intent check or the review check to record')
  const row = db
    .select()
    .from(schema.ticketSendBacks)
    .where(and(eq(schema.ticketSendBacks.id, sendBackId), eq(schema.ticketSendBacks.ticketId, ticketId)))
    .get()
  if (!row) throw notFound('send-back')
  const intent = nextCheck('intent', input.intent, input.intentRef, row.intentCheck, row.intentRef)
  const review = nextCheck('review', input.review, input.reviewRef, row.reviewCheck, row.reviewRef)
  const updated = db
    .update(schema.ticketSendBacks)
    .set({
      intentCheck: intent.check as SendBackCheck | '',
      intentRef: intent.ref,
      reviewCheck: review.check as SendBackCheck | '',
      reviewRef: review.ref,
      checksBy: actor,
      checksAt: new Date().toISOString(),
    })
    .where(eq(schema.ticketSendBacks.id, row.id))
    .returning()
    .get()!
  const ticket = db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId)).get()
  if (ticket) {
    const said = (value: SendBackCheck | '') =>
      !value ? 'not recorded' : value === 'flagged' ? 'flagged' : 'not flagged'
    logActivity({
      projectId: ticket.projectId,
      actor,
      kind: 'ticket',
      text: `recorded the send-back checks of #${ticketId} ${escapeMarkdown(ticket.title)}: intent ${escapeMarkdown(said(updated.intentCheck))}, review ${escapeMarkdown(said(updated.reviewCheck))}`,
      refType: 'ticket',
      refId: ticketId,
    })
  }
  return asSendBack(updated)
}

/** The reason values a text names as words (any casing), each once. */
export function reasonsNamed(text: string): SendBackReason[] {
  const found = new Set<SendBackReason>()
  for (const m of text.matchAll(/(?<![\p{L}\p{N}_-])(defect|misread|new-ask)(?![\p{L}\p{N}_-])/giu))
    found.add(m[1]!.toLowerCase() as SendBackReason)
  return SEND_BACK_REASONS.filter((r) => found.has(r))
}

/**
 * The human's comment on a ticket fills the reason of its latest send-back, when that one has none yet
 * and the comment names exactly one reason value as a word. A pick (`setSendBackReason`, or the reason
 * given with the move) is never replaced by a comment. Callers make sure the commenter is the human.
 * Answers the send-back it filled, else null.
 */
export function reasonFromComment(ticketId: number, body: string, actor: string): SendBack | null {
  const named = reasonsNamed(body)
  if (named.length !== 1) return null
  const latest = db
    .select()
    .from(schema.ticketSendBacks)
    .where(eq(schema.ticketSendBacks.ticketId, ticketId))
    .orderBy(desc(schema.ticketSendBacks.at), desc(schema.ticketSendBacks.id))
    .get()
  if (!latest || latest.reason) return null
  return setSendBackReason(ticketId, latest.id, named[0]!, actor)
}

/** The ticket's moves between stages, oldest first; an empty list for a ticket with none recorded. */
export function stageHistoryOf(ticketId: number): StageChange[] {
  return db
    .select()
    .from(schema.ticketEvents)
    .where(and(eq(schema.ticketEvents.ticketId, ticketId), eq(schema.ticketEvents.kind, 'stage')))
    .orderBy(asc(schema.ticketEvents.at), asc(schema.ticketEvents.id))
    .all()
    .map((e) => ({
      id: e.id,
      at: e.at,
      from: e.fromStage || null,
      to: e.toStage,
      by: e.movedBy || null,
      how: e.how || null,
    }))
}

/** The ticket's send-backs, oldest first. */
export function sendBacksOf(ticketId: number): SendBack[] {
  return db
    .select()
    .from(schema.ticketSendBacks)
    .where(eq(schema.ticketSendBacks.ticketId, ticketId))
    .orderBy(asc(schema.ticketSendBacks.at), asc(schema.ticketSendBacks.id))
    .all()
    .map(asSendBack)
}

/** What `get_ticket` carries of the history: the moves, the send-backs and how many there were. */
export function historyOf(ticketId: number) {
  const sendBacks = sendBacksOf(ticketId)
  return { stageHistory: stageHistoryOf(ticketId), sendBacks, sendBackCount: sendBacks.length }
}

/** A reason that is not one of the values is refused; '' and null are none. */
export function sendBackReason(value: string | null | undefined): SendBackReason | undefined {
  if (!value) return undefined
  if ((SEND_BACK_REASONS as readonly string[]).includes(value)) return value as SendBackReason
  throw new HttpError(400, `a send-back's reason is one of ${SEND_BACK_REASONS.join(', ')}`)
}
