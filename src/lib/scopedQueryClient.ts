import {
  type InvalidateOptions,
  type InvalidateQueryFilters,
  QueryClient,
  type QueryKey,
} from '@tanstack/react-query'

import { type Scope, inScope, onlyProject, parseScope } from '#/lib/scope'

const share = (a: Scope, b: Scope) =>
  a.kind === 'all' || (b.kind === 'all' ? true : a.ids.some((id) => inScope(b, id)))

/**
 * The query client, where what refreshes a project's list refreshes the same list of every choice of projects
 * it is among: `['prs', '7']` also reads `['prs', '3,7']` and `['prs', 'all']` again, and `['prs', '3,7']`,
 * where a change was made on the page of both, the lists of 3 and of 7. A change names the projects it was
 * made in, and need not know which pages show them with others. `exact` asks for the one list it names: a read
 * that came from the browser's own copy is taken again (`#/lib/kept`), and nothing has changed for the others.
 */
export class ScopedQueryClient extends QueryClient {
  override async invalidateQueries<Key extends QueryKey = QueryKey>(
    filters?: InvalidateQueryFilters<Key>,
    options?: InvalidateOptions,
  ): Promise<void> {
    const key: readonly unknown[] | undefined = filters?.queryKey
    const scope = parseScope(key?.[1])
    const own = super.invalidateQueries(filters, options)
    if (!scope || filters?.exact) return own
    const around = super.invalidateQueries(
      {
        predicate: ({ queryKey: [name, text] }) => {
          const other = name === key![0] ? parseScope(text) : null
          // Two single projects are the same key, or have nothing to do with each other.
          return (
            other !== null &&
            (onlyProject(scope) === undefined || onlyProject(other) === undefined) &&
            share(scope, other)
          )
        },
      },
      options,
    )
    await Promise.all([own, around])
  }
}
