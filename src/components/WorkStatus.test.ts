import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LANGUAGES, shared } from '#/i18n'
import { timelineFromActivity } from '#/lib/activityTimeline'
import { ago, clock } from '#/lib/format'
import type { WorkTimelineLike } from '#/lib/workStatus'
import type { Liveness, Stalled, WorkTotals } from '#/lib/workTimeline'

import { LastHeard, WorkLine, WorkSummary } from './WorkStatus'

const at = (hhmm: string) => `2026-10-20T${hhmm}:00.000Z`
const NOW = Date.parse(at('12:30'))
const ZERO: WorkTotals = { workingMs: 0, waitingMs: 0, blockedOnHumanMs: 0 }

const timeline = (more: Partial<WorkTimelineLike> = {}): WorkTimelineLike => ({
  spans: [],
  waits: [],
  totals: ZERO,
  stalled: null,
  live: true,
  start: at('12:00'),
  end: at('12:30'),
  lastHeard: null,
  lastWordAt: null,
  stage: { key: 'in_progress', kind: 'active', since: at('11:00') },
  progressAt: at('12:18'),
  waitingOnHuman: false,
  ...more,
})

const liveness = (more: Partial<Liveness> = {}): Liveness => ({
  state: 'working',
  agent: 'claude',
  phase: 'build',
  since: at('11:47'),
  lastSignalAt: at('12:28'),
  lastWordAt: at('12:18'),
  silentMinutes: 12,
  spans: [
    { phase: 'build', agent: 'claude', since: at('11:47'), lastWordAt: at('12:18'), silentMinutes: 12 },
  ],
  ...more,
})

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, '')
    .replace(/&#x27;/g, "'")
    .trim()
/** The work-state icon's accessible name: the line's text, as a screen reader reads it. */
const name = (markup: string) => markup.match(/aria-label="([^"]*)"/)?.[1]?.replace(/&#x27;/g, "'") ?? ''

describe('WorkLine', () => {
  it('words a working ticket on its agent’s last word, with the per-agent detail under it', () => {
    const out = html(
      createElement(WorkLine, {
        timeline: timeline({ liveness: liveness(), progressAt: at('12:18') }),
        now: NOW,
        detail: true,
      }),
    )
    expect(name(out)).toContain('Working now · last word 12m')
    expect(text(out)).toContain('claude · build · 43 min · last word 12 min ago')
    expect(out).toContain('data-testid="work-line"')
    expect(out).toContain('data-state="working"')
    // The agent, phase and span age live in the detail, not in the line.
    expect(text(out)).not.toContain('Working now · claude')
  })

  it('words a human wait as Waiting on you, in amber, with no invented measure', () => {
    const out = html(
      createElement(WorkLine, {
        timeline: timeline({
          waits: [
            {
              id: 2,
              reason: 'human',
              agent: 'builder',
              on: null,
              note: '',
              start: at('12:09'),
              end: at('12:30'),
              open: true,
            },
          ],
          liveness: liveness({ state: 'waiting', since: at('12:09') }),
          waitingOnHuman: true,
        }),
        now: NOW,
      }),
    )
    expect(name(out)).toBe('Waiting on you')
    expect(out).toContain('text-amber-700')
    expect(out).toContain('dark:text-amber-400')
    expect(out).toContain('data-state="waiting"')
  })

  it('words a stall as No word and keeps its why, with the stage when it is not the default one', () => {
    const out = html(
      createElement(WorkLine, {
        timeline: timeline({
          liveness: liveness({ state: 'stalled', lastSignalAt: at('11:43'), spans: [] }),
          stalled: { since: at('11:43'), minutes: 47, lastAgent: 'claude', lastBy: '', lastFrom: 'event' },
          progressAt: at('10:00'),
        }),
        now: NOW,
        stage: 'Bug Found',
      }),
    )
    expect(name(out)).toBe('No word 47m')
    expect(out).toContain('data-state="no-word"')
    // The why is the tooltip's (asserted on the answer itself); the row's words are exact.
    expect(text(out)).not.toContain('Stalled')
  })

  it('words a lost run as Lost contact with its detail, and never as a stall', () => {
    const out = html(
      createElement(WorkLine, {
        timeline: timeline({
          liveness: liveness({
            state: 'lost',
            since: at('11:44'),
            spans: [
              {
                phase: 'build',
                agent: 'claude',
                since: at('11:44'),
                lastWordAt: at('12:18'),
                silentMinutes: 12,
              },
            ],
          }),
          progressAt: at('12:18'),
        }),
        now: NOW,
        detail: true,
      }),
    )
    expect(name(out)).toContain('Lost contact · 46m')
    expect(text(out)).toContain('claude · build · 46 min · last word 12 min ago')
    expect(out).toContain('data-state="lost"')
    expect(text(out)).not.toContain('No word')
  })

  it('words the neutral gap as Nothing open, and draws nothing for a row that is not live', () => {
    const out = html(
      createElement(WorkLine, {
        timeline: timeline({
          liveness: liveness({
            state: 'idle',
            lastSignalAt: at('12:20'),
            lastWordAt: at('12:20'),
            spans: [],
          }),
          progressAt: at('12:20'),
        }),
        now: NOW,
      }),
    )
    expect(name(out)).toBe('Nothing open')
    expect(out).toContain('data-state="nothing"')
    expect(html(createElement(WorkLine, { timeline: timeline({ live: false }), now: NOW }))).toBe('')
  })

  it('words a review ticket Your turn from its stage, never from the work', () => {
    const out = html(
      createElement(WorkLine, {
        timeline: timeline({ stage: { key: 'review', kind: 'review', since: at('10:30') } }),
        now: NOW,
      }),
    )
    expect(name(out)).toBe('Your turn · waiting 2h')
    expect(out).toContain('data-state="your-turn"')
  })

  describe('on the server clock', () => {
    afterEach(() => vi.useRealTimers())

    it('counts the elapsed time on the server clock when the browser clock runs behind it', () => {
      // The browser reads 12:20 while the server stamped 12:30 (the last word was 12:10): 20 minutes, not 10.
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse(at('12:20')))
      const t = timeline({ now: at('12:30'), liveness: liveness(), progressAt: at('12:18') })
      expect(name(html(createElement(WorkLine, { timeline: t })))).toBe('Working now · last word 12m')
    })

    it('counts the same time when the browser clock runs ahead of the server', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse(at('12:40')))
      const t = timeline({ now: at('12:30'), liveness: liveness(), progressAt: at('12:18') })
      expect(name(html(createElement(WorkLine, { timeline: t })))).toBe('Working now · last word 12m')
    })

    it('corrects a lost contact line too, not only the working one', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse(at('12:20')))
      const t = timeline({ now: at('12:30'), liveness: liveness({ state: 'lost', since: at('11:44') }) })
      expect(name(html(createElement(WorkLine, { timeline: t })))).toBe('Lost contact · 46m')
    })
  })
})

describe('the time beside a state’s icon', () => {
  const states = {
    'no-word': timeline({ liveness: liveness({ state: 'stalled', lastSignalAt: at('04:30'), spans: [] }) }),
    'your-turn': timeline({ stage: { key: 'review', kind: 'review', since: '2026-10-18T12:30:00.000Z' } }),
    lost: timeline({ liveness: liveness({ state: 'lost', since: at('11:40') }) }),
    quiet: timeline({ progressAt: '2026-10-17T12:00:00.000Z', liveness: liveness({ spans: [] }) }),
    working: timeline({ liveness: liveness() }),
  }
  afterEach(() => shared.changeLanguage('en'))

  it('is there in English, as short as it goes', () => {
    const shown = Object.values(states).map((t) =>
      text(html(createElement(WorkLine, { timeline: t, now: NOW }))),
    )
    expect(shown).toEqual(['8h', '2d', '50m', '3d', '12m'])
  })

  it.each(LANGUAGES)('is there in %s, in its own units', async (language) => {
    await shared.changeLanguage(language)
    for (const [state, t] of Object.entries(states)) {
      const out = html(createElement(WorkLine, { timeline: t, now: NOW }))
      expect(out).toContain(`data-state="${state}"`)
      expect(text(out), `${state}: ${name(out)}`).toMatch(/\d/)
      // The same words as in the line a screen reader reads.
      expect(name(out)).toContain(text(out))
    }
  })
})

describe('LastHeard', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: NOW }))
  afterEach(() => void vi.useRealTimers())

  it('gives the time, the agent and what it said', () => {
    const t = timeline({
      lastHeard: {
        at: at('12:23'),
        agent: 'claude/builder-1',
        by: 'claude',
        kind: 'heartbeat',
        phase: 'build',
        reason: '',
        note: 'builder adding paged tags endpoint',
      },
    })
    expect(text(html(createElement(LastHeard, { timeline: t })))).toBe(
      `Last heard ${clock(at('12:23'))} · claude/builder-1: builder adding paged tags endpoint`,
    )
  })

  it('renders what the agent said as markdown', () => {
    const t = timeline({
      lastHeard: {
        at: at('12:23'),
        agent: 'claude',
        by: 'claude',
        kind: 'heartbeat',
        phase: 'build',
        reason: '',
        note: '**Adding** the [tags](https://example.com/t) endpoint',
      },
    })
    const out = html(createElement(LastHeard, { timeline: t }))
    expect(text(out)).toBe(`Last heard ${clock(at('12:23'))} · claude: Adding the tags endpoint`)
    expect(out).toContain('<strong>Adding</strong>')
    expect(out).toContain('href="https://example.com/t"')
  })

  it('gives the time alone when the event named no agent', () => {
    const t = timeline({
      lastHeard: { at: at('12:23'), agent: '', by: '', kind: 'heartbeat', phase: '', reason: '', note: 'x' },
    })
    expect(text(html(createElement(LastHeard, { timeline: t })))).toBe(`Last heard ${clock(at('12:23'))}`)
  })

  it('names the day of a word from another day: an hour alone reads as today’s', () => {
    const t = timeline({
      lastHeard: {
        at: at('12:23'),
        agent: 'claude',
        by: '',
        kind: 'span_end',
        phase: 'review',
        reason: '',
        note: '',
      },
    })
    vi.setSystemTime(NOW + 5 * 24 * 3_600_000)
    expect(text(html(createElement(LastHeard, { timeline: t })))).toBe(
      `Last heard Oct 20, ${clock(at('12:23'))} · claude: review`,
    )
    // The Overview words the same moment as how long ago.
    expect(text(html(createElement(LastHeard, { timeline: t, time: ago })))).toBe(
      'Last heard 5 d ago · claude: review',
    )
  })

  it('says nobody was heard from when there is no agent event', () => {
    expect(text(html(createElement(LastHeard, { timeline: timeline() })))).toBe('Nobody heard from yet')
  })
})

describe('WorkLine from an activity', () => {
  it('dates a stall with nothing open by the span that ended last, when the activity names it', () => {
    const t = timelineFromActivity(
      {
        spans: [],
        waits: [],
        lastHeard: null,
        lastClosedSpan: { phase: 'build', agent: 'builder', start: at('11:50'), end: at('12:08') },
        stage: { key: 'in_progress', kind: 'active', since: at('10:00') },
        liveness: {
          state: 'stalled',
          agent: 'builder',
          phase: 'build',
          since: at('12:08'),
          lastSignalAt: at('12:08'),
          lastWordAt: at('12:08'),
          silentMinutes: 22,
          spans: [],
        },
        progressAt: at('12:08'),
      },
      { since: at('12:08'), minutes: 22, lastAgent: 'builder', lastBy: '', lastFrom: 'event' } as Stalled,
    )
    expect(name(html(createElement(WorkLine, { timeline: t, now: NOW })))).toBe('No word 22m')
  })
})

/** The bar's segment widths, in order: worked, then waited. */
const barWidths = (markup: string) => [...markup.matchAll(/style="width:([\d.]+)%/g)].map((m) => Number(m[1]))

describe('WorkSummary', () => {
  it('states worked and waited time, with a bar and a tooltip defining each', () => {
    const out = html(
      createElement(WorkSummary, {
        totals: { workingMs: 43 * 60_000, waitingMs: 2 * 60_000, blockedOnHumanMs: 0 },
      }),
    )
    expect(text(out)).toContain('Worked 43 min')
    expect(text(out)).toContain('Waited 2 min')
    expect(out).toContain('width:')
    expect(out).toContain('<svg')
  })

  it('leaves time on you out of the line and out of the bar', () => {
    const out = html(
      createElement(WorkSummary, {
        totals: { workingMs: 43 * 60_000, waitingMs: 2 * 60_000, blockedOnHumanMs: 17 * 60 * 60_000 },
      }),
    )
    expect(text(out)).toContain('Worked 43 min')
    expect(text(out)).toContain('Waited 2 min')
    expect(text(out)).not.toContain('On you')
    expect(out).not.toContain('bg-amber-600')
    expect(out).not.toContain('dark:bg-amber-400')
    expect(out).not.toContain('text-amber-800')
    expect(barWidths(out)).toHaveLength(2)
  })

  it('gives worked and waited the bar in their shares of their sum', () => {
    const out = html(
      createElement(WorkSummary, {
        totals: { workingMs: 43 * 60_000, waitingMs: 2 * 60_000, blockedOnHumanMs: 0 },
      }),
    )
    const [worked, waited] = barWidths(out)
    expect(worked).toBeCloseTo((43 / 45) * 100, 1)
    expect(waited).toBeCloseTo((2 / 45) * 100, 1)
  })

  it('shows an empty bar and zero for worked and waited when only time on you was spent', () => {
    const out = html(
      createElement(WorkSummary, { totals: { workingMs: 0, waitingMs: 0, blockedOnHumanMs: 5 * 60_000 } }),
    )
    expect(text(out)).toContain('Worked 0')
    expect(text(out)).toContain('Waited 0')
    expect(text(out)).not.toContain('On you')
    expect(barWidths(out)).toEqual([0, 0])
  })

  it('shows zero for worked and waited when there is no time', () => {
    const out = html(createElement(WorkSummary, { totals: ZERO }))
    expect(text(out)).toContain('Worked 0')
    expect(text(out)).toContain('Waited 0')
    expect(barWidths(out)).toEqual([0, 0])
  })
})
