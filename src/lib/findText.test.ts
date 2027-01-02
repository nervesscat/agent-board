import { describe, expect, it } from 'vitest'

import { fold, hasWords } from './findText'

describe('hasWords', () => {
  it('finds a text by its words in any order, casing and spacing', () => {
    const title = 'Checkout: keep the cart when the session expires'
    for (const q of ['cart session', 'SESSION  cart', ' cart ', 'keep the cart', 'check exp', ''])
      expect(hasWords(q, title), q).toBe(true)
    expect(hasWords('cart banana', title)).toBe(false)
  })

  it('takes each word from any of the texts', () => {
    expect(hasWords('claude cart', 'Keep the cart', 'claude')).toBe(true)
    expect(hasWords('codex cart', 'Keep the cart', 'claude')).toBe(false)
  })

  it('finds a word typed without its accents, and one typed with them', () => {
    expect(hasWords('busqueda cafes', 'Cafés: la búsqueda')).toBe(true)
    expect(hasWords('búsqueda', 'La busqueda')).toBe(true)
  })

  it('keeps the marks that are part of a word in other scripts', () => {
    expect(fold('टीम')).not.toBe(fold('टम'))
    expect(fold('が')).not.toBe(fold('か'))
  })
})
