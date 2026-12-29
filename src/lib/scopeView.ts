import type { ProjectRow } from '#/lib/api'
import { isCombined } from '#/lib/combined'
import type { Kind } from '#/lib/kinds'
import { leadKindOf } from '#/lib/kindWords'
import { repoLabel, useProject, useProjects } from '#/lib/project'
import { parseScope, projectsIn } from '#/lib/scope'
import { type MergedColumn, mergeStages } from '#/lib/scopeStages'
import type { StageLike } from '#/lib/stages'

/**
 * What a list page draws its rows with, whether it is one project's or several: a stage, a repo or a name on
 * a row is the row's own project's, never the page's.
 */
export interface ScopeView {
  /** Several projects, or all. */
  combined: boolean
  /** The projects are known: until then there are no stages to draw. */
  ready: boolean
  /** Why the picked projects could not be read, when they could not: their columns are then unknown. */
  error: unknown
  /** The picked projects; the one project's page has none. */
  projects: ProjectRow[]
  /** The board's columns: a project's own stages in its order, or the merged ones of several. */
  columns: MergedColumn[]
  stagesOf: (projectId: number) => StageLike[]
  /** The project's name where a row has to say it: on a page of several. */
  nameOf: (projectId: number) => string | undefined
  repoOf: (projectId: number, repoId: number | null | undefined) => string | null
  repos: { id: number; name: string }[]
  tagSuggestions: string[]
  /** The kind whose words name the board: the lead kind they all share, else software's. */
  lead: Kind
}

/** The lead kind of these projects when it is one and the same; software's words otherwise. */
export function sharedLead(projects: readonly Pick<ProjectRow, 'kinds' | 'principalKind'>[]): Kind {
  const leads = new Set(projects.map((p) => leadKindOf(p.kinds, p.principalKind)))
  return leads.size === 1 ? [...leads][0]! : 'software'
}

export function useScopeView(id: string): ScopeView {
  const combined = isCombined(id)
  const { data: project, isPending } = useProject(id)
  const { data: list, error } = useProjects()
  if (!combined) {
    const stages = project?.stages ?? []
    return {
      combined,
      ready: !isPending,
      error: null,
      projects: [],
      columns: stages.map((s) => ({ ...s, stages: [{ projectId: Number(id), key: s.key }] })),
      stagesOf: () => stages,
      nameOf: () => undefined,
      repoOf: (_, repoId) => repoLabel(project, repoId),
      repos: project?.repos ?? [],
      tagSuggestions: project?.tagSuggestions ?? [],
      lead: leadKindOf(project?.kinds, project?.principalKind),
    }
  }
  const projects = projectsIn(parseScope(id), list ?? [])
  const byId = new Map(projects.map((p) => [p.id, p]))
  return {
    combined,
    ready: list !== undefined || error !== null,
    error: list === undefined ? error : null,
    projects,
    columns: mergeStages(projects),
    stagesOf: (projectId) => byId.get(projectId)?.stages ?? [],
    nameOf: (projectId) => byId.get(projectId)?.name,
    repoOf: (projectId, repoId) => repoLabel(byId.get(projectId), repoId),
    // Two projects may call a repo the same: here each says whose it is.
    repos: projects.flatMap((p) => p.repos.map((r) => ({ id: r.id, name: `${r.name} · ${p.name}` }))),
    tagSuggestions: projects.flatMap((p) => p.tagSuggestions),
    lead: sharedLead(projects),
  }
}
