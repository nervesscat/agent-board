import { and, isNull } from 'drizzle-orm'

import { db, schema } from '#/db'
import { linkStopReasons } from './linkPreview'
import {
  cannotStart,
  isActive,
  managedPreview,
  previewLimit,
  previewsInUse,
  type ManagedPreview,
} from './managedPreview'
import { isLocalUrl, previewState, type PreviewState } from './preview'
import { getProject } from './projects'
import { type CombinedHead, idsIn, type Picked } from './scope'

/**
 * Every preview of a project on one page: each workspace of its tickets (lanes, done and cancelled
 * ones too; archived ones are put away) that has a preview link or a preview the board ran, running or
 * not. It only reads: the links answer from the shared liveness check, all at once, and whether each
 * link could be stopped comes from one look at the listening processes, alongside.
 */

export interface ProjectPreview {
  projectId: number
  workspace: schema.Workspace
  ticket: Pick<schema.Ticket, 'id' | 'title' | 'status' | 'parentId'>
  /** Where it answers: the workspace's previewUrl ('' once a preview the board ran stopped). */
  url: string
  /** Whether the link answers; null without a link, or for one off this machine (never checked). */
  check: PreviewState | null
  /** The preview the board runs or ran from the workspace, null when it never ran one. */
  managed: ManagedPreview | null
  /** Why the board would not start one, null when it would. */
  cannotStart: string | null
  /**
   * Why the board would not stop the server behind the link (`linkPreview.ts`), null when it would:
   * the Stop of a running link.
   */
  linkStop: string | null
  /** Building, starting or running on the board, or its link answers. */
  running: boolean
}

// Every row has its answer; null is a yes, so a missing one must not read as one.
const linkStopOf = (reasons: Map<number, string | null>, id: number) => {
  const reason = reasons.get(id)
  return reason === undefined ? 'not looked at' : reason
}

/** When it last changed as far as the board knows, for the order: most recent first. */
const lastAt = (p: ProjectPreview) =>
  (p.managed && (isActive(p.managed) ? p.managed.runningAt : p.managed.stoppedAt)) ??
  p.managed?.startedAt ??
  p.workspace.createdAt

/** The project's previews: the running ones first, then the rest, each the most recent first. */
export async function projectPreviews(projectId: number): Promise<ProjectPreview[]> {
  getProject(projectId)
  return previewsOf([projectId])
}

/** `projectPreviews` over several projects as one list, in the same order. */
async function previewsOf(projectIds: readonly number[]): Promise<ProjectPreview[]> {
  const tickets = db
    .select({
      id: schema.tickets.id,
      projectId: schema.tickets.projectId,
      title: schema.tickets.title,
      status: schema.tickets.status,
      parentId: schema.tickets.parentId,
    })
    .from(schema.tickets)
    .where(and(idsIn(schema.tickets.projectId, projectIds), isNull(schema.tickets.archivedAt)))
    .all()
  if (!tickets.length) return []
  const byId = new Map(tickets.map(({ projectId, ...ticket }) => [ticket.id, { projectId, ticket }]))
  const found = db
    .select()
    .from(schema.workspaces)
    .where(
      idsIn(
        schema.workspaces.ticketId,
        tickets.map((t) => t.id),
      ),
    )
    .all()
    .map((workspace) => ({ workspace, managed: managedPreview(workspace.id) }))
    .filter(({ workspace, managed }) => workspace.previewUrl || managed)
    // Everything but the link checks is read here, at one moment, while every row still exists: a
    // workspace removed while the links answer cannot fail the listing (cannotStart reads it by id).
    .map((row) => ({ ...row, cannotStart: cannotStart(row.workspace.id) }))
  if (!found.length) return []
  const [checks, linkStops] = await Promise.all([
    Promise.all(
      found.map(({ workspace: w }) =>
        w.previewUrl && isLocalUrl(w.previewUrl) ? previewState(w.previewUrl) : null,
      ),
    ),
    linkStopReasons(found.map(({ workspace }) => workspace)),
  ])
  // One removed meanwhile (with its ticket, too) is left out: it has nothing left to open or start.
  const remaining = new Set(
    db
      .select({ id: schema.workspaces.id })
      .from(schema.workspaces)
      .where(
        idsIn(
          schema.workspaces.id,
          found.map(({ workspace }) => workspace.id),
        ),
      )
      .all()
      .map(({ id }) => id),
  )
  return found
    .map((row, i) => ({ ...row, check: checks[i] ?? null }))
    .filter(({ workspace }) => remaining.has(workspace.id))
    .map(
      ({ workspace, managed, cannotStart, check }): ProjectPreview => ({
        ...byId.get(workspace.ticketId)!,
        workspace,
        url: workspace.previewUrl,
        check,
        managed,
        cannotStart,
        linkStop: linkStopOf(linkStops, workspace.id),
        running: isActive(managed) || !!check?.running,
      }),
    )
    .sort((a, b) => Number(b.running) - Number(a.running) || lastAt(b).localeCompare(lastAt(a)))
}

/** The Previews page: the project's previews, and the board-wide use of the preview limit. */
export interface ProjectPreviews {
  previews: ProjectPreview[]
  /** Previews the board builds or runs right now, in every project. */
  inUse: number
  /** The preview limit: at most this many at once, board-wide. */
  limit: number
}

export async function projectPreviewsPage(projectId: number): Promise<ProjectPreviews> {
  const previews = await projectPreviews(projectId)
  return { previews, inUse: previewsInUse(), limit: previewLimit() }
}

/** The Previews page of several projects: their previews in one order. */
export async function combinedPreviews({
  projects,
  leftOut,
}: Picked): Promise<ProjectPreviews & CombinedHead> {
  const previews = await previewsOf(projects.map((p) => p.id))
  return { previews, inUse: previewsInUse(), limit: previewLimit(), projects, leftOut, errors: [] }
}
