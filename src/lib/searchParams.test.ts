import { describe, expect, it } from 'vitest'

import { parseSearch } from './searchParams'

describe('parseSearch', () => {
  it('keeps a text value as typed, when it reads as a number but is not spelled as one', () => {
    expect(parseSearch('?tag=1.0')).toEqual({ tag: '1.0' })
    expect(parseSearch('?tag=007')).toEqual({ tag: '007' })
    expect(parseSearch('?tag=1e3')).toEqual({ tag: '1e3' })
    expect(parseSearch('?q=1.50')).toEqual({ q: '1.50' })
    expect(parseSearch('?tag=12345678901234567890')).toEqual({ tag: '12345678901234567890' })
  })

  it('reads a quoted value (the router writes text quoted) as the text it holds', () => {
    expect(parseSearch('?tag=%221.0%22')).toEqual({ tag: '1.0' })
    expect(parseSearch('?tag=%22007%22')).toEqual({ tag: '007' })
  })

  it('still reads a number spelled as one as a number, and the other JSON values as before', () => {
    expect(parseSearch('?repo=3')).toEqual({ repo: 3 })
    expect(parseSearch('?result=12')).toEqual({ result: 12 })
    expect(parseSearch('?ok=true')).toEqual({ ok: true })
    expect(parseSearch('?tag=2024')).toEqual({ tag: 2024 })
  })

  it('reads a number parameter as a number, however it is spelled, as the router always has', () => {
    expect(parseSearch('?result=1.0')).toEqual({ result: 1 })
    expect(parseSearch('?result=1e3')).toEqual({ result: 1000 })
    expect(parseSearch('?repo=1.0')).toEqual({ repo: 1 })
    expect(parseSearch('?ticket=007')).toEqual({ ticket: '007' })
  })

  it('keeps a text value as typed on the text parameters of any route', () => {
    expect(parseSearch('?who=007')).toEqual({ who: '007' })
    expect(parseSearch('?who=1.0,Bo')).toEqual({ who: '1.0,Bo' })
    expect(parseSearch('?q=1e3&tag=1.0')).toEqual({ q: '1e3', tag: '1.0' })
  })

  it('keeps a plain word as it is', () => {
    expect(parseSearch('?show=blocked&who=-')).toEqual({ show: 'blocked', who: '-' })
  })
})
