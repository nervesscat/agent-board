import type { TFunction } from 'i18next'

import { shared } from '#/i18n'
import { escapeMarkdown } from '#/lib/markdownPlain'

import { minutesInWords } from './durations'
import { clockOn, sinceClock } from './format'
import {
  STALE_MS,
  type Liveness,
  type Stalled,
  type TimelineSpan,
  type TimelineStage,
  type TimelineWait,
  type WorkTimeline,
  type WorkTotals,
} from './workTimeline'

/**
 * The short answers every place that shows a ticket's work gives: what is going on now, who was heard
 * from last and when, why a ticket is stalled, and how its time splits. Pure, so the components and
 * their tests read the same answers from the same timeline.
 */

/** What the answers read of a work timeline: its spans, waits, totals, stall and last agent event. */
export type WorkTimelineLike = Pick<
  WorkTimeline,
  'spans' | 'waits' | 'totals' | 'stalled' | 'live' | 'end' | 'start' | 'lastHeard'
> & {
  /** The ticket-wide latest word and whose it is, when the read carried them (a timeline does; an activity does not). */
  lastWordAt?: string | null
  lastWordBy?: string
  /** The server's time when the timeline was read (absent for one built from an activity: then no offset). */
  now?: string
  /** The ticket's state and per-agent facts, when the read carried one. */
  liveness?: Liveness | null
  /** The stage it is in, and when it entered it. */
  stage?: TimelineStage
  /** The last progress post on the ticket or a lane, else the work's start. */
  progressAt?: string | null
  /** Whether the human's turn is a fact the board already counts. */
  waitingOnHuman?: boolean
}

/**
 * The offset of the server's clock from the browser's, measured when a time the server stamped arrived:
 * the browser's clock runs behind or ahead of it by this much.
 */
export const measureOffset = (serverIso: string, browserAt: number): number =>
  Date.parse(serverIso) - browserAt

/** The browser's `now` moved onto the server's clock by the offset measured for the response. */
export const onServerClock = (browserNow: number, offset: number): number => browserNow + offset

/** The agent a wait is delegated to ('' when none). */
const waitOn = (w: TimelineWait): string => w.on ?? ''

const GERUND = {
  spec: 'workStatus.verb.spec',
  build: 'workStatus.verb.build',
  review: 'workStatus.verb.review',
  verify: 'workStatus.verb.verify',
  pr: 'workStatus.verb.pr',
  preview: 'workStatus.verb.preview',
  merge: 'workStatus.verb.merge',
} as const
/** The phase as a verb in the language shown ("Building"); `fallback` false: '' for a phase of no known verb. */
export const gerund = (phase: string, tr: TFunction, fallback = true): string =>
  Object.hasOwn(GERUND, phase)
    ? tr(GERUND[phase as keyof typeof GERUND])
    : fallback
      ? tr('workStatus.verb.work')
      : ''

const ms = (iso: string) => Date.parse(iso)
const latestFirst = <T extends { start: string }>(xs: T[]) =>
  [...xs].sort((a, b) => ms(b.start) - ms(a.start))

export type CurrentActivity =
  | { kind: 'building'; verb: string; phase: string; agent: string; since: string; ms: number }
  | { kind: 'waiting-agent'; agent: string; reason: string; since: string; ms: number }
  | { kind: 'waiting-human'; reason: string; since: string; ms: number }
  | { kind: 'nothing' }

/**
 * What is going on now, from the open spans and open waits of a live ticket. A human wait comes first
 * (the earliest one, the longest). A wait delegated to an agent reads as that agent building, not as a
 * wait; then the latest open span; then any other open wait. A ticket that is not live has nothing open.
 */
export function currentActivity(
  t: WorkTimelineLike,
  now: Date | number,
  tr: TFunction = shared.t,
): CurrentActivity {
  if (!t.live) return { kind: 'nothing' }
  const n = +now
  // The clock here can run behind the server that stamped the spans: never show negative time.
  const since = (iso: string) => Math.max(0, n - ms(iso))
  const open = t.waits.filter((w) => w.open)
  // A human wait counts as waiting on you even when it names an agent: the totals count it so too.
  const human = open.filter((w) => w.reason === 'human')
  if (human.length) {
    const first = human.reduce((a, b) => (ms(b.start) < ms(a.start) ? b : a))
    return { kind: 'waiting-human', reason: first.reason, since: first.start, ms: since(first.start) }
  }
  const openSpans = t.spans.filter((s) => s.open)
  const delegated = latestFirst(open.filter((w) => waitOn(w)))
  if (delegated.length) {
    const w = delegated[0]!
    const enclosing = latestFirst(openSpans.filter((s) => ms(s.start) <= ms(w.start)))[0]
    const phase = enclosing?.phase ?? ''
    return {
      kind: 'building',
      verb: gerund(phase, tr),
      phase,
      agent: waitOn(w),
      since: w.start,
      ms: since(w.start),
    }
  }
  const span = latestFirst(openSpans)[0]
  if (span)
    return {
      kind: 'building',
      verb: gerund(span.phase, tr),
      phase: span.phase,
      agent: span.agent,
      since: span.start,
      ms: since(span.start),
    }
  const other = latestFirst(open)[0]
  if (other)
    return {
      kind: 'waiting-agent',
      agent: waitTarget(other),
      reason: other.reason,
      since: other.start,
      ms: since(other.start),
    }
  return { kind: 'nothing' }
}

/** Who a wait is on: its delegate when it has one, else the agent it names. */
const waitTarget = (w: TimelineWait) => waitOn(w) || w.agent

/** The ticket's last word: when the agent last spoke, who, and how many whole minutes ago. */
export type LastWord = { at: string; agent: string; minutes: number }

/**
 * `last word N min ago`: the latest agent event or agent post, counted on the clock the caller gives
 * (the server's, through `onServerClock`). Null when no agent has said anything on the ticket.
 */
export function lastWord(t: WorkTimelineLike, now: Date | number): LastWord | null {
  const at = t.lastWordAt ?? t.lastHeard?.at ?? t.liveness?.lastWordAt ?? null
  if (!at) return null
  return {
    at,
    agent: t.lastHeard?.agent || t.liveness?.agent || '',
    minutes: Math.max(0, Math.floor((+now - Date.parse(at)) / 60_000)),
  }
}

/** The ticket's state, when the read carried one (rows may carry the activity's). */
export const livenessOf = (t: WorkTimelineLike): Liveness | null =>
  t.liveness ?? (t as { activity?: { liveness?: Liveness | null } }).activity?.liveness ?? null

/** Whole minutes between `from` and `now`, never negative. */
export const minutesBetween = (from: string, now: Date | number) =>
  Math.max(0, Math.floor((+now - Date.parse(from)) / 60_000))

/**
 * The per-agent detail under the one work-state line, one per open span, opening with the agent:
 * `claude · build · 3 h 47 min · last word 20 min ago`.
 */
export function livenessLines(
  l: Liveness | null | undefined,
  now: Date | number,
  tr: TFunction = shared.t,
): string[] {
  if (!l) return []
  return l.spans.map((s) => {
    const word = s.lastWordAt
      ? tr('workStatus.lastWord', { duration: minutesInWords(s.silentMinutes, tr) })
      : tr('workStatus.noWordYet')
    const forSpan = minutesBetween(s.since, now)
    return [escapeMarkdown(s.agent), escapeMarkdown(s.phase), minutesInWords(forSpan, tr), word]
      .filter(Boolean)
      .join(' · ')
  })
}

/** A lost ticket as the state reads it: the agent, its phase, since when and its last word. */
export type LostContactWhy = {
  agent: string
  phase: string
  since: string
  silentMinutes: number
  lastWordAt: string | null
}

/** Why an agent is lost: its lease expired with a span still open. Null for every other state. */
export function lostContact(t: WorkTimelineLike): LostContactWhy | null {
  const l = livenessOf(t)
  if (l?.state !== 'lost') return null
  return {
    agent: l.agent,
    phase: l.phase,
    since: l.since,
    silentMinutes: l.silentMinutes,
    lastWordAt: l.lastWordAt,
  }
}

export type StallReason =
  /** Nothing is open; the last closed span (if any) ended at `endedAt`. `quote` is what that event said. */
  | {
      kind: 'nothing-open'
      since: string
      endedAt: string | null
      phase: string
      quote: string
      stage: string | null
    }
  /** A wait is open on an agent (`on`) and nobody has been heard from since. */
  | { kind: 'waiting'; on: string; reason: string; since: string; stage: string | null }

/**
 * Why a stalled ticket is stalled, or null when it is not. An open wait is the answer when there is
 * one, else nothing is open and the last closed span says when the work stopped. A span is never open
 * on a stalled ticket any more: an expired lease with a span open reads as Lost contact (see
 * `lostContact`). `stage` is the name of the active stage when it is not the project's default one.
 */
export function stallReason(t: WorkTimelineLike, stage: string | null = null): StallReason | null {
  const s: Stalled | null = t.stalled
  if (!s) return null
  const since = s.since
  const open = latestFirst(t.waits.filter((w) => w.open))[0]
  if (open) return { kind: 'waiting', on: waitTarget(open), reason: open.reason, since, stage }
  const closed = t.spans.filter((x: TimelineSpan) => !x.open).sort((a, b) => ms(b.end) - ms(a.end))[0]
  const h = t.lastHeard
  const quote = closed && h && h.at === closed.end ? h.reason : ''
  return {
    kind: 'nothing-open',
    since,
    endedAt: closed?.end ?? null,
    phase: closed?.phase ?? '',
    quote,
    stage,
  }
}

/** Why a ticket reads `No word`: the same why the stall has always given, in the human's words. */
export function stallWhy(r: StallReason, now: Date | number, tr: TFunction = shared.t): string {
  const since = sinceClock(r.since, now, tr)
  if (r.stage) return tr('workStatus.why.inStage', { stage: escapeMarkdown(r.stage), since })
  if (r.kind === 'waiting') return tr('workStatus.why.waitingOn', { on: escapeMarkdown(r.on), since })
  if (!r.endedAt) return tr('workStatus.why.nothingOpen', { since })
  const phase = r.phase ? escapeMarkdown(r.phase) : tr('workStatus.why.work')
  return r.quote
    ? tr('workStatus.why.endedQuote', {
        phase,
        time: clockOn(r.endedAt, now),
        quote: escapeMarkdown(r.quote),
      })
    : tr('workStatus.why.ended', { phase, time: clockOn(r.endedAt, now) })
}

/** The seven states a live ticket's one work-state line can say, in the order the State filter lists them. */
export const WORK_LINE_STATES = [
  'waiting',
  'your-turn',
  'lost',
  'no-word',
  'quiet',
  'working',
  'nothing',
] as const
export type WorkLineState = (typeof WORK_LINE_STATES)[number]

/** Each state's name: the words its line starts with, and what the State filter calls it. */
const STATE_NAME_KEY = {
  waiting: 'workStatus.state.waiting',
  'your-turn': 'workStatus.state.yourTurn',
  lost: 'workStatus.state.lost',
  'no-word': 'workStatus.state.noWord',
  quiet: 'workStatus.state.quiet',
  working: 'workStatus.state.working',
  nothing: 'workStatus.state.nothing',
} as const

/** A state's name in the language the interface shows: pass the component's `t` where there is one. */
export const workStateName = (state: WorkLineState, tr: TFunction = shared.t): string =>
  tr(STATE_NAME_KEY[state])

/** The names in English, for what matches the line's text without a language (tests, e2e). */
export const WORK_STATE_NAME = Object.fromEntries(
  WORK_LINE_STATES.map((s) => [s, workStateName(s, shared.getFixedT('en'))]),
) as Record<WorkLineState, string>

/**
 * The states a State filter keeps, from its URL value (`lost,waiting`): the known ones, once each, in
 * list order. Anything else in the value is dropped.
 */
export const parseWorkStates = (raw: string | undefined): WorkLineState[] => {
  const asked = new Set((raw ?? '').split(','))
  return WORK_LINE_STATES.filter((s) => asked.has(s))
}

/**
 * Whether a row with this line's state is kept by the chosen states. An empty choice keeps every row; a
 * row with no line (`null`: open, done, cancelled, archived) keeps none once a state is chosen.
 */
export const stateMatches = (state: WorkLineState | null, chosen: readonly WorkLineState[]): boolean =>
  chosen.length === 0 || (state !== null && chosen.includes(state))

/** The one answer a live row words itself by: its state, the line, the per-agent detail and the why. */
export type WorkLineAnswer = {
  state: WorkLineState
  /** The line, exactly: `Working now · last word 12m`, `No word 47m`, `Your turn · waiting 2d`, … */
  text: string
  /** The time in the line, by itself (`12 min`, `2 d`), for a surface that shows the state's icon beside it; '' for none. */
  measure: string
  /** The per-agent lines under the word (one per open span), for a surface with room. */
  detail: string[]
  /** The why behind the word, for a tooltip ('' when the surface's own detail says it). */
  why: string
}

/**
 * A duration in the line's units, whole and floored, never negative: `12 min`, `0 min` right after a heartbeat,
 * `5 h` under a day and `2 d` from it on.
 */
export function workDuration(ms: number, tr: TFunction = shared.t): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 60) return tr('workTimeline.spoken.minutes', { count: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return tr('workTimeline.spoken.hours', { count: hours })
  return tr('workTimeline.spoken.days', { count: Math.floor(hours / 24) })
}

/**
 * The one work-state line: what a ticket is doing, in the human's words, from the facts the read carries.
 * One place words it, by the precedence — the human's turn (a human wait, a card, a blocked next step, a
 * blocked stage) > a review stage (`Your turn`) > a lost agent > today's stall (`No word`) > a day-long
 * quiet (`Quiet`) > a live agent (`Working now`) > the neutral gap (`Nothing open`). Null when the row is
 * not live: open, done and cancelled stages, archived tickets.
 *
 * `stageName` is the active stage's name when it is not the project's default one, so a `No word` why
 * can name it (`in Bug Found, no agent heard from since …`).
 */
export function workLine(
  t: WorkTimelineLike,
  now: Date | number,
  stageName: string | null = null,
  tr: TFunction = shared.t,
): WorkLineAnswer | null {
  if (!t.live) return null
  const n = +now
  /** The line of a state that counts from `from`, and its count by itself. */
  const measured = (name: 'yourTurn' | 'lost' | 'noWord' | 'quiet' | 'working', from: string) => {
    const measure = workDuration(n - Date.parse(from), tr)
    return { text: tr(`workStatus.line.${name}`, { duration: measure }), measure }
  }
  const l = livenessOf(t)
  const detail = l ? livenessLines(l, n, tr) : []
  if (t.waitingOnHuman || t.stage?.kind === 'blocked') {
    // With no wait on record, a ticket moved to a blocked stage has waited since that move.
    const since =
      t.waits.find((w) => w.open && w.reason === 'human')?.start ??
      l?.since ??
      (t.stage?.kind === 'blocked' ? t.stage.since : null)
    return {
      state: 'waiting',
      text: workStateName('waiting', tr),
      measure: since ? workDuration(n - Date.parse(since), tr) : '',
      detail: since ? [sinceClock(since, n, tr)] : [],
      why: '',
    }
  }
  // Approved is the human's go-ahead, already given: nothing is waiting on them, only the merge.
  if (t.stage?.kind === 'approved')
    return {
      state: 'nothing',
      text: tr('workStatus.line.approved'),
      measure: '',
      detail,
      why: '',
    }
  if (t.stage?.kind === 'review')
    return {
      state: 'your-turn',
      ...measured('yourTurn', t.stage.since),
      detail,
      why: '',
    }
  if (l?.state === 'lost')
    return {
      state: 'lost',
      // From the last word, as the Lost contact card counts it: how long the run has gone on is in the detail.
      ...measured('lost', l.lastWordAt ?? l.lastSignalAt),
      detail,
      why: detail.join('\n'),
    }
  if (l?.state === 'stalled') {
    const r = stallReason(t, stageName)
    return {
      state: 'no-word',
      // From the last word, as Agents at work and a lost agent count it: a push or a preview of the board is no word.
      ...measured('noWord', l.lastWordAt ?? l.lastSignalAt),
      detail,
      why: r
        ? stallWhy(r, n, tr)
        : tr('workStatus.why.nothingOpen', { since: sinceClock(l.lastSignalAt, n, tr) }),
    }
  }
  const progressAt = t.progressAt ?? t.start ?? l?.lastSignalAt ?? null
  if (progressAt && n - Date.parse(progressAt) > STALE_MS)
    return {
      state: 'quiet',
      ...measured('quiet', progressAt),
      detail,
      why: tr('workStatus.why.noProgress', { since: sinceClock(progressAt, n, tr) }),
    }
  if (l?.state === 'working')
    return {
      state: 'working',
      // Given to an agent that has said nothing yet: there is no last word to count from.
      ...(l.lastWordAt
        ? measured('working', l.lastWordAt)
        : { text: [workStateName('working', tr), tr('workStatus.noWordYet')].join(' · '), measure: '' }),
      detail,
      why: detail.join('\n'),
    }
  // Between the lease and the silence that is No word: whoever is on it was heard from a while ago, and the line says when.
  const word = l?.lastWordAt
    ? tr('workStatus.lastWord', { duration: workDuration(n - Date.parse(l.lastWordAt), tr) })
    : ''
  return {
    state: 'nothing',
    text: [workStateName('nothing', tr), word].filter(Boolean).join(' · '),
    measure: '',
    detail,
    why: '',
  }
}

export type WorkShares = {
  total: number
  /** Each part as a whole percentage of the total, 0 when the total is 0. */
  worked: number
  waited: number
}

/** Worked and waited time as shares of their sum, for a proportion bar. */
export function workShares(totals: WorkTotals): WorkShares {
  const total = totals.workingMs + totals.waitingMs
  const pct = (v: number) => (total > 0 ? (v / total) * 100 : 0)
  return {
    total,
    worked: pct(totals.workingMs),
    waited: pct(totals.waitingMs),
  }
}
