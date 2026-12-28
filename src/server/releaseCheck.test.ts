import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  CHECK_EVERY_MS,
  compareVersions,
  createReleaseCheck,
  FIRST_CHECK_MS,
  INSTALLED_VERSION,
  isOffered,
  parseFeed,
  readReleaseCheckConfig,
  RELEASES_FEED,
  releaseLink,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
  TICK_MS,
} from './releaseCheck'

// The release check of a board outside the desktop app. What stands in: the clock and the timers
// (vitest's fake ones, whose wall clock can jump without a timer firing, as it does through a sleep),
// and the feed: a fetch handed in for the rhythm, a real http server on 127.0.0.1 for the requests
// themselves. Never github.com.

const yml = (version: string) =>
  `version: ${version}\nfiles:\n  - url: agent-board-${version}-x86_64.AppImage\n    sha512: abc\n    size: 1\n` +
  `path: agent-board-${version}-x86_64.AppImage\nsha512: abc\nreleaseDate: '2030-06-10T10:00:00.000Z'\n`

const quiet = { log: () => {}, error: () => {} }
const on = { on: true, feed: 'http://feed.invalid/' }

describe('the version and the feed', () => {
  it('knows the installed version: the desktop app package.json the server was built with', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'desktop', 'app', 'package.json'), 'utf8'),
    ) as { version: string }
    expect(INSTALLED_VERSION).toBe(pkg.version)
    expect(createReleaseCheck({ config: on }).state().installed).toBe(pkg.version)
  })

  it('reads the repo’s latest release by default, or the folder AGENT_BOARD_UPDATE_FEED names', () => {
    expect(RELEASES_FEED).toBe('https://github.com/nervesscat/agent-board/releases/latest/download/')
    expect(readReleaseCheckConfig({}, 'production')).toEqual({ on: true, feed: RELEASES_FEED })
    for (const feed of ['http://127.0.0.1:8120', 'http://127.0.0.1:8120/'])
      expect(readReleaseCheckConfig({ AGENT_BOARD_UPDATE_FEED: feed }, 'production')).toEqual({
        on: true,
        feed: 'http://127.0.0.1:8120/',
      })
    expect(releaseLink('0.2.10')).toBe('https://github.com/nervesscat/agent-board/releases/tag/v0.2.10')
  })

  it('is off for a test or development board unless a feed is given, and off everywhere with the switch', () => {
    for (const boardEnv of ['test', 'development'] as const) {
      expect(readReleaseCheckConfig({}, boardEnv).on, boardEnv).toBe(false)
      expect(readReleaseCheckConfig({ AGENT_BOARD_UPDATE_FEED: 'http://127.0.0.1:1/' }, boardEnv).on).toBe(
        true,
      )
    }
    for (const value of ['off', 'OFF', ' off '])
      for (const boardEnv of ['production', 'test'] as const)
        expect(
          readReleaseCheckConfig(
            { AGENT_BOARD_UPDATE_CHECK: value, AGENT_BOARD_UPDATE_FEED: 'http://127.0.0.1:1/' },
            boardEnv,
          ).on,
        ).toBe(false)
  })

  it('offers a newer version by semver order, never an equal, older or pre-release one', () => {
    const table: [string, string, boolean][] = [
      ['0.2.10', '0.2.9', true],
      ['0.3.0', '0.2.9', true],
      ['1.0.0', '0.9.99', true],
      ['0.2.9', '0.2.9', false],
      ['0.2.8', '0.2.9', false],
      ['0.2.9', '0.2.10', false],
      ['0.3.0-beta.1', '0.2.9', false],
      ['v0.2.10', '0.2.9', true],
      ['not a version', '0.2.9', false],
    ]
    for (const [feed, installed, offered] of table)
      expect(isOffered(feed, installed), `${feed} over ${installed}`).toBe(offered)
    expect(compareVersions('0.3.0-beta.2', '0.3.0-beta.10')).toBeLessThan(0)
    expect(compareVersions('0.3.0-beta.1', '0.3.0')).toBeLessThan(0)
  })

  it('reads the version and the date of a release’s metadata, and refuses one with no version', () => {
    expect(parseFeed(yml('0.2.10'))).toEqual({ version: '0.2.10', date: '2030-06-10T10:00:00.000Z' })
    expect(parseFeed("version: '1.0.0'\n")).toEqual({ version: '1.0.0', date: null })
    expect(() => parseFeed('<html>not found</html>')).toThrow(/names no version/)
  })
})

describe('against a feed on 127.0.0.1', () => {
  const served = new Map<string, string>()
  const requested: string[] = []
  let hang = false
  let stall = false
  const held: http.ServerResponse[] = []
  const server = http.createServer((req, res) => {
    requested.push(req.url ?? '')
    if (hang) {
      held.push(res)
      return
    }
    if (stall) {
      // Headers and the first bytes of the body, then nothing more.
      res.writeHead(200, { 'content-type': 'text/yaml' })
      res.write('version: ')
      held.push(res)
      return
    }
    const body = served.get((req.url ?? '').slice(1))
    if (body === undefined) res.writeHead(404).end()
    else res.writeHead(200, { 'content-type': 'text/yaml' }).end(body)
  })
  let feed = ''
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    feed = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
  })
  afterAll(async () => {
    for (const res of held) res.destroy()
    await new Promise((resolve) => server.close(resolve))
  })
  afterEach(() => {
    served.clear()
    requested.length = 0
    hang = false
    stall = false
  })

  it('reads latest-linux.yml and reports the newer release with its date and page', async () => {
    served.set('latest-linux.yml', yml('0.2.10'))
    const check = createReleaseCheck({ installed: '0.2.9', config: { on: true, feed }, log: quiet })
    await check.check()
    expect(requested).toEqual(['/latest-linux.yml'])
    expect(check.state()).toMatchObject({
      status: 'available',
      installed: '0.2.9',
      newest: {
        version: '0.2.10',
        date: '2030-06-10T10:00:00.000Z',
        link: 'https://github.com/nervesscat/agent-board/releases/tag/v0.2.10',
      },
      error: null,
    })
    expect(check.state().checkedAt).not.toBeNull()
  })

  it('falls back to latest.yml when the feed has no latest-linux.yml', async () => {
    served.set('latest.yml', yml('0.2.9'))
    const check = createReleaseCheck({ installed: '0.2.9', config: { on: true, feed }, log: quiet })
    await check.check()
    expect(requested).toEqual(['/latest-linux.yml', '/latest.yml'])
    expect(check.state()).toMatchObject({ status: 'none', newest: null })
  })

  it('ends in the error state for a feed that answers 500, has no metadata, or sends something else', async () => {
    const check = createReleaseCheck({ installed: '0.2.9', config: { on: true, feed }, log: quiet })
    await check.check()
    expect(check.state()).toMatchObject({
      status: 'error',
      error: expect.stringMatching(/404 for latest\.yml/),
    })
    served.set('latest-linux.yml', 'not yaml at all')
    await check.check()
    expect(check.state()).toMatchObject({ status: 'error', error: expect.stringMatching(/names no version/) })
  })

  it('gives up on a feed that stops sending its body, within the same time limit', async () => {
    stall = true
    const check = createReleaseCheck({
      installed: '0.2.9',
      config: { on: true, feed },
      timeoutMs: 1000,
      log: quiet,
    })
    const first = check.check()
    // Ended by the time limit: a body still open five seconds later would be the bug.
    await Promise.race([first, new Promise((r) => setTimeout(r, 5000))])
    expect(check.state()).toMatchObject({
      status: 'error',
      error: expect.stringMatching(/did not answer within 1 s/),
    })
  })

  it('gives up on a feed that never answers, one request at a time', async () => {
    hang = true
    const check = createReleaseCheck({
      installed: '0.2.9',
      config: { on: true, feed },
      timeoutMs: 300,
      log: quiet,
    })
    const first = check.check()
    // A second ask while the first waits is the same check, not a second request.
    expect(check.check()).toBe(first)
    check.tick()
    await first
    expect(requested).toEqual(['/latest-linux.yml'])
    expect(check.state()).toMatchObject({
      status: 'error',
      error: expect.stringMatching(/did not answer within 0.3 s/),
    })
  })
})

describe('the rhythm', () => {
  let asked: string[]
  let answer: () => Response
  const fetchFeed = async (url: string) => {
    asked.push(url)
    return answer()
  }
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2030-06-15T12:00:00.000Z') })
    asked = []
    answer = () => new Response(yml('0.2.10'))
  })
  afterEach(() => vi.useRealTimers())

  const make = (over: Partial<Parameters<typeof createReleaseCheck>[0]> = {}) =>
    createReleaseCheck({ installed: '0.2.9', config: on, fetch: fetchFeed, log: quiet, ...over })

  it('checks once, shortly after the start, without holding the start up', async () => {
    const check = make()
    check.start()
    expect(asked).toEqual([])
    expect(check.state().status).toBe('idle')
    expect(FIRST_CHECK_MS).toBeLessThanOrEqual(60_000)
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS - 1)
    expect(asked).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(asked).toEqual(['http://feed.invalid/latest-linux.yml'])
    expect(check.state().status).toBe('available')
    check.stop()
  })

  it('is due by the wall clock: six hours of it with no timer of six hours, as after a sleep', async () => {
    const check = make()
    check.start()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS)
    expect(asked).toHaveLength(1)
    // Awake for a few ticks: nothing due.
    await vi.advanceTimersByTimeAsync(5 * TICK_MS)
    expect(asked).toHaveLength(1)
    // Asleep for five hours (the wall clock moves, no timer fires), then a tick: not due yet.
    vi.setSystemTime(Date.now() + 5 * 60 * 60_000)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(asked).toHaveLength(1)
    // Past six hours since the last answer: the next tick checks.
    vi.setSystemTime(Date.now() + 60 * 60_000)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(asked).toHaveLength(2)
    expect(CHECK_EVERY_MS).toBe(6 * 60 * 60_000)
    check.stop()
  })

  it('tries a failed check again after minutes, waiting longer each time up to an hour, and a success goes back to six hours', async () => {
    answer = () => new Response('', { status: 503 })
    const check = make()
    check.start()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS)
    expect(asked).toHaveLength(1)
    expect(check.state().status).toBe('error')
    /** The time, from now, until the next request. */
    const nextAfter = async () => {
      const before = asked.length
      for (let waited = TICK_MS; waited <= 2 * RETRY_MAX_MS; waited += TICK_MS) {
        await vi.advanceTimersByTimeAsync(TICK_MS)
        if (asked.length > before) return waited
      }
      throw new Error('no retry')
    }
    const waits = [await nextAfter(), await nextAfter(), await nextAfter()]
    expect(waits[0]).toBeGreaterThanOrEqual(60_000)
    expect(waits[0]).toBeLessThanOrEqual(5 * 60_000)
    expect(waits[1]).toBeGreaterThan(waits[0]!)
    expect(waits[2]).toBeGreaterThan(waits[1]!)
    expect(RETRY_FIRST_MS).toBe(waits[0])
    // Capped: after many failures the wait stays at about an hour.
    for (let i = 0; i < 6; i++) await nextAfter()
    expect(await nextAfter()).toBeLessThanOrEqual(RETRY_MAX_MS + TICK_MS)
    // The feed is back: one success, then nothing until six hours later.
    answer = () => new Response(yml('0.2.10'))
    await nextAfter()
    expect(check.state().status).toBe('available')
    const after = asked.length
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS - TICK_MS)
    expect(asked).toHaveLength(after)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(asked).toHaveLength(after + 1)
    check.stop()
  })

  it('keeps the release it found through a check that fails', async () => {
    const check = make()
    await check.check()
    answer = () => {
      throw new Error('getaddrinfo ENOTFOUND github.com')
    }
    await check.check()
    expect(check.state()).toMatchObject({ status: 'error', newest: { version: '0.2.10' } })
  })

  it('compares with the version installed now: a rise drops the release it reaches, and the next tick checks', async () => {
    let installed = '0.2.9'
    answer = () => new Response(yml('0.3.0'))
    const check = make({ installed: () => installed })
    check.start()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS)
    expect(check.state()).toMatchObject({
      installed: '0.2.9',
      status: 'available',
      newest: { version: '0.3.0' },
    })
    // A rise short of the release found: still offered.
    installed = '0.2.10'
    expect(check.state()).toMatchObject({
      installed: '0.2.10',
      status: 'available',
      newest: { version: '0.3.0' },
    })
    // The release found is now the one installed: no longer offered, at once.
    installed = '0.3.0'
    expect(check.state()).toMatchObject({ installed: '0.3.0', status: 'none', newest: null })
    // And the next tick asks the feed again, not six hours later.
    const before = asked.length
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(asked).toHaveLength(before + 1)
    expect(check.state()).toMatchObject({ installed: '0.3.0', status: 'none', newest: null })
    await vi.advanceTimersByTimeAsync(5 * TICK_MS)
    expect(asked).toHaveLength(before + 1)
    check.stop()
  })

  it('a rise in the version installed checks at the next tick through a retry’s wait, and the wait holds if that check fails too', async () => {
    let installed = '0.2.9'
    answer = () => new Response(yml('0.3.0'))
    const check = make({ installed: () => installed })
    check.start()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS)
    expect(check.state()).toMatchObject({ status: 'available', newest: { version: '0.3.0' } })
    // The feed goes down for hours: the retries wait up to an hour each.
    answer = () => new Response('', { status: 503 })
    for (let i = 0; i < 8; i++) {
      vi.setSystemTime(Date.now() + 7 * 60 * 60_000)
      await vi.advanceTimersByTimeAsync(TICK_MS)
    }
    expect(check.state().status).toBe('error')
    // Just after a failure, a reload raises the version installed: the next tick asks, not an hour later.
    let before = asked.length
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(asked).toHaveLength(before)
    installed = '0.3.0'
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(asked).toHaveLength(before + 1)
    // That check fails too: the retry's wait applies again, for the version now installed.
    expect(check.state()).toMatchObject({ installed: '0.3.0', status: 'error' })
    before = asked.length
    await vi.advanceTimersByTimeAsync(30 * TICK_MS)
    expect(asked).toHaveLength(before)
    await vi.advanceTimersByTimeAsync(RETRY_MAX_MS)
    expect(asked).toHaveLength(before + 1)
    // The feed is back: one success for the version now installed, then six hours.
    answer = () => new Response(yml('0.3.0'))
    await vi.advanceTimersByTimeAsync(RETRY_MAX_MS + TICK_MS)
    expect(check.state()).toMatchObject({ installed: '0.3.0', status: 'none', newest: null })
    before = asked.length
    await vi.advanceTimersByTimeAsync(5 * TICK_MS)
    expect(asked).toHaveLength(before)
    check.stop()
  })

  it('with the switch off asks nothing for a whole day, and Check now asks nothing either', async () => {
    const check = make({ config: readReleaseCheckConfig({ AGENT_BOARD_UPDATE_CHECK: 'off' }, 'production') })
    check.start()
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    await check.check()
    expect(asked).toEqual([])
    expect(check.state().status).toBe('off')
    expect(check.on()).toBe(false)
  })

  it('a test-mode board asks nothing by default', async () => {
    const check = make({ config: readReleaseCheckConfig({}, 'test') })
    check.start()
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    expect(asked).toEqual([])
  })

  it('inside the desktop app asks nothing, ever: it waits to know, then stops', async () => {
    let greeted: (inside: boolean) => void = () => {}
    const knowing = new Promise<boolean>((resolve) => (greeted = resolve))
    const check = make({ insideDesktop: () => knowing })
    check.start()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS)
    // Still waiting for the app's hello: no request yet.
    expect(asked).toEqual([])
    greeted(true)
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    await check.check()
    expect(asked).toEqual([])
    expect(check.on()).toBe(false)
  })
})
