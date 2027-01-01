import type { QueryClient } from '@tanstack/react-query'
import { useMatch } from '@tanstack/react-router'
import { createIsomorphicFn } from '@tanstack/react-start'

import type { Project, ProjectRow } from '#/lib/api'
import { type Kind, visibleNavPages } from '#/lib/kinds'
import { leadKindOf } from '#/lib/kindWords'
import { type AreaId, defaultLayout, shownIn } from '#/lib/layout'

/**
 * What stands around a project's pages: the pages its menu shows, in order, and the kind whose words name them.
 */
export interface ProjectFrame {
  pages: AreaId<'nav'>[]
  lead: Kind
}

/**
 * A project's frame; without a project, the one a new software project has. A project with no software kind has no git
 * side: its git pages are hidden whatever its layout says.
 */
export const frameOf = (project?: Pick<Project, 'layout' | 'kinds' | 'principalKind'>): ProjectFrame => ({
  pages: visibleNavPages(shownIn(project?.layout ?? defaultLayout(), 'nav'), project?.kinds),
  lead: leadKindOf(project?.kinds, project?.principalKind),
})

/** The frame a project's pages open with, and the project's name. */
type OpeningFrame = ProjectFrame & { name: string }

const opening = (project: Pick<Project, 'name' | 'layout' | 'kinds' | 'principalKind'>): OpeningFrame => ({
  ...frameOf(project),
  name: project.name,
})

/**
 * What a project's pages open with, until the browser has read the project itself. The server reads it for the page it
 * sends, which would otherwise show, on every load, pages the project hides. In the browser, on the way from one
 * project to another, it is what the list of projects already says. Null when neither knows the project.
 */
export const openingFrame = createIsomorphicFn()
  .server(async (id: string, _client: QueryClient): Promise<OpeningFrame | null> => {
    const { getProject } = await import('#/server/projects')
    try {
      return opening(getProject(Number(id)))
    } catch {
      // No such project: the page says so once the browser has asked for it.
      return null
    }
  })
  .client((id: string, client: QueryClient): OpeningFrame | null => {
    const row = client.getQueryData<ProjectRow[]>(['projects'])?.find((p) => String(p.id) === id)
    return row ? opening(row) : null
  })

/** What the page opened with; undefined on a page that is in no project, or in several. */
const useOpening = (): OpeningFrame | undefined =>
  useMatch({ from: '/projects/$id', shouldThrow: false })?.loaderData ?? undefined

/** The frame of the project the page is in: `project`'s, and until that is read the one the page opened with. */
export function useProjectFrame(project: Parameters<typeof frameOf>[0]): ProjectFrame {
  const first = useOpening()
  return project ? frameOf(project) : (first ?? frameOf())
}

/** The name the page's project had as the page opened; undefined on a page that is in none. */
export const useOpeningName = (): string | undefined => useOpening()?.name

/**
 * Whether the board has a project, for Home's first paint: one with none has no pages, and its menu would stand there
 * until the browser has read the list, then go. True when it is not known.
 */
export const anyProject = createIsomorphicFn()
  .server(async (_client: QueryClient): Promise<boolean> => {
    const { hasProject } = await import('#/server/projects')
    return hasProject()
  })
  .client((client: QueryClient): boolean => client.getQueryData<ProjectRow[]>(['projects'])?.length !== 0)
