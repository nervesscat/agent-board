import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  type Stop,
  type Trail,
  currentTrail,
  followTrail,
  moveTrail,
  pageOf,
  resumeTrail,
  ticketOf,
  wayBack,
} from './trail'

const stop = (pathname: string, key = pathname, start = false): Stop => ({
  key,
  pathname,
  href: pathname,
  start,
})
const at = (...stops: Stop[]): Trail => ({ stops, at: stops.length - 1 })
const back = (trail: Trail) => {
  const way = wayBack(trail)
  return way && [way.stop.key, way.steps]
}

describe('pageOf', () => {
  it('has one page for a ticket, wherever it is opened from', () => {
    expect(pageOf('/projects/1/features/12')).toBe(pageOf('/projects/3/features/12'))
    expect(pageOf('/projects/1/features/12')).not.toBe(pageOf('/projects/1/features/13'))
    expect(ticketOf('/projects/1/features/12')).toBe('12')
    expect(ticketOf('/projects/1/features')).toBeUndefined()
  })

  it('has one page for an address however it is written', () => {
    expect(pageOf('/projects/3%2C7/prs')).toBe(pageOf('/projects/3,7/prs/'))
    expect(pageOf('/')).toBe('/')
  })
})

describe('wayBack', () => {
  const board = stop('/projects/1/features')
  const one = stop('/projects/1/features/1')
  const two = stop('/projects/1/features/2')

  it('is the page a link was followed from, one step at a time', () => {
    expect(back(at(board))).toBeNull()
    expect(back(at(board, one, two))).toEqual([one.key, 1])
    expect(back({ stops: [board, one, two], at: 1 })).toEqual([board.key, 1])
  })

  it('goes over the steps made on the page itself: a #post, a section', () => {
    const post = { ...two, key: 'post' }
    expect(back(at(one, two, post))).toEqual([one.key, 2])
  })

  it('is none for a page chosen from a menu, nor for what was done on it since', () => {
    const chosen = { ...two, start: true }
    expect(back(at(one, chosen))).toBeNull()
    expect(back(at(one, chosen, { ...two, key: 'post' }))).toBeNull()
    expect(back(at(one, chosen, board))).toEqual([two.key, 1])
  })
})

describe('moveTrail', () => {
  const a = stop('/a')
  const b = stop('/b')
  const c = stop('/c')

  it('drops what was ahead once another link is followed', () => {
    const returned = moveTrail(at(a, b), a, 'back')
    expect(returned).toEqual({ stops: [a, b], at: 0 })
    expect(moveTrail(returned, c, 'push')).toEqual(at(a, c))
    expect(moveTrail(returned, b, 'back')).toEqual(at(a, b))
  })

  it('keeps a page chosen from the menu one when its address is put right', () => {
    const chosen = { ...b, start: true }
    const filtered = { ...b, key: 'filtered', href: '/b?tag=ui' }
    expect(moveTrail(at(a, chosen), filtered, 'replace')).toEqual(at(a, { ...filtered, start: true }))
  })

  it('starts over at an entry of the history it does not know', () => {
    expect(moveTrail(at(a, b), c, 'back')).toEqual(at(c))
  })

  it('keeps a long visit within its length', () => {
    let trail = at(a)
    for (let i = 0; i < 300; i++) trail = moveTrail(trail, stop(`/projects/1/features/${i}`), 'push')
    expect(trail.stops).toHaveLength(100)
    expect(back(trail)).toEqual(['/projects/1/features/298', 1])
  })
})

describe('resumeTrail', () => {
  const trail = at(stop('/a'), stop('/b'))

  it('goes on after a reload, at the entry the tab shows', () => {
    const saved = JSON.stringify(trail.stops)
    expect(resumeTrail(saved, stop('/b'))).toEqual(trail)
    expect(resumeTrail(saved, stop('/a'))).toEqual({ ...trail, at: 0 })
  })

  it('starts here when the tab kept nothing of this page, or nothing that can be read', () => {
    const here = stop('/c')
    for (const saved of [null, JSON.stringify(trail.stops), '{', '[1]', '{"a":1}'])
      expect(resumeTrail(saved, here)).toEqual(at(here))
  })
})

describe('followTrail', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('names the pages without the base a preview is served under, and keeps them apart from the board’s', () => {
    const kept = new Map<string, string>()
    vi.stubGlobal('window', {})
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    })
    const location = { pathname: '/p/3/4/settings', href: '/p/3/4/settings#look', state: { __TSR_key: 'k' } }
    followTrail({ basepath: '/p/3/4', history: { location, subscribe: () => () => {} } } as never)
    expect(currentTrail()?.stops[0]).toEqual({
      key: 'k',
      pathname: '/settings',
      href: '/p/3/4/settings#look',
      start: false,
    })
    expect([...kept.keys()]).toEqual(['trail/p/3/4'])
  })
})
