import { describe, expect, it } from 'vitest'

import { otherZone, wallClock } from './boardClock'

const AT = '2026-12-31T23:30:00.000Z'

describe('the clock on the wall of a time zone', () => {
  it('says the day and the minute there', () => {
    expect(wallClock(AT, 'UTC')).toEqual({ day: '2026-12-31', minutes: 23 * 60 + 30 })
    expect(wallClock(AT, 'Asia/Kolkata')).toEqual({ day: '2027-01-01', minutes: 5 * 60 })
    expect(wallClock('2027-01-01T00:10:00.000Z', 'UTC')).toEqual({ day: '2027-01-01', minutes: 10 })
  })

  it('names a zone only when its clocks differ from this device', () => {
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone
    expect(otherZone(here)).toBeUndefined()
    expect(otherZone(undefined)).toBeUndefined()
    const far = wallClock(AT).minutes === wallClock(AT, 'Asia/Kathmandu').minutes ? 'UTC' : 'Asia/Kathmandu'
    expect(otherZone(far, Date.parse(AT))).toBe(far)
  })
})
