import {
  type InvalidateOptions,
  type InvalidateQueryFilters,
  QueryClient,
  type QueryKey,
} from '@tanstack/react-query'

import { isCombined } from '#/lib/combined'
import { inScope, onlyProject, parseScope } from '#/lib/scope'

/** The project of a key that starts with a list's name and its project (`['tickets', '7', …]`). */
const projectOf = (key: readonly unknown[] | undefined) => onlyProject(parseScope(key?.[1]))

/**
 * The query client, where what refreshes a project's list refreshes the same list of the several projects it
 * is among: `['prs', '7']` also reads `['prs', '3,7']` and `['prs', 'all']` again. A change names the one
 * project it was made in, and need not know which pages show it with others.
 */
export class ScopedQueryClient extends QueryClient {
  override async invalidateQueries<Key extends QueryKey = QueryKey>(
    filters?: InvalidateQueryFilters<Key>,
    options?: InvalidateOptions,
  ): Promise<void> {
    const key: readonly unknown[] | undefined = filters?.queryKey
    const project = projectOf(key)
    const own = super.invalidateQueries(filters, options)
    if (project === undefined) return own
    const around = super.invalidateQueries(
      {
        predicate: ({ queryKey: [name, scope] }) =>
          name === key![0] &&
          typeof scope === 'string' &&
          isCombined(scope) &&
          inScope(parseScope(scope), project),
      },
      options,
    )
    await Promise.all([own, around])
  }
}
