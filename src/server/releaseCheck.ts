import appPackage from '../../desktop/app/package.json'
import type { BoardEnv } from './config'

/**
 * The release check of a board that does not run inside the desktop app (a board on a server under
 * systemd, `pnpm start` from a checkout, the built `.output` started by hand): it reads the release feed
 * the desktop app's updater reads (the repo's GitHub Releases, `latest-linux.yml`), and knows its own
 * version from the desktop app's package.json, bundled into the server build. It only checks and tells:
 * GET /api/updates carries what it found (updates.ts), and the `board-update-available` alert puts it
 * in every project's bell (alerts/setup.ts). It never downloads or installs anything.
 *
 * The rhythm survives sleep: a short tick compares the wall clock with the last check that answered, so
 * a laptop that slept through the six hours checks at the next tick after it wakes, where a six-hour
 * timer (which runs on the monotonic clock) would wait six more hours of being awake. A check that
 * fails is tried again after RETRY_FIRST_MS, then after twice as long each time, up to RETRY_MAX_MS.
 *
 * On by default in production. A test or development board (the e2e suite, CI, previews, `pnpm dev`, the
 * benchmark) checks only when AGENT_BOARD_UPDATE_FEED gives it a feed, so none of them asks GitHub.
 * AGENT_BOARD_UPDATE_CHECK=off turns it off everywhere. Inside the desktop app the app's own updater is
 * the source, and this never fetches: each check waits until the server knows whether the app is there.
 */

/** The version this board was built as: the release's, desktop/app/package.json. */
export const INSTALLED_VERSION: string = appPackage.version

/** Where the releases are: the latest one's metadata files are under this folder. */
export const RELEASES_FEED = 'https://github.com/nervesscat/agent-board/releases/latest/download/'
/** The page of one release, the link the alert and Settings give. */
export const releaseLink = (version: string) =>
  `https://github.com/nervesscat/agent-board/releases/tag/v${encodeURIComponent(version)}`
/** The metadata file read first, then the Windows one when a feed has only that. */
export const FEED_FILES = ['latest-linux.yml', 'latest.yml'] as const

/** How long after the server starts the first check runs. */
export const FIRST_CHECK_MS = 30_000
/** How often the wall clock is compared with the last check. */
export const TICK_MS = 60_000
/** How long after a check that answered the next one is due, in wall-clock time. */
export const CHECK_EVERY_MS = 6 * 60 * 60_000
/** The wait after the first failed check; it doubles with each further failure, up to RETRY_MAX_MS. */
export const RETRY_FIRST_MS = 2 * 60_000
export const RETRY_MAX_MS = 60 * 60_000
/** How long one request to the feed may take. */
export const FEED_TIMEOUT_MS = 20_000

export interface ReleaseCheckConfig {
  on: boolean
  /** The feed folder, ending in a slash. */
  feed: string
}

/** Whether the check runs, and against which feed, from the environment. */
export function readReleaseCheckConfig(env: Record<string, string | undefined>, boardEnv: BoardEnv) {
  const given = env.AGENT_BOARD_UPDATE_FEED?.trim()
  const feed = given ? (given.endsWith('/') ? given : `${given}/`) : RELEASES_FEED
  const off = env.AGENT_BOARD_UPDATE_CHECK?.trim().toLowerCase() === 'off'
  return { on: !off && (boardEnv === 'production' || Boolean(given)), feed } satisfies ReleaseCheckConfig
}

interface Version {
  core: [number, number, number]
  pre: string[]
}

function parseVersion(v: string): Version | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim())
  if (!m) return null
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] }
}

/** Semver order of two versions (negative, zero, positive), or null when one is not a version. */
export function compareVersions(a: string, b: string): number | null {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return null
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! - y.core[i]!
  // A pre-release comes before its release.
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i]
    const q = y.pre[i]
    if (p === undefined) return -1
    if (q === undefined) return 1
    if (p === q) continue
    const pn = /^\d+$/.test(p)
    const qn = /^\d+$/.test(q)
    if (pn && qn) return Number(p) - Number(q)
    if (pn !== qn) return pn ? -1 : 1
    return p < q ? -1 : 1
  }
  return 0
}

export const isPrerelease = (v: string) => (parseVersion(v)?.pre.length ?? 0) > 0

/** Whether `feed` is a release to offer over `installed`: newer, and not a pre-release. */
export function isOffered(feed: string, installed: string): boolean {
  const order = compareVersions(feed, installed)
  return order !== null && order > 0 && !isPrerelease(feed)
}

/** A top-level `key: value` of a metadata file, without its quotes. */
function field(yml: string, key: string): string | null {
  const m = new RegExp(`^${key}:[ \\t]*(.*?)[ \\t]*$`, 'm').exec(yml)
  if (!m?.[1]) return null
  return m[1].replace(/^(['"])(.*)\1$/, '$2').trim() || null
}

/** The version and date a release's metadata (latest-linux.yml) names; throws for one that names none. */
export function parseFeed(yml: string): { version: string; date: string | null } {
  const version = field(yml, 'version')
  if (!version || !parseVersion(version)) throw new Error('the release metadata names no version')
  return { version, date: field(yml, 'releaseDate') }
}

export type ReleaseCheckStatus = 'off' | 'idle' | 'checking' | 'none' | 'available' | 'error'

export interface ReleaseCheckState {
  status: ReleaseCheckStatus
  installed: string
  /**
   * The newer release last found, kept through a check that fails (the feed did not say otherwise);
   * null when none is newer, or none was found yet.
   */
  newest: { version: string; date: string | null; link: string } | null
  checkedAt: string | null
  error: string | null
}

type Fetch = (url: string, init: { signal: AbortSignal; redirect: 'follow' }) => Promise<Response>

export interface ReleaseCheckOptions {
  /**
   * The installed version, or how to read it now: a hot reload of a pull that bumped
   * desktop/app/package.json raises it while the check lives on.
   */
  installed?: string | (() => string)
  config: ReleaseCheckConfig
  fetch?: Fetch
  /** The wall clock. */
  now?: () => number
  timers?: {
    setTimeout: (fn: () => void, ms: number) => unknown
    clearTimeout: (t: never) => void
    setInterval: (fn: () => void, ms: number) => unknown
    clearInterval: (t: never) => void
  }
  /** Resolves true when the board runs inside the desktop app: then nothing is fetched, ever. */
  insideDesktop?: () => Promise<boolean>
  timeoutMs?: number
  log?: Pick<Console, 'log' | 'error'>
}

const unref = (t: unknown) => (t as { unref?: () => void } | null)?.unref?.()

export function createReleaseCheck({
  installed = INSTALLED_VERSION,
  config,
  fetch: fetchFeed = (url, init) => fetch(url, init),
  now = Date.now,
  timers = {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (t) => clearTimeout(t),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (t) => clearInterval(t),
  },
  insideDesktop = async () => false,
  timeoutMs = FEED_TIMEOUT_MS,
  log = console,
}: ReleaseCheckOptions) {
  const installedNow = typeof installed === 'function' ? installed : () => installed
  let state: ReleaseCheckState = {
    status: config.on ? 'idle' : 'off',
    installed: installedNow(),
    newest: null,
    checkedAt: null,
    error: null,
  }
  let running: Promise<void> | null = null
  /** When the last check that answered ended, by the wall clock. */
  let answeredAt: number | null = null
  /**
   * The installed version the last check that ended (answered or failed) compared with: another one since
   * makes the next tick check, a retry's wait included.
   */
  let askedFor: string | null = null
  /** The failures since then, and when the last one ended. */
  let failures = 0
  let failedAt = 0
  /** The app said hello: this board's updates are the app's. */
  let desktop = false
  let first: unknown = null
  let tick: unknown = null

  /** One file of the feed, its body included: the time limit covers the answer's headers and its body alike. */
  async function read(file: string): Promise<{ status: number; ok: boolean; text: string }> {
    const controller = new AbortController()
    const timer = timers.setTimeout(
      () => controller.abort(new Error(`the release feed did not answer within ${timeoutMs / 1000} s`)),
      timeoutMs,
    )
    try {
      const res = await fetchFeed(new URL(file, config.feed).href, {
        signal: controller.signal,
        redirect: 'follow',
      })
      return { status: res.status, ok: res.ok, text: await res.text() }
    } catch (err) {
      throw controller.signal.aborted ? controller.signal.reason : err
    } finally {
      timers.clearTimeout(timer as never)
    }
  }

  async function latest() {
    for (const file of FEED_FILES) {
      const res = await read(file)
      if (res.status === 404 && file !== FEED_FILES[FEED_FILES.length - 1]) continue
      if (!res.ok) throw new Error(`the release feed answered ${res.status} for ${file}`)
      return parseFeed(res.text)
    }
    throw new Error('the release feed has no metadata')
  }

  async function run() {
    const before = state
    state = { ...state, status: 'checking', error: null }
    if (await insideDesktop()) {
      desktop = true
      state = before
      stop()
      return
    }
    try {
      const found = await latest()
      const installed = installedNow()
      const offered = isOffered(found.version, installed)
      log.log(
        `updates: ${found.version} is the newest release${offered ? '' : ' (not offered)'}, ${installed} installed`,
      )
      answeredAt = now()
      askedFor = installed
      failures = 0
      state = {
        ...state,
        installed,
        status: offered ? 'available' : 'none',
        newest: offered ? { ...found, link: releaseLink(found.version) } : null,
        checkedAt: new Date(answeredAt).toISOString(),
        error: null,
      }
    } catch (err) {
      failedAt = now()
      askedFor = installedNow()
      failures++
      const error = (err instanceof Error ? err.message : String(err)).split('\n')[0]!
      log.error(`updates: the release check failed: ${error}`)
      state = { ...state, status: 'error', error, checkedAt: new Date(failedAt).toISOString() }
    }
  }

  /** Checks now, unless one is under way (then that one). Resolves once the state says what it found. */
  function check(): Promise<void> {
    if (!config.on || desktop) return Promise.resolve()
    running ??= run().finally(() => (running = null))
    return running
  }

  /** The wait before the next try after `n` failures in a row. */
  const retryWait = (n: number) => Math.min(RETRY_FIRST_MS * 2 ** (n - 1), RETRY_MAX_MS)

  /** Whether a check is due now: none answered yet, six hours of wall time since, or a retry's wait over. */
  function due(): boolean {
    const t = now()
    if (askedFor !== installedNow()) return true
    if (failures > 0) return t - failedAt >= retryWait(failures) || t < failedAt
    if (answeredAt === null) return true
    // A clock set back is no reason to wait for it to catch up.
    return t - answeredAt >= CHECK_EVERY_MS || t < answeredAt
  }

  function onTick() {
    if (running || !due()) return
    void check()
  }

  /** The first check FIRST_CHECK_MS after the start, then a tick every TICK_MS. Nothing when off. */
  function start() {
    if (!config.on || first || tick) return
    first = timers.setTimeout(() => {
      first = null
      onTick()
      tick = timers.setInterval(onTick, TICK_MS)
      unref(tick)
    }, FIRST_CHECK_MS)
    unref(first)
  }

  function stop() {
    if (first) timers.clearTimeout(first as never)
    if (tick) timers.clearInterval(tick as never)
    first = null
    tick = null
  }

  /**
   * The state against the version installed now: a release found is no longer offered once the board
   * runs it (or a newer one).
   */
  function current(): ReleaseCheckState {
    const version = installedNow()
    if (version === state.installed) return state
    state = { ...state, installed: version }
    if (state.newest && !isOffered(state.newest.version, version))
      state = { ...state, newest: null, status: state.status === 'available' ? 'none' : state.status }
    return state
  }

  return {
    state: current,
    on: () => config.on && !desktop,
    check,
    start,
    stop,
    /** The tick, for the tests that drive the clock themselves. */
    tick: onTick,
  }
}

export type ReleaseCheck = ReturnType<typeof createReleaseCheck>
