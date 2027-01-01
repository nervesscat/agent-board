import { describe, expect, test } from 'vitest'

import { lettersBefore } from './textPlace'

const bare = (text: string) => text.replace(/\s+/g, '')

describe('lettersBefore', () => {
  const text = bare('Read the ticket. Part one: read the plan. Part two: read the plan.')

  test('is the place itself when the editor holds the same letters', () => {
    const before = bare('Read the ticket. Part one: ').length
    expect(lettersBefore(text, { before, next: bare('read the plan. Part two') })).toBe(before)
  })

  test('takes the nearest of two equal places, and follows marks only one of the two texts has', () => {
    const second = bare('Read the ticket. Part one: read the plan. Part two: ').length
    expect(lettersBefore(text, { before: second, next: 'readtheplan.' })).toBe(second)
    // The editor writes a fold's line with its tags: everything after it stands some letters further on.
    const withTags = '<details>' + text
    expect(lettersBefore(withTags, { before: second, next: 'readtheplan.' })).toBe(second + 9)
  })

  test('goes by the count alone when the words are not there, and never past the end', () => {
    expect(lettersBefore(text, { before: 5, next: 'nowhere' })).toBe(5)
    expect(lettersBefore(text, { before: 9999, next: 'nowhere' })).toBe(text.length)
    expect(lettersBefore(text, { before: text.length, next: '' })).toBe(text.length)
  })
})
