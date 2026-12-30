import { describe, expect, it } from 'vitest'

import { composing } from './composing'

const key = (init: Partial<KeyboardEvent>) => ({ isComposing: false, keyCode: 13, ...init }) as KeyboardEvent

describe('composing', () => {
  it('is a key pressed while a word is composed, and the Enter Safari sends just after it', () => {
    expect(composing(key({ isComposing: true }))).toBe(true)
    expect(composing(key({ keyCode: 229 }))).toBe(true)
    expect(composing(key({}))).toBe(false)
  })

  it('reads the browser’s event inside a React one', () => {
    const react = (init: Partial<KeyboardEvent>) =>
      ({ nativeEvent: key(init) }) as unknown as Parameters<typeof composing>[0]
    expect(composing(react({ isComposing: true }))).toBe(true)
    expect(composing(react({}))).toBe(false)
  })
})
