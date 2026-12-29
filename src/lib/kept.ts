import type { QueryFunctionContext } from '@tanstack/react-query'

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
    if (savedHere() || client.getQueryData(queryKey) !== undefined) return get<T>(url, signal)
    const since = performance.now()
    try {
      const first = await get<T>(url, signal, 'force-cache')
      if (cameFromCache(url, since))
        setTimeout(() => void client.invalidateQueries({ queryKey, exact: true }))
      return first
    } catch (err) {
      // An error the browser kept (no such ticket) may no longer hold: the board says.
      if (signal.aborted || !(err instanceof ApiError) || !cameFromCache(url, since)) throw err
      return get<T>(url, signal)
    }
  }
