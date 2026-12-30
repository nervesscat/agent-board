import type { TFunction } from 'i18next'

import { shared } from '#/i18n'

import { LEASE_TTL_MINUTES, type EventKind, type StageKind } from './constants'
import { type RunFacts, runFactsOf } from './runFacts'
import { isBoardRecord } from './roles'

/**
 * A ticket's work timeline, from its events (src/server/workTimeline.ts): the spans its agents worked,
 * the waits and why, the hand-offs, the board's own marks (push, PR, preview, merge), the time it sat
 * in a blocked stage, and from those the working / waiting / blocked-on-human totals and the stalled
 * flag. Pure, so the server and the client draw and count it the same way.
 */

/** One event as the timeline reads it (a ticket_events row without its ticket and project). */
export type TimelineEvent = {
  id: number
  kind: EventKind
  agent: string
  by: string
  phase: string
  round: number | null
  refId: number | null
  fromAgent: string
  toAgent: string
  reason: string
  /** On a wait_start: the agent the work was handed to; null or left out when none was named. */
  on?: string | null
  note: string
  fromStage: string
  toStage: string
  /** On a stage event: the kinds of the stages it moved from and to, taken at the move ('' on the moves stored before they were kept). */
  fromKind?: string
  toKind?: string
  at: string
  /** On a span start or a hand-off: the run's facts (see RunFacts); left out on the other kinds. */
  model?: string
  modelSource?: string
  effort?: string
  effortSource?: string
  cli?: string
  cliSource?: string
}

export type TimelineSpan = {
  id: number
  phase: string
  round: number | null
  agent: string
  by: string
  start: string
  end: string
  open: boolean
  /** Not ended by its agent, but closed at the ticket's last signal: its lease ran out or it left an active stage. */
  autoClosed?: boolean
  /** The run's model, effort and CLI, each with its source: the span's own, else its hand-off's (left out: none recorded). */
  facts?: RunFacts
  /** Started by a hand-off: a helper's run, not the ticket agent's own. */
  briefed?: boolean
  /** The key of the run its reports name (their runRef): the hand-off's id when it was started with one, else the span's id. */
  runRef?: number
}
export type TimelineWait = {
  id: number
  reason: string
  agent: string
  /** The agent the wait hands the work to (a delegated wait, counted as working); null when none. */
  on: string | null
  note: string
  start: string
  end: string
  open: boolean
  /** Not ended by its agent, but closed at the ticket's last signal: its lease ran out or it left an active stage. */
  autoClosed?: boolean
}
export type TimelineHandoff = { id: number; at: string; from: string; to: string; note: string }
export type TimelineMark = { id: number; kind: EventKind; at: string; note: string }

/** A note as a detail shows it: markdown (an agent's words, or a board note escaped); '—' when there is none. */
export const noteText = (note: string): string => note || '—'

/** A mark's note as the detail shows it. */
export const markNoteText = (mark: TimelineMark): string => noteText(mark.note)
export type WorkTotals = { workingMs: number; waitingMs: number; blockedOnHumanMs: number }
/** The latest agent event (heartbeats included): when, who, what it was and what it said. */
export type LastHeard = {
  at: string
  agent: string
  by: string
  kind: EventKind
  phase: string
  reason: string
  note: string
}
/** A span that has ended: its phase, who worked it, and when it started and ended. */
export type ClosedSpan = { phase: string; agent: string; start: string; end: string }
/** The stage a ticket is in: its key, its kind and when it entered it. */
export type TimelineStage = { key: string; kind: StageKind; since: string }
/**
 * What a ticket is doing now, for a list row or the Overview: its open spans (phase, agent, since), its
 * open waits (reason, agent, `on`, since) and who was last heard from. `lastClosedSpan` is the span that
 * ended last (null when none has), so a stall with nothing open says when the work stopped; `now` is the
 * server's time when the read was made, which the browser's clock is corrected by.
 */
export type Activity = {
  spans: { phase: string; agent: string; since: string }[]
  waits: { reason: string; agent: string; on: string | null; since: string }[]
  lastHeard: LastHeard | null
  lastClosedSpan?: ClosedSpan | null
  now?: string
  /** The ticket's state and per-agent facts, when it has one (see Liveness). */
  liveness?: Liveness | null
  /** The stage it is in, and when it entered it: what `Your turn` counts from. */
  stage?: TimelineStage
  /** The last progress post on the ticket or a lane, else the work's start: what `Quiet` counts from. */
  progressAt?: string | null
  /** Whether the human's turn is a fact the board already counts (a human wait, a card, a blocked next step). */
  waitingOnHuman?: boolean
}
/**
 * Since when an active ticket has been silent, for how many whole minutes, and who was heard from last:
 * `lastAgent` is the name the latest event claims (free text), the author of a post that came after it, or
 * the assignee when no agent was heard from; `lastBy` who recorded it as it signed in ('' for an older event
 * or the assignee), and `lastFrom` where the name came from: 'event' when an event claims it, 'post' when it
 * wrote one, 'assignee' when neither did (then nobody signed in recorded it).
 */
export type Stalled = {
  since: string
  minutes: number
  lastAgent: string
  lastBy: string
  lastFrom: 'event' | 'post' | 'assignee'
}

/**
 * What a ticket (or lane) is doing, from its lease, its open spans and why it waits on the human:
 * `waiting` (the human's turn), `working` (a live lease, or a span younger than the TTL), `lost` (the
 * lease expired with a span still open: the agent is gone), `stalled` (nothing open, silence past the
 * project's `stallMinutes`) and the neutral `idle`: in the gap between the TTL and `stallMinutes`, and
 * before that while no agent has the ticket.
 */
export type LivenessState = 'waiting' | 'working' | 'lost' | 'stalled' | 'idle'
/** One open span as the state reports it: who works it, since when, and when that agent last spoke. */
export type LivenessSpan = {
  phase: string
  agent: string
  since: string
  /** That agent's latest event or post; the ticket's latest when that agent never spoke. */
  lastWordAt: string | null
  /** Whole minutes since `lastWordAt` (or the lease's clock when it is null). */
  silentMinutes: number
}
/**
 * A ticket's state and the per-agent facts behind it: the state word, the open span it reads from
 * (agent, phase, since), the lease's clock (`lastSignalAt`), the agent's last word and how long ago,
 * in whole minutes, and every open span with its own agent and last word.
 */
export type Liveness = {
  state: LivenessState
  agent: string
  phase: string
  since: string
  lastSignalAt: string
  lastWordAt: string | null
  silentMinutes: number
  spans: LivenessSpan[]
}

export type WorkTimeline = {
  /** The server's time when the timeline was read: the browser's clock is corrected by it (see useServerOffset). */
  now: string
  /** The first event's time; null while the ticket has none (then `end` is null too). */
  start: string | null
  /** Now while the ticket is live (worked, waiting or in review, not archived), else its last event. */
  end: string | null
  live: boolean
  spans: TimelineSpan[]
  waits: TimelineWait[]
  handoffs: TimelineHandoff[]
  marks: TimelineMark[]
  blockedStretches: { start: string; end: string }[]
  /** Time in a review-kind stage (In review, Approved, Release), one per stay, with the stage's own name. */
  reviewStretches: { start: string; end: string; name?: string }[]
  /**
   * Time the ticket waited on the human outside a blocked or review stage: an open or closed wait on the
   * human, and a decision card from its posting to its answer. Overlapping ones are one; `card` says one of
   * them was a decision card.
   */
  humanStretches: { start: string; end: string; card: boolean }[]
  totals: WorkTotals
  lastSignalAt: string
  /** The latest agent event or agent post: when the agent last said something. */
  lastWordAt: string | null
  /** The agent that said it ('' when nobody has, or the event names none). */
  lastWordBy: string
  /** Null for a ticket that cannot have a state: not in an active stage, archived, or a PR's own ticket. */
  liveness: Liveness | null
  stalled: Stalled | null
  lastHeard: LastHeard | null
  /** The stage it is in, and when it entered it: a review row counts its wait from it. */
  stage: TimelineStage
  /** The last progress post on the ticket or a lane, else the work's start: the day-long quiet counts from it. */
  progressAt: string | null
  /** Whether the human's turn is a fact the board already counts: a human wait, a card, a blocked next step. */
  waitingOnHuman: boolean
}

/** In progress with no progress post for this long reads as quiet (`Quiet 1d`). */
export const STALE_MS = 86_400_000

/** A post on the ticket as the lease reads it: when it was written, by whom, and whether a human wrote it. */
export type TimelinePost = { at: string; agent: string; human: boolean }

/** What the timeline needs of the ticket itself. */
export type TimelineTicket = {
  status: string
  archivedAt: string | null
  prId: number | null
  assignee: string
  createdAt: string
  startedAt: string | null
  /** The ticket it is a lane of; kept out of the timeline's own reads, the server uses it for waits. */
  parentId?: number | null
}

export type TimelineOptions = {
  now: Date | number
  /** The project's stages (key, kind and name): what a status and a stage event's stage mean. */
  stages: { key: string; kind: StageKind; name?: string }[]
  ticket: TimelineTicket
  stallMinutes: number
  /** Its posts: an agent's refreshes the lease, a human's proves a person spoke, not that the run is alive. */
  posts?: TimelinePost[]
  /** Why it waits on the human outside its events: an undecided decision card, or a blocked next step (and when it was tagged, if known). */
  waiting?: { decision?: boolean; blockedTask?: boolean; blockedSince?: string | null }
  /** Its decision cards: when each was posted and when it was answered (null: still waiting for an answer). */
  decisions?: { at: string; decidedAt: string | null }[]
  /** The last progress post on the ticket or its lanes, when the caller already read them for the family. */
  progressAt?: string | null
}

/** The kinds of stage a ticket is live in: its open spans and waits run to now there. */
const LIVE_KINDS: readonly StageKind[] = ['active', 'blocked', 'review', 'approved']

export type Interval = [start: number, end: number]

/** The intervals merged into disjoint ones, in order; empty and inverted ones drop out. */
export function union(intervals: Interval[]): Interval[] {
  const sorted = intervals.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])
  const out: Interval[] = []
  for (const [a, b] of sorted) {
    const last = out.at(-1)
    if (last && a <= last[1]) last[1] = Math.max(last[1], b)
    else out.push([a, b])
  }
  return out
}

/** How long the intervals cover together, counting an overlap once. */
export const unionMs = (intervals: Interval[]) => union(intervals).reduce((n, [a, b]) => n + b - a, 0)

/** What of `from` is not covered by `minus`, as disjoint intervals. */
export function subtract(from: Interval[], minus: Interval[]): Interval[] {
  const cut = union(minus)
  const out: Interval[] = []
  for (const [a, b] of union(from)) {
    let at = a
    for (const [c, d] of cut) {
      if (d <= at || c >= b) continue
      if (c > at) out.push([at, c])
      at = Math.max(at, d)
      if (at >= b) break
    }
    if (at < b) out.push([at, b])
  }
  return out
}

/**
 * The three totals, disjoint: blocked-on-human is the human waits and the blocked stretches; working is
 * the spans outside that, whoever's (a sub-agent's span under its orchestrator's wait on it is work);
 * waiting is the other waits outside every span and outside that, the time nothing on the ticket moved.
 */
export function totals(
  spans: Interval[],
  waits: { interval: Interval; reason: string }[],
  blocked: Interval[],
): WorkTotals {
  const human = union([...waits.filter((w) => w.reason === 'human').map((w) => w.interval), ...blocked])
  const working = subtract(spans, human)
  const waiting = subtract(
    subtract(
      waits.filter((w) => w.reason !== 'human').map((w) => w.interval),
      spans,
    ),
    human,
  )
  return {
    workingMs: unionMs(working),
    waitingMs: unionMs(waiting),
    blockedOnHumanMs: unionMs(human),
  }
}

/**
 * The stalled rule: a ticket in an active stage (not archived, not a PR ticket), with no open wait on
 * the human, silent for more than `stallMinutes` since `lastSignalAt`. Exactly at the threshold is not.
 */
export function isStalled(p: {
  kind: StageKind
  archived: boolean
  prTicket: boolean
  waitingOnHuman: boolean
  lastSignalAt: string
  now: Date | number
  stallMinutes: number
}): boolean {
  if (p.kind !== 'active' || p.archived || p.prTicket || p.waitingOnHuman) return false
  return +p.now - Date.parse(p.lastSignalAt) > p.stallMinutes * 60_000
}

const iso = (ms: number) => new Date(ms).toISOString()
/** The earliest of the given times, null when none is set. */
const earliestOf = (...times: (string | null | undefined)[]) => {
  const ms = times.filter((t): t is string => !!t).map((t) => Date.parse(t))
  return ms.length ? iso(Math.min(...ms)) : null
}
const latest = (...times: (string | null | undefined)[]) =>
  times.filter((t): t is string => !!t).reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a))
/** A span or wait its agent has not ended: still open, or closed at the last signal (`autoClosed`). */
const unended = (x: { open: boolean; autoClosed?: boolean }) => x.open || x.autoClosed === true
/** The board records that are no sign of life: a stage move and a merge. A push, PR or preview is a signal. */
const BOARD_RECORD_KINDS: readonly string[] = ['stage', 'merge']
/** An event that says something is alive: anything but a stage move or a merge (see BOARD_RECORD_KINDS). */
const isSignalEvent = (e: TimelineEvent) => !BOARD_RECORD_KINDS.includes(e.kind)

/** The ticket's timeline from its events, in any order. */
export function buildTimeline(events: TimelineEvent[], o: TimelineOptions): WorkTimeline {
  const now = +o.now
  const sorted = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id - b.id)
  const kindOfKey = (key: string) => o.stages.find((s) => s.key === key)?.kind
  const stageMoves = sorted.filter((e) => e.kind === 'stage')
  // The stay each move began, by the kind its stage had when the ticket came in and when it left (now, for the stay it
  // is in): both taken at the moves, so a stage deleted or changed later still counts as it was. Only a move stored
  // without them reads the project's stages. The two differ when the stage's kind was changed during the stay.
  const stays = stageMoves.map((e, i) => {
    const next = stageMoves[i + 1]
    const leftKind = next
      ? next.fromStage === e.toStage && next.fromKind
      : e.toStage === o.ticket.status && kindOfKey(e.toStage)
    const kind = leftKind || e.toKind || kindOfKey(e.toStage)
    return { move: e, next, cameInAs: e.toKind || kind, kind }
  })
  // When a kind changed is not kept, so a stay that was active at either end keeps the work done in it.
  const wasActive = (s: (typeof stays)[number]) => s.cameInAs === 'active' || s.kind === 'active'
  const nameOfKey = (key: string) => o.stages.find((s) => s.key === key)?.name
  // A status no stage has any more reads as the first stage, as everywhere on the board.
  const ticketKind = kindOfKey(o.ticket.status) ?? o.stages[0]?.kind ?? 'open'
  const live = !o.ticket.archivedAt && LIVE_KINDS.includes(ticketKind)
  const first = sorted[0]
  const last = sorted.at(-1)
  const startMs = first ? Date.parse(first.at) : null
  const endMs = last ? (live ? Math.max(now, Date.parse(last.at)) : Date.parse(last.at)) : null
  const clip = (a: number, b: number): Interval => [Math.max(a, startMs ?? a), Math.min(b, endMs ?? b)]

  // The lease's clock: the latest signal (an agent event, the board's push, PR or preview, or an agent post).
  // Until one exists, the ticket's creation or start floors it, so a fresh claim is not stalled at once.
  // The start the board writes on a stage move is no signal once one exists, and a stage move or merge
  // never is: a human's post proves a person spoke, not that the run is alive.
  const posts = o.posts ?? []
  const agentPosts = posts.filter((p) => !p.human)
  const lastPostAt = agentPosts.length ? latest(...agentPosts.map((p) => p.at)) : null
  const lastAgentEvent = [...sorted].reverse().find(isSignalEvent)
  const lastSignalAt =
    lastAgentEvent || lastPostAt
      ? latest(lastAgentEvent?.at, lastPostAt)
      : latest(o.ticket.createdAt, o.ticket.startedAt)
  const signalMs = Date.parse(lastSignalAt)
  const ttlMs = LEASE_TTL_MINUTES * 60_000
  const leaseLive = now - signalMs <= ttlMs
  // The signals that keep a lease alive, as times and by whom: the agent events and the agent posts, as the clock above reads them.
  const signals = [
    ...sorted.filter(isSignalEvent).map((e) => ({ t: Date.parse(e.at), agent: e.agent })),
    ...agentPosts.map((p) => ({ t: Date.parse(p.at), agent: p.agent })),
  ].sort((a, b) => a.t - b.t)
  // Open work runs to now only in an active stage, unarchived, with the lease live and a signal since the
  // ticket last left one. Otherwise it closes at the last signal, not at the move that took it out.
  const leftActive = stays.filter((s) => !wasActive(s)).at(-1)?.move
  const running =
    ticketKind === 'active' &&
    !o.ticket.archivedAt &&
    leaseLive &&
    signalMs >= (leftActive ? Date.parse(leftActive.at) : -Infinity)

  const ends = new Map<number, TimelineEvent>()
  for (const e of sorted)
    if ((e.kind === 'span_end' || e.kind === 'wait_end') && e.refId !== null && !ends.has(e.refId))
      ends.set(e.refId, e)
  const endOf = (e: TimelineEvent) => {
    const closed = ends.get(e.id)
    if (closed) return { end: closed.at, open: false, autoClosed: false }
    if (running) return { end: iso(endMs ?? Date.parse(e.at)), open: true, autoClosed: false }
    return { end: iso(Math.max(signalMs, Date.parse(e.at))), open: false, autoClosed: true }
  }

  const spans: TimelineSpan[] = []
  const waits: TimelineWait[] = []
  const handoffs: TimelineHandoff[] = []
  const marks: TimelineMark[] = []
  const handoffById = new Map(sorted.filter((e) => e.kind === 'handoff').map((e) => [e.id, e] as const))
  for (const e of sorted) {
    if (e.kind === 'span_start')
      spans.push({
        id: e.id,
        phase: e.phase,
        round: e.round,
        agent: e.agent,
        by: e.by,
        start: e.at,
        ...endOf(e),
        facts: runFactsOf(e, e.refId === null ? undefined : handoffById.get(e.refId)),
        briefed: e.refId !== null,
        runRef: e.refId ?? e.id,
      })
    else if (e.kind === 'wait_start')
      waits.push({
        id: e.id,
        reason: e.reason,
        agent: e.agent,
        on: e.on ?? null,
        note: e.note,
        start: e.at,
        ...endOf(e),
      })
    else if (e.kind === 'handoff')
      handoffs.push({ id: e.id, at: e.at, from: e.fromAgent, to: e.toAgent, note: e.note })
    else if (e.kind === 'push' || e.kind === 'pr' || e.kind === 'preview' || e.kind === 'merge')
      marks.push({ id: e.id, kind: e.kind, at: e.at, note: e.note })
  }

  // In a stage of a kind from the move into it to the next move (or the end), by the kind it had last in the stay;
  // nothing before the first recorded move counts.
  const stretchesIn = (kind: StageKind) =>
    stays.flatMap((s) => {
      if (s.kind !== kind || endMs === null) return []
      const e = s.move
      const b = s.next ? Date.parse(s.next.at) : endMs
      return b > Date.parse(e.at)
        ? [{ start: e.at, end: iso(b), name: nameOfKey(e.toStage), worked: wasActive(s) }]
        : []
    })
  const blockedStays = stretchesIn('blocked')
  const blockedStretches = blockedStays.map(({ start, end }) => ({ start, end }))
  // Each stay in a review or approved stage is its own stretch, named by the stage (In review, Approved),
  // so the review time is the same as when Approved was a review stage.
  const reviewStretches = [...stretchesIn('review'), ...stretchesIn('approved')]
    .map(({ start, end, name }) => ({ start, end, name }))
    .sort((a, b) => a.start.localeCompare(b.start))
  // The human's turn outside the stages: waits on the human and decision cards, overlaps made one.
  const humanStretches = union(
    [
      ...waits.filter((w) => w.reason === 'human').map((w) => [Date.parse(w.start), Date.parse(w.end)]),
      ...(o.decisions ?? []).map((d) => [
        Date.parse(d.at),
        d.decidedAt ? Date.parse(d.decidedAt) : (endMs ?? 0),
      ]),
    ].map(([a, b]) => clip(a!, b!)),
  ).map(([a, b]) => ({
    start: iso(a),
    end: iso(b),
    card: (o.decisions ?? []).some(
      (d) => Date.parse(d.at) < b && (d.decidedAt ? Date.parse(d.decidedAt) : (endMs ?? 0)) > a,
    ),
  }))

  // The stage the ticket is in now and when it entered it: the latest move into its status (the creation
  // recorded one too), else its creation. A review row counts its wait from this, never from updatedAt.
  const stage: TimelineStage = {
    key: o.ticket.status,
    kind: ticketKind,
    since: stageMoves.filter((e) => e.toStage === o.ticket.status).at(-1)?.at ?? o.ticket.createdAt,
  }
  // The last progress post on the ticket or its lanes, else the work's start: what `Quiet` counts from.
  const progressAt = o.progressAt ?? o.ticket.startedAt ?? first?.at ?? o.ticket.createdAt

  // A human's wait or a blocked stretch, from its start to its end: not split into live runs (a human's turn is not a lease's).
  const interval = (s: { start: string; end: string }): Interval => [
    Math.max(Date.parse(s.start), startMs ?? 0),
    Date.parse(s.end),
  ]
  // The stretches the ticket spent out of an active stage: from each move out to the next move back in.
  const awayFromActive: Interval[] = []
  let leftAt: number | null = null
  for (const s of stays) {
    const e = s.move
    const active = wasActive(s)
    if (!active && leftAt === null) leftAt = Date.parse(e.at)
    else if (active && leftAt !== null) {
      awayFromActive.push([leftAt, Date.parse(e.at)])
      leftAt = null
    }
  }
  if (leftAt !== null) awayFromActive.push([leftAt, Infinity])
  // The stretch an agent's span or wait counts for: its live runs, whether it is closed, open or auto-closed. A run
  // is a stretch of signals with no gap longer than the lease, from its first signal (its start, for the first
  // run) to its last, and the last one runs to now only while running. A closed one's end is its agent's own
  // signal, so it ends the last run: a closed span whose agent never lapsed counts start to end. A run that
  // starts after the ticket left an active stage and before it returned does not count, and the silence between
  // runs is not work. The lease clock is the ticket's, not the span's own agent's: a span's first run also ends
  // at the first signal of any agent, so a silence longer than the lease after its start is not work, as for a
  // wait. A human's wait is the human's turn, not a lease's.
  // What counts is then cut by the away stretches, whether closed or open: a span or run that reaches into a
  // review stretch counts only up to the move out.
  const countedOf = (x: TimelineSpan | TimelineWait, leased: boolean): Interval[] => {
    if (!leased) return [interval(x)]
    const from = Date.parse(x.start)
    const to = Date.parse(x.end)
    const runs: Interval[] = []
    let runStart = from
    let runEnd = from
    for (const { t } of signals) {
      if (t <= from || t > to) continue
      if (t - runEnd > ttlMs) {
        runs.push([runStart, runEnd])
        runStart = t
      }
      runEnd = t
    }
    runs.push([runStart, running ? to : runEnd])
    return subtract(runs, awayFromActive)
  }
  // A delegated wait (`on` named) is work handed to another agent: it counts as working, like a span.
  const work = [
    ...spans.flatMap((s) => countedOf(s, true)),
    ...waits.filter((w) => w.on).flatMap((w) => countedOf(w, w.reason !== 'human')),
  ]
  const sums = totals(
    work,
    waits.flatMap((w) =>
      countedOf(w, w.reason !== 'human').map((iv) => ({ interval: iv, reason: w.reason })),
    ),
    // A stage that was active when the ticket came in and became a blocked one: the work done in it is not blocked time.
    blockedStays.flatMap((s) => (s.worked ? subtract([interval(s)], work) : [interval(s)])),
  )

  // Who was last heard from: any event but the board's own. A worker's event under the name 'board'
  // counts (it is a claim, shown with who recorded it), as it counts for the lease clock below.
  const lastEvent = [...sorted].reverse().find((e) => e.agent && !isBoardRecord(e.agent, e.by))
  // A post after it is a later word, by whoever signed in and wrote it.
  const latestPost = agentPosts.filter((p) => p.at === lastPostAt).at(-1)
  const lastPost =
    latestPost && !(lastEvent && Date.parse(lastEvent.at) >= Date.parse(latestPost.at)) ? latestPost : null
  const lastAgent = lastPost?.agent ?? lastEvent?.agent ?? o.ticket.assignee
  const lastBy = lastPost?.agent ?? lastEvent?.by ?? ''
  const lastFrom: Stalled['lastFrom'] = lastPost ? 'post' : lastEvent ? 'event' : 'assignee'
  const lastHeard: LastHeard | null = lastEvent
    ? {
        at: lastEvent.at,
        agent: lastEvent.agent,
        by: lastEvent.by,
        kind: lastEvent.kind,
        phase: lastEvent.phase,
        reason: lastEvent.reason,
        note: lastEvent.note,
      }
    : null

  const lastWordAt = lastEvent || lastPostAt ? latest(lastEvent?.at, lastPostAt) : null
  const lastWordBy = lastPost?.agent ?? lastEvent?.agent ?? ''
  const silence = (signal: string | null) =>
    signal ? Math.max(0, Math.floor((now - Date.parse(signal)) / 60_000)) : 0

  // A human's wait is the human's turn until its agent ends it, whatever the lease says.
  const waitingOnHuman = waits.some((w) => unended(w) && w.reason === 'human')
  const waitingByFacts = waitingOnHuman || !!o.waiting?.decision || !!o.waiting?.blockedTask
  const stateful = ticketKind === 'active' && !o.ticket.archivedAt && o.ticket.prId === null
  // The spans the agent has not ended: open ones, and those closed at the last signal. A lost run is one of these.
  const openSpans = spans.filter(unended)
  const spanYounger = openSpans.some((s) => now - Date.parse(s.start) <= ttlMs)
  // With nothing open the silence rule decides first: a stall threshold under the lease is the human's
  // dial, and the lease must not hide it. An open span keeps reading working (a live lease or a young
  // one) or lost (the lease ran out while it ran), never stalled.
  // A ticket a person moved here, with no agent on it and none heard from, is not worked by anyone yet.
  const taken = lastWordAt !== null || o.ticket.assignee !== ''
  const state: LivenessState = waitingByFacts
    ? 'waiting'
    : openSpans.length
      ? leaseLive || spanYounger
        ? 'working'
        : 'lost'
      : now - Date.parse(lastSignalAt) > o.stallMinutes * 60_000
        ? 'stalled'
        : leaseLive && taken
          ? 'working'
          : 'idle'
  const latestSpan = openSpans.reduce<TimelineSpan | null>(
    (a, b) => (!a || Date.parse(b.start) >= Date.parse(a.start) ? b : a),
    null,
  )
  const wordOf = (agent: string): string | null => {
    const ownEvent = [...sorted].reverse().find((e) => e.agent === agent && !isBoardRecord(e.agent, e.by))
    const ownPost = agentPosts.filter((p) => p.agent === agent).at(-1)
    if (!ownEvent && !ownPost) return lastWordAt
    return latest(ownEvent?.at, ownPost?.at)
  }
  // The state names one agent: the latest open span's, else who was heard from last. Its last word is that
  // agent's own (another agent's later post stays the ticket-wide last word, and the feed's Last heard).
  const livenessAgent = latestSpan?.agent ?? lastAgent
  const livenessWord = wordOf(livenessAgent)
  const liveness: Liveness | null = stateful
    ? {
        state,
        agent: livenessAgent,
        phase: latestSpan?.phase ?? lastEvent?.phase ?? '',
        // A waiting ticket has waited since its earliest reason: a human wait, an open card, a blocked step.
        since:
          state === 'waiting'
            ? (earliestOf(
                waits.find((w) => unended(w) && w.reason === 'human')?.start,
                ...(o.decisions ?? []).filter((d) => !d.decidedAt).map((d) => d.at),
                o.waiting?.blockedSince,
              ) ?? lastSignalAt)
            : (latestSpan?.start ?? lastSignalAt),
        lastSignalAt,
        lastWordAt: livenessWord,
        silentMinutes: silence(livenessWord ?? lastSignalAt),
        spans: openSpans.map((s) => {
          const word = wordOf(s.agent)
          return {
            phase: s.phase,
            agent: s.agent,
            since: s.start,
            lastWordAt: word,
            silentMinutes: silence(word),
          }
        }),
      }
    : null
  const stalledNow = stateful && state === 'stalled'
  return {
    now: iso(now),
    start: startMs === null ? null : iso(startMs),
    end: endMs === null ? null : iso(endMs),
    live,
    spans,
    waits,
    handoffs,
    marks,
    blockedStretches,
    reviewStretches,
    humanStretches,
    totals: sums,
    lastSignalAt,
    lastWordAt,
    lastWordBy,
    liveness,
    stalled: stalledNow
      ? {
          since: lastSignalAt,
          minutes: silence(lastSignalAt),
          lastAgent,
          lastBy,
          lastFrom,
        }
      : null,
    lastHeard,
    stage,
    progressAt,
    waitingOnHuman: waitingByFacts,
  }
}

/** A timeline's activity: its open spans and waits, who was last heard from, and the span that ended last. */
export function activityOf(timeline: WorkTimeline): Activity {
  const closed = timeline.spans
    .filter((s) => !s.open)
    .sort((a, b) => Date.parse(b.end) - Date.parse(a.end))[0]
  return {
    spans: timeline.spans
      .filter((s) => s.open)
      .map((s) => ({ phase: s.phase, agent: s.agent, since: s.start })),
    waits: timeline.waits
      .filter((w) => w.open)
      .map((w) => ({ reason: w.reason, agent: w.agent, on: w.on, since: w.start })),
    lastHeard: timeline.lastHeard,
    lastClosedSpan: closed
      ? { phase: closed.phase, agent: closed.agent, start: closed.start, end: closed.end }
      : null,
    now: timeline.now,
    liveness: timeline.liveness,
    stage: timeline.stage,
    progressAt: timeline.progressAt,
    waitingOnHuman: timeline.waitingOnHuman,
  }
}

/** The totals of many timelines added up. */
export const sumTotals = (all: WorkTotals[]): WorkTotals =>
  all.reduce(
    (s, t) => ({
      workingMs: s.workingMs + t.workingMs,
      waitingMs: s.waitingMs + t.waitingMs,
      blockedOnHumanMs: s.blockedOnHumanMs + t.blockedOnHumanMs,
    }),
    { workingMs: 0, waitingMs: 0, blockedOnHumanMs: 0 },
  )

/** A duration for people: `3h 10m`, `25m`, `40s` under a minute, `0m` for none. */
export function formatDuration(ms: number, tr: TFunction = shared.t): string {
  if (ms <= 0) return tr('workTimeline.duration.minutes', { count: 0 })
  if (ms < 60_000) return tr('workTimeline.duration.seconds', { count: Math.max(1, Math.round(ms / 1000)) })
  const minutes = Math.round(ms / 60_000)
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (!h) return tr('workTimeline.duration.minutes', { count: m })
  return m
    ? tr('workTimeline.duration.hoursMinutes', { h, m })
    : tr('workTimeline.duration.hours', { count: h })
}
