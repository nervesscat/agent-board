// Remote mode's slow check on the board its window shows: a board that goes away after it was loaded
// (the host restarted, the machine slept, the tailnet dropped) is reported like one that was never
// there, so the app names the address and retries until it answers again (main.mjs). No Electron here,
// so the tests run it under Node. One check without an answer is no such thing: a board busy for a few
// seconds is late, and replacing its page loses what was open or half typed in it.

/** How often the board is checked while its page is shown. Slow: a check is not a heartbeat. */
export const LIVENESS_INTERVAL_MS = 15_000

/** How soon a check that failed is asked again: a board that is really gone is reported soon after. */
export const LIVENESS_RECHECK_MS = 3_000

/** How many checks in a row fail before the board counts as gone. */
export const LIVENESS_FAILURES = 3

/**
 * @typedef {object} Liveness
 * @property {() => void} start Starts the checks; a watch already running starts over.
 * @property {() => void} stop Stops them. A check in flight is awaited and then dropped.
 */

/**
 * Checks the board every `intervalMs` while the watch runs, asks again after `recheckMs` when a check
 * fails, and reports the board gone once `failures` checks in a row have failed; an answer in between
 * starts the count over. The first check comes after an interval, and the next only once the one before
 * has answered, so a board slow to answer is never asked twice at once; the report ends the watch,
 * leaving the retry to the caller (main.mjs's scheduleRetry).
 * @param {{
 *   check: () => Promise<boolean>,
 *   onLost: () => void,
 *   intervalMs?: number,
 *   recheckMs?: number,
 *   failures?: number,
 * }} input
 * @returns {Liveness}
 */
export function watchLiveness({
  check,
  onLost,
  intervalMs = LIVENESS_INTERVAL_MS,
  recheckMs = LIVENESS_RECHECK_MS,
  failures = LIVENESS_FAILURES,
}) {
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null
  let watching = false
  let failed = 0

  function stop() {
    watching = false
    failed = 0
    if (timer) clearTimeout(timer)
    timer = null
  }

  function later() {
    if (!watching) return
    timer = setTimeout(() => void run(), failed ? recheckMs : intervalMs)
  }

  async function run() {
    timer = null
    let answers = false
    try {
      answers = await check()
    } catch {
      // A check that throws says what one that fails does.
    }
    // Stopped while the check was in flight: its answer belongs to no watch.
    if (!watching) return
    failed = answers ? 0 : failed + 1
    if (failed < failures) {
      later()
      return
    }
    stop()
    onLost()
  }

  return {
    start() {
      stop()
      watching = true
      later()
    },
    stop,
  }
}

/**
 * The statuses a proxy in front of the board answers when it cannot reach the board behind it (a
 * tailscale serve address while the board restarts, say). They are the proxy's answer, not the board's.
 */
const GATEWAY_ANSWERS = new Set([502, 503, 504])

/**
 * Whether an HTTP status is a gateway's answer for a board it cannot reach: the page of a main-frame load
 * that got one is no board's page (main.mjs's did-navigate), and a check that got one says the board is gone.
 * @param {number} status
 */
export function isGatewayAnswer(status) {
  return GATEWAY_ANSWERS.has(status)
}

/**
 * Whether the board at `url` answers at all. Any HTTP answer of the board counts: a board on a tailnet asks
 * for sign-in at /api/health (401) and one with no account yet answers 409. A connection that cannot be
 * made, no answer in time, or a gateway's answer for a board it cannot reach says the board is not there.
 * @param {string} url The board's address.
 * @param {number} timeoutMs
 * @returns {Promise<boolean>}
 */
export async function boardAnswers(url, timeoutMs) {
  try {
    const res = await fetch(`${url}/api/health`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    })
    await res.body?.cancel()
    return !isGatewayAnswer(res.status)
  } catch {
    return false
  }
}
