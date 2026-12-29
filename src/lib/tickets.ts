import type { TicketRow } from '#/lib/api'
import { type Listing, itemsOf } from '#/lib/combined'
import { readThrough } from '#/lib/kept'

/**
 * A project's ticket lists, or those of several (the id is then their scope: `3,7`, `all`). Each fetches different tickets, so each has its own query key: under a
 * shared key, whichever page loaded first would fill the cache with its list for the others.
 */
const SCOPES = {
  /** Top-level tickets, archived ones left out: the features board and the stage navigation. */
  root: '?parent=root',
  /** Top-level archived tickets: the features page's Archived tab, unsearched. */
  archived: '?parent=root&archived=only',
  /** Every archived ticket, lanes included (archived with their ticket): the Archived tab's search. */
  archivedAll: '?archived=only',
  /** Every ticket not archived, lanes included: the Team page's reservations. */
  all: '',
} as const

export type TicketsScope = keyof typeof SCOPES

/**
 * The query key of one of a project's ticket lists, with `q` of a search in it. Without a scope it is
 * the prefix of them all, so invalidating `ticketsKey(id)` refreshes every list of the project, and a
 * list's key is the prefix of its searches.
 */
export function ticketsKey(projectId: string | number): readonly ['tickets', string]
export function ticketsKey(
  projectId: string | number,
  scope: TicketsScope,
): readonly ['tickets', string, TicketsScope]
export function ticketsKey(
  projectId: string | number,
  scope: TicketsScope,
  q: string,
): readonly ['tickets', string, TicketsScope, string]
export function ticketsKey(projectId: string | number, scope?: TicketsScope, q?: string) {
  if (!scope) return ['tickets', String(projectId)] as const
  return q
    ? (['tickets', String(projectId), scope, q] as const)
    : (['tickets', String(projectId), scope] as const)
}

/** The list's URL; with `q`, the tickets the server finds it in, those found by name first. */
export function ticketsUrl(projectId: string | number, scope: TicketsScope, q = '') {
  const url = `/api/projects/${projectId}/tickets${SCOPES[scope]}`
  return q ? `${url}${SCOPES[scope] ? '&' : '?'}q=${encodeURIComponent(q)}` : url
}

/**
 * Key and fetch of one ticket list together, so they cannot drift apart. Spread it into `useQuery`.
 * A non-empty `q` searches the list (`searchTickets` on the server). The cache holds the answer as it came,
 * with several projects their names beside the rows (`headOf`); the page reads the rows.
 */
export const ticketsQuery = (projectId: string | number, scope: TicketsScope, q = '') => ({
  queryKey: q ? ticketsKey(projectId, scope, q) : ticketsKey(projectId, scope),
  queryFn: readThrough<Listing<TicketRow>>(ticketsUrl(projectId, scope, q)),
  select: itemsOf<TicketRow>,
})

/**
 * `placeholderData` of a search of one of a project's lists: while the next search loads, the rows
 * the last one found stay if it searched the same list of the same project. The unsearched list (the
 * same key without a query) is not a search, another project's or another list's rows are not this
 * list's, and a search that found nothing has no rows to keep: none of them stays, so the page waits
 * for the answer instead of showing rows or a "no match" that are not the new query's.
 */
export const keepSearchRows =
  (projectId: string | number, scope: TicketsScope) =>
  (rows: Listing<TicketRow> | undefined, last: { queryKey: readonly unknown[] } | undefined) => {
    const [kind, project, list, q] = last?.queryKey ?? []
    const sameList = kind === 'tickets' && project === String(projectId) && list === scope
    return sameList && q !== undefined && rows && itemsOf(rows).length ? rows : undefined
  }

/** A search's rows in the order to show them: found by name, then found in the content. */
export const nameFirst = (t: Pick<TicketRow, 'match'>) =>
  t.match === 'body' || t.match === 'post' || t.match === 'reply' ? 1 : 0
