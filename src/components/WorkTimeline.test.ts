import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { shared } from '#/i18n'
import { DEFAULT_STAGES } from '#/lib/constants'
import { clock, stamp } from '#/lib/format'
import { plainText } from '#/lib/markdownPlain'
import { buildTimeline, type TimelineEvent, type TimelineTicket } from '#/lib/workTimeline'
import { Markdown } from './Markdown'

// The page around it says who the project's agents are: none here.
vi.mock('#/lib/project', () => ({ useProjectAgent: () => undefined, useProjectAgents: () => [] }))

import {
  collapsedLabel,
  handoffLabel,
  markLabel,
  spanLabel,
  waitLabel,
  WorkTimelineBar,
} from './WorkTimeline'

const at = (hhmm: string, day = '2026-10-20') => `${day}T${hhmm}:00.000Z`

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

// A build span and a lock wait started and never closed, then the ticket moved to done at 12:00.
const events = () => [
  event('span_start', '10:00', { phase: 'build' }),
  event('wait_start', '10:30', { reason: 'lock' }),
  event('stage', '12:00', { agent: 'board', by: 'board', fromStage: 'in_progress', toStage: 'done' }),
]

describe('segment labels', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(at('11:00')) }))
  afterEach(() => void vi.useRealTimers())

  it('give a segment the close at its last signal, not "now", once the ticket is no longer live', () => {
    // Viewed days later: the work the lease closed ends at its last signal, 11:20, not at the last event.
    // Its day is named once: an hour alone would read as today's.
    vi.setSystemTime(Date.parse(at('12:00', '2026-10-24')))
    const t = buildTimeline([...events(), event('heartbeat', '11:20')], {
      now: Date.parse(at('12:00', '2026-10-24')),
      stages: DEFAULT_STAGES,
      ticket: ticket({ status: 'done' }),
      stallMinutes: 30,
    })
    expect(t.live).toBe(false)
    const [span] = t.spans
    const [wait] = t.waits
    expect(span).toMatchObject({ open: false, autoClosed: true, end: at('11:20') })
    expect(spanLabel(span!, t.live)).toBe(
      `build by claude, Oct 20, ${clock(at('10:00'))} to ${clock(at('11:20'))}, 1 h 20 min`,
    )
    expect(waitLabel(wait!, t.live)).toBe(
      `wait: lock (claude), Oct 20, ${clock(at('10:30'))} to ${clock(at('11:20'))}, 50 min`,
    )
    // A run over midnight says the day of its end as well.
    expect(spanLabel({ ...span!, end: at('09:00', '2026-10-21') }, t.live)).toBe(
      `build by claude, Oct 20, ${clock(at('10:00'))} to Oct 21, ${clock(at('09:00'))}, 23 h`,
    )
  })

  it('say "now" for an open segment while the ticket is live', () => {
    // A heartbeat at 10:50 keeps the lease live at 11:00.
    const t = buildTimeline([...events().slice(0, 2), event('heartbeat', '10:50')], {
      now: Date.parse(at('11:00')),
      stages: DEFAULT_STAGES,
      ticket: ticket(),
      stallMinutes: 30,
    })
    expect(t.live).toBe(true)
    expect(spanLabel(t.spans[0]!, t.live)).toBe(`build by claude, ${clock(at('10:00'))} to now, 1 h, open`)
    expect(waitLabel(t.waits[0]!, t.live)).toBe(
      `wait: lock (claude), ${clock(at('10:30'))} to now, 30 min, open`,
    )
  })
})

describe('wait labels keep the note as markdown', () => {
  it('keeps the marks and the link of a wait note in its label', () => {
    const t = buildTimeline([...events().slice(0, 2), event('heartbeat', '10:50')], {
      now: Date.parse(at('11:00')),
      stages: DEFAULT_STAGES,
      ticket: ticket(),
      stallMinutes: 30,
    })
    const wait = {
      ...t.waits[0]!,
      note: 'waiting on **the lock** from [the runbook](https://example.com/run)',
    }
    const label = waitLabel(wait, t.live)
    expect(label).toContain(': waiting on **the lock** from [the runbook](https://example.com/run)')
    expect(plainText(label)).toContain(': waiting on the lock from the runbook')
  })
})

describe('hand-off and mark labels keep the note as markdown', () => {
  const tr = shared.t
  it('keeps the marks and the link of a hand-off note in its label', () => {
    const label = handoffLabel(
      {
        from: 'claude',
        to: 'codex',
        at: at('10:15'),
        note: 'see **the plan** at [docs](https://example.com)',
      },
      tr,
    )
    expect(label).toContain(': see **the plan** at [docs](https://example.com)')
    expect(plainText(label)).toContain(': see the plan at docs')
  })

  it('keeps the marks and the link of a mark note in its label', () => {
    const label = markLabel(
      { id: 1, kind: 'push', at: at('10:20'), note: 'check `Vec<String>` in [the log](/x)' },
      tr,
    )
    expect(label).toContain(': check `Vec<String>` in [the log](/x)')
    expect(plainText(label)).toContain(': check Vec<String> in the log')
  })
})

describe('collapsed periods on the chart', () => {
  const day = (n: number) => `2026-11-${String(10 + n).padStart(2, '0')}`
  const moved = (time: string, d: number, from: string, to: string) => ({
    ...event('stage', time, { agent: 'board', by: 'board', fromStage: from, toStage: to }),
    at: at(time, day(d)),
  })
  const reviewed = () => {
    const opened = event('span_start', '09:00', { phase: 'build' })
    const evs = [
      { ...opened, at: at('09:00', day(0)) },
      { ...event('span_end', '10:00', { phase: 'build', refId: opened.id }), at: at('10:00', day(0)) },
      moved('10:00', 0, 'in_progress', 'review'),
      moved('09:30', 5, 'review', 'done'),
    ]
    return buildTimeline(evs, {
      now: Date.parse(at('12:00', day(6))),
      stages: DEFAULT_STAGES,
      ticket: ticket({ status: 'done', createdAt: at('08:00', day(0)) }),
      stallMinutes: 30,
    })
  }

  it('words a period with its real start, end and length, and that it is not to scale', () => {
    const t = reviewed()
    expect(t.reviewStretches).toHaveLength(1)
    const [r] = t.reviewStretches
    const label = collapsedLabel({
      label: 'In review',
      start: Date.parse(r!.start),
      end: Date.parse(r!.end),
      open: false,
    })
    expect(label).toBe(
      `In review, ${stamp(r!.start)} to ${stamp(r!.end)}, 4 d 23 h 30 min, not drawn to scale`,
    )
    expect(collapsedLabel({ label: 'Blocked', start: 0, end: 90 * 60_000, open: true })).toMatch(
      /^Blocked, .* to now, 1 h 30 min, not drawn to scale$/,
    )
  })

  it('keeps a review stage name literal in the collapsed label, tooltip and accessible name', () => {
    const start = Date.parse(at('09:00'))
    const end = Date.parse(at('10:00'))
    const label = collapsedLabel({ label: '**QA**', start, end, open: false }, shared.t)
    expect(label).toContain('\\*\\*QA\\*\\*')
    expect(plainText(label)).toContain('**QA**')
    const html = renderToStaticMarkup(createElement(Markdown, { inline: true, children: label }))
    expect(html).not.toContain('<strong>')
    const shown = html
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    expect(shown).toContain('**QA**')
  })

  it('draws an In review chip with that label, its real times in the name and a break mark', () => {
    const html = renderToStaticMarkup(createElement(WorkTimelineBar, { timeline: reviewed() }))
    expect(html).toContain('data-kind="review"')
    expect(html).toContain('aria-label="In review, ')
    expect(html).toContain('4 d 23 h 30 min, not drawn to scale')
    expect(html).toContain('>In review</span></button>')
    expect(html).toContain('data-kind="axis-break"')
    expect(html).toContain('Not to scale: in review 4 d 23 h 30 min.')
  })

  it('leaves a break mark out near the right end of a live axis, where the now label is', () => {
    // Ten hours of work, then a live review: the block's break mark is at 98% of the axis.
    const opened = event('span_start', '09:00', { phase: 'build' })
    const evs = [
      { ...opened, at: at('09:00', day(0)) },
      { ...event('span_end', '19:00', { phase: 'build', refId: opened.id }), at: at('19:00', day(0)) },
      moved('19:00', 0, 'in_progress', 'review'),
    ]
    const timeline = (live: boolean) =>
      buildTimeline(live ? evs : [...evs, moved('09:00', 3, 'review', 'done')], {
        now: Date.parse(at('12:00', day(3))),
        stages: DEFAULT_STAGES,
        ticket: ticket({ status: live ? 'review' : 'done', createdAt: at('08:00', day(0)) }),
        stallMinutes: 30,
      })
    const html = renderToStaticMarkup(createElement(WorkTimelineBar, { timeline: timeline(true) }))
    expect(html).toContain('>now<')
    expect(html).not.toContain('data-kind="axis-break"')
    // Not live: the same break is drawn.
    expect(renderToStaticMarkup(createElement(WorkTimelineBar, { timeline: timeline(false) }))).toContain(
      'data-kind="axis-break"',
    )
  })

  it('does not draw a tick label a break mark would overdraw, and keeps the others', () => {
    const chartOf = (evs: ReturnType<typeof event>[], now: string) =>
      renderToStaticMarkup(
        createElement(WorkTimelineBar, {
          timeline: buildTimeline(evs, {
            now: Date.parse(at(now)),
            stages: DEFAULT_STAGES,
            ticket: ticket({ status: 'done', createdAt: at('08:00') }),
            stallMinutes: 30,
          }),
        }),
      )
    const first = event('span_start', '09:00', { phase: 'build' })
    const built = event('span_end', '10:00', { phase: 'build', refId: first.id })
    // Merged as the work ended: the hour at the edge of the short gap between them is under its mark.
    const gap = chartOf([first, built, event('merge', '10:00')], '10:00')
    expect(gap).toContain('data-kind="axis-break"')
    expect(gap).toContain(`>${clock(at('09:00'))}<`)
    expect(gap).not.toContain(`>${clock(at('10:00'))}<`)
    // Merged two hours later: the block is wide enough for the hour at its start to stand clear of the mark.
    const merged = chartOf([first, built, event('merge', '12:00')], '12:00')
    expect(merged).toContain('data-kind="axis-break"')
    expect(merged).toContain(`>${clock(at('10:00'))}<`)
    expect(merged).not.toContain(`>${clock(at('12:00'))}<`)
  })
})

describe('the hours of the axis', () => {
  it('name their day once when it is another one than today', () => {
    const opened = event('span_start', '09:00', { phase: 'build' })
    const evs = [opened, event('span_end', '14:00', { phase: 'build', refId: opened.id })]
    const labels = (now: string) => {
      const timeline = buildTimeline(evs, {
        now: Date.parse(now),
        stages: DEFAULT_STAGES,
        ticket: ticket({ status: 'done', createdAt: at('09:00') }),
        stallMinutes: 30,
      })
      const html = renderToStaticMarkup(createElement(WorkTimelineBar, { timeline }))
      return [...html.matchAll(/>([^<>]*\d{1,2}:\d\d [AP]M)<\/span>/g)].map((m) => m[1])
    }
    const today = labels(at('15:00'))
    expect(today.length).toBeGreaterThan(2)
    expect(today[0]).toBe(clock(at('09:00')))
    // Four days later: the first hour says which day, the others follow from it.
    const later = labels(at('15:00', '2026-10-24'))
    expect(later[0]).toBe(`Oct 20 ${today[0]}`)
    expect(later.slice(1).filter((l) => /Oct/.test(l!))).toEqual([])
    expect(later.length).toBeGreaterThan(1)
  })
})

describe('the chart fits its track', () => {
  it('keeps a hand-off line, its arrow and every box inside the track at the very end of the axis', () => {
    // A hand-off at the last moment of the axis: its line would be drawn at the right edge, 1 px outside.
    const opened = event('span_start', '09:00', { phase: 'build' })
    const evs = [
      opened,
      event('span_end', '10:00', { phase: 'build', refId: opened.id }),
      event('handoff', '10:00', { agent: 'claude', fromAgent: 'claude', toAgent: 'builder' }),
    ]
    const t = buildTimeline(evs, {
      now: Date.parse(at('10:00')),
      stages: DEFAULT_STAGES,
      ticket: ticket({ status: 'done', createdAt: at('09:00') }),
      stallMinutes: 30,
    })
    const html = renderToStaticMarkup(createElement(WorkTimelineBar, { timeline: t }))
    const lines = [...html.matchAll(/data-kind="handoff-line"[^>]*style="left:([^;"]*)/g)].map((x) => x[1])
    expect(lines.length).toBeGreaterThan(0)
    for (const left of lines) expect(left).toBe('clamp(8px, 100%, calc(100% - 8px))')
    // No left in the markup is a bare percentage of 100% or more: each is clamped or kept inside by a min().
    for (const left of html.matchAll(/left:([^;"]*)/g))
      expect(left[1]).not.toMatch(/^(100|[1-9]\d\d+)(\.\d+)?%$/)
  })
})

describe('a ticket that only waits on the human', () => {
  it('draws its pending decision card as a block, not as no work', () => {
    const t = buildTimeline(
      [
        event('stage', '09:00', { agent: 'board', by: 'board', toStage: 'todo' }),
        event('stage', '09:05', { agent: 'board', by: 'board', fromStage: 'todo', toStage: 'in_progress' }),
      ],
      {
        now: Date.parse(at('12:00')),
        stages: DEFAULT_STAGES,
        ticket: ticket(),
        stallMinutes: 30,
        decisions: [{ at: at('09:10'), decidedAt: null }],
      },
    )
    const html = renderToStaticMarkup(createElement(WorkTimelineBar, { timeline: t }))
    expect(html).not.toContain('No work recorded yet')
    expect(html).toContain('data-kind="human"')
    expect(html).toContain('Waiting for a decision')
  })
})

describe('the agent label keeps inner padding and cuts a long name inside its cell', () => {
  it('pads the label cell on both sides, and caps the name to the cell', () => {
    const opened = event('span_start', '09:00', { phase: 'build', agent: 'opencode/builder-832' })
    const t = buildTimeline(
      [
        opened,
        event('span_end', '10:00', { phase: 'build', agent: 'opencode/builder-832', refId: opened.id }),
      ],
      {
        now: Date.parse(at('10:00')),
        stages: DEFAULT_STAGES,
        ticket: ticket({ status: 'done' }),
        stallMinutes: 30,
      },
    )
    const html = renderToStaticMarkup(createElement(WorkTimelineBar, { timeline: t }))
    const labelAt = html.indexOf('data-testid="agent-label"')
    expect(labelAt).toBeGreaterThan(0)
    const cellOpen = [...html.slice(0, labelAt).matchAll(/<div class="([^"]*)"/g)].at(-1)
    expect(cellOpen).toBeDefined()
    const classes = cellOpen![1]!.split(' ')
    expect(classes).toContain('px-2')
    expect(classes).not.toContain('pr-2')
    expect(html).toContain('max-w-full truncate font-medium')
  })
})
