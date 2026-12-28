import { useQuery } from '@tanstack/react-query'
import { useLocation, useParams, useSearch } from '@tanstack/react-router'

import { get, type Project, type ProjectAgent, type ProjectRow } from '#/lib/api'
import { readThrough } from '#/lib/kept'
import { recall, remember, useRemembered } from '#/lib/remembered'
import { validateSettingsSearch } from '#/lib/settingsTabs'
import { useHydrated } from '#/lib/useHydrated'

/**
 * Every project. Never the browser's kept copy: a page asks this list whether a project is there, and turns away from
 * one that a copy from before it was made does not have.
 */
export const useProjects = () =>
  useQuery({ queryKey: ['projects'], queryFn: () => get<ProjectRow[]>('/api/projects') })

/** The project this browser was last in, or the all-projects choice, for an address that names none. */
const CURRENT_PROJECT = 'current-project'

/** The stored choice of Home's "All projects": not a project id, so the same key holds either. */
export const ALL_PROJECTS = 'all'

/** Keeps the project shown now as this browser's current one. */
export const rememberCurrentProject = (id: string | number) => remember(CURRENT_PROJECT, String(id))

/** Keeps "All projects" as this browser's current choice. */
export const rememberAllProjects = () => remember(CURRENT_PROJECT, ALL_PROJECTS)

/** The choice this browser remembers (a project id, ALL_PROJECTS, or null: never chosen), as it changes. */
export const useRememberedProject = () => useRemembered(CURRENT_PROJECT)

/** The remembered project, when it is still one of `ids`. */
export const currentProjectId = (ids: readonly number[]): string | undefined =>
  recall(CURRENT_PROJECT, ids.map(String))

/**
 * What the project selector, and Home, show: a project, all of them, none chosen yet, or pending (not known
 * yet: the page has not hydrated, or the address and the browser are still settling).
 */
export type ProjectChoice =
  | { kind: 'pending' }
  | { kind: 'none' }
  | { kind: 'all' }
  | { kind: 'project'; id: string }

/** What `projectChoice` reads of the page: where it is, its params and search, and what the browser remembers. */
export interface ChoiceInput {
  pathname: string
  params: { id?: string }
  search: Record<string, unknown>
  hydrated: boolean
  remembered: string | null
  /** The project list; undefined until it has loaded. */
  projects: { id: number }[] | undefined
}

/**
 * The project the page is about. A project's own page, and the Settings page's project tab, name their
 * project in the address. Home takes `?project=` from the address, or else the remembered choice (pending
 * until the address holds it). Connect an agent and the Settings page keep the remembered choice. A
 * remembered project that is no longer in the list is "none", so Home shows every project.
 */
export function projectChoice({
  pathname,
  params,
  search,
  hydrated,
  remembered,
  projects,
}: ChoiceInput): ProjectChoice {
  if (params.id) return { kind: 'project', id: params.id }
  const settings = validateSettingsSearch(search)
  if (pathname === '/settings' && settings.tab === 'project' && settings.project !== undefined)
    return { kind: 'project', id: String(settings.project) }
  if (!hydrated) return { kind: 'pending' }
  const onHome = pathname === '/'
  if (!onHome && pathname !== '/agents' && pathname !== '/settings') return { kind: 'none' }
  let named: string | null | undefined
  if (onHome) {
    // The address holds the id as a number (see the route's validateSearch); a string is read the same.
    const fromAddress = search.project
    named =
      typeof fromAddress === 'number'
        ? String(fromAddress)
        : typeof fromAddress === 'string' && fromAddress !== ''
          ? fromAddress
          : undefined
    // The restore puts the remembered choice in the address once the page has arrived.
    if (named === undefined) return remembered !== null ? { kind: 'pending' } : { kind: 'none' }
  } else {
    named = remembered
  }
  if (named === null) return { kind: 'none' }
  if (named === ALL_PROJECTS) return { kind: 'all' }
  if (projects === undefined) return { kind: 'pending' }
  return projects.some((p) => String(p.id) === named) ? { kind: 'project', id: named } : { kind: 'none' }
}

/** The project choice of the page the hook is on (see projectChoice). */
export function useProjectChoice(): ProjectChoice {
  const params = useParams({ strict: false }) as { id?: string }
  const { pathname } = useLocation()
  const search = useSearch({ strict: false }) as Record<string, unknown>
  const { data, isError } = useProjects()
  const remembered = useRememberedProject()
  const hydrated = useHydrated()
  // A list that failed to load leaves no project to name: the page shows what it can, all projects.
  return projectChoice({
    pathname,
    params,
    search,
    hydrated,
    remembered,
    projects: isError ? [] : data,
  })
}

/** The project the selector shows, as its id; undefined for All projects, none chosen, or pending. */
export function useSelectedProject(): string | undefined {
  const choice = useProjectChoice()
  return choice.kind === 'project' ? choice.id : undefined
}

/** The remembered project, as it changes, when it is still one of `ids`. */
export function useCurrentProjectId(ids: readonly number[]): string | undefined {
  const remembered = useRememberedProject()
  return remembered !== null && ids.some((id) => String(id) === remembered) ? remembered : undefined
}

/** The project with its repos; every module of a project reads repo names from here. */
export const useProject = (id: string | number) =>
  useQuery({ queryKey: ['project', String(id)], queryFn: readThrough<Project>(`/api/projects/${id}`) })

/** The same list every time: a new one would redraw every text that can name an agent. */
const NO_AGENTS: ProjectAgent[] = []

/** The agents of the project the page is in (from the route), for avatars and mentions anywhere under it. */
export function useProjectAgents(): ProjectAgent[] {
  // The id alone: every name on a page of posts asks this, and none of them changes with the ticket.
  const id = useParams({ strict: false, select: (p) => (p as { id?: string }).id })
  const { data } = useQuery({
    queryKey: ['project', String(id)],
    queryFn: readThrough<Project>(`/api/projects/${id}`),
    enabled: Boolean(id),
  })
  return (id && data?.agents) || NO_AGENTS
}

/** The project agent with this name (any casing), if the page's project has one. */
export function useProjectAgent(name: string): ProjectAgent | undefined {
  const n = name.toLowerCase()
  return useProjectAgents().find((a) => a.name.toLowerCase() === n)
}

/** Repo name for a row, shown only when the project has more than one repo to tell apart. */
export function repoLabel(project: Project | undefined, repoId: number | null | undefined): string | null {
  if (!project || project.repos.length < 2) return null
  return project.repos.find((r) => r.id === repoId)?.name ?? null
}

/** The project's stages in board order; empty until the project has loaded. */
export const useStages = (id: string | number) => useProject(id).data?.stages ?? []
