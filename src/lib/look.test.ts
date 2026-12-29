import { describe, expect, it } from 'vitest'

import { LOOK_BOOT, inkFor, PLAIN, TOY } from './look'
import { LOOKS, lookOf } from '#/themes'

/**
 * The page the boot script sees: an <html> with a class list, data attributes and inline styles. It comes from the
 * server with the board's own look on it: the toy one for a new board, none for a board that was in use before.
 */
function bootedPage(stored: Record<string, string>, prefersDark: boolean, board: 'toy' | 'plain' = 'plain') {
  const attributes: Record<string, string> = board === 'toy' ? { 'data-theme': 'toy' } : {}
  const classes = new Set<string>()
  const properties: Record<string, string> = {}
  const meta = {
    attributes: {} as Record<string, string>,
    setAttribute(k: string, v: string) {
      this.attributes[k] = v
    },
  }
  const root = {
    classList: { add: (c: string) => classes.add(c) },
    setAttribute: (k: string, v: string) => (attributes[k] = v),
    getAttribute: (k: string) => attributes[k] ?? null,
    removeAttribute: (k: string) => delete attributes[k],
    style: {
      setProperty: (k: string, v: string) => (properties[k] = v),
    },
  }
  const doc = {
    documentElement: root,
    querySelector: () => meta,
    createElement: () => meta,
    head: { appendChild: () => undefined },
  }
  const storage = { getItem: (k: string) => stored[k] ?? null }
  const win = { matchMedia: () => ({ matches: prefersDark }) }
  // The boot script is written into the page as source, so it runs here as the page would run it.
  new Function('document', 'localStorage', 'window', LOOK_BOOT)(doc, storage, win)
  return { attributes, classes, properties, meta: meta.attributes }
}

describe('the look registry', () => {
  it('has the toy look, then fifteen more, with distinct slugs, each found by its slug', () => {
    expect(LOOKS).toHaveLength(16)
    expect(LOOKS[0].slug).toBe(TOY)
    expect(new Set(LOOKS.map((look) => look.slug)).size).toBe(16)
    for (const look of LOOKS) expect(lookOf(look.slug)).toBe(look)
  })

  it('answers nothing for the plain look, an unknown slug or no value', () => {
    expect(lookOf(PLAIN)).toBeUndefined()
    expect(lookOf('')).toBeUndefined()
    expect(lookOf('not-a-look')).toBeUndefined()
    expect(lookOf(null)).toBeUndefined()
    expect(lookOf(undefined)).toBeUndefined()
  })

  it('gives every look a page colour per scheme', () => {
    for (const look of LOOKS) {
      expect(look.themeColor.light).toMatch(/^#[0-9a-f]{6}$/i)
      expect(look.themeColor.dark).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })
})

describe('the ink on a primary colour', () => {
  it('is near-black on a light colour and near-white on a dark one', () => {
    expect(inkFor('#ffff00')).toBe('#171717')
    expect(inkFor('#000080')).toBe('#fafafa')
  })
})

describe('the boot script, before the stylesheet paints', () => {
  it('puts the stored look, scheme and primary colour on the page', () => {
    const page = bootedPage({ look: 'chalk', theme: 'dark', primary: '#3366CC' }, false)
    expect(page.attributes['data-theme']).toBe('chalk')
    expect(page.classes.has('dark')).toBe(true)
    expect(page.properties['--user-primary']).toBe('#3366cc')
    expect(page.properties['--user-primary-foreground']).toMatch(/^#/)
    expect(page.meta.content).toBe('#1b3229')
  })

  it('leaves the look the board starts in where this browser picked none, or an unknown one', () => {
    for (const stored of [{}, { look: 'not-a-look' }] as Record<string, string>[]) {
      const old = bootedPage(stored, false)
      expect(old.attributes['data-theme']).toBeUndefined()
      expect(old.meta.content).toBe('#ffffff')
      const fresh = bootedPage(stored, true, 'toy')
      expect(fresh.attributes['data-theme']).toBe('toy')
      expect(fresh.meta.content).toBe(LOOKS[0].themeColor.dark)
    }
  })

  it('puts the look this browser picked over the board’s, on either board', () => {
    for (const board of ['toy', 'plain'] as const) {
      expect(bootedPage({ look: 'chalk' }, false, board).attributes['data-theme']).toBe('chalk')
      expect(bootedPage({ look: 'toy' }, false, board).attributes['data-theme']).toBe('toy')
      const plain = bootedPage({ look: 'plain', primary: '#3366cc' }, false, board)
      expect(plain.attributes['data-theme']).toBeUndefined()
      expect(plain.meta.content).toBe('#ffffff')
      expect(plain.properties['--user-primary']).toBe('#3366cc')
    }
  })

  it('follows the system scheme unless the person picked light or dark', () => {
    expect(bootedPage({}, true).classes.has('dark')).toBe(true)
    expect(bootedPage({ theme: 'light' }, true).classes.has('dark')).toBe(false)
    expect(bootedPage({ theme: 'dark' }, false).classes.has('dark')).toBe(true)
  })

  it('ignores a primary colour that is not a six-digit hex', () => {
    const page = bootedPage({ primary: 'red' }, false)
    expect(page.properties['--user-primary']).toBeUndefined()
  })
})
