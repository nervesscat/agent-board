import { describe, expect, it } from 'vitest'

import { shared } from '#/i18n'
import { minutesInWords } from './durations'

describe('minutesInWords', () => {
  it('says hours and days as a person does, never a count of minutes to divide', () => {
    const said = [0, 20, 59, 60, 72, 227, 24 * 60 - 1, 24 * 60, 24 * 60 + 59, 67 * 60 + 15]
    expect(said.map((minutes) => minutesInWords(minutes))).toEqual([
      '0 min',
      '20 min',
      '59 min',
      '1 h',
      '1 h 12 min',
      '3 h 47 min',
      '23 h 59 min',
      '1 d',
      '1 d',
      '2 d 19 h',
    ])
  })

  it('uses the units of the language it is asked for', () => {
    const inGerman = shared.getFixedT('de')
    expect(minutesInWords(45, inGerman)).toBe('45 Min.')
    expect(minutesInWords(227, inGerman)).toBe('3 Std. 47 Min.')
  })
})
