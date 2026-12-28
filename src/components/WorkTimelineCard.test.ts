import { describe, expect, it } from 'vitest'

import type { TicketEvent } from '#/lib/api'

import { sentence, waitRowText } from './WorkTimelineCard'

const at = (hhmm: string) => `2026-10-20T${hhmm}:00.000Z`
const start = (more: Partial<TicketEvent> = {}) => ({ at: at('12:00'), reason: 'human', note: '', ...more })
const end = (more: Partial<TicketEvent> = {}) => ({ at: at('12:05'), note: '', ...more })

describe('waitRowText', () => {
  it('says whom a paired wait waited for and how long, and the note its end gave', () => {
    expect(waitRowText(start(), end({ note: 'approved the spec' }), Date.parse(at('13:00')))).toBe(
      'waited for you · 5 min: approved the spec',
    )
  })

  it('leaves the note out when the end gave none', () => {
    expect(waitRowText(start(), end(), Date.parse(at('13:00')))).toBe('waited for you · 5 min')
  })

  it('runs an open wait to the ticket end, with no note', () => {
    expect(waitRowText(start({ reason: 'lock', note: 'build' }), undefined, Date.parse(at('12:43')))).toBe(
      'waiting for the lock (build) · 43 min',
    )
  })

  it('keeps a wait end note as markdown for the row to render', async () => {
    const { plainText } = await import('#/lib/markdownPlain')
    const row = waitRowText(
      start(),
      end({ note: '**Got** the [log](https://example.com)' }),
      Date.parse(at('13:00')),
    )
    expect(row).toContain(': **Got** the [log](https://example.com)')
    expect(plainText(row)).toBe('waited for you · 5 min: Got the log')
  })
})

describe('sentence', () => {
  it('reads a stage name in a move as written in the story', async () => {
    const { shared } = await import('#/i18n')
    const { plainText } = await import('#/lib/markdownPlain')
    const move = { at: at('12:00'), kind: 'stage', fromStage: 'todo', toStage: '*Ready*', note: '' } as never
    expect(plainText(sentence(move, (key) => key, shared.t))).toBe('moved to *Ready*')
  })

  it('reads a phase name and an agent name in the story as written', async () => {
    const { shared } = await import('#/i18n')
    const { plainText } = await import('#/lib/markdownPlain')
    const started = {
      at: at('12:00'),
      kind: 'span_start',
      phase: '*build* _x_',
      round: null,
      note: '',
    } as never
    expect(plainText(sentence(started, (key) => key, shared.t))).toBe('started *build* _x_')
    const handed = {
      at: at('12:00'),
      kind: 'handoff',
      agent: '*b*',
      fromAgent: '',
      toAgent: '_c_',
      note: '',
    } as never
    expect(plainText(sentence(handed, (key) => key, shared.t))).toContain('_c_')
  })
})
