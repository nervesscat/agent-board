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
  it('reads a text parameter typed as a JSON array, object, boolean or null as the text it holds', () => {
    expect(parseSearch('?tag=[1,2]')).toEqual({ tag: '[1,2]' })
    expect(parseSearch('?tag={"a":1}')).toEqual({ tag: '{"a":1}' })
    expect(parseSearch('?tag=true')).toEqual({ tag: 'true' })
    expect(parseSearch('?tag=null')).toEqual({ tag: 'null' })
    expect(parseSearch('?who=[1]')).toEqual({ who: '[1]' })
  })

  it('reads a search typed as a JSON array, object or boolean as the router always has: no search', () => {
    // The features page has always read such a query as no query (the list stays whole): it stays so.
    expect(parseSearch('?q=[1,2]')).toEqual({ q: [1, 2] })
    expect(parseSearch('?q={"a":1}')).toEqual({ q: { a: 1 } })
    expect(parseSearch('?q=true')).toEqual({ q: true })
  })

  it('reads a quoted text parameter as the text it holds, however it looks', () => {
    expect(parseSearch('?tag=%22[1,2]%22')).toEqual({ tag: '[1,2]' })
    expect(parseSearch('?tag=%22true%22')).toEqual({ tag: 'true' })
  })

  it('reads a text parameter given twice as its values, joined with commas', () => {
    // Each value is one item: its comma is encoded, so the list reads two tags.
    expect(parseSearch('?tag=[1,2]&tag=x')).toEqual({ tag: '[1%2C2],x' })
    expect(parseSearch('?tag=a&tag=b')).toEqual({ tag: 'a,b' })
  })

  it('reads a text parameter given twice with a space in a value as the value typed', () => {
    // Only the comma and the percent sign are encoded: a space stays as it is, as the single value reads it.
    expect(parseSearch('?tag=new%20ui&tag=x')).toEqual({ tag: 'new ui,x' })
    expect(parseSearch('?who=Ana%20B&who=Bo')).toEqual({ who: 'Ana B,Bo' })
    expect(parseSearch('?tag=new%20ui')).toEqual({ tag: 'new ui' })
  })

  it('encodes a comma and a percent sign in a repeated value, so each stays inside its item', () => {
    expect(parseSearch('?tag=a%2C%25&tag=x')).toEqual({ tag: 'a%2C%25,x' })
    expect(parseSearch('?tag=50%25&tag=x')).toEqual({ tag: '50%25,x' })
    expect(parseSearch('?tag=a%2Cb')).toEqual({ tag: 'a,b' })
  })

  it('leaves the other params as they were: a number param and a list param keep their JSON value', () => {
    expect(parseSearch('?result=[1]')).toEqual({ result: [1] })
    expect(parseSearch('?repo=[1]')).toEqual({ repo: [1] })
    expect(parseSearch('?stage=[1]')).toEqual({ stage: [1] })
    expect(parseSearch('?repo=true')).toEqual({ repo: true })
  })
})
