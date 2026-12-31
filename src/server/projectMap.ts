import { eq } from 'drizzle-orm'

import { db, schema } from '#/db'
import { escapeMarkdown } from '#/lib/markdownPlain'
import { logActivity } from './activity'
import type { Caller } from './auth'
import { HttpError } from './http'
import { getProject } from './projects'

/**
 * A project's map: one short page saying where its pages, shared parts, styles and texts are and how its preview starts.
 * An agent making a UI draft is given it with the ticket and the chart, so it looks for none of that. Made once by the
 * first agent that needs it, corrected by any agent that finds it wrong, and by the person on the Instructions page.
 */

export const MAX_MAP = 4000

export type ProjectMapView = { body: string; updatedBy: string; updatedAt: string | null }

const rowOf = (projectId: number) =>
  db.select().from(schema.projectMaps).where(eq(schema.projectMaps.projectId, projectId)).get()

export function getProjectMap(projectId: number): ProjectMapView {
  getProject(projectId)
  const row = rowOf(projectId)
  return row
    ? { body: row.body, updatedBy: row.updatedBy, updatedAt: row.updatedAt }
    : { body: '', updatedBy: '', updatedAt: null }
}

/** `was`: the updatedAt of the map the writer read. A map written since is not replaced unseen. An empty body removes it. */
export function setProjectMap(
  projectId: number,
  input: { body: string; was?: string | null },
  caller: Pick<Caller, 'name'>,
): ProjectMapView {
  const project = getProject(projectId)
  const before = rowOf(projectId)
  const body = input.body.replace(/\r\n/g, '\n').trim()
  if (body.length > MAX_MAP)
    throw new HttpError(
      400,
      `the map is at most ${MAX_MAP} characters: keep the paths, drop the explanations`,
    )
  if (before?.body === body) return getProjectMap(projectId)
  if (before && input.was !== before.updatedAt)
    throw new HttpError(
      409,
      input.was
        ? `${before.updatedBy} changed the map since you read it: read it again (get_project_map), then change that one`
        : 'the project has a map already: read it (get_project_map) and pass its updatedAt as was, to correct it',
      'changed-meanwhile',
    )
  if (!before && !body) return getProjectMap(projectId)
  if (!body) db.delete(schema.projectMaps).where(eq(schema.projectMaps.projectId, projectId)).run()
  else {
    const last = before ? Date.parse(before.updatedAt) : 0
    const updatedAt = new Date(Math.max(Date.now(), last + 1)).toISOString()
    const set = { body, updatedBy: caller.name, updatedAt }
    db.insert(schema.projectMaps)
      .values({ projectId, ...set })
      .onConflictDoUpdate({ target: schema.projectMaps.projectId, set })
      .run()
  }
  logActivity({
    projectId,
    actor: caller.name,
    kind: 'project',
    text: `${!before ? 'wrote' : body ? 'changed' : 'removed'} the map of ${escapeMarkdown(project.name)}`,
    refType: 'project',
    refId: projectId,
  })
  return getProjectMap(projectId)
}
