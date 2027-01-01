import { expect, it } from 'vitest'

import { workDuration } from '#/lib/workStatus'

import { span } from './span'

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
