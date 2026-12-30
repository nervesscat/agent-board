import { describe, expect, it } from 'vitest'

import { reviewChecks } from './reviewChecks'

const good = (checks: Record<string, string>) => reviewChecks(checks).map((c) => [c.name, c.good])

describe('the checks of a review', () => {
  it('are all good on a clean review, whose answer about the base branch is no', () => {
    expect(good({ reliable: 'YES', works: 'YES', base_issue: 'NO' })).toEqual([
      ['reliable', true],
      ['works', true],
      ['base_issue', true],
    ])
  })

  it('are bad for the answers that need a person, an issue with the base among them', () => {
    expect(good({ reliable: 'NO', works: 'NO', base_issue: 'YES' })).toEqual([
      ['reliable', false],
      ['works', false],
      ['base_issue', false],
    ])
  })

  it('read other words agents use for their own checks, and judge none they do not know', () => {
    expect(good({ typecheck: 'pass', unit: 'Failed', e2e: 'not run', lint: '' })).toEqual([
      ['typecheck', true],
      ['unit', false],
      ['e2e', null],
      ['lint', null],
    ])
    expect(reviewChecks({ typecheck: 'pass' })[0]!.label).toBeUndefined()
    // A check named like something every object has is only a name.
    expect(reviewChecks({ constructor: 'YES' })[0]!.label).toBeUndefined()
  })
})
