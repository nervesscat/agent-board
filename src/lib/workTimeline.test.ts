import { describe, expect, it } from 'vitest'

import { DEFAULT_STAGES, LEASE_TTL_MINUTES, type StageKind } from './constants'
import {
  activityOf,
  buildTimeline,
  formatDuration,
  isStalled,
  subtract,
  sumTotals,
  type TimelineEvent,
  type TimelineTicket,
  totals,
  union,
  unionMs,
} from './workTimeline'
import { markNoteText, noteText } from './workTimeline'

const MIN = 60_000
const day = '2026-10-20'
const at = (hhmm: string) => `${day}T${hhmm}:00.000Z`
const ms = (hhmm: string) => Date.parse(at(hhmm))

let next = 1
const event = (kind: TimelineEvent['kind'], time: string, more: Partial<TimelineEvent> = {}) =>
  ({
    id: next++,
    kind,
    agent: 'claude',
    by: 'claude',
    phase: '',
    round: null,
    refId: null,
    fromAgent: '',
    toAgent: '',
    reason: '',
    note: '',
    fromStage: '',
    toStage: '',
    at: at(time),
    ...more,
  }) satisfies TimelineEvent

const ticket = (more: Partial<TimelineTicket> = {}): TimelineTicket => ({
  status: 'in_progress',
  archivedAt: null,
  prId: null,
  assignee: 'claude',
  createdAt: at('09:00'),
  startedAt: null,
  ...more,
})
const stages = DEFAULT_STAGES
const build = (events: TimelineEvent[], now: string, t: Partial<TimelineTicket> = {}, stallMinutes = 30) =>
  buildTimeline(events, { now: ms(now), stages, ticket: ticket(t), stallMinutes })

describe('interval maths', () => {
  it('merges overlaps, drops empty intervals and counts an overlap once', () => {
    expect(
      union([
        [5, 8],
        [1, 3],
        [2, 4],
        [6, 6],
      ]),
    ).toEqual([
      [1, 4],
      [5, 8],
    ])
    expect(
      unionMs([
        [0, 10],
        [5, 15],
      ]),
    ).toBe(15)
  })

  it('subtracts one set from another', () => {
    expect(
      subtract(
        [[0, 100]],
        [
          [10, 20],
          [15, 30],
          [90, 120],
        ],
      ),
    ).toEqual([
      [0, 10],
      [30, 90],
    ])
    expect(subtract([[0, 10]], [[0, 10]])).toEqual([])
  })
})

describe('totals', () => {
  it('keeps working, waiting and blocked on human disjoint, overlapping spans counted once', () => {
    const t = totals(
      [
        [ms('10:00'), ms('11:00')],
        [ms('10:30'), ms('11:30')],
      ],
      [
        { interval: [ms('09:40'), ms('10:00')], reason: 'lock' },
        { interval: [ms('11:10'), ms('11:20')], reason: 'human' },
      ],
      [],
    )
    expect(t).toEqual({ workingMs: 80 * MIN, waitingMs: 20 * MIN, blockedOnHumanMs: 10 * MIN })
  })

  it('counts a delegated build as working: the wait on the builder runs under its span', () => {
    // An orchestrator waits on its builder over the same stretch as the builder's build span.
    const t = totals(
      [[Date.parse('2026-11-04T05:58:38Z'), Date.parse('2026-11-04T06:09:02Z')]],
      [
        {
          interval: [Date.parse('2026-11-04T05:58:58Z'), Date.parse('2026-11-04T06:09:02Z')],
          reason: 'builder',
        },
      ],
      [],
    )
    expect(t).toEqual({ workingMs: (10 * 60 + 24) * 1000, waitingMs: 0, blockedOnHumanMs: 0 })
  })

  it('counts a delegated wait with no span once, as working, never as waiting too', () => {
    // The caller passes a delegated wait's interval among the working spans; it must not also count as waiting.
    const t = totals(
      [[ms('10:00'), ms('10:10')]],
      [{ interval: [ms('10:00'), ms('10:10')], reason: 'builder' }],
      [],
    )
    expect(t).toEqual({ workingMs: 10 * MIN, waitingMs: 0, blockedOnHumanMs: 0 })
  })

  it('counts a wait as waiting only while no span is open', () => {
    expect(totals([], [{ interval: [ms('10:00'), ms('10:30')], reason: 'lock' }], [])).toEqual({
      workingMs: 0,
      waitingMs: 30 * MIN,
      blockedOnHumanMs: 0,
    })
    // A span that starts during the wait takes the rest of it.
    expect(
      totals([[ms('10:20'), ms('10:50')]], [{ interval: [ms('10:00'), ms('10:30')], reason: 'builder' }], []),
    ).toEqual({ workingMs: 30 * MIN, waitingMs: 20 * MIN, blockedOnHumanMs: 0 })
  })

  it('counts overlapping waits once', () => {
    const t = totals(
      [[ms('10:40'), ms('11:00')]],
      [
        { interval: [ms('10:00'), ms('10:30')], reason: 'lock' },
        { interval: [ms('10:15'), ms('10:45')], reason: 'builder' },
      ],
      [],
    )
    expect(t).toEqual({ workingMs: 20 * MIN, waitingMs: 40 * MIN, blockedOnHumanMs: 0 })
  })

  it('counts a wait on the human as blocked on human, over a span too', () => {
    const t = totals(
      [[ms('10:00'), ms('11:00')]],
      [{ interval: [ms('10:20'), ms('10:30')], reason: 'human' }],
      [],
    )
    expect(t).toEqual({ workingMs: 50 * MIN, waitingMs: 0, blockedOnHumanMs: 10 * MIN })
  })

  it('counts a wait that overlaps human time only once, as blocked on human', () => {
    const t = totals(
      [[ms('10:30'), ms('11:00')]],
      [{ interval: [ms('10:00'), ms('10:30')], reason: 'builder' }],
      [[ms('10:20'), ms('10:40')]],
    )
    expect(t).toEqual({ workingMs: 20 * MIN, waitingMs: 20 * MIN, blockedOnHumanMs: 20 * MIN })
  })

  it('adds up many tickets', () => {
    const a = { workingMs: 1, waitingMs: 2, blockedOnHumanMs: 3 }
    expect(sumTotals([a, a])).toEqual({ workingMs: 2, waitingMs: 4, blockedOnHumanMs: 6 })
  })
})

describe('buildTimeline', () => {
  it('keys each span by the run its reports name: the hand-off it started with, else its own id', () => {
    const own = event('span_start', '10:00', { phase: 'build' })
    const h = event('handoff', '10:10', { toAgent: 'hunt-2' })
    const briefed = event('span_start', '10:20', { phase: 'review', round: 1, agent: 'hunt-2', refId: h.id })
    const spans = build([own, h, briefed], '11:00').spans
    expect(spans.find((s) => s.id === own.id)!.runRef).toBe(own.id)
    expect(spans.find((s) => s.id === briefed.id)!.runRef).toBe(h.id)
  })

  it('says a ticket waits on a decision card since the card was posted, not since the last heartbeat', () => {
    const beats = ['09:20', '09:40', '10:00', '10:20', '10:40', '11:00'].map((time) =>
      event('heartbeat', time),
    )
    const events = [event('span_start', '09:00', { phase: 'build' }), ...beats]
    const t = buildTimeline(events, {
      now: ms('11:01'),
      stages,
      ticket: ticket(),
      stallMinutes: 30,
      waiting: { decision: true },
      decisions: [{ at: at('09:10'), decidedAt: null }],
    })
    expect(t.liveness).toMatchObject({ state: 'waiting', since: at('09:10') })
  })

  it('says it waits since the earliest card still open, and since the blocked step was tagged', () => {
    const beats = ['09:20', '10:00', '11:00'].map((time) => event('heartbeat', time))
    const events = [event('span_start', '09:00', { phase: 'build' }), ...beats]
    const opts = { now: ms('11:01'), stages, ticket: ticket(), stallMinutes: 30 }
    const twoCards = buildTimeline(events, {
      ...opts,
      waiting: { decision: true },
      decisions: [
        { at: at('09:50'), decidedAt: null },
        { at: at('09:10'), decidedAt: null },
        { at: at('09:30'), decidedAt: at('09:40') },
      ],
    })
    expect(twoCards.liveness).toMatchObject({ state: 'waiting', since: at('09:10') })
    const blocked = buildTimeline(events, {
      ...opts,
      waiting: { blockedTask: true, blockedSince: at('09:05') },
    })
    expect(blocked.liveness).toMatchObject({ state: 'waiting', since: at('09:05') })
  })

  it('keeps the time worked in a stage that was deleted later: the move says what the stage was', () => {
    // The stage Building is gone from the project; its move in was stored as active, and that is what counts.
    const span = event('span_start', '10:00', { phase: 'build' })
    const events = [
      event('stage', '09:00', { toStage: 'todo', toKind: 'open' }),
      event('stage', '09:30', { fromStage: 'todo', toStage: 'building', toKind: 'active' }),
      span,
      ...[
        '10:05',
        '10:10',
        '10:15',
        '10:20',
        '10:25',
        '10:30',
        '10:35',
        '10:40',
        '10:45',
        '10:50',
        '10:55',
        '11:00',
      ].map((time) => event('heartbeat', time)),
      event('span_end', '11:00', { refId: span.id }),
      event('stage', '11:00', {
        fromStage: 'building',
        toStage: 'review',
        toKind: 'review',
      }),
    ]
    const deleted = stages.filter((s) => s.key !== 'building')
    const t = buildTimeline(events, {
      now: ms('12:00'),
      stages: deleted,
      ticket: ticket({ status: 'review' }),
      stallMinutes: 30,
    })
    expect(t.totals.workingMs).toBe(60 * MIN)
  })

  it('counts a stage by the kind it had at the move, when its kind was changed later', () => {
    const span = event('span_start', '10:00', { phase: 'build' })
    const beats = ['10:10', '10:20', '10:30', '10:40', '10:50', '11:00'].map((time) =>
      event('heartbeat', time),
    )
    const events = [
      event('stage', '09:00', { toStage: 'todo', toKind: 'open' }),
      event('stage', '09:30', { fromStage: 'todo', toStage: 'building', toKind: 'active' }),
      span,
      ...beats,
      event('span_end', '11:00', { refId: span.id }),
      event('stage', '11:00', {
        fromStage: 'building',
        toStage: 'review',
        toKind: 'review',
      }),
    ]
    // Building is still a stage, but now a review one.
    const changed = [
      ...stages,
      { key: 'building', name: 'Building', kind: 'review' as const, color: 'sky' as const },
    ]
    const t = buildTimeline(events, {
      now: ms('12:00'),
      stages: changed,
      ticket: ticket({ status: 'review' }),
      stallMinutes: 30,
    })
    expect(t.totals.workingMs).toBe(60 * MIN)
  })

  it('counts the time worked while the ticket is still in a stage whose kind was changed to active', () => {
    // Building was open or in review when the ticket moved in; it is an active stage now, and the ticket is still in it.
    for (const movedInKind of ['open', 'review'] as const) {
      for (const ended of [true, false]) {
        const span = event('span_start', '10:00', { phase: 'build' })
        const beats = ['10:10', '10:20', '10:30', '10:40', '10:50', '11:00'].map((time) =>
          event('heartbeat', time),
        )
        const events = [
          event('stage', '09:00', { toStage: 'todo', toKind: 'open' }),
          event('stage', '09:01', {
            fromStage: 'todo',
            toStage: 'building',
            toKind: movedInKind,
          }),
          span,
          ...beats,
          ...(ended ? [event('span_end', '11:00', { refId: span.id })] : []),
        ]
        const changed = [
          ...stages,
          { key: 'building', name: 'Building', kind: 'active' as const, color: 'sky' as const },
        ]
        const t = buildTimeline(events, {
          now: ms(ended ? '12:00' : '11:00'),
          stages: changed,
          ticket: ticket({ status: 'building' }),
          stallMinutes: 30,
        })
        expect(t.totals.workingMs, `moved in as ${movedInKind}, span ${ended ? 'ended' : 'open'}`).toBe(
          60 * MIN,
        )
      }
    }
  })

  describe('a stage whose kind was changed while the ticket was in it', () => {
    // In Building from 09:30, a span worked from 10:00 to 11:00, moved on at 12:00 (or still there).
    const stay = (cameInAs: StageKind, leftAs: StageKind, o: { movedOn: boolean; deleted?: boolean }) => {
      const span = event('span_start', '10:00', { phase: 'build' })
      const events = [
        event('stage', '09:00', { toStage: 'todo', toKind: 'open' }),
        event('stage', '09:30', {
          fromStage: 'todo',
          toStage: 'building',
          fromKind: 'open',
          toKind: cameInAs,
        }),
        span,
        ...['10:10', '10:20', '10:30', '10:40', '10:50'].map((time) => event('heartbeat', time)),
        event('span_end', '11:00', { refId: span.id }),
        ...(o.movedOn
          ? [
              event('stage', '12:00', {
                fromStage: 'building',
                toStage: 'done',
                fromKind: leftAs,
                toKind: 'done',
              }),
            ]
          : []),
      ]
      const building = { key: 'building', name: 'Building', kind: leftAs, color: 'sky' as const }
      return buildTimeline(events, {
        now: ms('12:00'),
        stages: o.deleted ? stages : [...stages, building],
        ticket: ticket({ status: o.movedOn ? 'done' : 'building' }),
        stallMinutes: 30,
      })
    }

    it.each<[StageKind, StageKind]>([
      ['open', 'active'],
      ['review', 'active'],
      ['blocked', 'active'],
      ['active', 'open'],
      ['active', 'review'],
      ['active', 'blocked'],
    ])('keeps the time worked in it, from %s to %s, before and after the ticket moves on', (from, to) => {
      expect(stay(from, to, { movedOn: false }).totals.workingMs, 'still in it').toBe(60 * MIN)
      expect(stay(from, to, { movedOn: true }).totals.workingMs, 'moved on').toBe(60 * MIN)
      expect(stay(from, to, { movedOn: true, deleted: true }).totals.workingMs, 'stage deleted').toBe(
        60 * MIN,
      )
    })

    it('counts the rest of a stay that became blocked as blocked, and none of one that no longer is', () => {
      for (const movedOn of [false, true]) {
        expect(stay('active', 'blocked', { movedOn }).totals.blockedOnHumanMs).toBe(90 * MIN)
        expect(stay('blocked', 'active', { movedOn }).totals.blockedOnHumanMs).toBe(0)
      }
    })

    it('counts no work in a stay that was never active', () => {
      for (const movedOn of [false, true])
        expect(stay('open', 'review', { movedOn }).totals.workingMs).toBe(0)
    })
  })

  it('builds the fixture from events, closing spans and waits by their start', () => {
    const a = event('span_start', '10:00', { phase: 'build' })
    const b = event('span_start', '10:30', { phase: 'review', round: 2, agent: 'reviewer' })
    const lock = event('wait_start', '10:40', { reason: 'lock' })
    const human = event('wait_start', '11:10', { reason: 'human' })
    const events = [
      a,
      b,
      lock,
      event('wait_end', '10:50', { refId: lock.id }),
      event('span_end', '11:00', { refId: a.id }),
      human,
      event('wait_end', '11:20', { refId: human.id }),
      event('span_end', '11:30', { refId: b.id, agent: 'reviewer' }),
    ]
    const t = build(events, '11:30', { status: 'done' })
    // The lock wait falls under the spans: work went on, so it is not waiting time. The build span's first run
    // ends at the review's signal at 10:30, 30 minutes after its start: 10:00-10:30 is not work, so the build
    // counts 10:30-11:00 and the review 10:30-11:30, less the 10 minutes on the human.
    expect(t.totals).toEqual({ workingMs: 50 * MIN, waitingMs: 0, blockedOnHumanMs: 10 * MIN })
    expect(t.spans.map((s) => [s.phase, s.round, s.agent, s.open])).toEqual([
      ['build', null, 'claude', false],
      ['review', 2, 'reviewer', false],
    ])
    expect(t.waits.map((w) => [w.reason, w.open])).toEqual([
      ['lock', false],
      ['human', false],
    ])
    expect(t.start).toBe(at('10:00'))
    expect(t.end).toBe(at('11:30'))
    expect(t.live).toBe(false)
  })

  it('runs open spans and waits to now while the lease is live, and to the last signal otherwise', () => {
    const span = event('span_start', '10:00', { phase: 'build' })
    const hb = event('heartbeat', '10:20')
    const live = build([span, hb], '10:30')
    expect(live.live).toBe(true)
    expect(live.end).toBe(at('10:30'))
    expect(live.spans[0]).toMatchObject({ open: true, autoClosed: false, end: at('10:30') })
    // The first signal came 20 minutes after the start, past the lease: only 10:20-10:30 is working.
    expect(live.totals.workingMs).toBe(10 * MIN)
    // The lease ran out at 10:30: the span closes at the heartbeat, not at now.
    const lapsed = build([span, hb], '10:40')
    expect(lapsed.live).toBe(true)
    expect(lapsed.spans[0]).toMatchObject({ open: false, autoClosed: true, end: at('10:20') })
    expect(lapsed.totals.workingMs).toBe(0)
    expect(build([span, hb], '10:50').totals.workingMs).toBe(0)

    for (const status of ['done', 'todo', 'cancelled']) {
      const closed = build([span, hb], '12:00', { status })
      expect(closed.live).toBe(false)
      expect(closed.end).toBe(at('10:20'))
      expect(closed.totals.workingMs).toBe(0)
    }
    const archived = build([span, hb], '12:00', { archivedAt: at('11:00') })
    expect(archived.live).toBe(false)
    expect(archived.totals.workingMs).toBe(0)
    // Review and approved stages are not active: open work closes at the last signal there too.
    expect(build([span, hb], '11:00', { status: 'review' }).totals.workingMs).toBe(0)
    expect(build([span, hb], '11:00', { status: 'approved' }).totals.workingMs).toBe(0)
  })

  it("lists each stay in a review or approved stage with the stage's own name", () => {
    const events = [
      event('span_start', '09:30', { phase: 'build' }),
      event('stage', '10:00', { agent: 'board', by: 'board', fromStage: 'in_progress', toStage: 'review' }),
      event('stage', '10:30', { agent: 'board', by: 'board', fromStage: 'review', toStage: 'approved' }),
      event('stage', '11:00', { agent: 'board', by: 'board', fromStage: 'approved', toStage: 'in_progress' }),
      event('stage', '11:20', { agent: 'board', by: 'board', fromStage: 'in_progress', toStage: 'review' }),
    ]
    const t = build(events, '12:00', { status: 'review' })
    expect(t.reviewStretches).toEqual([
      { start: at('10:00'), end: at('10:30'), name: 'In review' },
      { start: at('10:30'), end: at('11:00'), name: 'Approved' },
      { start: at('11:20'), end: at('12:00'), name: 'In review' },
    ])
    expect(t.blockedStretches).toEqual([])
  })

  it('lists the human waits and the decision cards as one set of stretches', () => {
    const events = [
      event('span_start', '09:30', { phase: 'build' }),
      event('wait_start', '09:40', { reason: 'human' }),
      event('wait_end', '09:50', { refId: next - 1 }),
      event('wait_start', '10:10', { reason: 'human' }),
      event('heartbeat', '10:50'),
    ]
    const t = buildTimeline(events, {
      now: ms('11:00'),
      stages,
      ticket: ticket(),
      stallMinutes: 30,
      decisions: [
        { at: at('10:00'), decidedAt: at('10:20') },
        { at: at('10:40'), decidedAt: null },
      ],
    })
    expect(t.humanStretches).toEqual([
      { start: at('09:40'), end: at('09:50'), card: false },
      // The open wait from 10:10 and the two cards overlap: one stretch, with a card in it.
      { start: at('10:00'), end: at('11:00'), card: true },
    ])
  })

  it('counts time in a blocked stage as blocked on human, until the next stage move', () => {
    const events = [
      event('span_start', '09:30', { phase: 'build' }),
      event('stage', '10:00', { agent: 'board', by: 'board', fromStage: 'in_progress', toStage: 'blocked' }),
      event('stage', '10:30', { agent: 'board', by: 'board', fromStage: 'blocked', toStage: 'in_progress' }),
      event('heartbeat', '10:50'),
    ]
    const t = build(events, '11:00')
    expect(t.blockedStretches).toEqual([{ start: at('10:00'), end: at('10:30') }])
    // The span's first signal is at 10:50, 80 minutes after its start: only 10:50-11:00 is working.
    expect(t.totals).toEqual({ workingMs: 10 * MIN, waitingMs: 0, blockedOnHumanMs: 30 * MIN })

    // Still blocked: it runs to the end.
    const still = build(events.slice(0, 2), '10:45', { status: 'blocked' })
    expect(still.totals.blockedOnHumanMs).toBe(45 * MIN)
    // A stage the project no longer has is not blocked.
    const gone = build(
      [
        event('stage', '10:00', { agent: 'board', by: 'board', toStage: 'parked' }),
        event('heartbeat', '10:30'),
      ],
      '10:30',
    )
    expect(gone.blockedStretches).toEqual([])
  })

  it("reads a delegated build as working: the builder's span under the orchestrator's open wait", () => {
    const wait = event('wait_start', '10:00', { reason: 'builder', agent: 'orchestrator' })
    const span = event('span_start', '10:01', { phase: 'build', agent: 'builder' })
    const beat = event('heartbeat', '10:25', { agent: 'builder' })
    const t = build([wait, event('handoff', '10:00', { toAgent: 'builder' }), span, beat], '10:31')
    // The builder's first signal came 24 minutes after its start, past the lease: 10:01-10:25 counts for neither.
    expect(t.totals).toEqual({ workingMs: 6 * MIN, waitingMs: MIN, blockedOnHumanMs: 0 })
    // Once the builder hands back and nothing runs, the open wait is waiting time again.
    const ended = build([wait, span, beat, event('span_end', '10:31', { refId: span.id })], '10:41')
    expect(ended.totals).toEqual({ workingMs: 6 * MIN, waitingMs: 11 * MIN, blockedOnHumanMs: 0 })
  })

  it('reads a ticket with only an open wait as waiting', () => {
    const lock = event('wait_start', '10:00', { reason: 'lock' })
    // The lease from the wait's start ran out at 10:10: only 10:20 to 10:25 is live.
    const t = build([lock, event('heartbeat', '10:20')], '10:25')
    expect(t.totals).toEqual({ workingMs: 0, waitingMs: 5 * MIN, blockedOnHumanMs: 0 })
  })

  it('lists hand-offs and the board marks apart from stage moves', () => {
    const t = build(
      [
        event('handoff', '10:00', { fromAgent: 'orchestrator', toAgent: 'builder-sub-1' }),
        event('push', '10:05', { agent: 'board', by: 'board', note: 'pushed abc1234' }),
        event('stage', '10:06', { agent: 'board', by: 'board', toStage: 'review' }),
      ],
      '10:10',
    )
    expect(t.handoffs).toEqual([expect.objectContaining({ from: 'orchestrator', to: 'builder-sub-1' })])
    expect(t.marks.map((m) => [m.kind, m.note])).toEqual([['push', 'pushed abc1234']])
  })

  it('is empty for a ticket without events', () => {
    const t = build([], '10:00')
    expect(t).toMatchObject({ start: null, end: null, spans: [], waits: [], lastSignalAt: at('09:00') })
    expect(t.totals).toEqual({ workingMs: 0, waitingMs: 0, blockedOnHumanMs: 0 })
  })
})

describe('delegated waits', () => {
  it('counts a wait with on as working, a wait without it as waiting, as before', () => {
    const delegated = build(
      [event('wait_start', '10:00', { reason: 'builder', on: 'builder' }), event('heartbeat', '10:20')],
      '10:30',
    )
    // Heard from at 10:20 and not again: 10:00 to 10:20 is past the lease, so only 10:20 to 10:30 is working.
    expect(delegated.totals).toEqual({ workingMs: 10 * MIN, waitingMs: 0, blockedOnHumanMs: 0 })
    expect(delegated.waits[0]).toMatchObject({ on: 'builder', reason: 'builder' })

    const plain = build(
      [event('wait_start', '10:00', { reason: 'builder' }), event('heartbeat', '10:20')],
      '10:30',
    )
    expect(plain.totals).toEqual({ workingMs: 0, waitingMs: 10 * MIN, blockedOnHumanMs: 0 })
    expect(plain.waits[0]).toMatchObject({ on: null })
  })

  it('still counts a delegated wait on the human as blocked on human', () => {
    const t = build(
      [event('wait_start', '10:00', { reason: 'human', on: 'builder' }), event('heartbeat', '10:20')],
      '10:30',
    )
    expect(t.totals).toEqual({ workingMs: 0, waitingMs: 0, blockedOnHumanMs: 30 * MIN })
  })
})

describe('lastHeard', () => {
  it('is the latest agent event, a heartbeat included, with its note', () => {
    const t = build(
      [
        event('span_start', '10:00', { agent: 'claude', phase: 'build' }),
        event('heartbeat', '10:20', { agent: 'builder', note: 'running the tests' }),
      ],
      '10:30',
    )
    expect(t.lastHeard).toEqual({
      at: at('10:20'),
      agent: 'builder',
      by: 'claude',
      kind: 'heartbeat',
      phase: '',
      reason: '',
      note: 'running the tests',
    })
  })

  it('picks the latest by time, whatever the order given, and skips the board', () => {
    const later = event('heartbeat', '10:40', { agent: 'builder', note: 'done' })
    const t = build(
      [
        later,
        event('push', '10:50', { agent: 'board', by: 'board' }),
        event('span_start', '10:05', { agent: 'claude', phase: 'build' }),
      ],
      '11:00',
    )
    expect(t.lastHeard).toMatchObject({ at: at('10:40'), kind: 'heartbeat', note: 'done' })
  })

  it('is none when there are no events, or only the board has recorded some', () => {
    expect(build([], '10:00').lastHeard).toBeNull()
    expect(
      build([event('stage', '09:30', { agent: 'board', by: 'board', toStage: 'in_progress' })], '10:00')
        .lastHeard,
    ).toBeNull()
  })
})

describe('activityOf', () => {
  it('lists the open spans and waits and lastHeard, in this shape', () => {
    const span = event('span_start', '10:00', { agent: 'claude', phase: 'build', round: 1 })
    const delegated = event('wait_start', '10:10', { agent: 'claude', reason: 'builder', on: 'builder' })
    const lock = event('wait_start', '10:12', { agent: 'claude', reason: 'lock' })
    const lockEnd = event('wait_end', '10:13', { agent: 'claude', reason: 'lock', refId: lock.id })
    const beat = event('heartbeat', '10:20', { agent: 'claude', note: 'waiting on the builder' })
    expect(activityOf(build([span, delegated, lock, lockEnd, beat], '10:30'))).toEqual({
      spans: [{ phase: 'build', agent: 'claude', since: at('10:00') }],
      waits: [{ reason: 'builder', agent: 'claude', on: 'builder', since: at('10:10') }],
      lastHeard: {
        at: at('10:20'),
        agent: 'claude',
        by: 'claude',
        kind: 'heartbeat',
        phase: '',
        reason: '',
        note: 'waiting on the builder',
      },
      lastClosedSpan: null,
      now: at('10:30'),
      liveness: {
        state: 'working',
        agent: 'claude',
        phase: 'build',
        since: at('10:00'),
        lastSignalAt: at('10:20'),
        lastWordAt: at('10:20'),
        silentMinutes: 10,
        spans: [
          {
            phase: 'build',
            agent: 'claude',
            since: at('10:00'),
            lastWordAt: at('10:20'),
            silentMinutes: 10,
          },
        ],
      },
      stage: { key: 'in_progress', kind: 'active', since: at('09:00') },
      progressAt: at('10:00'),
      waitingOnHuman: false,
    })
  })

  it('names the span that ended last, and the server time of the read', () => {
    const first = event('span_start', '10:00', { phase: 'spec' })
    const firstEnd = event('span_end', '10:05', { refId: first.id, phase: 'spec' })
    const second = event('span_start', '10:20', { phase: 'build' })
    const secondEnd = event('span_end', '10:40', { refId: second.id, phase: 'build' })
    expect(activityOf(build([first, firstEnd, second, secondEnd], '10:50')).lastClosedSpan).toEqual({
      phase: 'build',
      agent: 'claude',
      start: at('10:20'),
      end: at('10:40'),
    })
  })

  it('is empty for a ticket without events', () => {
    expect(activityOf(build([], '10:00'))).toEqual({
      spans: [],
      waits: [],
      lastHeard: null,
      lastClosedSpan: null,
      now: at('10:00'),
      liveness: {
        state: 'stalled',
        agent: 'claude',
        phase: '',
        since: at('09:00'),
        lastSignalAt: at('09:00'),
        lastWordAt: null,
        silentMinutes: 60,
        spans: [],
      },
      stage: { key: 'in_progress', kind: 'active', since: at('09:00') },
      progressAt: at('09:00'),
      waitingOnHuman: false,
    })
  })
})

describe('the stalled rule', () => {
  const hb = () => event('heartbeat', '10:00', { agent: 'builder' })

  it('flags an active ticket silent for more than the threshold, and only then', () => {
    expect(build([hb()], '10:31').stalled).toEqual({
      since: at('10:00'),
      minutes: 31,
      lastAgent: 'builder',
      lastBy: 'claude',
      lastFrom: 'event',
    })
    expect(build([hb()], '10:29').stalled).toBeNull()
    expect(build([hb()], '10:30').stalled).toBeNull()
  })

  it('does not flag blocked, review, open, done, archived or PR tickets', () => {
    for (const status of ['blocked', 'review', 'todo', 'done'])
      expect(build([hb()], '12:00', { status }).stalled).toBeNull()
    expect(build([hb()], '12:00', { archivedAt: at('11:00') }).stalled).toBeNull()
    expect(build([hb()], '12:00', { prId: 3 }).stalled).toBeNull()
  })

  it('does not flag a ticket waiting on the human, and does once the wait is over', () => {
    const wait = event('wait_start', '10:00', { reason: 'human' })
    expect(build([wait], '12:00').stalled).toBeNull()
    expect(build([wait, event('wait_end', '10:10', { refId: wait.id })], '12:00').stalled).not.toBeNull()
    // Another reason does not exempt it.
    expect(build([event('wait_start', '10:00', { reason: 'lock' })], '12:00').stalled).not.toBeNull()
  })

  it('takes the latest of any event, startedAt and createdAt as the last signal', () => {
    expect(build([hb(), event('heartbeat', '10:40')], '11:00').stalled).toBeNull()
    // A stage move and a merge are board records, no signal: they leave the last signal at the heartbeat.
    const board = (kind: TimelineEvent['kind'], time: string, more: Partial<TimelineEvent> = {}) =>
      event(kind, time, { agent: 'board', by: 'board', ...more })
    expect(
      build(
        [
          hb(),
          board('stage', '10:40', { fromStage: 'todo', toStage: 'in_progress' }),
          board('merge', '10:45'),
        ],
        '11:00',
      ).stalled,
    ).toMatchObject({ since: at('10:00'), minutes: 60 })
    // With a heartbeat, the start the board writes is no signal: the heartbeat at 10:00 is the clock.
    expect(build([hb()], '11:00', { startedAt: at('10:45') }).stalled).toMatchObject({
      since: at('10:00'),
      minutes: 60,
    })
    expect(build([], '09:31', { createdAt: at('09:00') }).stalled).toMatchObject({ minutes: 31 })
    expect(build([hb()], '10:31', {}, 60).stalled).toBeNull()
    expect(build([hb()], '10:11', {}, 10).stalled).not.toBeNull()
  })

  it('a board push after the last heartbeat keeps the ticket from reading stalled', () => {
    const beat = event('heartbeat', '09:00', { agent: 'builder' })
    const push = event('push', '10:40', { agent: 'board', by: 'board' })
    expect(build([beat, push], '11:00').stalled).toBeNull()
    expect(build([beat], '11:00').stalled).toMatchObject({ since: at('09:00'), minutes: 120 })
  })

  it('names the last agent heard from, not the board, while the board push keeps the clock', () => {
    const t = build([hb(), event('push', '10:05', { agent: 'board', by: 'board' })], '11:00')
    expect(t.stalled).toMatchObject({ since: at('10:05'), lastAgent: 'builder', lastBy: 'claude' })
  })

  it("counts a worker's event under the name 'board' as the worker's, not the board's", () => {
    // Recorded by a signed-in worker under the board's name: a claim, so it names the event.
    const claimed = event('heartbeat', '10:05', { agent: 'board', by: 'claude' })
    const t = build([hb(), claimed], '11:00')
    expect(t.stalled).toEqual({
      since: at('10:05'),
      minutes: 55,
      lastAgent: 'board',
      lastBy: 'claude',
      lastFrom: 'event',
    })
    // Its activity resets the clock like any other event's.
    expect(
      build([hb(), event('heartbeat', '10:40', { agent: 'board', by: 'claude' })], '11:00').stalled,
    ).toBeNull()
    // The only event, with an assignee: still the event, never the assignee.
    expect(build([claimed], '11:00', { assignee: 'someone' }).stalled).toMatchObject({
      lastAgent: 'board',
      lastBy: 'claude',
      lastFrom: 'event',
    })
    // The board's own, recorded by the board or by no one (older events): skipped.
    for (const by of ['board', ''])
      expect(build([hb(), event('push', '10:05', { agent: 'board', by })], '11:00').stalled).toMatchObject({
        lastAgent: 'builder',
        lastBy: 'claude',
        lastFrom: 'event',
      })
  })

  it('carries who recorded the last event beside the name it claims', () => {
    // A worker claims another's name: the claim and the signed-in recorder both come through.
    const claimed = event('heartbeat', '10:00', { agent: 'enrique', by: 'orch/builder-1' })
    expect(build([claimed], '11:00').stalled).toMatchObject({
      lastAgent: 'enrique',
      lastBy: 'orch/builder-1',
      lastFrom: 'event',
    })
    // An older event recorded no one: nothing to name, but the name still comes from an event.
    expect(build([event('heartbeat', '10:00', { by: '' })], '11:00').stalled).toMatchObject({
      lastAgent: 'claude',
      lastBy: '',
      lastFrom: 'event',
    })
    // No agent's event at all: the assignee, recorded by no one.
    expect(build([], '11:00', { assignee: 'someone', createdAt: at('09:00') }).stalled).toMatchObject({
      lastAgent: 'someone',
      lastBy: '',
      lastFrom: 'assignee',
    })
    // Only the board's own events: still the assignee's name, not an event's.
    expect(
      build([event('push', '10:00', { agent: 'board', by: 'board' })], '11:00', { assignee: 'someone' })
        .stalled,
    ).toMatchObject({ lastAgent: 'someone', lastBy: '', lastFrom: 'assignee' })
  })

  it('isStalled is strict at the threshold', () => {
    const base = {
      kind: 'active' as const,
      archived: false,
      prTicket: false,
      waitingOnHuman: false,
      lastSignalAt: at('10:00'),
      stallMinutes: 30,
    }
    expect(isStalled({ ...base, now: ms('10:30') })).toBe(false)
    expect(isStalled({ ...base, now: ms('10:30') + 1 })).toBe(true)
  })
})

describe('liveness: the lease, the open spans and waiting on the human', () => {
  const TTL = LEASE_TTL_MINUTES * MIN
  const spanStart = (time: string, more: Partial<TimelineEvent> = {}) =>
    event('span_start', time, { phase: 'review', round: 4, ...more })
  const post = (time: string, agent = 'claude', human = false) => ({ at: at(time) + '', agent, human })
  const buildLiveness = (
    events: TimelineEvent[],
    now: string,
    opts: {
      posts?: { at: string; agent: string; human: boolean }[]
      waiting?: { decision?: boolean; blockedTask?: boolean }
    } = {},
    t: Partial<TimelineTicket> = {},
    stallMinutes = 30,
  ) =>
    buildTimeline(events, {
      now: ms(now),
      stages,
      ticket: ticket(t),
      stallMinutes,
      posts: opts.posts,
      waiting: opts.waiting,
    })

  it('a long review round kept alive by its posts reads working, not stalled', () => {
    // A review round-4 span opened at 17:15; the agent posted at 17:33, 17:41 and 17:58; read at 18:04
    // with stallMinutes 30. The span is much older than the threshold, the posts are the lease.
    const t = buildLiveness(
      [spanStart('17:15')],
      '18:04',
      {
        posts: [post('17:33'), post('17:41'), post('17:58')],
      },
      { createdAt: at('17:00') },
    )
    expect(t.liveness).toMatchObject({
      state: 'working',
      agent: 'claude',
      phase: 'review',
      since: at('17:15'),
      lastWordAt: at('17:58'),
      silentMinutes: 6,
      spans: [{ phase: 'review', agent: 'claude', since: at('17:15'), silentMinutes: 6 }],
    })
    expect(t.stalled).toBeNull()
    expect(t.lastSignalAt).toBe(at('17:58'))
    expect(t.lastWordAt).toBe(at('17:58'))
  })

  it('a run killed mid-span is lost from the TTL on, and never stalled', () => {
    const events = [spanStart('10:00')]
    const atTtl = buildLiveness(events, '10:10')
    expect(atTtl.liveness?.state).toBe('working')
    const lost = buildLiveness(events, '10:11')
    expect(lost.liveness).toMatchObject({ state: 'lost', phase: 'review', since: at('10:00') })
    expect(lost.stalled).toBeNull()
    // Silence grows: still lost, never working and never stalled, with the open span named.
    const later = buildLiveness(events, '11:31')
    expect(later.liveness).toMatchObject({ state: 'lost', phase: 'review' })
    expect(later.stalled).toBeNull()
  })

  it('the gap between the lease and stallMinutes is neutral: idle, not working, lost or stalled', () => {
    const t = buildLiveness([event('heartbeat', '10:00')], '10:11')
    expect(t.liveness?.state).toBe('idle')
    expect(t.stalled).toBeNull()
    // Both ends: the lease is live a minute inside it, and the stall starts a minute past the threshold.
    expect(buildLiveness([event('heartbeat', '10:00')], '10:09').liveness?.state).toBe('working')
    expect(buildLiveness([event('heartbeat', '10:00')], '10:31').liveness?.state).toBe('stalled')
  })

  it('a ticket a person put in work, with no agent on it, is worked by nobody yet', () => {
    const moved = [event('stage', '10:00', { agent: 'board', by: 'board', toStage: 'in_progress' })]
    const t = { assignee: '', startedAt: at('10:00') }
    const alone = buildLiveness(moved, '10:01', {}, t)
    expect(alone.liveness).toMatchObject({ state: 'idle', agent: '', lastWordAt: null })
    // A person's own post is no agent's word.
    const human = { posts: [post('10:01', 'human', true)] }
    expect(buildLiveness(moved, '10:01', human, t).liveness?.state).toBe('idle')
    // An agent that takes it, or says something on it, is working from that moment.
    expect(buildLiveness(moved, '10:01', {}, { ...t, assignee: 'claude' }).liveness?.state).toBe('working')
    expect(buildLiveness(moved, '10:01', { posts: [post('10:01')] }, t).liveness?.state).toBe('working')
    // Left there, it still says after a while that no agent was heard from.
    expect(buildLiveness(moved, '10:31', {}, t).liveness?.state).toBe('stalled')
  })

  it('heartbeat boundaries: working through TTL-1, lost at TTL+1 with an open span, stalled past stallMinutes without one', () => {
    expect(TTL).toBe(10 * MIN)
    const span = [spanStart('10:00'), event('heartbeat', '10:00')]
    expect(buildLiveness(span, '10:09').liveness?.state).toBe('working')
    expect(buildLiveness(span, '10:11').liveness?.state).toBe('lost')
    const noSpan = [event('heartbeat', '10:00')]
    expect(buildLiveness(noSpan, '10:09').liveness?.state).toBe('working')
    expect(buildLiveness(noSpan, '10:11').liveness?.state).toBe('idle')
    expect(buildLiveness(noSpan, '10:31').liveness?.state).toBe('stalled')
  })

  it('a stall threshold under the lease is honoured: silence decides before the lease does', () => {
    // The human set the dial to five minutes: nothing open, the last word six minutes ago.
    const noSpan = [event('heartbeat', '10:00')]
    const six = buildLiveness(noSpan, '10:06', {}, {}, 5)
    expect(six.liveness).toMatchObject({ state: 'stalled' })
    expect(six.stalled).toMatchObject({ since: at('10:00'), minutes: 6 })
    // Inside the threshold the lease still keeps it working, and the threshold's edge is not over it.
    expect(buildLiveness(noSpan, '10:04', {}, {}, 5).liveness?.state).toBe('working')
    expect(buildLiveness(noSpan, '10:05', {}, {}, 5).liveness?.state).toBe('working')
    expect(buildLiveness(noSpan, '10:05').stalled).toBeNull()
    // An open span is not the silence rule's: it keeps reading working or lost, whatever the dial.
    expect(buildLiveness([spanStart('10:00')], '10:06', {}, {}, 5).liveness?.state).toBe('working')
    expect(buildLiveness([spanStart('10:00')], '10:11', {}, {}, 5).liveness?.state).toBe('lost')
  })

  it('an agent post refreshes the lease; an old one leaves the state to the spans', () => {
    const live = buildLiveness([spanStart('10:00')], '10:09', { posts: [post('10:00')] })
    expect(live.liveness?.state).toBe('working')
    const expired = buildLiveness([spanStart('09:00')], '10:00', { posts: [post('09:49')] })
    expect(expired.liveness?.state).toBe('lost')
    // A human's post is not a signal: it proves a person spoke, not that the run is alive.
    const human = buildLiveness([spanStart('09:00')], '10:00', { posts: [post('09:59', 'human', true)] })
    expect(human.liveness?.state).toBe('lost')
    expect(human.lastSignalAt).toBe(at('09:00'))
  })

  it('waiting on the human outranks the rest, from each of its facts', () => {
    expect(buildLiveness([event('wait_start', '10:00', { reason: 'human' })], '10:01').liveness?.state).toBe(
      'waiting',
    )
    expect(
      buildLiveness([event('heartbeat', '10:00')], '10:01', { waiting: { decision: true } }).liveness?.state,
    ).toBe('waiting')
    expect(
      buildLiveness([event('heartbeat', '10:00')], '10:01', { waiting: { blockedTask: true } }).liveness
        ?.state,
    ).toBe('waiting')
    // Waiting is not a stall, and an open span does not change that.
    const waitAndSpan = buildLiveness(
      [spanStart('10:00'), event('wait_start', '10:05', { reason: 'human' })],
      '11:00',
    )
    expect(waitAndSpan.liveness?.state).toBe('waiting')
    expect(waitAndSpan.stalled).toBeNull()
  })

  it('an open span never reads stalled: with every signal older than the lease it is lost', () => {
    const t = buildLiveness([spanStart('10:00')], '11:00')
    expect(t.stalled).toBeNull()
    expect(t.liveness?.state).toBe('lost')
    expect(t.liveness?.spans).toEqual([
      { phase: 'review', agent: 'claude', since: at('10:00'), lastWordAt: at('10:00'), silentMinutes: 60 },
    ])
  })

  it('keeps a per-agent last word for every open span, falling back to the ticket last word', () => {
    const events = [
      spanStart('10:00', { agent: 'builder', by: 'orch' }),
      spanStart('10:10', { agent: 'claude', by: 'orch' }),
      event('heartbeat', '10:20', { agent: 'claude', by: 'orch' }),
      event('heartbeat', '10:30', { agent: 'claude', by: 'orch' }),
    ]
    const t = buildLiveness(events, '10:31')
    const spans = t.liveness!.spans
    expect(spans.map((s) => [s.agent, s.lastWordAt, s.silentMinutes])).toEqual([
      ['builder', at('10:00'), 31],
      ['claude', at('10:30'), 1],
    ])
    expect(t.liveness?.lastWordAt).toBe(at('10:30'))
    // The state names the latest open span's agent; its word is that agent's own.
    expect(t.liveness?.agent).toBe('claude')
  })

  it('gives no state to tickets outside an active stage, archived ones or a PR ticket', () => {
    for (const t of [
      { status: 'review' },
      { status: 'blocked' },
      { status: 'done' },
      { archivedAt: at('10:00') },
      { prId: 3 },
    ])
      expect(buildLiveness([spanStart('10:00')], '11:00', {}, t).liveness).toBeNull()
  })

  it('keeps the lost agent’s own last word, not another agent’s later post', () => {
    // claude's build span opens at 10:00 and says nothing after; the orchestrator posts at 10:40. Read
    // at 11:46 the lease has expired with the span open, so the state is lost and its last word is the
    // lost agent's own (10:00), while the ticket-wide last word stays the latest post (10:40).
    const t = buildLiveness(
      [spanStart('10:00', { agent: 'claude', phase: 'build' })],
      '11:46',
      { posts: [post('10:40', 'orch')] },
      { createdAt: at('09:00') },
    )
    expect(t.liveness).toMatchObject({
      state: 'lost',
      agent: 'claude',
      phase: 'build',
      lastWordAt: at('10:00'),
      silentMinutes: 106,
      spans: [{ agent: 'claude', lastWordAt: at('10:00'), silentMinutes: 106 }],
    })
    expect(t.lastWordAt).toBe(at('10:40'))
    // The feed's Last heard is still the latest agent event: posts are not events.
    expect(t.lastHeard).toMatchObject({ at: at('10:00'), agent: 'claude' })
  })

  it('carries the stage entered, the family progress post and the human-turn fact on the read', () => {
    // Created in review two days before the read; a fresh post and a fresh edit do not move the wait.
    const createdAt = '2026-10-18T09:00:00.000Z'
    const t = buildTimeline(
      [
        event('stage', '09:00', { at: createdAt, toStage: 'review' }),
        event('heartbeat', '12:20', { agent: 'claude' }),
      ],
      {
        now: ms('12:30'),
        stages,
        ticket: ticket({ status: 'review', createdAt, startedAt: '2026-10-15T09:00:00.000Z' }),
        stallMinutes: 30,
        progressAt: at('12:20'),
        waiting: { decision: false, blockedTask: false },
      },
    )
    expect(t.stage).toEqual({ key: 'review', kind: 'review', since: createdAt })
    expect(t.progressAt).toBe(at('12:20'))
    expect(t.waitingOnHuman).toBe(false)
    // Moving out and back reads from the second move into review.
    const moved = buildTimeline(
      [
        event('stage', '09:00', { at: createdAt, toStage: 'review' }),
        event('stage', '09:00', { at: '2026-10-19T09:00:00.000Z', toStage: 'in_progress' }),
        event('stage', '09:00', { at: '2026-10-20T09:00:00.000Z', toStage: 'review' }),
      ],
      {
        now: ms('12:30'),
        stages,
        ticket: ticket({ status: 'review', createdAt }),
        stallMinutes: 30,
      },
    )
    expect(moved.stage.since).toBe('2026-10-20T09:00:00.000Z')
    // With no progress posts the latest stage move is the first event, so the work's start.
    expect(moved.progressAt).toBe('2026-10-18T09:00:00.000Z')
    // The human-turn facts are exposed so a review or blocked row can word them without a state.
    const waiting = buildLiveness([event('heartbeat', '10:00')], '10:01', {
      waiting: { decision: true },
    })
    expect(waiting.waitingOnHuman).toBe(true)
  })
})

describe('closing at the last signal', () => {
  const span = () => event('span_start', '10:00', { phase: 'build' })
  const stageMove = (time: string, toStage: string) =>
    event('stage', time, { agent: 'board', by: 'board', fromStage: 'in_progress', toStage })

  it('closes an open span at its last signal when the lease runs out, marked autoClosed', () => {
    const s = span()
    const t = build([s, event('heartbeat', '10:05')], '10:36')
    expect(t.spans).toEqual([
      expect.objectContaining({ id: s.id, open: false, autoClosed: true, end: at('10:05') }),
    ])
    expect(t.totals.workingMs).toBe(5 * MIN)
    expect(t.liveness).toMatchObject({ state: 'lost', spans: [expect.objectContaining({ phase: 'build' })] })
  })

  it('reopens an auto-closed span when the same agent signals again, and closes at the newest signal', () => {
    const s = span()
    const events = [s, event('heartbeat', '10:05'), event('heartbeat', '10:30')]
    const reopened = build(events, '10:36')
    expect(reopened.spans[0]).toMatchObject({ open: true, autoClosed: false, end: at('10:36') })
    // The lease ran out at 10:15, so 10:05 to 10:30 is silence: 10:00-10:05 and 10:30-10:36 are the live runs.
    expect(reopened.totals.workingMs).toBe(11 * MIN)
    const lapsed = build(events, '10:45')
    expect(lapsed.spans[0]).toMatchObject({ open: false, autoClosed: true, end: at('10:30') })
    expect(lapsed.totals.workingMs).toBe(5 * MIN)
  })

  it('reopens an auto-closed span when another agent signals, by a heartbeat or a post', () => {
    const s = span()
    const beat = event('heartbeat', '10:05')
    const lapsed = build([s, beat], '10:30')
    expect(lapsed.spans[0]).toMatchObject({ open: false, autoClosed: true, end: at('10:05') })
    const codex = event('heartbeat', '10:28', { agent: 'codex', by: 'codex' })
    const byHeartbeat = build([s, beat, codex], '10:30')
    expect(byHeartbeat.spans[0]).toMatchObject({ open: true, autoClosed: false, end: at('10:30') })
    expect(byHeartbeat.totals.workingMs).toBe(7 * MIN)
    const byPost = buildTimeline([s, beat], {
      now: ms('10:30'),
      stages,
      ticket: ticket(),
      stallMinutes: 30,
      posts: [{ at: at('10:28'), agent: 'codex', human: false }],
    })
    expect(byPost.spans[0]).toMatchObject({ open: true, autoClosed: false, end: at('10:30') })
    expect(byPost.totals.workingMs).toBe(7 * MIN)
  })

  it('closes an open wait at its last signal, and reopens it on a later signal', () => {
    const wait = event('wait_start', '10:00', { reason: 'lock' })
    const beat = event('heartbeat', '10:02')
    const lapsed = build([wait, beat], '10:30')
    expect(lapsed.waits[0]).toMatchObject({ open: false, autoClosed: true, end: at('10:02') })
    expect(lapsed.totals).toEqual({ workingMs: 0, waitingMs: 2 * MIN, blockedOnHumanMs: 0 })
    const reopened = build([wait, beat, event('heartbeat', '10:25')], '10:30')
    expect(reopened.waits[0]).toMatchObject({ open: true, autoClosed: false })
    expect(reopened.totals.waitingMs).toBe(7 * MIN)
  })

  it('closes an open human wait at its last signal as well, and it stays the human turn', () => {
    const wait = event('wait_start', '10:00', { reason: 'human' })
    const t = build([wait, event('heartbeat', '10:02')], '10:30')
    expect(t.waits[0]).toMatchObject({ open: false, autoClosed: true, end: at('10:02') })
    expect(t.totals).toEqual({ workingMs: 0, waitingMs: 0, blockedOnHumanMs: 2 * MIN })
    expect(t.waitingOnHuman).toBe(true)
  })

  it('closes open work at the last signal when the ticket leaves an active stage, not at the move', () => {
    const s = span()
    const events = [s, event('heartbeat', '10:20'), stageMove('11:00', 'done')]
    const done = build(events, '12:00', { status: 'done' })
    expect(done.spans[0]).toMatchObject({ open: false, autoClosed: true, end: at('10:20') })
    // The only signal came 20 minutes after the start, past the lease: nothing before it counts, and it has no length.
    expect(done.totals.workingMs).toBe(0)
    expect(done.lastSignalAt).toBe(at('10:20'))

    const review = build([s, event('heartbeat', '10:20'), stageMove('10:40', 'review')], '11:00', {
      status: 'review',
    })
    expect(review.spans[0]).toMatchObject({ open: false, autoClosed: true, end: at('10:20') })
    expect(review.totals.workingMs).toBe(0)
  })

  it('lets a board push or PR extend the close and the lease clock', () => {
    const board = (kind: TimelineEvent['kind'], time: string) =>
      event(kind, time, { agent: 'board', by: 'board' })
    const t = build(
      [span(), event('heartbeat', '10:05'), board('push', '10:20'), board('pr', '10:25')],
      '10:40',
    )
    expect(t.spans[0]).toMatchObject({ open: false, autoClosed: true, end: at('10:25') })
    expect(t.lastSignalAt).toBe(at('10:25'))
    expect(t.liveness?.state).toBe('lost')
  })

  it('does not let a stage move or merge extend the close or move the lease clock', () => {
    const board = (kind: TimelineEvent['kind'], time: string, more: Partial<TimelineEvent> = {}) =>
      event(kind, time, { agent: 'board', by: 'board', ...more })
    const t = build(
      [
        span(),
        event('heartbeat', '10:05'),
        board('stage', '10:20', { fromStage: 'in_progress', toStage: 'in_progress' }),
        board('merge', '10:25'),
      ],
      '10:31',
    )
    expect(t.spans[0]).toMatchObject({ open: false, autoClosed: true, end: at('10:05') })
    expect(t.totals.workingMs).toBe(5 * MIN)
    expect(t.lastSignalAt).toBe(at('10:05'))
    expect(t.liveness?.state).toBe('lost')
  })

  it('a stage move back into an active stage does not refresh the lease: the span closed at the last signal stays lost', () => {
    // The board writes startedAt = 11:00 on the move back in; the agent last signalled at 10:01 (the lease ends 10:11).
    const beat = event('heartbeat', '10:01')
    const events = [span(), beat, stageMove('10:02', 'done'), stageMove('11:00', 'in_progress')]
    const t = build(events, '11:05', { startedAt: at('11:00') })
    expect(t.spans[0]).toMatchObject({ open: false, autoClosed: true, start: at('10:00'), end: at('10:01') })
    expect(t.totals.workingMs).toBe(1 * MIN)
    expect(t.lastSignalAt).toBe(at('10:01'))
    expect(t.liveness).toMatchObject({ state: 'lost' })
    // With no span open, the same ticket reads stalled from the heartbeat, not from the move back in.
    const quiet = build([beat, stageMove('10:02', 'done'), stageMove('11:00', 'in_progress')], '11:05', {
      startedAt: at('11:00'),
    })
    expect(quiet.stalled).toMatchObject({ since: at('10:01'), minutes: 64 })
    expect(quiet.liveness?.state).toBe('stalled')
  })

  it('a just-claimed ticket with no agent signal yet starts its clock at its start, not stalled at once', () => {
    const claimed = ticket({ startedAt: at('10:00') })
    const early = buildTimeline([], { now: ms('10:20'), stages, ticket: claimed, stallMinutes: 30 })
    expect(early.lastSignalAt).toBe(at('10:00'))
    expect(early.stalled).toBeNull()
    const late = buildTimeline([], { now: ms('10:31'), stages, ticket: claimed, stallMinutes: 30 })
    expect(late.stalled).toMatchObject({ since: at('10:00'), minutes: 31 })
  })

  it('a stage move back in does not reopen an auto-closed span while no agent has signalled since', () => {
    const t = build(
      [span(), event('heartbeat', '10:01'), stageMove('10:02', 'done'), stageMove('10:20', 'in_progress')],
      '10:21',
      { startedAt: at('10:20') },
    )
    expect(t.spans[0]).toMatchObject({ open: false, autoClosed: true, end: at('10:01') })
    expect(t.totals.workingMs).toBe(1 * MIN)
  })

  it('counts a wait under an open span as working, clipped to the same close', () => {
    const lock = event('wait_start', '10:05', { reason: 'lock' })
    const t = build([span(), lock, event('heartbeat', '10:20')], '10:31')
    expect(t.spans[0]).toMatchObject({ open: false, autoClosed: true, end: at('10:20') })
    expect(t.waits[0]).toMatchObject({ open: false, autoClosed: true, end: at('10:20') })
    // Silence from 10:05 to 10:20 is not work: the live runs are 10:00-10:05 and the 10:20 signal alone.
    expect(t.totals).toEqual({ workingMs: 5 * MIN, waitingMs: 0, blockedOnHumanMs: 0 })
  })

  it('keeps the three totals disjoint over the closed intervals', () => {
    const human = event('wait_start', '10:02', { reason: 'human' })
    const t = build([span(), human, event('heartbeat', '10:08')], '10:30')
    expect(t.totals).toEqual({ workingMs: 2 * MIN, waitingMs: 0, blockedOnHumanMs: 6 * MIN })
  })

  it('counts a reopened span only in its live runs, so the silent gap between two heartbeats is left out', () => {
    const events = [span(), event('heartbeat', '10:05'), event('heartbeat', '10:30')]
    // The lease ran out at 10:15: 10:00-10:05 and 10:30-10:31 are the live runs, 31 minutes of span are not.
    const reopened = build(events, '10:31')
    expect(reopened.spans[0]).toMatchObject({ open: true, autoClosed: false, end: at('10:31') })
    expect(reopened.totals.workingMs).toBe(6 * MIN)
    // Read at 13:01 after a heartbeat at 13:00: the same 5 minutes, and 13:00-13:01 for the new run.
    const later = build([...events, event('heartbeat', '13:00')], '13:01')
    expect(later.totals.workingMs).toBe(6 * MIN)
  })

  it("does not count a span's first run through a silence longer than the lease, even when another agent signals just after its start", () => {
    // A delegated build: the builder's span starts, the orchestrator opens a wait on the builder a millisecond
    // later, and the builder's first signal comes 30 minutes after its start, with the orchestrator's heartbeat.
    // The orchestrator's signal a millisecond after the start is the ticket's lease signal, so that millisecond
    // counts; the next signal is 30 minutes later, past the lease, so the first run is cut there, as a wait's is.
    const builder = event('span_start', '10:00', { phase: 'build', agent: 'builder-sub-1' })
    const delegation = event('wait_start', '10:00', {
      agent: 'orchestrator',
      by: 'orchestrator',
      reason: 'builder',
      on: 'builder-sub-1',
      at: `${day}T10:00:00.001Z`,
    })
    const t = build(
      [
        builder,
        delegation,
        event('heartbeat', '10:30', { agent: 'builder-sub-1' }),
        event('heartbeat', '10:30', { agent: 'orchestrator' }),
      ],
      '10:30',
    )
    expect(t.spans[0]).toMatchObject({ open: true, autoClosed: false, end: at('10:30') })
    expect(t.totals.workingMs).toBe(1)
    expect(t.totals.waitingMs).toBe(0)
  })

  it("counts a span's first run only up to the lease, when its own agent's first signal comes after a silence", () => {
    // Scenario A: the builder starts at 10:00, the orchestrator signals at 10:05, the builder at 10:30, and it
    // reads at 10:31. 10:00-10:05 and 10:30-10:31 are working; the 25-minute silence 10:05-10:30 is not.
    const t = build(
      [
        event('span_start', '10:00', { phase: 'build', agent: 'builder' }),
        event('heartbeat', '10:05', { agent: 'orchestrator', by: 'orchestrator' }),
        event('heartbeat', '10:30', { agent: 'builder' }),
      ],
      '10:31',
    )
    expect(t.spans[0]).toMatchObject({ open: true, autoClosed: false, end: at('10:31') })
    expect(t.totals.workingMs).toBe(6 * MIN)
  })

  it("counts a span's first run only from the first signal when that comes after a silence longer than the lease", () => {
    // Scenario B: the builder starts at 10:00 and nothing else signals until codex at 10:28. The 28-minute gap is
    // longer than the lease, so the first run counts nothing before 10:28: 10:28-10:30 is the only working time.
    const t = build(
      [
        event('span_start', '10:00', { phase: 'build', agent: 'builder' }),
        event('heartbeat', '10:28', { agent: 'codex', by: 'codex' }),
      ],
      '10:30',
    )
    expect(t.spans[0]).toMatchObject({ open: true, autoClosed: false, end: at('10:30') })
    expect(t.totals.workingMs).toBe(2 * MIN)
  })

  it('leaves the silence longer than the lease out of a closed span, the agent end reopening its last run', () => {
    // The lease ran out after the heartbeat at 10:05; the agent ended the span at 12:00. 10:00-10:05 is working,
    // the 115 minutes of silence before the end are not, and the run from the end has no length.
    const s = span()
    const t = build([s, event('heartbeat', '10:05'), event('span_end', '12:00', { refId: s.id })], '12:01')
    expect(t.spans[0]).toMatchObject({ open: false, autoClosed: false, end: at('12:00') })
    expect(t.totals).toEqual({ workingMs: 5 * MIN, waitingMs: 0, blockedOnHumanMs: 0 })
  })

  it('leaves the silence longer than the lease out of a closed wait the same way', () => {
    const lock = event('wait_start', '10:00', { reason: 'lock' })
    const t = build(
      [lock, event('heartbeat', '10:02'), event('wait_end', '12:00', { refId: lock.id })],
      '12:01',
    )
    expect(t.waits[0]).toMatchObject({ open: false, autoClosed: false, end: at('12:00') })
    expect(t.totals).toEqual({ workingMs: 0, waitingMs: 2 * MIN, blockedOnHumanMs: 0 })
  })

  it('counts a closed span whose gaps are all within the lease from its start to its end', () => {
    // Heartbeats 5 and 7 minutes apart and an end 8 minutes after the last one: every gap is within the lease.
    const s = span()
    const events = [
      s,
      event('heartbeat', '10:05'),
      event('heartbeat', '10:12'),
      event('span_end', '10:20', { refId: s.id }),
    ]
    const t = build(events, '10:21')
    expect(t.spans[0]).toMatchObject({ open: false, autoClosed: false, end: at('10:20') })
    expect(t.totals.workingMs).toBe(20 * MIN)
  })

  it('counts no work in a review stretch, and counts from the return to active, not from the move', () => {
    const events = [
      span(),
      event('heartbeat', '10:20'),
      stageMove('10:40', 'review'),
      stageMove('12:00', 'in_progress'),
      event('heartbeat', '12:01'),
    ]
    // The first signal came 20 minutes after the start, past the lease, so 10:00-10:20 is not working; the review
    // stretch 10:40-12:00 is not; the run from 12:01 has no length yet.
    const t = build(events, '12:01')
    expect(t.spans[0]).toMatchObject({ open: true, autoClosed: false, end: at('12:01') })
    expect(t.totals.workingMs).toBe(0)
  })

  it('leaves the review stretch out of an open run that starts before the move and ends after it', () => {
    // The builder's run runs from its heartbeat at 10:20 to 10:30 (another agent's at 10:30; the 20 minutes
    // before the heartbeat are past the lease) and the ticket moved to review at 10:25: 10:20-10:25 is working,
    // the review stretch 10:25-10:30 is not.
    const t = build(
      [
        span(),
        event('heartbeat', '10:20'),
        stageMove('10:25', 'review'),
        event('heartbeat', '10:30', { agent: 'codex', by: 'codex' }),
      ],
      '10:30',
      { status: 'review' },
    )
    expect(t.spans[0]).toMatchObject({ open: false, autoClosed: true, end: at('10:30') })
    expect(t.totals.workingMs).toBe(5 * MIN)
  })

  it('leaves the review stretch out of a closed span that its agent ends after the move', () => {
    // The span ran 10:00 to 10:40 as closed by its agent. Its first signal was at 10:20, 20 minutes after the start,
    // past the lease: nothing before 10:20 counts, and 10:20-10:40 is a silence longer than the lease, left out.
    const s = span()
    const t = build(
      [
        s,
        event('heartbeat', '10:20'),
        stageMove('10:25', 'review'),
        event('span_end', '10:40', { refId: s.id }),
      ],
      '11:00',
      { status: 'review' },
    )
    expect(t.spans[0]).toMatchObject({ open: false, autoClosed: false, end: at('10:40') })
    expect(t.totals.workingMs).toBe(0)
  })
})

describe('formatDuration', () => {
  it('reads as hours and minutes', () => {
    expect(formatDuration(0)).toBe('0 min')
    expect(formatDuration(40_000)).toBe('40 s')
    expect(formatDuration(25 * MIN)).toBe('25 min')
    expect(formatDuration(190 * MIN)).toBe('3 h 10 min')
    expect(formatDuration(60 * MIN)).toBe('1 h')
  })
})

describe('the note of a timeline mark', () => {
  it('keeps the stored note as markdown: a preview stop with a star shows the star, with no backslash', async () => {
    const { plainText } = await import('../lib/markdownPlain')
    const mark = { id: 1, kind: 'preview', at: '2026-01-01T00:00:00Z', note: 'stopped: 2\\*3 done' } as never
    expect(markNoteText(mark)).toBe('stopped: 2\\*3 done')
    expect(plainText(markNoteText(mark))).toBe('stopped: 2*3 done')
    expect(markNoteText({ ...(mark as object), note: '' } as never)).toBe('—')
  })
})

describe('the note of a handoff', () => {
  it('keeps an agent note as markdown: its bold renders and its star stays', async () => {
    const { plainText } = await import('../lib/markdownPlain')
    expect(noteText('Ready: **done** and 2*3')).toBe('Ready: **done** and 2*3')
    expect(plainText(noteText('Ready: **done** and 2*3'))).toBe('Ready: done and 2*3')
    expect(noteText('')).toBe('—')
  })
})
