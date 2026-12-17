import { describe, expect, it } from 'vitest'

import { parseTestBaseArgs } from './test-base.mjs'

describe('test:base arguments', () => {
  it('takes the commit, the test file and extra vitest arguments', () => {
    expect(parseTestBaseArgs(['abc1234', 'src/server/alerts/alerts.test.ts'])).toEqual({
      sha: 'abc1234',
      test: 'src/server/alerts/alerts.test.ts',
      extra: [],
    })
    expect(parseTestBaseArgs(['abc1234', 'src/a.test.ts', '-t', 'the name'])).toEqual({
      sha: 'abc1234',
      test: 'src/a.test.ts',
      extra: ['-t', 'the name'],
    })
  })

  it('refuses a missing commit or test file', () => {
    expect(() => parseTestBaseArgs([])).toThrow(/usage: pnpm test:base <sha> <test>/)
    expect(() => parseTestBaseArgs(['abc1234'])).toThrow(/usage: pnpm test:base <sha> <test>/)
  })
})
