import { describe, expect, it } from 'vitest'

import { compareTags } from '#/components/Tag'
import { byName } from '#/lib/byName'

describe('byName', () => {
  it('counts the numbers in a name', () => {
    expect(['Area 10', 'Area 2', 'Area 1'].sort(byName)).toEqual(['Area 1', 'Area 2', 'Area 10'])
  })

  it('orders tags so, after the severities', () => {
    expect(['Area 10', 'Area 2', 'High'].sort(compareTags)).toEqual(['High', 'Area 2', 'Area 10'])
  })
})
