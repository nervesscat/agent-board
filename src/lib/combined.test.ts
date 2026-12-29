import { describe, expect, it } from 'vitest'

import type { Combined } from './api'
import { headOf, isCombined, itemsOf, withItems } from './combined'

const several: Combined<{ id: number }> = {
  items: [{ id: 1 }],
  projects: [{ id: 3, name: 'A' }],
  leftOut: [{ id: 7, name: 'B' }],
  errors: [],
}

describe('the answers of one project and of several', () => {
  it('says which address is of several', () => {
    expect(['all', '3,7'].map(isCombined)).toEqual([true, true])
    expect(['3', '3,3', '0', 'abc', ''].map(isCombined)).toEqual([false, false, false, false, false])
  })

  it('reads the rows and the head of either', () => {
    expect(itemsOf([{ id: 1 }])).toEqual([{ id: 1 }])
    expect(itemsOf(several)).toEqual([{ id: 1 }])
    expect(headOf([{ id: 1 }])).toBeUndefined()
    expect(headOf(undefined)).toBeUndefined()
    expect(headOf(several)?.leftOut).toEqual([{ id: 7, name: 'B' }])
  })

  it('changes the rows and keeps the head', () => {
    const more = (rows: { id: number }[]) => [...rows, { id: 2 }]
    expect(withItems([{ id: 1 }], more)).toEqual([{ id: 1 }, { id: 2 }])
    expect(withItems(several, more)).toEqual({ ...several, items: [{ id: 1 }, { id: 2 }] })
    expect(withItems(undefined as typeof several | undefined, more)).toBeUndefined()
  })
})
