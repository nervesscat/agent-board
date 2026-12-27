import fs from 'node:fs'

import { describe, expect, it, vi } from 'vitest'

import { nextTurn, slices } from './turns'

/** Holds the thread, as a long read of the database does. */
function hold(ms: number) {
  const until = performance.now() + ms
  while (performance.now() < until);
}

/** Runs `work` where a request's handler runs: in the callback of a read that finished. */
const fromRead = <T>(work: () => Promise<T>) =>
  new Promise<T>((resolve, reject) => {
    fs.readFile(import.meta.filename, () => work().then(resolve, reject))
  })

describe('a turn of the event loop', () => {
  it('serves what waits before it goes on, from the first turn a request gives away', async () => {
    const served = await fromRead(async () => {
      let timers = 0
      setTimeout(() => timers++, 1)
      hold(5)
      await nextTurn()
      return timers
    })
    expect(served).toBe(1)
  })

  it('is given away by a sliced job at its first pause, once the slice has run', async () => {
    // The clock is the test's own: a busy machine never makes a short slice a long one.
    let clock = 0
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    try {
      const [early, late] = await fromRead(async () => {
        let turned = false
        const pause = slices(20)
        // Set for the turn after this one: it runs before a pause that gives the turn away ends.
        setImmediate(() => setImmediate(() => (turned = true)))
        clock += 5
        await pause()
        const before = turned
        clock += 20
        await pause()
        return [before, turned]
      })
      expect([early, late]).toEqual([false, true])
    } finally {
      now.mockRestore()
    }
  })
})
