import { describe, expect, it } from 'vitest'

import {
  type Scope,
  existingScope,
  formatScope,
  inScope,
  onlyProject,
  parseScope,
  projectsIn,
  scopeOf,
  toggleProject,
} from './scope'

const all: Scope = { kind: 'all' }
const some = (...ids: number[]): Scope => ({ kind: 'some', ids })
const rows = (...ids: number[]) => ids.map((id) => ({ id }))

describe('parseScope', () => {
  it.each([
    ['all', all],
    ['12', some(12)],
    [12, some(12)],
    ['3,7', some(3, 7)],
    ['7,3', some(3, 7)],
    ['3,3', some(3)],
    ['7,3,7,3', some(3, 7)],
    ['10,9', some(9, 10)],
    ['3%2C7', some(3, 7)],
    ['3%2c7', some(3, 7)],
    ['003', some(3)],
  ])('reads %j', (text, scope) => {
    expect(parseScope(text)).toEqual(scope)
  })

  it.each([
    [''],
    [','],
    ['3,'],
    [',3'],
    ['3,,7'],
    ['0'],
    [0],
    ['0,3'],
    ['-3'],
    [-3],
    ['3,-7'],
    ['3.5'],
    [3.5],
    ['1e3'],
    ['0x10'],
    ['abc'],
    ['3,x'],
    ['all,3'],
    ['3,all'],
    ['ALL'],
    [' 3'],
    ['3, 7'],
    ['%2C'],
    ['99999999999999999999'],
    [Number.NaN],
    [Number.POSITIVE_INFINITY],
    [null],
    [undefined],
    [{}],
    [['3']],
    [true],
  ])('names nothing with %j', (text) => {
    expect(parseScope(text)).toBeNull()
  })

  it('reads a very long list, each project once', () => {
    const ids = Array.from({ length: 50_000 }, (_, i) => (i % 25_000) + 1)
    const scope = parseScope(ids.join(','))
    expect(scope).toEqual(some(...Array.from({ length: 25_000 }, (_, i) => i + 1)))
  })
})

describe('formatScope', () => {
  it('writes the one form that parseScope reads back', () => {
    expect(formatScope(all)).toBe('all')
    expect(formatScope(some(12))).toBe('12')
    for (const text of ['all', '12', '3,7', '1,2,30']) expect(formatScope(parseScope(text)!)).toBe(text)
    expect(formatScope(parseScope('7,3,7')!)).toBe('3,7')
  })
})

describe('what a scope holds', () => {
  it('knows its projects', () => {
    expect(inScope(all, 5)).toBe(true)
    expect(inScope(some(3, 7), 7)).toBe(true)
    expect(inScope(some(3, 7), 5)).toBe(false)
    expect(inScope(null, 5)).toBe(false)
  })

  it('says which project it is only when it is one', () => {
    expect(onlyProject(some(3))).toBe(3)
    expect(onlyProject(some(3, 7))).toBeUndefined()
    expect(onlyProject(all)).toBeUndefined()
    expect(onlyProject(null)).toBeUndefined()
  })

  it('picks rows in the order they came', () => {
    expect(projectsIn(some(3, 7), rows(7, 5, 3))).toEqual(rows(7, 3))
    expect(projectsIn(all, rows(7, 5))).toEqual(rows(7, 5))
    expect(projectsIn(null, rows(7, 5))).toEqual([])
  })

  it('makes no scope of no project', () => {
    expect(scopeOf([])).toBeNull()
    expect(scopeOf([7, 3, 7])).toEqual(some(3, 7))
  })
})

describe('existingScope', () => {
  it('drops the projects that are gone, and is nothing when none is left', () => {
    expect(existingScope(some(3, 7, 9), rows(3, 9))).toEqual(some(3, 9))
    expect(existingScope(some(3, 7), rows(3))).toEqual(some(3))
    expect(existingScope(some(7), rows(3))).toBeNull()
    expect(existingScope(null, rows(3))).toBeNull()
  })

  it('keeps all as all, and a list of every project as the list', () => {
    expect(existingScope(all, [])).toEqual(all)
    expect(existingScope(some(3, 7), rows(3, 7))).toEqual(some(3, 7))
  })
})

describe('toggleProject', () => {
  const board = rows(3, 5, 7)

  it('ticks and unticks one', () => {
    expect(toggleProject(some(3), 7, board)).toEqual(some(3, 7))
    expect(toggleProject(some(7), 3, board)).toEqual(some(3, 7))
    expect(toggleProject(some(3, 7), 3, board)).toEqual(some(7))
  })

  it('has every box ticked with all picked: unticking one leaves the rest', () => {
    expect(toggleProject(all, 5, board)).toEqual(some(3, 7))
  })

  it('is all once every project is ticked', () => {
    expect(toggleProject(some(3, 7), 5, board)).toEqual(all)
  })

  it('never unticks the last one', () => {
    expect(toggleProject(some(3), 3, board)).toEqual(some(3))
    expect(toggleProject(all, 3, rows(3))).toEqual(all)
    // The other project picked is gone: 3 is the last one there is.
    expect(toggleProject(some(3, 99), 3, board)).toEqual(some(3, 99))
  })

  it('starts from nothing picked, and from a scope whose projects are gone', () => {
    expect(toggleProject(null, 5, board)).toEqual(some(5))
    expect(toggleProject(some(99), 5, board)).toEqual(some(5))
    expect(toggleProject(null, 3, rows(3))).toEqual(some(3))
  })

  it('changes nothing for a project that is not there', () => {
    expect(toggleProject(some(3), 99, board)).toEqual(some(3))
    expect(toggleProject(null, 99, board)).toBeNull()
  })
})
