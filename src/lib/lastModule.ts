import { shared } from '#/i18n'
import { type AreaId, layoutLabel } from '#/lib/layout'
import { inScope, onlyProject, parseScope } from '#/lib/scope'

/**
 * Settings and Connect an agent are outside every project. The back button on them returns to the page
 * of the selected project this browser was last on: it is kept here, by the project's own pages, as the
 * address they were opened at (its path, search and #hash, as the router has them).
 */
export const LAST_MODULE = 'last-module'

/** An address inside the router: what `Link` takes as `to`, `search` and `hash`. */
export interface ModuleLocation {
  pathname: string
  search: Record<string, unknown>
  hash: string
}

/** The project's pages by their path segment after `/projects/<id>/` ('' is the Overview). */
const SEGMENTS: Record<string, AreaId<'nav'>> = {
  '': 'nav.overview',
  prs: 'nav.prs',
  features: 'nav.features',
  roadmap: 'nav.roadmap',
  previews: 'nav.previews',
  gallery: 'nav.gallery',
  agents: 'nav.agents',
  workflow: 'nav.workflow',
  daily: 'nav.daily',
  cleanup: 'nav.cleanup',
  repositories: 'nav.repositories',
  folders: 'nav.folders',
  instructions: 'nav.instructions',
}

/**
 * The projects (as the address writes them) and the page of a project address, or undefined for an address that is no page to come
 * back to (`/projects/<id>/settings` only redirects to the Settings page).
 */
export function moduleOf(pathname: string): { project: string; page: AreaId<'nav'> } | undefined {
  const match = /^\/projects\/(all|\d+(?:(?:,|%2C)\d+)*)(?:\/([^/]+))?(?:\/.*)?$/i.exec(pathname)
  if (!match) return undefined
  const page = SEGMENTS[match[2] ?? '']
  return page ? { project: match[1]!.replace(/%2C/gi, ','), page } : undefined
}

/** What the project's pages keep: the address, or undefined when it is not one of a project's pages. */
export function encodeModule(location: ModuleLocation): string | undefined {
  if (!moduleOf(location.pathname)) return undefined
  return JSON.stringify({ pathname: location.pathname, search: location.search, hash: location.hash })
}

function decodeModule(saved: string | null | undefined): ModuleLocation | undefined {
  if (!saved) return undefined
  try {
    const value: unknown = JSON.parse(saved)
    if (typeof value !== 'object' || value === null) return undefined
    const { pathname, search, hash } = value as Record<string, unknown>
    if (typeof pathname !== 'string' || typeof hash !== 'string') return undefined
    if (typeof search !== 'object' || search === null || Array.isArray(search)) return undefined
    return { pathname, search: search as Record<string, unknown>, hash }
  } catch {
    return undefined
  }
}

/** Where the back button goes, in the terms of `Link`, and what it says. */
export interface BackTarget {
  to: string
  params?: { id: string }
  search?: Record<string, unknown>
  hash?: string
  /** The page it goes to: the button reads "Back to <label>". */
  label: string
}

/**
 * Where the back button goes from Settings or Connect: to the page of `project` (what the project selector
 * says: a project, or several as an address writes them) the project's pages last kept, with its search and
 * #hash; to the Overview of `project` when they last kept a page of another project (the selector was changed
 * on the way) or none; to Home with no project selected, the board's start page. With several picked, a
 * ticket of one of them is a page of theirs, and Home, which has them too, is where they are else.
 */
export function backTarget(project: string | undefined, saved: string | null | undefined): BackTarget {
  const home = { to: '/', label: shared.t('backToModule.home') }
  if (project === undefined) return home
  const last = decodeModule(saved)
  const at = last && moduleOf(last.pathname)
  const scope = parseScope(project)
  const several = scope !== null && onlyProject(scope) === undefined
  const onTicket = /\/features\/\d+$/.test(last?.pathname ?? '')
  const own = at && onlyProject(parseScope(at.project))
  if (
    last &&
    at &&
    (at.project === project || (several && onTicket && own !== undefined && inScope(scope, own)))
  )
    return {
      to: last.pathname,
      search: last.search,
      hash: last.hash || undefined,
      label: layoutLabel(at.page),
    }
  if (several) return home
  return { to: '/projects/$id', params: { id: project }, label: layoutLabel('nav.overview') }
}
