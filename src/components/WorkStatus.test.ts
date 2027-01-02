import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LANGUAGES, shared } from '#/i18n'
import { timelineFromActivity } from '#/lib/activityTimeline'
import { clock } from '#/lib/format'
import { type WorkTimelineLike, workLine } from '#/lib/workStatus'
import type { Liveness, Stalled, WorkTotals } from '#/lib/workTimeline'

import { LastNote, WorkLine, WorkMark, WorkSummary } from './WorkStatus'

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
  it('words a working ticket on its agent’s last word, and leaves the per-agent detail to the tooltip', () => {
    const out = html(
      createElement(WorkLine, {
        timeline: timeline({ liveness: liveness(), progressAt: at('12:18') }),
        now: NOW,
      }),
    )
    expect(name(out)).toBe('Working now · last word 12 min')
    expect(text(out)).toBe('12 min')
    expect(out).toContain('data-testid="work-line"')
    expect(out).toContain('data-state="working"')
  })

  it('words a human wait as Waiting on you, in amber, with since when it waits', () => {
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
    expect(name(out)).toBe(`Waiting on you · since ${clock(at('12:09'))}`)
    expect(text(out)).toBe('Waiting on you 21 min')
    expect(out).toContain('text-amber-700')
    expect(out).toContain('dark:text-amber-400')
    expect(out).toContain('data-state="waiting"')
  })

  it('words a stall as No word and keeps its why, with the stage when it is not the default one', () => {
    const out = html(
      createElement(WorkLine, {
        timeline: timeline({
          liveness: liveness({
            state: 'stalled',
            lastSignalAt: at('11:43'),
            lastWordAt: at('11:43'),
            spans: [],
          }),
          stalled: { since: at('11:43'), minutes: 47, lastAgent: 'claude', lastBy: '', lastFrom: 'event' },
          progressAt: at('10:00'),
        }),
        now: NOW,
        stage: 'Bug Found',
      }),
    )
    expect(name(out)).toBe('No word 47 min')
    expect(out).toContain('data-state="no-word"')
    // The why is the tooltip's (asserted on the answer itself); the row's words are exact.
    expect(text(out)).not.toContain('Stalled')
  })

  it('words a lost run as Lost contact, and never as a stall', () => {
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
      }),
    )
    expect(name(out)).toBe('Lost contact 12 min')
    expect(text(out)).toBe('Lost contact 12 min')
    expect(out).toContain('data-state="lost"')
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
    expect(name(out)).toBe('Nothing open · last word 10 min ago')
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
    expect(name(out)).toBe('Your turn · waiting 2 h')
    expect(out).toContain('data-state="your-turn"')
  })

  describe('in words, where a person has to act', () => {
    const lost = timeline({ liveness: liveness({ state: 'lost', since: at('11:44') }) })
    const stalled = timeline({
      liveness: liveness({ state: 'stalled', lastSignalAt: at('11:43'), lastWordAt: at('11:43'), spans: [] }),
      stalled: { since: at('11:43'), minutes: 47, lastAgent: 'claude', lastBy: '', lastFrom: 'event' },
    })
    const blocked = timeline({ stage: { key: 'blocked', kind: 'blocked', since: at('10:00') } })
    const review = timeline({ stage: { key: 'review', kind: 'review', since: at('10:30') } })
    const words = (t: WorkTimelineLike, more: Partial<Parameters<typeof WorkLine>[0]> = {}) =>
      text(html(createElement(WorkLine, { timeline: t, now: NOW, ...more })))

    it('says the state’s short name and its time beside the icon', () => {
      expect(words(lost)).toBe('Lost contact 12 min')
      expect(words(stalled)).toBe('No word 47 min')
      expect(words(review)).toBe('Your turn 2 h')
      expect(words(blocked)).toMatch(/^Waiting on you/)
    })

    it('keeps the states that ask nothing of anyone to an icon and a time', () => {
      expect(words(timeline({ liveness: liveness() }))).toBe('12 min')
      expect(words(timeline({ progressAt: '2026-10-18T10:00:00.000Z' }))).toBe('2 d')
      expect(words(timeline({ liveness: liveness({ state: 'idle', spans: [] }) }))).toBe('')
    })

    it('names it without the time on a card, which has its own', () => {
      expect(words(lost, { variant: 'badge' })).toBe('Lost contact')
      expect(words(timeline({ liveness: liveness() }), { variant: 'badge' })).toBe('')
    })

    it('leaves the wait on a person to what stands beside it, when that says so already', () => {
      expect(words(blocked, { variant: 'badge', told: true })).toBe('')
      expect(words(review, { told: true })).toBe('2 h')
      expect(words(lost, { told: true })).toBe('Lost contact 12 min')
    })

    it('leaves the icon out where the row has it in a column of its own', () => {
      const out = html(createElement(WorkLine, { timeline: stalled, now: NOW, variant: 'words' }))
      expect(text(out)).toBe('No word 47 min')
      expect(out).not.toContain('<svg')
      expect(html(createElement(WorkMark, { timeline: stalled, now: NOW }))).toContain('<svg')
    })

    it('is not there at all where it would draw nothing: no empty stop for the keyboard', () => {
      expect(
        html(
          createElement(WorkLine, {
            timeline: timeline({ waitingOnHuman: true }),
            now: NOW,
            variant: 'words',
            told: true,
          }),
        ),
      ).toBe('')
    })

    it('has its time in every language, not only where the units are letters', async () => {
      await shared.changeLanguage('de')
      try {
        expect(words(lost)).toBe('Kontakt verloren 12 Min.')
        expect(words(timeline({ liveness: liveness() }))).toBe('12 Min.')
      } finally {
        await shared.changeLanguage('en')
      }
    })
  })

  describe('on the server clock', () => {
    afterEach(() => vi.useRealTimers())

    it('counts the elapsed time on the server clock when the browser clock runs behind it', () => {
      // The browser reads 12:20 while the server stamped 12:30 (the last word was 12:10): 20 minutes, not 10.
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse(at('12:20')))
      const t = timeline({ now: at('12:30'), liveness: liveness(), progressAt: at('12:18') })
      expect(name(html(createElement(WorkLine, { timeline: t })))).toBe('Working now · last word 12 min')
    })

    it('counts the same time when the browser clock runs ahead of the server', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse(at('12:40')))
      const t = timeline({ now: at('12:30'), liveness: liveness(), progressAt: at('12:18') })
      expect(name(html(createElement(WorkLine, { timeline: t })))).toBe('Working now · last word 12 min')
    })

    it('corrects a lost contact line too, not only the working one', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse(at('12:20')))
      const t = timeline({ now: at('12:30'), liveness: liveness({ state: 'lost', since: at('11:44') }) })
      expect(name(html(createElement(WorkLine, { timeline: t })))).toBe('Lost contact 12 min')
    })
  })
})

describe('the time beside a state’s icon', () => {
  const states = {
    'no-word': timeline({
      liveness: liveness({ state: 'stalled', lastSignalAt: at('04:30'), lastWordAt: at('04:30'), spans: [] }),
    }),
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
    expect(shown).toEqual(['No word 8 h', 'Your turn 2 d', 'Lost contact 12 min', '3 d', '12 min'])
  })

  it.each(LANGUAGES)('is there in %s, in its own units', async (language) => {
    await shared.changeLanguage(language)
    for (const [state, t] of Object.entries(states)) {
      const out = html(createElement(WorkLine, { timeline: t, now: NOW }))
      const { measure } = workLine(t, NOW, null, shared.t)!
      expect(out).toContain(`data-state="${state}"`)
      expect(measure, `${state}: ${name(out)}`).toMatch(/\d/)
      expect(text(out)).toContain(measure)
      // The same time as in the line a screen reader reads.
      expect(name(out)).toContain(measure)
    }
  })
})

describe('LastNote', () => {
  const said = (note: string, kind: 'active' | 'review' | 'done' = 'active') =>
    timeline({
      stage: { key: kind, kind, since: at('10:00') },
      lastHeard: {
        at: at('12:23'),
        agent: 'claude/builder-1',
        by: 'claude',
        kind: 'heartbeat',
        phase: 'build',
        reason: '',
        note,
      },
    })
  const note = (t: WorkTimelineLike) => html(createElement(LastNote, { timeline: t }))

  it('gives what the agent said it is doing, and nothing around it', () => {
    const out = note(said('**Adding** the paged endpoint'))
    expect(text(out)).toBe('Adding the paged endpoint')
    expect(out).toContain('<strong>Adding</strong>')
  })

  it('draws nothing when the agent said nothing: its phase is in the chart', () => {
    expect(note(said(''))).toBe('')
    expect(note(timeline())).toBe('')
  })

  it('draws nothing once the ticket is out of work: an old note is no news there', () => {
    expect(note(said('Adding the paged endpoint', 'review'))).toBe('')
    expect(note(said('Adding the paged endpoint', 'done'))).toBe('')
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
    expect(name(html(createElement(WorkLine, { timeline: t, now: NOW })))).toBe('No word 22 min')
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

  it('says only what was worked, with no bar, when nothing waited: a wait on you is not denied by a zero', () => {
    for (const totals of [
      { workingMs: 43 * 60_000, waitingMs: 0, blockedOnHumanMs: 17 * 60 * 60_000 },
      { workingMs: 43 * 60_000, waitingMs: 0, blockedOnHumanMs: 0 },
    ]) {
      const out = html(createElement(WorkSummary, { totals }))
      expect(text(out)).toContain('Worked 43 min')
      expect(text(out)).not.toContain('Waited')
      expect(text(out)).not.toContain('On you')
      expect(barWidths(out)).toEqual([])
    }
  })

  it('shows zero worked when there is no time', () => {
    expect(text(html(createElement(WorkSummary, { totals: ZERO })))).toContain('Worked 0')
  })
})
