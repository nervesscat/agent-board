import { describe, expect, it } from 'vitest'

import { limit } from './bounded'

describe('limit', () => {
  it('runs at most that many at once, in the order they came, and gives each its own answer', async () => {
    const run = limit(2)
    let now = 0
    let most = 0
    const started: number[] = []
    const work = (n: number) =>
      run(async () => {
        started.push(n)
        most = Math.max(most, ++now)
        await new Promise((resolve) => setTimeout(resolve, 5))
        now--
        return n * 10
      })
    expect(await Promise.all([1, 2, 3, 4, 5].map(work))).toEqual([10, 20, 30, 40, 50])
    expect(most).toBe(2)
    expect(started).toEqual([1, 2, 3, 4, 5])
  })

  it('gives the place of one that failed to the next', async () => {
    const run = limit(1)
    const failed = run(() => Promise.reject(new Error('no')))
    const next = run(() => Promise.resolve('yes'))
    await expect(failed).rejects.toThrow('no')
    expect(await next).toBe('yes')
    expect(await run(() => Promise.resolve('again'))).toBe('again')
  })
})
