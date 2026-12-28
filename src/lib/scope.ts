/**
 * The scope: which projects a page, or a read of the server, is about. One project, several of them, or
 * all. It is written the same everywhere (an address, a request, this browser's memory): `12`, `3,7` (each
 * project once, lowest id first) or `all`. Everything that reads or writes one goes through here.
 */

/** The scope of every project there is, one made later included. */
export const ALL_SCOPE = 'all'

export type Scope = { kind: 'all' } | { kind: 'some'; ids: readonly number[] }

const ALL: Scope = { kind: 'all' }

/** The scope of these projects, in its one form: each once, lowest id first. Null for none. */
export function scopeOf(ids: Iterable<number>): Scope | null {
  const sorted = [...new Set(ids)].sort((a, b) => a - b)
  return sorted.length ? { kind: 'some', ids: sorted } : null
}

/**
 * The scope a text names, whatever the order of its ids and however often one is there; a number is that
 * project (an address holds a lone id as one). Null for what names none: nothing, an id that is not a
 * whole number above 0, or `all` beside ids. A comma may still be percent-encoded, as some links have it.
 */
export function parseScope(value: unknown): Scope | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const text = String(value).replace(/%2c/gi, ',')
  if (text === ALL_SCOPE) return ALL
  const parts = text.split(',')
  if (!parts.every((part) => /^\d+$/.test(part))) return null
  const ids = parts.map(Number)
  return ids.every((id) => id > 0 && Number.isSafeInteger(id)) ? scopeOf(ids) : null
}

/** A scope as it is written: `all`, `12` or `3,7`. `parseScope` reads it back. */
export const formatScope = (scope: Scope): string => (scope.kind === 'all' ? ALL_SCOPE : scope.ids.join(','))

/** The project of a scope that is one project; undefined for several and for all. */
export const onlyProject = (scope: Scope | null | undefined): number | undefined =>
  scope?.kind === 'some' && scope.ids.length === 1 ? scope.ids[0] : undefined

export const inScope = (scope: Scope | null | undefined, id: number): boolean =>
  scope?.kind === 'all' || (scope?.kind === 'some' && scope.ids.includes(id))

/** The rows of `projects` that are in the scope, in the order they came. */
export function projectsIn<T extends { id: number }>(scope: Scope | null, projects: readonly T[]): T[] {
  if (scope === null) return []
  if (scope.kind === 'all') return [...projects]
  const ids = new Set(scope.ids)
  return projects.filter((p) => ids.has(p.id))
}

/**
 * The scope without the projects that are gone (`projects`: the ones there are); null when none is left.
 * All stays all. A list that happens to name every project stays that list.
 */
export function existingScope(scope: Scope | null, projects: readonly { id: number }[]): Scope | null {
  if (scope === null || scope.kind === 'all') return scope
  return scopeOf(projectsIn(scope, projects).map((p) => p.id))
}

/**
 * The scope after a click on a project's tick box. With all picked every box is ticked, so unticking one
 * leaves the rest. Ticking the last one missing picks all, so a project made later is in it. The only
 * ticked box stays ticked: an empty choice does not exist. Null (nothing picked yet) starts with the one
 * clicked. A project that is not there changes nothing.
 */
export function toggleProject<T extends Scope | null>(
  scope: T,
  id: number,
  projects: readonly { id: number }[],
): Scope | T {
  if (!projects.some((p) => p.id === id)) return scope
  const picked = projectsIn(scope, projects).map((p) => p.id)
  if (picked.includes(id)) return scopeOf(picked.filter((p) => p !== id)) ?? scope
  // A board with one project has it picked by name as well as by all: a tick on it names it.
  if (projects.length > 1 && picked.length + 1 === projects.length) return ALL
  return scopeOf([...picked, id])!
}
