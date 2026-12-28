import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  boardAnswers,
  isGatewayAnswer,
  LIVENESS_FAILURES,
  LIVENESS_INTERVAL_MS,
  LIVENESS_RECHECK_MS,
  watchLiveness,
} from './app/liveness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

/**
 * A board whose answers the test decides: `answers` gets the number of the call, from 1.
 * @param {(call: number) => boolean} answers
 */
function board(answers = () => true) {
  let calls = 0
  return {
    calls: () => calls,
    check: async () => {
      calls++
      return answers(calls)
    },
  }
}

/** A report of the board going away, counting the reports. */
function loss() {
  let times = 0
  return { times: () => times, onLost: () => void times++ }
}

/** What the checks after a first failed one take, until the board counts as gone. */
const RECHECKS_MS = LIVENESS_RECHECK_MS * (LIVENESS_FAILURES - 1)

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('watchLiveness', () => {
  it('checks the board every interval while it answers, and reports nothing', async () => {
    const clock = vi.getTimerCount()
    const health = board()
    const lost = loss()
    const watch = watchLiveness({ check: health.check, onLost: lost.onLost })
    watch.start()
    // Not at once: the board was just loaded, and a check is not a heartbeat.
    expect(health.calls()).toBe(0)
    expect(vi.getTimerCount()).toBe(clock + 1)

    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS - 1)
    expect(health.calls()).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(health.calls()).toBe(1)
    expect(vi.getTimerCount()).toBe(clock + 1)

    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS * 3)
    expect(health.calls()).toBe(4)
    expect(lost.times()).toBe(0)
  })

  it('reports a board that goes away once, and checks no more', async () => {
    // Answers the first two checks, then not.
    const health = board((call) => call <= 2)
    const lost = loss()
    const watch = watchLiveness({ check: health.check, onLost: lost.onLost })
    watch.start()

    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS * 2)
    expect(health.calls()).toBe(2)
    expect(lost.times()).toBe(0)

    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS + RECHECKS_MS)
    expect(health.calls()).toBe(5)
    expect(lost.times()).toBe(1)

    // The retry is the caller's from here: no further check and no second report.
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS * 10)
    expect(health.calls()).toBe(5)
    expect(lost.times()).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('leaves the page alone when one check fails, and goes back to the slow pace once one answers', async () => {
    const health = board((call) => call !== 1)
    const lost = loss()
    const watch = watchLiveness({ check: health.check, onLost: lost.onLost })
    watch.start()
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS)
    expect(health.calls()).toBe(1)
    expect(lost.times()).toBe(0)

    // Asked again soon, not an interval later.
    await vi.advanceTimersByTimeAsync(LIVENESS_RECHECK_MS)
    expect(health.calls()).toBe(2)
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS - 1)
    expect(health.calls()).toBe(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(health.calls()).toBe(3)
    expect(lost.times()).toBe(0)
  })

  it('reports the board only on the third failed check in a row, within seconds of the first', async () => {
    const health = board(() => false)
    const lost = loss()
    const watch = watchLiveness({ check: health.check, onLost: lost.onLost })
    watch.start()
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS + LIVENESS_RECHECK_MS)
    expect(health.calls()).toBe(2)
    expect(lost.times()).toBe(0)
    await vi.advanceTimersByTimeAsync(LIVENESS_RECHECK_MS)
    expect(health.calls()).toBe(3)
    expect(lost.times()).toBe(1)
  })

  it('counts failed checks in a row: an answer in between starts the count over', async () => {
    // Two failures, an answer, two failures, an answer, then nothing.
    const health = board((call) => call === 3 || call === 6)
    const lost = loss()
    const watch = watchLiveness({ check: health.check, onLost: lost.onLost })
    watch.start()
    await vi.advanceTimersByTimeAsync((LIVENESS_INTERVAL_MS + RECHECKS_MS) * 2)
    expect(health.calls()).toBe(6)
    expect(lost.times()).toBe(0)
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS + RECHECKS_MS)
    expect(health.calls()).toBe(9)
    expect(lost.times()).toBe(1)
  })

  it('counts a check that throws as a failed one', async () => {
    const lost = loss()
    const check = async () => {
      throw new Error('no answer')
    }
    const watch = watchLiveness({ check, onLost: lost.onLost })
    watch.start()
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS)
    expect(lost.times()).toBe(0)
    await vi.advanceTimersByTimeAsync(RECHECKS_MS)
    expect(lost.times()).toBe(1)
  })

  it('checks no more when it is stopped before a failed check is asked again, and starts the count over', async () => {
    const health = board(() => false)
    const lost = loss()
    const watch = watchLiveness({ check: health.check, onLost: lost.onLost })
    watch.start()
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS + LIVENESS_RECHECK_MS)
    expect(health.calls()).toBe(2)
    watch.stop()
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS * 5)
    expect(health.calls()).toBe(2)
    expect(lost.times()).toBe(0)

    // The two failures before belong to the watch that was stopped.
    watch.start()
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS)
    expect(health.calls()).toBe(3)
    expect(lost.times()).toBe(0)
    await vi.advanceTimersByTimeAsync(RECHECKS_MS)
    expect(lost.times()).toBe(1)
  })

  it('asks once at a time: the next check waits for the answer to the one before', async () => {
    let calls = 0
    /** @type {((answers: boolean) => void)[]} */
    const waiting = []
    /** @type {() => Promise<boolean>} */
    const check = () =>
      new Promise((resolve) => {
        calls++
        waiting.push(resolve)
      })
    const lost = loss()
    const watch = watchLiveness({ check, onLost: lost.onLost, failures: 1 })
    watch.start()

    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS)
    expect(calls).toBe(1)
    // A board slow to answer is not asked again while its answer is out.
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS * 3)
    expect(calls).toBe(1)

    waiting.shift()?.(true)
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS)
    expect(calls).toBe(2)
    waiting.shift()?.(false)
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS * 3)
    expect(lost.times()).toBe(1)
    expect(calls).toBe(2)
  })

  it('checks nothing after stop, and reports nothing', async () => {
    const health = board()
    const lost = loss()
    const watch = watchLiveness({ check: health.check, onLost: lost.onLost })
    watch.start()
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS)
    expect(health.calls()).toBe(1)

    // The board's page left the window: the check waiting for its turn is dropped.
    watch.stop()
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS * 5)
    expect(health.calls()).toBe(1)
    expect(lost.times()).toBe(0)
  })

  it('drops a check in flight when it is stopped, and checks again when started', async () => {
    let calls = 0
    /** @type {((answers: boolean) => void)[]} */
    const waiting = []
    /** @type {() => Promise<boolean>} */
    const check = () =>
      new Promise((resolve) => {
        calls++
        waiting.push(resolve)
      })
    const lost = loss()
    const watch = watchLiveness({ check, onLost: lost.onLost, failures: 1 })
    watch.start()
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS)
    expect(calls).toBe(1)

    // Stopped while the check is out: its answer, a lost board here, belongs to no watch.
    watch.stop()
    waiting.shift()?.(false)
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS * 5)
    expect(lost.times()).toBe(0)

    // Started again, as a freshly loaded board does: the next check is an interval away.
    watch.start()
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS)
    expect(calls).toBe(2)
    waiting.shift()?.(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(lost.times()).toBe(1)
  })

  it('has one check timer at a time, however often it is started', async () => {
    const health = board()
    const lost = loss()
    const clock = vi.getTimerCount()
    const watch = watchLiveness({ check: health.check, onLost: lost.onLost })
    watch.start()
    watch.start()
    watch.start()
    expect(vi.getTimerCount()).toBe(clock + 1)
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS)
    expect(health.calls()).toBe(1)
  })
})

/**
 * A server that answers /api/health with `status`, on a port of its own; `url` is its address. Closed after
 * the test by the returned `close`.
 * @param {number} status
 */
async function answering(status) {
  const server = http.createServer((_req, res) => {
    res.writeHead(status)
    res.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)))
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address())
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => server.close(resolve)) }
}

describe('whether the board at an address answers', () => {
  // Real timers: the answer comes from a real server, and AbortSignal.timeout is native.
  beforeEach(() => {
    vi.useRealTimers()
  })

  it('counts the board own answers, sign-in and setup included, and not a gateway that cannot reach it', async () => {
    /** @type {Record<number, boolean>} */
    const answers = {}
    for (const status of [200, 401, 409, 502, 503, 504]) {
      const server = await answering(status)
      try {
        answers[status] = await boardAnswers(server.url, 4000)
      } finally {
        await server.close()
      }
    }
    // A proxy in front of a stopped board answers 502 (or 503, 504): the board is not there.
    expect(answers).toEqual({ 200: true, 401: true, 409: true, 502: false, 503: false, 504: false })
  })

  it('says no when nothing listens at the address', async () => {
    const server = await answering(200)
    await server.close()
    expect(await boardAnswers(server.url, 4000)).toBe(false)
  })

  it('takes a gateway status as the board not being there, for a page as for a check', () => {
    expect([200, 401, 409, 404].map(isGatewayAnswer)).toEqual([false, false, false, false])
    expect([502, 503, 504].map(isGatewayAnswer)).toEqual([true, true, true])
  })

  it('shows the unreachable page when the board page itself loads with a gateway status', () => {
    // main.mjs starts Electron when it loads, so its wiring is read from the source, as strings.test.mjs does.
    const source = fs.readFileSync(path.join(here, 'app', 'main.mjs'), 'utf8')
    const start = source.indexOf("win.webContents.on('did-navigate'")
    expect(start).toBeGreaterThan(-1)
    const handler = source.slice(start, source.indexOf('\n  })', start))
    expect(handler).toMatch(/isGatewayAnswer\(httpResponseCode\)/)
    expect(handler).toMatch(/showUnreachable\(\)/)
  })
})
