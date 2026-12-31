import { queryOptions } from '@tanstack/react-query'

import type { HostTools } from './api'
import { readThrough } from './kept'

/**
 * The tools of the board's machine, as it last checked them. A visit starts from what the browser kept of the last
 * one: the line over the pages about a missing tool is there with the page, and does not push it down a moment later.
 */
export const hostToolsQuery = queryOptions({
  queryKey: ['host-tools'],
  queryFn: readThrough<HostTools>('/api/host-tools'),
  staleTime: 60_000,
})
