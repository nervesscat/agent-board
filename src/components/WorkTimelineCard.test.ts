import { describe, expect, it } from 'vitest'

import type { TicketEvent } from '#/lib/api'

import { actorOf, groupRuns, sentence, waitRowText } from './WorkTimelineCard'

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

describe('actorOf', () => {
  const event = { agent: 'board', by: 'board', movedBy: '' }

  it('names who moved the ticket, not the board that recorded it', () => {
    expect(actorOf({ ...event, kind: 'stage', movedBy: 'ana' })).toEqual({ agent: 'ana', by: 'ana' })
  })

  it('names the board where it recorded no mover, and on what is no move', () => {
    expect(actorOf({ ...event, kind: 'stage' })).toEqual({ agent: 'board', by: 'board' })
    expect(actorOf({ ...event, kind: 'push' })).toEqual({ agent: 'board', by: 'board' })
  })
})

describe('groupRuns', () => {
  let id = 1
  const row = (when: string, agent = 'claude') => ({ id: id++, at: when, agent, by: agent, text: when })
  const days = (rows: ReturnType<typeof row>[], today: string) =>
    groupRuns(rows, new Date(today).toDateString()).map((r) => [r.day, r.agent, r.rows.length])

  it('names each day over its first rows, and starts a run of the same actor afresh the next day', () => {
    const rows = [
      row('2026-10-20T10:00:00'),
      row('2026-10-20T16:09:00'),
      row('2026-10-21T12:47:00'),
      row('2026-10-21T12:49:00', 'builder'),
      row('2026-10-22T09:00:00', 'builder'),
    ]
    expect(days(rows, '2026-10-22T12:00:00')).toEqual([
      ['Oct 20', 'claude', 2],
      ['Oct 21', 'claude', 1],
      ['', 'builder', 1],
      ['Oct 22', 'builder', 1],
    ])
  })

  it('names no day while everything happened today, and names it from the next day on', () => {
    const rows = [row('2026-10-20T10:00:00'), row('2026-10-20T11:00:00')]
    expect(days(rows, '2026-10-20T12:00:00')).toEqual([['', 'claude', 2]])
    expect(days(rows, '2026-10-21T12:00:00')).toEqual([['Oct 20', 'claude', 2]])
  })
})

describe('sentence', () => {
  it('reads a stage name in a move as written in the story', async () => {
    const { shared } = await import('#/i18n')
    const { plainText } = await import('#/lib/markdownPlain')
    const move = { at: at('12:00'), kind: 'stage', fromStage: 'todo', toStage: '*Ready*', note: '' } as never
    expect(plainText(sentence(move, (key) => key, shared.t))).toBe('moved to *Ready*')
  })

  it('says "PR" once where the note is the number of the pull request', async () => {
    const { shared } = await import('#/i18n')
    const opened = { at: at('12:00'), kind: 'pr', note: 'PR #205' } as never
    expect(sentence(opened, (key) => key, shared.t)).toBe('opened the PR: #205')
  })

  it('says what happened to a preview in the words of its mark, and "Preview" once', async () => {
    const { shared } = await import('#/i18n')
    const said = (note: string) =>
      sentence({ at: at('12:00'), kind: 'preview', note } as never, (key) => key, shared.t)
    expect(said('Preview \\(new board\\) building')).toBe('Preview (new board): Building')
    expect(said('building')).toBe('preview: Building')
    expect(said('Storybook stopped: stopped by mara')).toBe('preview: Storybook: Stopped by mara')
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
