import { useQuery } from '@tanstack/react-query'
import { useRouterState, useParams, useSearch } from '@tanstack/react-router'
import { createContext, useContext } from 'react'

import { get, type Project, type ProjectRow } from '#/lib/api'
import { isCombined } from '#/lib/combined'
import { readThrough } from '#/lib/kept'
import { remember, useRemembered } from '#/lib/remembered'
import {
  ALL_SCOPE,
  type Scope,
  existingScope,
  formatScope,
  inScope,
  onlyProject,
  parseScope,
} from '#/lib/scope'
import { validateSettingsSearch } from '#/lib/settingsTabs'
import { useHydrated } from '#/lib/useHydrated'

/**
 * Every project. Never the browser's kept copy: a page asks this list whether a project is there, and turns away from
 * one that a copy from before it was made does not have.
 */
export const useProjects = () =>
  useQuery({ queryKey: ['projects'], queryFn: () => get<ProjectRow[]>('/api/projects') })

/** The projects this browser last picked, for an address that names none, as a scope is written (`#/lib/scope`). */
const CURRENT_PROJECT = 'current-project'

/** The stored choice "All projects". */
export const ALL_PROJECTS = ALL_SCOPE

/** Keeps the project shown now as this browser's current one. */
export const rememberCurrentProject = (id: string | number) => remember(CURRENT_PROJECT, String(id))

/** Keeps these projects as this browser's current choice. */
export const rememberScope = (scope: Scope) => remember(CURRENT_PROJECT, formatScope(scope))

/** The choice this browser remembers (a scope as written, or null: never chosen), as it changes. */
export const useRememberedProject = () => useRemembered(CURRENT_PROJECT)

/**
 * What the project selector, the sidebar and Home show: a project, several, all of them, none chosen yet, or
 * pending (not known yet: the page has not hydrated, or the address and the browser are still settling).
 */
export type ProjectChoice =
  | { kind: 'pending' }
  | { kind: 'none' }
  | { kind: 'all' }
  | { kind: 'several'; ids: readonly number[] }
  | { kind: 'project'; id: string }

/** The scope of a choice; null while there is none. */
export function scopeOfChoice(choice: ProjectChoice): Scope | null {
  if (choice.kind === 'all') return { kind: 'all' }
  if (choice.kind === 'several') return { kind: 'some', ids: choice.ids }
  return choice.kind === 'project' ? parseScope(choice.id) : null
}

/** The choice as an address and a request write it; undefined while there is none. */
export function textOfChoice(choice: ProjectChoice): string | undefined {
  // A project's own address keeps the text it has, one that names no project included.
  if (choice.kind === 'project') return choice.id
  const scope = scopeOfChoice(choice)
  return scope ? formatScope(scope) : undefined
}

function choiceOf(scope: Scope | null): ProjectChoice {
  if (!scope) return { kind: 'none' }
  if (scope.kind === 'all') return { kind: 'all' }
  const one = onlyProject(scope)
  return one === undefined ? { kind: 'several', ids: scope.ids } : { kind: 'project', id: String(one) }
}

/** What `projectChoice` reads of the page: where it is, its params and search, and what the browser remembers. */
export interface ChoiceInput {
  pathname: string
  params: { id?: string; ticketId?: string }
  search: Record<string, unknown>
  hydrated: boolean
  remembered: string | null
  /** The project list; undefined until it has loaded. */
  projects: { id: number }[] | undefined
}

/**
 * The projects the page is about. The pages under `/projects/<scope>`, and the Settings page's project tab,
 * name them in the address. Home takes `?project=` from the address, or else the remembered choice (pending
 * until the address holds it). Connect an agent and the Settings page keep the remembered choice. A
 * remembered project that is no longer in the list is not picked any more; with none left the choice is
 * "none", and Home shows every project.
 *
 * A ticket is at its own project's address whatever list it was opened from: several or all projects picked
 * stay picked on it, as long as its project is one of them.
 */
export function projectChoice({
  pathname,
  params,
  search,
  hydrated,
  remembered,
  projects,
}: ChoiceInput): ProjectChoice {
  if (params.id) {
    const scope = parseScope(params.id)
    const one = onlyProject(scope)
    if (!scope) return { kind: 'project', id: params.id }
    if (one === undefined) return choiceOf(projects ? existingScope(scope, projects) : scope)
    const kept = params.ticketId && hydrated ? parseScope(remembered) : null
    return kept && isCombined(formatScope(kept)) && inScope(kept, one)
      ? choiceOf(projects ? existingScope(kept, projects) : kept)
      : { kind: 'project', id: params.id }
  }
  const settings = validateSettingsSearch(search)
  if (pathname === '/settings' && settings.tab === 'project' && settings.project !== undefined)
    return { kind: 'project', id: String(settings.project) }
  if (!hydrated) return { kind: 'pending' }
  const onHome = pathname === '/'
  if (!onHome && pathname !== '/agents' && pathname !== '/settings') return { kind: 'none' }
  const named = onHome && search.project !== '' ? search.project : undefined
  // The restore puts the remembered choice in the address once the page has arrived.
  if (onHome && named === undefined) return remembered !== null ? { kind: 'pending' } : { kind: 'none' }
  const scope = parseScope(onHome ? named : remembered)
  if (scope?.kind === 'some' && projects === undefined) return { kind: 'pending' }
  return choiceOf(existingScope(scope, projects ?? []))
}

/** The pages outside every project that have a choice, by their route, which is their path too. */
const PAGES_WITH_CHOICE = ['/', '/agents', '/settings']

/** The project choice of the page the hook is on (see projectChoice). */
export function useProjectChoice(): ProjectChoice {
  const params = useParams({ strict: false }) as { id?: string; ticketId?: string }
  // Of the page that is drawn, as its params and search are: the address is the next page's as soon as a link is
  // followed, and Home would show, and read, every project until that page is there.
  const pathname = useRouterState({
    select: (s) =>
      PAGES_WITH_CHOICE.find((page) => page === s.matches.at(-1)?.routeId) ?? s.location.pathname,
  })
  const search = useSearch({ strict: false }) as Record<string, unknown>
  const { data, isError } = useProjects()
  const remembered = useRememberedProject()
  const hydrated = useHydrated()
  // A list that failed to load leaves no project to name: Home shows what it can, all projects. An address
  // that names its projects keeps them.
  return projectChoice({
    pathname,
    params,
    search,
    hydrated,
    remembered,
    projects: isError ? (params.id ? undefined : []) : data,
  })
}

/** The remembered project, as it changes, when it is one project and still one of `ids`. */
export function useCurrentProjectId(ids: readonly number[]): string | undefined {
  const remembered = useRememberedProject()
  return remembered !== null && ids.some((id) => String(id) === remembered) ? remembered : undefined
}

/** The remembered choice as written, less the projects that are gone; undefined for none, or not known yet. */
export function useCurrentScope(): string | undefined {
  const { data: projects } = useProjects()
  const remembered = parseScope(useRememberedProject())
  const scope = projects ? existingScope(remembered, projects) : null
  return scope ? formatScope(scope) : undefined
}

/**
 * The project with its repos; every module of a project reads repo names from here. Not asked for several
 * or all: their pages read what they need of each from the project list (`useScopeView`). Nor for none ('' or nothing).
 */
export const useProject = (id: string | number | undefined) =>
  useQuery({
    ...projectQuery(id ?? ''),
    enabled: id !== undefined && id !== '' && !isCombined(String(id)),
  })

/** Key and fetch of one project, for its pages and a link that is about to be followed. */
export const projectQuery = (id: string | number) => ({
  queryKey: ['project', String(id)] as const,
  queryFn: readThrough<Project>(`/api/projects/${id}`),
})

/**
 * The project a row, a card or a block is about, where the page is about several (or, as Home, names its
 * project in no route param): a stage, an agent or a repo is a name inside that project alone.
 */
export const RowProject = createContext<number | undefined>(undefined)

/** On an Overview of several projects, all of them as a request writes them: their blocks share one read of a card. */
export const BlocksOf = createContext<string | undefined>(undefined)

/** A project's agent as a name is drawn: what every page has, whether it read the project or the list. */
export type AgentFace = ProjectRow['agents'][number]

/** The same list every time: a new one would redraw every text that can name an agent. */
const NO_AGENTS: AgentFace[] = []

/** The agents of the project around (`RowProject`, else the route's), for avatars and mentions anywhere under it. */
export function useProjectAgents(): AgentFace[] {
  // The id alone: every name on a page of posts asks this, and none of them changes with the ticket.
  const id = useParams({ strict: false, select: (p) => (p as { id?: string }).id })
  const row = useContext(RowProject)
  const own = id !== undefined && !isCombined(id) && (row === undefined || String(row) === id)
  const { data: project } = useQuery({ ...projectQuery(String(id)), enabled: own })
  const { data: projects } = useProjects()
  if (own) return project?.agents ?? NO_AGENTS
  return (row !== undefined && projects?.find((p) => p.id === row)?.agents) || NO_AGENTS
}

/** The agent of that project with this name (any casing), if it has one. */
export function useProjectAgent(name: string): AgentFace | undefined {
  const n = name.toLowerCase()
  return useProjectAgents().find((a) => a.name.toLowerCase() === n)
}

/** Repo name for a row, shown only when the project has more than one repo to tell apart. */
export function repoLabel(
  project: Pick<Project, 'repos'> | undefined,
  repoId: number | null | undefined,
): string | null {
  if (!project || project.repos.length < 2) return null
  return project.repos.find((r) => r.id === repoId)?.name ?? null
}

/** The project's stages in board order; empty until the project has loaded. */
export const useStages = (id: string | number) => useProject(id).data?.stages ?? []
