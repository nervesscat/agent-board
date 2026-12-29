import type { QueryClient, QueryFunctionContext, QueryKey } from '@tanstack/react-query'

import { ApiError, get, savedHere } from '#/lib/api'

/**
 * Whether the answer to a read of `url` begun at `since` came from the browser's own cache, by the bytes the
 * network brought. True when that cannot be told: it is then only asked for once more. The browser's list of
 * reads fills up and takes no more: an entry older than the read says nothing about it.
 */
const cameFromCache = (url: string, since: number) => {
  const read = performance.getEntriesByName(new URL(url, location.href).href).at(-1)
  return !(read instanceof PerformanceResourceTiming) || read.startTime < since || read.transferSize === 0
}

/** What the board said is not there any more, though the browser still kept it. */
const gone = new Set<string>()

/** Asks the board for what was shown from the browser's copy; what turns out to be gone is taken off the page. */
async function askAgain(client: QueryClient, queryKey: QueryKey, url: string) {
  await client.invalidateQueries({ queryKey, exact: true })
  const error = client.getQueryState(queryKey)?.error
  if (!(error instanceof ApiError) || error.status !== 404) return
  gone.add(url)
  await client.resetQueries({ queryKey, exact: true })
}

/**
 * Reads a page's main data: with nothing of it in memory (a reload, a page opened again), what the browser
 * kept of the last answer is shown at once, and the board is asked right after, which sends in full only
 * what has changed (httpCache.ts on the server). The browser's own cache is the only place anything is kept:
 * signing out empties it. Once something was saved from this page the kept answers are passed over: a list of
 * several projects, kept from before, would show the change undone.
 */
export const readThrough =
  <T>(url: string) =>
  async ({ client, queryKey, signal }: QueryFunctionContext): Promise<T> => {
    if (savedHere() || gone.has(url) || client.getQueryData(queryKey) !== undefined)
      return get<T>(url, signal)
    const since = performance.now()
    try {
      const first = await get<T>(url, signal, 'force-cache')
      if (cameFromCache(url, since)) setTimeout(() => void askAgain(client, queryKey, url))
      return first
    } catch (err) {
      // An error the browser kept (no such ticket) may no longer hold: the board says.
      if (signal.aborted || !(err instanceof ApiError) || !cameFromCache(url, since)) throw err
      return get<T>(url, signal)
    }
  }
