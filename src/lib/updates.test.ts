import { describe, expect, it } from 'vitest'

import { RELEASES_PAGE } from './updates'

describe('RELEASES_PAGE', () => {
  it('is the releases list, which shows pre-releases too, not /latest (the newest stable release)', () => {
    expect(RELEASES_PAGE).toBe('https://github.com/nervesscat/agent-board/releases')
    expect(RELEASES_PAGE).not.toMatch(/\/latest$/)
  })
})
