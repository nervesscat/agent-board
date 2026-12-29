import type { Combined, CombinedHead } from '#/lib/api'
import { onlyProject, parseScope } from '#/lib/scope'

/**
 * A list read of one project answers its bare rows, one of several or all the rows with which projects they
 * are of (`#/server/scope`). A page that shows either reads both through here.
 */
export type Listing<T> = T[] | Combined<T>

/** Whether a page's `$id` names several projects or all: one project's page, and one that names none, does not. */
export function isCombined(id: string): boolean {
  const scope = parseScope(id)
  return scope !== null && onlyProject(scope) === undefined
}

/** The rows of a list, whichever way it was answered. */
export const itemsOf = <T>(list: Listing<T>): T[] => (Array.isArray(list) ? list : list.items)

/** Which projects an answer is of, which it leaves out and which failed; undefined for one project's. */
export const headOf = (answer: unknown): CombinedHead | undefined =>
  answer && typeof answer === 'object' && 'leftOut' in answer ? (answer as CombinedHead) : undefined

/** The same answer with other rows. */
export const withItems = <L extends Listing<unknown>>(
  list: L | undefined,
  change: (rows: L extends Listing<infer T> ? T[] : never) => unknown[],
): L | undefined =>
  list &&
  ((Array.isArray(list) ? change(list as never) : { ...list, items: change(list.items as never) }) as L)
