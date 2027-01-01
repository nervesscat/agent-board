import { expect, it } from 'vitest'

import { workDuration } from '#/lib/workStatus'

import { clock, dayOf, span, when } from './times'

const MIN = 60_000

const TIMES = [MIN, 59.9 * MIN, 100 * MIN, 23.9 * 60 * MIN, 47 * 60 * MIN, 71 * 60 * MIN]

it('counts whole minutes, hours and days, and never none', () => {
  expect([20_000, ...TIMES].map(span)).toEqual([
    '1 minute',
    '1 minute',
    '59 minutes',
    '1 hour',
    '23 hours',
    '1 day',
    '2 days',
  ])
})

it('gives a silence the length the pages give it', () => {
  const units = { min: 'minute', h: 'hour', d: 'day' } as Record<string, string>
  for (const ms of TIMES) {
    const [count, unit] = workDuration(ms).split(' ') as [string, string]
    expect(span(ms).replace(/s$/, '')).toBe(`${count} ${units[unit]}`)
  }
})

it('writes a time and a day as the pages do in English', () => {
  const at = '2026-12-03T17:30:00'
  expect(clock(at).replace(/\s/g, ' ')).toBe('5:30 PM')
  expect(dayOf(at, Date.parse('2026-12-20T00:00:00'))).toBe('Dec 3')
  expect(dayOf(at, Date.parse('2027-01-02T00:00:00'))).toBe('Dec 3, 2026')
  expect(when(at)).toContain(' at 5:30')
})
