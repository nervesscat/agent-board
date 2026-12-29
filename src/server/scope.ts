import { asc, type Column, type SQL, sql } from 'drizzle-orm'

import { db, schema } from '#/db'
import { type Scope, onlyProject, parseScope, projectsIn } from '#/lib/scope'
import { type NavPage, projectsOnPage } from '#/lib/scopePages'
import type { Limit } from './bounded'
import { HttpError, notFound } from './http'

/**
 * Reads of several projects at once. A list read takes a scope (`#/lib/scope`) where it took a project's
 * id: `/api/projects/12/…` answers as it always did, `/api/projects/3,7/…` and `/api/projects/all/…` answer
 * for those projects together, with which they are (`CombinedHead`). Which of the two an answer is goes by
 * what was asked, not by how many projects are left: a list one of whose projects is gone stays a list.
 */

export interface ProjectName {
  id: number
  name: string
}

/** A project whose part of a combined read failed: the others' are there without it. */
export interface ProjectError {
  projectId: number
  project: string
  error: string
}

/** What every combined answer says beside its rows. */
export interface CombinedHead {
  /** The projects it is about, by name. */
  projects: ProjectName[]
  /** The picked projects that hide this page, by name: none of their rows are here. */
  leftOut: ProjectName[]
  errors: ProjectError[]
}

/** A combined list, where one project's answer is the bare list. */
export interface Combined<T> extends CombinedHead {
  items: T[]
}

/** The scope a request names; a 400 for what is none. */
export function scopeParam(value: string, name = 'id'): Scope {
  const scope = parseScope(value)
  if (!scope) throw new HttpError(400, `${name} must be a positive integer, several of them (3,7) or all`)
  return scope
}

/** The projects a combined read answers for, and the picked ones it leaves out. */
export interface Picked {
  projects: ProjectName[]
  leftOut: ProjectName[]
}

const nameOf = ({ id, name }: ProjectName): ProjectName => ({ id, name })

/**
 * The scope's projects as they are now, by name. One that is gone is dropped from a list; a 404 when none is
 * left. All of a board with no project is none, which is no error. With `page`, the ones whose menu hides it
 * are left out, unless every one does (`projectsOnPage`).
 */
export function pickProjects(scope: Scope, page?: NavPage): Picked {
  const { id, name, layout, kinds } = schema.projects
  const rows = db.select({ id, name, layout, kinds }).from(schema.projects).orderBy(asc(name), asc(id)).all()
  const picked = projectsIn(scope, rows)
  if (scope.kind !== 'all' && !picked.length)
    throw notFound(onlyProject(scope) === undefined ? 'projects' : 'project')
  const { shown, leftOut } = page ? projectsOnPage(picked, page) : { shown: picked, leftOut: [] }
  return { projects: shown.map(nameOf), leftOut: leftOut.map(nameOf) }
}

/** Those of the projects that are there now, for a read that waited since it picked them. */
export function stillThere(projects: ProjectName[]): ProjectName[] {
  const ids = new Set(
    db
      .select({ id: schema.projects.id })
      .from(schema.projects)
      .all()
      .map((p) => p.id),
  )
  return projects.filter((p) => ids.has(p.id))
}

/** Why a project's part failed, for the page: a refusal's own words; anything else is the server log's. */
export function projectError(project: ProjectName, err: unknown): ProjectError {
  if (!(err instanceof HttpError)) console.error(`reading project ${project.id} failed:`, err)
  return {
    projectId: project.id,
    project: project.name,
    error: err instanceof HttpError ? err.message : 'internal error, see the server log',
  }
}

/** `work` for each project, as many at once as `limit` lets: what each gave, in order, and which failed. */
export async function forEachProject<T>(
  projects: ProjectName[],
  limit: Limit,
  work: (project: ProjectName) => Promise<T>,
): Promise<{ done: { project: ProjectName; value: T }[]; errors: ProjectError[] }> {
  const results = await Promise.allSettled(projects.map((p) => limit(() => work(p))))
  return {
    done: results.flatMap((r, i) =>
      r.status === 'fulfilled' ? [{ project: projects[i]!, value: r.value }] : [],
    ),
    errors: results.flatMap((r, i) =>
      r.status === 'rejected' ? [projectError(projects[i]!, r.reason)] : [],
    ),
  }
}

/**
 * `column` is one of `ids`, as one bound value however many there are: SQLite takes only so many
 * parameters in a statement, and the tickets of every project can be more.
 */
export const idsIn = (column: Column, ids: readonly number[]): SQL =>
  sql`${column} in (select value from json_each(${JSON.stringify(ids)}))`

/** Rows by their project, each project's in the order they came. */
export function byProject<T extends { projectId: number }>(rows: readonly T[]): (projectId: number) => T[] {
  const lists = new Map<number, T[]>()
  for (const row of rows) {
    const own = lists.get(row.projectId)
    if (own) own.push(row)
    else lists.set(row.projectId, [row])
  }
  return (projectId) => lists.get(projectId) ?? []
}
