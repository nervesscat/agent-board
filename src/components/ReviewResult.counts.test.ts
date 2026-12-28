import { describe, expect, it } from 'vitest'

import { reviewCounts } from './ReviewResult'

describe('review result counts', () => {
  it('shows reproduced and traced, and falls back to confirmed and plausible on old rows', () => {
    expect(reviewCounts({ reproduced: 2, traced: 1, unverified: 3 })).toEqual({
      reproduced: 2,
      traced: 1,
      unverified: 3,
    })
    expect(reviewCounts({ confirmed: 4, plausible: 5, unverified: 6 })).toEqual({
      reproduced: 4,
      traced: 5,
      unverified: 6,
    })
    expect(reviewCounts({})).toEqual({ reproduced: 0, traced: 0, unverified: 0 })
  })
})
